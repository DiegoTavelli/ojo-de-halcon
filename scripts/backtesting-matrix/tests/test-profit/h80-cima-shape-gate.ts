/**
 * h80 — CIMA: Shape 15m × ANCHOR/VAV — matriz completa (3 símbolos)
 *
 * Usa exactamente las señales CIMA del framework (gate≥3).
 * No cambia timing ni detección — solo filtra por shape y tipo de drop.
 *
 * CORRECCIÓN v2: sig.ts = timestamp del PEAK bar (no del drop).
 *   sigBarIdx = peakIdx (bar del pico real)
 *   Shape computado en el bar del pico (no sigBarIdx - 1 como antes)
 *   prevPeakRsi1h real → Track F funciona
 *
 * Tracks:
 *   A  Baseline: todas las señales CIMA gate≥3
 *   F  CIMA gate≥4 (PREMIUM, prevPeakRsi1h real)
 *   G  CIMA VAV    (anchorFired = false)
 *   H  CIMA ANCHOR (anchorFired = true)
 *   B  CIMA + shape DESCENDING_PEAKS
 *   C  CIMA + shape FAILURE_SWING
 *   D  CIMA + shape DESC_PEAKS | FAILURE_SWING
 *   E  CIMA + shape W_BOTTOM (control)
 *   I  DESC_PEAKS + VAV
 *   J  DESC_PEAKS + ANCHOR
 *
 * 3 símbolos | IS: 2023-01→2024-06 | OOS: 2024-06→2025-12
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h80-cima-shape-gate.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators/index';
import { computeRsiShapeContext }               from '../../framework/indicators/rsi-shape';

const SYMBOLS    = ['SOLUSDT', 'WLDUSDT', 'INJUSDT'];
const IS_FROM    = new Date('2023-01-01').getTime();
const OOS_FROM   = new Date('2024-06-01').getTime();
const OOS_TO     = new Date('2025-12-31').getTime();
const CTX        = 90 * 86_400_000;
const ATR_PARAMS = 0.05;
const RR         = 1.2;
const MAX_BARS   = 96;

interface Cell { tp: number; sl: number; }
const mk  = (): Cell => ({ tp: 0, sl: 0 });
const wr  = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; };
const ev_ = (c: Cell) => { const n = c.tp + c.sl; return n ? (c.tp * RR - c.sl) / n : NaN; };
const nn  = (c: Cell) => c.tp + c.sl;
type P = 'IS' | 'OOS';
type T = 'A' | 'F' | 'G' | 'H' | 'B' | 'C' | 'D' | 'E' | 'I' | 'J';

function makeAcc(): Record<T, Cell> {
  return { A: mk(), F: mk(), G: mk(), H: mk(), B: mk(), C: mk(), D: mk(), E: mk(), I: mk(), J: mk() };
}
const acc: Record<P, Record<T, Cell>> = { IS: makeAcc(), OOS: makeAcc() };
function add(c: Cell, r: string) { if (r === 'TP') c.tp++; else if (r === 'SL') c.sl++; }

/** Prev local peak en RSI 1h antes del timestamp de señal */
function findPrevPeakRsi1h(
  b1h:   { ts: number }[],
  rsi1h: number[],
  sigTs: number,
  dir:   'SHORT' | 'LONG',
): number | null {
  let idx = -1;
  for (let i = 0; i < b1h.length; i++) {
    if (b1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 3) return null;
  for (let i = idx - 1; i >= 2; i--) {
    const r = rsi1h[i];
    if (isNaN(r) || isNaN(rsi1h[i - 1]) || isNaN(rsi1h[i + 1])) continue;
    if (dir === 'SHORT' && r > rsi1h[i - 1] && r > rsi1h[i + 1]) return r;
    if (dir === 'LONG'  && r < rsi1h[i - 1] && r < rsi1h[i + 1]) return r;
  }
  return null;
}

async function runSym(sym: string): Promise<void> {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', IS_FROM - CTX, OOS_TO),
    fetchCandles(sym, '1h',  IS_FROM - CTX, OOS_TO),
    fetchCandles(sym, '4h',  IS_FROM - CTX, OOS_TO),
  ]);

  const map4h    = build4hContextMap(b4h);
  const map1h    = build1hContextMap(b1h);
  const rsi15    = calcWilderRsi(b15m.map(c => c.c), 14);
  const rsi1hArr = calcWilderRsi(b1h.map(c => c.c), 14);
  const sigs     = scanSignals(b15m, map4h, map1h, { from: IS_FROM, to: OOS_TO });

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA' || sig.dir !== 'SHORT') continue;

    const period: P = sig.ts >= OOS_FROM ? 'OOS' : 'IS';

    const prevPeakRsi1h = findPrevPeakRsi1h(b1h, rsi1hArr, sig.ts, sig.dir);
    const cimaEval = evaluateCIMA(sig, prevPeakRsi1h);
    if (!cimaEval.gate) continue;  // gate≥3

    const res = simulateTrade(sig, b15m, { atrMult: ATR_PARAMS, rrRatio: RR, maxBars: MAX_BARS });
    if (res.result === 'OPEN') continue;

    add(acc[period].A, res.result);
    if (cimaEval.score >= 4) add(acc[period].F, res.result);

    // sig.ts = timestamp del PEAK bar → peakBarIdx es el peak real
    let peakBarIdx = -1;
    for (let i = 0; i < b15m.length; i++) {
      if (b15m[i].ts <= sig.ts) peakBarIdx = i; else break;
    }
    if (peakBarIdx < 2) continue;

    const shapeCtx = computeRsiShapeContext(rsi15, peakBarIdx, {
      zigzagMinReversal: 4.0,
      zigzagMinBars:     3,
    });
    const shape    = shapeCtx.shape;
    const isAnchor = sig.anchorFired;

    // Tracks shape
    if (shape === 'DESCENDING_PEAKS')                              add(acc[period].B, res.result);
    if (shape === 'FAILURE_SWING')                                 add(acc[period].C, res.result);
    if (shape === 'DESCENDING_PEAKS' || shape === 'FAILURE_SWING') add(acc[period].D, res.result);
    if (shape === 'W_BOTTOM')                                      add(acc[period].E, res.result);

    // Tracks ANCHOR vs VAV
    if (!isAnchor) add(acc[period].G, res.result);
    if ( isAnchor) add(acc[period].H, res.result);

    // Matriz DESC_PEAKS × ANCHOR/VAV
    if (shape === 'DESCENDING_PEAKS' && !isAnchor) add(acc[period].I, res.result);
    if (shape === 'DESCENDING_PEAKS' &&  isAnchor) add(acc[period].J, res.result);
  }
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log('  h80 v2 — CIMA: Shape 15m × ANCHOR/VAV (3 símbolos)');
  console.log('═══════════════════════════════════════════════════════════════════\n');
  console.log(`  RR=${RR} | ATR×${ATR_PARAMS} | maxBars=${MAX_BARS}`);
  console.log(`  sig.ts=peakTs | prevPeakRsi1h real | anchorFired del scanner\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...\r`);
    try { await runSym(sym); } catch (e) { console.error(`\n  ✗ ${sym}: ${(e as Error).message}`); }
  }
  console.log('  Listo.                        \n');

  const fD = (c: Cell, ref: Cell) => {
    const d = wr(c) - wr(ref);
    return nn(c) === 0 || isNaN(d) ? '      ' : (d >= 0 ? '+' : '') + d.toFixed(1) + 'pp';
  };
  const cov = (t: T, p: P) => {
    const nA = nn(acc[p].A); const nT = nn(acc[p][t]);
    return nA > 0 ? (nT / nA * 100).toFixed(1) + '%' : '─';
  };

  for (const period of ['IS', 'OOS'] as P[]) {
    const ref = acc[period].A;
    console.log(`─── ${period} ───────────────────────────────────────────────────────────`);
    console.log(`  ${'Track'.padEnd(42)} ${'n'.padStart(5)}  ${'WR'.padStart(6)}  ${'EV'.padStart(6)}  ${'Δ vs A'.padStart(7)}  ${'Cob%'.padStart(5)}`);
    console.log(`  ───────────────────────────────────────────────────────────────────`);

    const rows: [T, string][] = [
      ['A', 'A  CIMA gate≥3 (baseline)'],
      ['F', 'F  CIMA gate≥4 PREMIUM (lh real)  ★'],
      ['G', 'G  CIMA VAV    (anchorFired=false)'],
      ['H', 'H  CIMA ANCHOR (anchorFired=true)'],
      ['B', 'B  + shape DESCENDING_PEAKS        ✦'],
      ['C', 'C  + shape FAILURE_SWING'],
      ['D', 'D  + shape DESC_PEAKS | FAIL_SWING ✦'],
      ['E', 'E  + shape W_BOTTOM (control)'],
      ['I', 'I  DESC_PEAKS + VAV                ✦✦'],
      ['J', 'J  DESC_PEAKS + ANCHOR             ✦✦'],
    ];

    for (const [t, label] of rows) {
      const c   = acc[period][t];
      const wrS = isNaN(wr(c))  ? '    ─── ' : `${wr(c).toFixed(1)}%`.padStart(7);
      const evS = isNaN(ev_(c)) ? '  ─────' : ev_(c).toFixed(3).padStart(7);
      console.log(`  ${label.padEnd(42)} ${String(nn(c)).padStart(5)}  ${wrS}  ${evS}  ${fD(c, ref).padStart(7)}  ${cov(t, period).padStart(5)}`);
    }
    console.log();
  }
  console.log('═══════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
