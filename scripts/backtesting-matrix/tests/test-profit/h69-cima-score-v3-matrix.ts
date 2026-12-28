/**
 * h69-cima-score-v3-matrix.ts
 *
 * Validación IS/OOS/REC de múltiples configuraciones del score CIMA V3.
 *
 * ── Por qué rediseñar ─────────────────────────────────────────────────────────
 *
 * h67 y h68 revelaron dos problemas en Score V2:
 *
 *   1. rsi1hNorm ≤40 (+3 pts en V2) performa PEOR que ≤45 (+2 pts):
 *      IS: 68.1% vs 72.1% | OOS: 66.8% vs 71.9%
 *      El RSI más extremo no es mejor señal — el bounce ya empezó.
 *
 *   2. shape1h/shape15m nunca se activan en backtesting (scanner no los popula).
 *      En V2 contribuyen 0 información real.
 *
 *   3. lower-high 1h (h66-h68): +2.1pp en score=3 (2026), +5pp IS — candidato a componente.
 *
 * ── Configuraciones a comparar ────────────────────────────────────────────────
 *
 *   V2 (baseline actual):
 *     rsi≤40→+3 | rsi≤45→+2 | rsi≤50→+1 | drop≥8→+1 | shape±1
 *     Gate ≥3
 *
 *   V3a — RSI rebalanceado (quita el bonus por extremo), sin shapes:
 *     rsi≤50→+1 | rsi≤45→+1 más (+2 total) | rsi≤40→0 más (cap +2)
 *     drop≥8→+1 | lower-high→+1
 *     Max=4, Gate ≥3
 *
 *   V3b — RSI rebalanceado con penalización en extremo:
 *     rsi≤50→+1 | rsi≤45→+1 más (+2 total) | rsi≤40→-1 (cap +1 si ≤40)
 *     drop≥8→+1 | lower-high→+1
 *     Max=4, Gate ≥3
 *
 *   V3c — V2 + lower-high ±1 (adición mínima):
 *     Igual a V2 pero agrega lower-high +1 / no-lower-high -1
 *     Gate ≥3 y Gate ≥4
 *
 *   V3d — Score limpio sin shapes, sin penalización:
 *     rsi≤40→+1 | rsi≤45→+2 | rsi≤50→+1 (tierado, no acumulativo)
 *     drop≥8→+1 | lower-high→+1
 *     Max=5, Gate ≥3 y Gate ≥4
 *
 * Cada config se evalúa en IS/OOS/REC y se compara contra V2 baseline.
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h69-cima-score-v3-matrix.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { computeCimaLupa }                      from '../../framework/engine/cima-lupa';

import { calcWilderRsi }                        from '../../framework/indicators/index';
import { computeRsiShapeContext }               from '../../framework/indicators/rsi-shape';
import type { Candle }                          from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'LINKUSDT',
                 'AVAXUSDT', 'INJUSDT', 'ARBUSDT', 'APTUSDT', 'DOTUSDT'];

const IS_FROM  = new Date('2023-01-01').getTime();
const IS_TO    = new Date('2024-06-30').getTime();
const OOS_FROM = new Date('2024-07-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const REC_FROM = new Date('2026-01-01').getTime();
const REC_TO   = Date.now();
const CTX      = 90 * 86_400_000;

const ATR  = 0.05;
const RR   = 1.2;
const MAX_BARS = 192;

// ─── Definición de configs ────────────────────────────────────────────────────

interface ScorerResult { score: number; }

type Scorer = (norm: number, drop: number, lhScore: number) => ScorerResult;

const CONFIGS: Array<{ name: string; gate: number; scorer: Scorer }> = [
  // ── V2 baseline (sin shapes porque no se activan) ──
  {
    name: 'V2 base (≤40→+3,≤45→+2,≤50→+1, drop+1)',
    gate: 3,
    scorer: (norm, drop) => {
      const rsiPts = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
      return { score: rsiPts + (drop >= 8 ? 1 : 0) };
    },
  },

  // ── V3a: RSI capado en +2 (≤45 es el techo), drop+1, LH+1 ──
  {
    name: 'V3a (≤45→+2,≤50→+1, drop+1, lh+1, gate≥3)',
    gate: 3,
    scorer: (norm, drop, lh) => {
      const rsiPts = norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
      return { score: rsiPts + (drop >= 8 ? 1 : 0) + lh };
    },
  },
  {
    name: 'V3a gate≥4',
    gate: 4,
    scorer: (norm, drop, lh) => {
      const rsiPts = norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
      return { score: rsiPts + (drop >= 8 ? 1 : 0) + lh };
    },
  },

  // ── V3b: RSI extremo penalizado (≤40→+1, 40-45→+2, 45-50→+1) ──
  {
    name: 'V3b (≤40→+1,40-45→+2,45-50→+1, drop+1, lh+1, gate≥3)',
    gate: 3,
    scorer: (norm, drop, lh) => {
      const rsiPts = norm <= 40 ? 1 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
      return { score: rsiPts + (drop >= 8 ? 1 : 0) + lh };
    },
  },
  {
    name: 'V3b gate≥4',
    gate: 4,
    scorer: (norm, drop, lh) => {
      const rsiPts = norm <= 40 ? 1 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
      return { score: rsiPts + (drop >= 8 ? 1 : 0) + lh };
    },
  },

  // ── V3c: V2 + lower-high ±1 (adición mínima) ──
  {
    name: 'V3c (V2 + lh±1, gate≥3)',
    gate: 3,
    scorer: (norm, drop, lh) => {
      const rsiPts = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
      return { score: rsiPts + (drop >= 8 ? 1 : 0) + lh };
    },
  },
  {
    name: 'V3c gate≥4',
    gate: 4,
    scorer: (norm, drop, lh) => {
      const rsiPts = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
      return { score: rsiPts + (drop >= 8 ? 1 : 0) + lh };
    },
  },

  // ── V3d: tierado puro (cada tier independiente), drop+1, LH+1 ──
  {
    name: 'V3d (≤40→+1,≤45→+2,≤50→+1 tier, drop+1, lh+1, gate≥3)',
    gate: 3,
    scorer: (norm, drop, lh) => {
      // Tierado: el tier más alto gana (no acumulativo)
      const rsiPts = norm <= 40 ? 1 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
      return { score: rsiPts + (drop >= 8 ? 1 : 0) + lh };
    },
  },
  {
    name: 'V3d gate≥4',
    gate: 4,
    scorer: (norm, drop, lh) => {
      const rsiPts = norm <= 40 ? 1 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
      return { score: rsiPts + (drop >= 8 ? 1 : 0) + lh };
    },
  },
];

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; pnl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0 });
function addC(a: Cell, b: Cell): Cell { return { tp: a.tp+b.tp, sl: a.sl+b.sl, pnl: a.pnl+b.pnl }; }
function wr(c: Cell) { const n = c.tp+c.sl; return n ? c.tp/n*100 : 0; }
function ev(c: Cell) { const n = c.tp+c.sl; return n ? c.pnl/n : 0; }
function n(c:  Cell) { return c.tp+c.sl; }

// ─── Helper: prevPeakRsi 1h ───────────────────────────────────────────────────

function getLhScore(bars1h: Candle[], rsi1hSeries: number[], ts: number, dir: 'SHORT'|'LONG'): number {
  const idx = bars1h.findIndex((b, i) => b.ts <= ts && (i === bars1h.length-1 || bars1h[i+1].ts > ts));
  if (idx < 5) return 0;
  const prevPeak = computeRsiShapeContext(rsi1hSeries, idx).prevPeakRsi;
  if (prevPeak == null) return 0;
  const m1Rsi = rsi1hSeries[idx]; // RSI actual en 1h
  const isLh  = dir === 'SHORT' ? prevPeak > m1Rsi : prevPeak < m1Rsi;
  return isLh ? 1 : -1;
}

// ─── Procesar un período ──────────────────────────────────────────────────────

async function runPeriod(
  b15m: Candle[], b1h: Candle[], b4h: Candle[],
  from: number, to: number,
): Promise<Cell[]> {
  const map4h       = build4hContextMap(b4h);
  const map1h       = build1hContextMap(b1h);
  const sigs        = scanSignals(b15m, map4h, map1h, { from, to });
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);

  const cells: Cell[] = CONFIGS.map(() => mkCell());

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA') continue;

    const base = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
    if (base.result === 'OPEN') continue;

    const rsi1h = (sig.ctx1h as any)?.rsi ?? 50;
    const norm  = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
    const drop  = sig.effectiveDrop ?? 0;
    const lh    = getLhScore(b1h, rsi1hSeries, sig.ts, sig.dir);

    const cell: Cell = base.result === 'TP'
      ? { tp: 1, sl: 0, pnl: RR }
      : { tp: 0, sl: 1, pnl: -1 };

    for (let ci = 0; ci < CONFIGS.length; ci++) {
      const { score } = CONFIGS[ci].scorer(norm, drop, lh);
      if (score >= CONFIGS[ci].gate) {
        cells[ci] = addC(cells[ci], cell);
      }
    }
  }

  return cells;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh69 — CIMA score V3 matrix | ATR=${ATR} RR=${RR}`);
  console.log(`  ${SYMBOLS.length} símbolos | IS/OOS/REC\n`);

  const FETCH_FROM = IS_FROM - CTX;

  const isAgg:  Cell[] = CONFIGS.map(() => mkCell());
  const oosAgg: Cell[] = CONFIGS.map(() => mkCell());
  const recAgg: Cell[] = CONFIGS.map(() => mkCell());

  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

  for (let i = 0; i < SYMBOLS.length; i++) {
    const sym = SYMBOLS[i];
    process.stdout.write(`  [${i+1}/${SYMBOLS.length}] ${sym}...`);
    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FETCH_FROM, REC_TO),
      fetchCandles(sym, '1h',  FETCH_FROM, REC_TO),
      fetchCandles(sym, '4h',  FETCH_FROM, REC_TO),
    ]);

    const [cIs, cOos, cRec] = await Promise.all([
      runPeriod(b15m, b1h, b4h, IS_FROM,  IS_TO),
      runPeriod(b15m, b1h, b4h, OOS_FROM, OOS_TO),
      runPeriod(b15m, b1h, b4h, REC_FROM, REC_TO),
    ]);

    for (let ci = 0; ci < CONFIGS.length; ci++) {
      isAgg[ci]  = addC(isAgg[ci],  cIs[ci]);
      oosAgg[ci] = addC(oosAgg[ci], cOos[ci]);
      recAgg[ci] = addC(recAgg[ci], cRec[ci]);
    }

    console.log(` IS_baseline n=${n(cIs[0])}`);
    if (i + 1 < SYMBOLS.length) await sleep(2000);
  }

  // ── Reporte ──
  const BL_IS  = isAgg[0];
  const BL_OOS = oosAgg[0];
  const BL_REC = recAgg[0];

  console.log(`\n${'═'.repeat(100)}`);
  console.log(` RESULTADOS — ${SYMBOLS.length} símbolos`);
  console.log(`${'═'.repeat(100)}`);
  console.log(
    `  ${'Config'.padEnd(52)} ${'IS WR'.padStart(7)} ${'IS n'.padStart(6)}` +
    ` ${'OOS WR'.padStart(7)} ${'OOS n'.padStart(6)}` +
    ` ${'2026 WR'.padStart(8)} ${'2026 n'.padStart(7)}` +
    ` ${'ΔIS↔OOS'.padStart(9)} ${'ΔIS WR'.padStart(8)} ${'ΔOos WR'.padStart(9)}`,
  );
  console.log(`  ${'─'.repeat(120)}`);

  for (let ci = 0; ci < CONFIGS.length; ci++) {
    const c  = isAgg[ci];
    const co = oosAgg[ci];
    const cr = recAgg[ci];
    const isBaseline = ci === 0;

    const dIS  = wr(c)  - wr(BL_IS);
    const dOOS = wr(co) - wr(BL_OOS);
    const drift = Math.abs(wr(c) - wr(co));
    const ok = drift <= 3.0 ? '✅' : drift <= 5.0 ? '⚠️' : '❌';

    console.log(
      `  ${CONFIGS[ci].name.padEnd(52)}` +
      ` ${(wr(c).toFixed(1)+'%').padStart(7)} ${n(c).toString().padStart(6)}` +
      ` ${(wr(co).toFixed(1)+'%').padStart(7)} ${n(co).toString().padStart(6)}` +
      ` ${(wr(cr).toFixed(1)+'%').padStart(8)} ${n(cr).toString().padStart(7)}` +
      ` ${(drift.toFixed(1)+'pp').padStart(8)} ${ok}` +
      ` ${isBaseline ? '  base  ' : ((dIS>=0?'+':'')+dIS.toFixed(1)+'pp').padStart(8)}` +
      ` ${isBaseline ? '  base  ' : ((dOOS>=0?'+':'')+dOOS.toFixed(1)+'pp').padStart(9)}`,
    );
  }

  // Resumen EV
  console.log(`\n${'─'.repeat(80)}`);
  console.log(`  EV por config:`);
  console.log(`  ${'Config'.padEnd(52)} ${'EV IS'.padStart(7)} ${'EV OOS'.padStart(8)} ${'EV 2026'.padStart(9)}`);
  console.log(`  ${'─'.repeat(80)}`);
  for (let ci = 0; ci < CONFIGS.length; ci++) {
    const dEVis  = ev(isAgg[ci])  - ev(BL_IS);
    const dEVoos = ev(oosAgg[ci]) - ev(BL_OOS);
    console.log(
      `  ${CONFIGS[ci].name.padEnd(52)}` +
      ` ${ev(isAgg[ci]).toFixed(3).padStart(7)}` +
      ` ${ev(oosAgg[ci]).toFixed(3).padStart(8)}` +
      ` ${ev(recAgg[ci]).toFixed(3).padStart(9)}` +
      (ci === 0 ? '' : `  Δ IS ${dEVis>=0?'+':''}${dEVis.toFixed(3)} OOS ${dEVoos>=0?'+':''}${dEVoos.toFixed(3)}`),
    );
  }
}

main().catch(console.error);
