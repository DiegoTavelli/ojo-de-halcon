/**
 * tests/mechanism-b-c0-strict.ts
 *
 * Modelo FINAL de producción — Mecanismo B (junio 2026).
 *
 * Reglas exactas del motor:
 *   Scanner B  : liveRsi1h pico simultáneo con RSI 15m
 *   Gate C0    : S1=BEAR estricto (SHORT) / S1=BULL estricto (LONG) — no acepta NEUTRAL
 *   Gate RSI1h : rsi1h ≤55 (SHORT) / ≥45 (LONG) al momento de la señal
 *   Score mín  : ≥4 (Lupa boost efectivo en producción lleva a ~5, usamos 4 como conservador)
 *   Threshold  : pico [55,60) SHORT / (40,45] LONG
 *
 * Baseline A (referencia): pico ≥60, score≥7, C0 BEAR|NEUTRAL, rsi1h libre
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
const SCORE_MIN = 4;

interface Bucket { n: number; tp: number }
const mk = (): Bucket => ({ n: 0, tp: 0 });

async function main() {
  // Baseline A (referencia)
  const baseA = mk();

  // B producción: solo señales que pasan el gate estricto
  const bShort  = mk();  // SHORT: S1=BEAR + rsi1h≤55 + score≥4
  const bLong   = mk();  // LONG:  S1=BULL + rsi1h≥45 + score≥4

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

    // ── Baseline A ────────────────────────────────────────────────────────────
    const signalsA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    for (const sig of signalsA) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft || ft.lupaScoreV3 < 7) continue;
      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;
      baseA.n++;
      if (sim.result === 'TP') baseA.tp++;
    }

    // ── Mecanismo B: todos los picos zona [55-60) SHORT / (40-45] LONG ───────
    const signalsAll55 = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk);  // sin c0Ok — lo aplicamos manualmente abajo

    const signalsB = signalsAll55.filter(s =>
      s.dir === 'SHORT'
        ? s.m1Rsi >= 55 && s.m1Rsi < 60
        : s.m1Rsi >  40 && s.m1Rsi <= 45
    );

    for (const sig of signalsB) {
      // Gate RSI 1h
      const rsi1h = sig.ctx1h.rsi;
      const rsi1hOk = sig.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45;
      if (!rsi1hOk) continue;

      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft || ft.lupaScoreV3 < SCORE_MIN) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;
      const isTP = sim.result === 'TP';

      const s1 = sig.ctx4h.s1;

      if (sig.dir === 'SHORT' && s1 === 'BEAR') {
        bShort.n++; if (isTP) bShort.tp++;
      } else if (sig.dir === 'LONG' && s1 === 'BULL') {
        bLong.n++; if (isTP) bLong.tp++;
      }
    }

    console.log(`done`);
  }

  const wr = (b: Bucket) => b.n > 0 ? (b.tp / b.n * 100).toFixed(1) + '%' : '  -  ';

  const bTotal = bShort.n + bLong.n;
  const aWr = baseA.n > 0 ? baseA.tp / baseA.n * 100 : 0;
  const bWr = bTotal   > 0 ? (bShort.tp + bLong.tp) / bTotal * 100 : 0;

  console.log('\n┌──────────────────────────────────────────────────────────────────┐');
  console.log('│  MODELO PRODUCCIÓN — IC Matrix Mecanismo B (junio 2026)          │');
  console.log('├──────────────────────────────────────────────────────────────────┤');
  console.log('│  BASELINE A — pico ≥60, score≥7, C0 BEAR|NEUTRAL                │');
  console.log(`│    N=${String(baseA.n).padStart(6)}  WR=${wr(baseA)}                                    │`);
  console.log('├──────────────────────────────────────────────────────────────────┤');
  console.log('│  MECANISMO B — pico [55-60)/(40-45], C0 ESTRICTO, score≥4       │');
  console.log(`│    SHORT (S1=BEAR, rsi1h≤55)  N=${String(bShort.n).padStart(5)}  WR=${wr(bShort)}             │`);
  console.log(`│    LONG  (S1=BULL, rsi1h≥45)  N=${String(bLong.n).padStart(5)}  WR=${wr(bLong)}             │`);
  console.log(`│    TOTAL B                    N=${String(bTotal).padStart(5)}  WR=${bWr.toFixed(1)}%             │`);
  console.log('├──────────────────────────────────────────────────────────────────┤');
  console.log(`│  ΔWR (B vs A): ${(bWr - aWr >= 0 ? '+' : '') + (bWr - aWr).toFixed(1)}pp                                      │`);
  console.log('└──────────────────────────────────────────────────────────────────┘');
}

main().catch(console.error);
