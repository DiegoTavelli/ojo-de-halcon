/**
 * tests/test-profit/h13-ppco-entry-at-m1plus2.ts
 *
 * WR REAL del PPCO rescue tal como está en producción.
 *
 * H11 medía WR simulando desde la vela M1 (entrada optimista — el Trigger no entra ahí).
 * En producción el sistema entra DESPUÉS que cierran 2 velas post-M1 y el Trigger activa.
 * Este test simula la entrada desde la vela M1+2 — lo que realmente sucede.
 *
 * Pregunta: ¿el WR del modelo productivo actual (entrada en M1+2) es aceptable?
 *
 * Análisis:
 *   1. WR desde M1   (H11 — referencia optimista)
 *   2. WR desde M1+2 (H13 — modelo productivo real)
 *   3. Delta entre ambos — cuánto sobreestimaba H11
 *   4. Desglose por score para ver si el modelo sigue siendo implementable
 *   5. IS vs OOS — estabilidad
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h13-ppco-entry-at-m1plus2.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcAtrRatio } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures, buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';
import type { ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

function clvBar(bar: { h: number; l: number; c: number }): number {
  const range = bar.h - bar.l;
  return range === 0 ? 0 : (2 * bar.c - bar.l - bar.h) / range;
}

function extractPP2(
  m1Idx: number,
  m1Rsi: number,
  bars: { h: number; l: number; c: number }[],
  rsi: number[],
): { avgClv2: number; rsiDrop2: number; passes: boolean } | null {
  const b1 = bars[m1Idx + 1], b2 = bars[m1Idx + 2];
  const r2 = rsi[m1Idx + 2];
  if (!b1 || !b2 || isNaN(r2)) return null;
  const avgClv2  = (clvBar(b1) + clvBar(b2)) / 2;
  const rsiDrop2 = m1Rsi - r2;
  return { avgClv2, rsiDrop2, passes: rsiDrop2 > 3 && avgClv2 < -0.2 };
}

interface Bucket { n: number; wins: number; sumSl: number }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const wrN = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const ev  = (b: Bucket) => {
  if (b.n === 0) return '   -   ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};

interface TradeRec {
  winM1: boolean;    slM1: number;    // simulación desde M1 (H11)
  winM1p2: boolean;  slM1p2: number;  // simulación desde M1+2 (real)
  ts: number;
  score: number;
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(70));
  console.log(' H13 — WR REAL: entrada en M1+2 vs entrada en M1 (H11)');
  console.log(' ¿Cuánto sobreestimaba H11 el modelo productivo actual?');
  console.log(' IS: 2024-06→2025-06  |  OOS: 2025-06→hoy');
  console.log('═'.repeat(70) + '\n');

  const trades: TradeRec[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const { rsi15m, bb15m } = buildBar15mIndicators(bars15m);
    const atr4hArr = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs = bars4h.map(b => b.ts);
    const s1Arr4h  = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk && s.dir === 'SHORT');

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk && s.dir === 'SHORT').filter((s: RawSignal) => {
      if (s.m1Rsi < 55 || s.m1Rsi >= 60) return false;
      return s.ctx1h.rsi <= 55 && s.ctx4h.s1 === 'BEAR';
    });

    let n = 0;
    for (const sigs of [sigA, sigB]) {
      for (const sig of sigs) {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        if (passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;
        if (ft.lupaScoreV3 < 2 || ft.lupaScoreV3 > 6) continue;

        const pp = extractPP2(sig.m1Idx, sig.m1Rsi, bars15m, rsi15m);
        if (!pp?.passes) continue;

        // Simulación 1: desde M1 (como H11)
        const simM1 = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
        if (simM1.result === 'OPEN') continue;

        // Simulación 2: desde M1+2 (modelo productivo real)
        const simM1p2 = simulateTrade(
          { ...sig, m1Idx: sig.m1Idx + 2 },
          bars15m,
          { atrMult: SIM_ATR_MULT },
        );
        if (simM1p2.result === 'OPEN') continue;

        trades.push({
          winM1:   simM1.result   === 'TP',
          slM1:    Math.max(simM1.slDistPct,   SL_FLOOR),
          winM1p2: simM1p2.result === 'TP',
          slM1p2:  Math.max(simM1p2.slDistPct, SL_FLOOR),
          ts: sig.ts,
          score: ft.lupaScoreV3,
        });
        n++;
      }
    }
    console.log(`n=${n}`);
  }

  // ─── 1. Comparación directa M1 vs M1+2 ───────────────────────────────────

  const bM1 = mk(), bM1p2 = mk();
  for (const t of trades) {
    add(bM1,   t.slM1,   t.winM1);
    add(bM1p2, t.slM1p2, t.winM1p2);
  }

  const delta = wrN(bM1) - wrN(bM1p2);

  console.log('\n' + '─'.repeat(70));
  console.log('\n── 1. M1 vs M1+2 — mismo universo de señales PPCO\n');
  console.log('  Entrada            N       WR      EV');
  console.log('  ' + '─'.repeat(45));
  console.log(`  Desde M1 (H11)     ${String(bM1.n).padStart(6)}  ${wr(bM1).padStart(6)}  ${ev(bM1)}`);
  console.log(`  Desde M1+2 (real)  ${String(bM1p2.n).padStart(6)}  ${wr(bM1p2).padStart(6)}  ${ev(bM1p2)}`);
  console.log(`\n  Sobreestimación H11: ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`);

  // ─── 2. Desglose por score ────────────────────────────────────────────────

  console.log('\n── 2. DESGLOSE POR SCORE (entrada en M1+2)\n');
  console.log('  Score    N      WR_M1   WR_M1+2   delta');
  console.log('  ' + '─'.repeat(48));

  for (const sc of [2, 3, 4, 5, 6]) {
    const bS_m1 = mk(), bS_m1p2 = mk();
    for (const t of trades) {
      if (t.score !== sc) continue;
      add(bS_m1,   t.slM1,   t.winM1);
      add(bS_m1p2, t.slM1p2, t.winM1p2);
    }
    const d = wrN(bS_m1) - wrN(bS_m1p2);
    console.log(
      `  sc=${sc}    ${String(bS_m1.n).padStart(5)}  ${wr(bS_m1).padStart(6)}   ${wr(bS_m1p2).padStart(6)}    ${d >= 0 ? '+' : ''}${d.toFixed(1)}pp`
    );
  }

  // ─── 3. IS vs OOS (entrada real M1+2) ────────────────────────────────────

  console.log('\n── 3. IS vs OOS (entrada en M1+2)\n');
  console.log('  Periodo      N      WR      EV');
  console.log('  ' + '─'.repeat(42));

  const bIS = mk(), bOOS = mk();
  for (const t of trades) {
    t.ts < FROM_OOS
      ? add(bIS,  t.slM1p2, t.winM1p2)
      : add(bOOS, t.slM1p2, t.winM1p2);
  }
  const diffIsOos = wrN(bIS) - wrN(bOOS);
  const stable = Math.abs(diffIsOos) < 5 ? '✓' : Math.abs(diffIsOos) < 10 ? '~' : '✗';
  console.log(`  IS  (2024-06→2025-06)  ${String(bIS.n).padStart(5)}  ${wr(bIS).padStart(6)}  ${ev(bIS)}`);
  console.log(`  OOS (2025-06→hoy)      ${String(bOOS.n).padStart(5)}  ${wr(bOOS).padStart(6)}  ${ev(bOOS)}`);
  console.log(`  IS-OOS: ${stable} (${diffIsOos >= 0 ? '+' : ''}${diffIsOos.toFixed(1)}pp)`);

  // ─── 4. Trades donde M1 ganó pero M1+2 perdió ────────────────────────────

  let lostDueToDelay = 0, gainedDueToDelay = 0;
  for (const t of trades) {
    if (t.winM1 && !t.winM1p2) lostDueToDelay++;
    if (!t.winM1 && t.winM1p2) gainedDueToDelay++;
  }
  console.log('\n── 4. IMPACTO DEL DELAY (M1 → M1+2)\n');
  console.log(`  Trades que M1 ganó y M1+2 perdió:  ${lostDueToDelay} (${(lostDueToDelay/trades.length*100).toFixed(1)}%)`);
  console.log(`  Trades que M1 perdió y M1+2 ganó:  ${gainedDueToDelay} (${(gainedDueToDelay/trades.length*100).toFixed(1)}%)`);
  console.log(`  Neto perdido por delay:             ${lostDueToDelay - gainedDueToDelay} trades`);

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(70));
  console.log(' RESUMEN EJECUTIVO\n');

  const wrReal  = wrN(bM1p2);
  const evReal  = (bM1p2.wins / bM1p2.n * 2 - 1) * (bM1p2.sumSl / bM1p2.n);

  console.log(`  H11 (entrada M1, optimista):   WR=${wr(bM1)}    EV=${ev(bM1)}`);
  console.log(`  H13 (entrada M1+2, real):      WR=${wr(bM1p2)}    EV=${ev(bM1p2)}`);
  console.log(`  Sobreestimación:               ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp\n`);

  if (wrReal >= 75 && evReal > 0) {
    console.log('  ✅ MODELO PRODUCTIVO VÁLIDO:');
    console.log(`     WR real ${wrReal.toFixed(1)}% desde M1+2 — EV positivo. El PPCO rescue está justificado.`);
  } else if (wrReal >= 60 && evReal > 0) {
    console.log('  ⚠️  MODELO ACEPTABLE CON CAUTELA:');
    console.log(`     WR real ${wrReal.toFixed(1)}% — positivo pero alejado del H11 optimista.`);
    console.log('     Monitorear en producción y comparar con esta referencia.');
  } else if (wrReal >= 50) {
    console.log('  ⚠️  MODELO EN ZONA MARGINAL:');
    console.log(`     WR real ${wrReal.toFixed(1)}% — apenas sobre el breakeven 1:1.`);
    console.log('     Considerar filtros adicionales o reducir sizing del PPCO rescue.');
  } else {
    console.log('  ❌ MODELO NO JUSTIFICADO EN PRODUCCIÓN:');
    console.log(`     WR real ${wrReal.toFixed(1)}% — por debajo del breakeven con 1:1 R:R.`);
    console.log('     PPCO rescue tal como está no debería operar. Requiere rediseño.');
  }

  console.log('\n' + '═'.repeat(70) + '\n');
}

run().catch(console.error);
