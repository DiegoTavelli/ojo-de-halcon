/**
 * tests/mechanism-b-threshold.ts
 *
 * Valida Mecanismo B: picos RSI 15m en zona 55-60 (SHORT) / 40-45 (LONG)
 * con filtro RSI 1h live ≤ 55 (SHORT) / ≥ 45 (LONG).
 *
 * Preguntas:
 *   1. ¿Cuántas señales B captura vs A (baseline ≥60)?
 *   2. ¿Cuál es el WR de B con el filtro rsi1h aplicado?
 *   3. ¿A qué score mínimo B es rentable? (3, 4, 5, 6, 7)
 *   4. ¿Qué pasa sin el filtro rsi1h? (¿el filtro ayuda realmente?)
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';
import type { BarContext4h } from '../framework/data/context-builder';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','BTCUSDT','XRPUSDT','ADAUSDT',
  'AVAXUSDT','LINKUSDT','NEARUSDT','INJUSDT','BNBUSDT',
  'DOTUSDT','ARBUSDT','APTUSDT','LDOUSDT','OPUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// Thresholds Lupa a evaluar para B
const SCORE_THRESHOLDS = [3, 4, 5, 6, 7];

interface Bucket {
  n: number;
  tp: number;
}

async function main() {
  // Baseline A: picos ≥60, score≥7 (producción actual)
  const baselineA: Bucket = { n: 0, tp: 0 };

  // B con filtro rsi1h: por score mínimo
  const bWithFilter: Record<number, Bucket> = Object.fromEntries(
    SCORE_THRESHOLDS.map(t => [t, { n: 0, tp: 0 }])
  );

  // B sin filtro rsi1h: para ver cuánto aporta el filtro
  const bNoFilter: Record<number, Bucket> = Object.fromEntries(
    SCORE_THRESHOLDS.map(t => [t, { n: 0, tp: 0 }])
  );

  // Conteo de señales B bloqueadas por el filtro rsi1h
  let bBlockedByRsi1h = 0;
  let bBlockedByRsi1hTP = 0;

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // ── Baseline A: threshold 60, score≥7, c0Ok + fgOk ──────────────────────
    const signalsA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    for (const sig of signalsA) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (ft.lupaScoreV3 < 7) continue;
      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;
      baselineA.n++;
      if (sim.result === 'TP') baselineA.tp++;
    }

    // ── Mecanismo B: threshold 55, zona estricta 55-60 ───────────────────────
    // Escaneamos con 55 para obtener TODOS los picos ≥55, luego filtramos
    // la sub-zona 55-60 (excluye los que ya captura A)
    const signalsAll55 = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.c0Ok && s.fgOk);

    // Solo señales B puras: pico en [55, 60) SHORT o (40, 45] LONG
    const signalsB = signalsAll55.filter(s =>
      s.dir === 'SHORT'
        ? s.m1Rsi >= 55 && s.m1Rsi < 60
        : s.m1Rsi >  40 && s.m1Rsi <= 45
    );

    for (const sig of signalsB) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;
      const isTP = sim.result === 'TP';

      // RSI 1h en el momento de la señal
      const rsi1h = sig.ctx1h.rsi;
      const rsi1hOk = sig.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45;

      // Acumular sin filtro (para comparación)
      for (const thr of SCORE_THRESHOLDS) {
        if (ft.lupaScoreV3 >= thr) {
          bNoFilter[thr].n++;
          if (isTP) bNoFilter[thr].tp++;
        }
      }

      // Acumular con filtro rsi1h
      if (rsi1hOk) {
        for (const thr of SCORE_THRESHOLDS) {
          if (ft.lupaScoreV3 >= thr) {
            bWithFilter[thr].n++;
            if (isTP) bWithFilter[thr].tp++;
          }
        }
      } else {
        // Señal B bloqueada por filtro — ¿era buena?
        if (ft.lupaScoreV3 >= 4) {
          bBlockedByRsi1h++;
          if (isTP) bBlockedByRsi1hTP++;
        }
      }
    }

    const aCount = signalsA.filter(s => {
      const ft = extractFeatures(s, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      return ft && ft.lupaScoreV3 >= 7;
    }).length;
    const bCount = signalsB.length;
    console.log(`A=${aCount} | B_raw=${bCount} | B_1h_filtered=${signalsB.filter(s => (s.dir === 'SHORT' ? s.ctx1h.rsi <= 55 : s.ctx1h.rsi >= 45)).length}`);
  }

  const wr  = (b: Bucket) => b.n > 0 ? (b.tp / b.n * 100).toFixed(1) + '%' : '   -  ';
  const fmt = (b: Bucket) => `N=${String(b.n).padStart(5)} WR=${wr(b)}`;

  console.log('\n┌──────────────────────────────────────────────────────────────────────┐');
  console.log('│  BASELINE A (pico ≥60, score≥7, c0Ok+fgOk)                          │');
  console.log(`│    ${fmt(baselineA)}                                              │`);
  console.log('├──────────────────────────────────────────────────────────────────────┤');
  console.log('│  MECANISMO B — pico [55-60), con filtro RSI 1h ≤55 (SHORT)          │');
  console.log('│  Score mín │     N   │   WR    │  ΔWR vs A  │                       │');
  for (const thr of SCORE_THRESHOLDS) {
    const b = bWithFilter[thr];
    const deltaWr = b.n > 0 && baselineA.n > 0
      ? ((b.tp / b.n) - (baselineA.tp / baselineA.n)) * 100
      : NaN;
    const deltaStr = isNaN(deltaWr) ? '    -  ' : (deltaWr >= 0 ? '+' : '') + deltaWr.toFixed(1) + 'pp';
    console.log(`│     ≥${thr}    │ ${String(b.n).padStart(7)} │ ${String(wr(b)).padStart(7)} │ ${deltaStr.padStart(10)} │                       │`);
  }
  console.log('├──────────────────────────────────────────────────────────────────────┤');
  console.log('│  MECANISMO B — SIN filtro RSI 1h (referencia)                       │');
  for (const thr of SCORE_THRESHOLDS) {
    const b = bNoFilter[thr];
    console.log(`│     ≥${thr}    │ ${String(b.n).padStart(7)} │ ${String(wr(b)).padStart(7)} │                           │`);
  }
  console.log('├──────────────────────────────────────────────────────────────────────┤');
  const blockedWr = bBlockedByRsi1h > 0 ? (bBlockedByRsi1hTP / bBlockedByRsi1h * 100).toFixed(1) + '%' : '-';
  console.log(`│  Señales B bloqueadas por filtro rsi1h (score≥4): N=${bBlockedByRsi1h} WR=${blockedWr}   │`);
  console.log('└──────────────────────────────────────────────────────────────────────┘');
  console.log('\n  Lectura:');
  console.log('  - Si B con filtro WR ≥ A WR → el mecanismo es válido al threshold elegido');
  console.log('  - Si B sin filtro WR < B con filtro WR → el filtro rsi1h aporta valor real');
  console.log('  - El score mínimo óptimo = el menor score donde WR ≥ A y N es razonable');
}

main().catch(console.error);
