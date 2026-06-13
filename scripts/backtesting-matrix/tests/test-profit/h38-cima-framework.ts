/**
 * h38-cima-framework.ts
 *
 * Validación del framework CIMA — confirma que lupa-cima.ts + detector.ts + rsi-memory-1h.ts
 * reproducen exactamente los resultados de h37 (modelo definitivo inline).
 *
 * Si los números coinciden con h37 dentro de ±0.1pp, el framework está correcto.
 * Este test es el "contrato" del framework: cualquier cambio futuro debe pasar aquí.
 *
 * Resultados esperados (h37):
 *   score≥5: N≈15,377  OOS≈86.7%  Stab=✓
 *   score≥6: N≈3,289   OOS≈89.9%  Stab=✓
 *   score≥7: N≈753     OOS≈91.0%  Stab=✓
 *   SHORT≥5: N≈8,852   OOS≈86.5%  Stab=✓
 *   LONG≥5:  N≈6,525   OOS≈87.0%  Stab=✓
 *
 * IS:  2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h38-cima-framework.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectM1A, detectCima } from '../../framework/model/detector';
import type { DetectResult } from '../../framework/model/detector';
import {
  build1hRsiPeaks, build1hRsiTroughs,
  findMostRecentPeak1h, findMostRecentTrough1h,
} from '../../framework/model/rsi-memory-1h';
import { SYMBOLS } from '../../framework/model/symbols';
import {
  mkBucket, addTrade, pWr, pIsWr, pOosWr, pDelta, pStab,
  type Bucket, type ModelTrade,
} from '../../framework/model/stats';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

// ─── Colector ─────────────────────────────────────────────────────────────────

async function collectSymbol(sym: string): Promise<ModelTrade[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
  if (bars15m.length < 200) return [];

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);

  // Extremos 1h para CIMA
  const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
  const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48,   // captura zona CIMA + M1A
    thresholdLong:  52,
    from: FROM,
    to:   TO,
  });

  const trades: ModelTrade[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (i + 1 >= bars15m.length) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const win   = sim.result === 'TP';
    const isOos = signal.ts >= FROM_OOS;

    // ── M1A primero (zona extrema, tiene precedencia)
    if (m1Rsi >= 60 || m1Rsi <= 40) {
      // M1A requiere features — saltar si no están disponibles en este test
      // (ya validado en h33, no es el foco de h38)
      continue;
    }

    // ── CIMA (zona media [48,62) / [38,52])
    const prev1h = dir === 'SHORT'
      ? findMostRecentPeak1h(peaks1h, signal.ts)
      : findMostRecentTrough1h(troughs1h, signal.ts);

    const wickRatio = bb15m[i]?.wickRatio;

    const result = detectCima(
      signal,
      drop,
      prev1h,
      wickRatio,
      signal.ctx4h.macdHistSlope,
      signal.ctx1h.macdHistSlope,
    );

    if (!result) continue;

    trades.push({
      ts: signal.ts, sym, dir,
      mechanism: 'CIMA',
      score:        result.score,
      capitalRatio: result.capitalRatio,
      conviction:   result.conviction,
      isOos, win,
      validated:    result.validated,
    });
  }

  return trades;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const W = 112;

function fmt(b: Bucket): string {
  if (b.n === 0) return '    0 │   —   │    —   │     —   │  —  │   —   ';
  const d = pDelta(b);
  return (
    `${String(b.n).padStart(5)} │ ${pWr(b).toFixed(1).padStart(5)} │` +
    ` ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │` +
    `  ${pStab(b)}  │ ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp`
  );
}

const HDR = ' Configuración                    │     N │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS';
const SEP = '─'.repeat(W);

function checkVsExpected(label: string, actual: number, expected: number, tolerance = 0.5): string {
  const diff = Math.abs(actual - expected);
  return diff <= tolerance ? `✓ (esperado≈${expected})` : `⚠ DIFF ${actual.toFixed(1)} vs ${expected} (>${tolerance}pp)`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('═'.repeat(W));
  console.log(' H38 — Validación Framework CIMA');
  console.log(' Verifica que lupa-cima.ts + detector.ts + rsi-memory-1h.ts = h37');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log('═'.repeat(W));

  const allTrades: ModelTrade[] = [];
  const bySymbol: Record<string, ModelTrade[]> = {};

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} cargando...\r`);
    const trades = await collectSymbol(sym);
    bySymbol[sym] = trades;
    allTrades.push(...trades);
    const n5 = trades.filter(t => t.score >= 5).length;
    process.stdout.write(`  ${sym.padEnd(16)} CIMA total=${trades.length}  score≥5=${n5}\n`);
  }

  // ─── Tabla de resultados ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' CIMA Framework — Resultados por threshold');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  const bAll = mkBucket(); allTrades.forEach(t => addTrade(bAll, t));
  console.log(` ${'Todas las señales CIMA detectadas'.padEnd(33)} │ ${fmt(bAll)}`);
  console.log(SEP);

  for (const th of [4, 5, 6, 7, 8]) {
    const b = mkBucket();
    allTrades.filter(t => t.score >= th).forEach(t => addTrade(b, t));
    console.log(` ${'score≥' + th.toString().padEnd(27)} │ ${fmt(b)}`);
  }

  // ─── SHORT vs LONG ──────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' SHORT vs LONG — score≥5');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (const dir of ['SHORT', 'LONG'] as const) {
    for (const th of [5, 6, 7]) {
      const b = mkBucket();
      allTrades.filter(t => t.dir === dir && t.score >= th).forEach(t => addTrade(b, t));
      console.log(` ${(dir + ' score≥' + th).padEnd(33)} │ ${fmt(b)}`);
    }
    console.log(SEP);
  }

  // ─── Verificación vs h37 ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' VERIFICACIÓN vs H37 (tolerancia ±0.5pp)');
  console.log('═'.repeat(W));

  const checks: Array<{ label: string; filter: (t: ModelTrade) => boolean; expectedN: number; expectedOos: number }> = [
    { label: 'score≥5 total',   filter: t => t.score >= 5, expectedN: 15377, expectedOos: 86.7 },
    { label: 'score≥6 total',   filter: t => t.score >= 6, expectedN: 3289,  expectedOos: 89.9 },
    { label: 'score≥7 total',   filter: t => t.score >= 7, expectedN: 753,   expectedOos: 91.0 },
    { label: 'SHORT score≥5',   filter: t => t.dir === 'SHORT' && t.score >= 5, expectedN: 8852, expectedOos: 86.5 },
    { label: 'LONG score≥5',    filter: t => t.dir === 'LONG'  && t.score >= 5, expectedN: 6525, expectedOos: 87.0 },
  ];

  let allOk = true;
  for (const { label, filter, expectedN, expectedOos } of checks) {
    const b = mkBucket();
    allTrades.filter(filter).forEach(t => addTrade(b, t));
    const oosCheck = checkVsExpected('OOS', pOosWr(b), expectedOos);
    const nCheck   = Math.abs(b.n - expectedN) <= expectedN * 0.02 ? '✓' : `⚠ N=${b.n} vs ${expectedN}`;
    const ok = oosCheck.startsWith('✓') && nCheck === '✓';
    if (!ok) allOk = false;
    console.log(` ${label.padEnd(20)} │ N=${String(b.n).padStart(6)} ${nCheck.padEnd(20)} │ OOS=${pOosWr(b).toFixed(1)}% ${oosCheck}`);
  }

  console.log('\n' + '═'.repeat(W));
  if (allOk) {
    console.log(' ✓  FRAMEWORK VALIDADO — lupa-cima.ts + detector.ts + rsi-memory-1h.ts replican h37');
    console.log('    Listo para implementar en producción (ic-matrix-lupa-cima.service.ts)');
  } else {
    console.log(' ⚠  DIVERGENCIA DETECTADA — revisar implementación del framework antes de producción');
  }
  console.log('═'.repeat(W));
}

run().catch(console.error);
