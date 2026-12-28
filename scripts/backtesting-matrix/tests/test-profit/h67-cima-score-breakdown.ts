/**
 * h67-cima-score-breakdown.ts
 *
 * Desagrega el score CIMA componente por componente.
 * Responde: ¿qué aporta cada punto al WR? ¿El gate ≥3 es el óptimo?
 * ¿Vale la pena agregar lower-high 1h como componente nuevo?
 *
 * ── Componentes actuales (Score V2) ──────────────────────────────────────────
 *
 *   A) rsi1hNorm: ≤40→+3 | ≤45→+2 | ≤50→+1 | >50→0
 *   B) drop ≥8pp: +1
 *   C) shape1h:   W_BOTTOM/FAILURE_SWING→+1 | ASCENDING_VALS/V_BOTTOM/DESC_PEAKS→-1
 *   D) shape15m:  V_BOTTOM→-1
 *
 *   Gate actual: score ≥ 3
 *
 * ── Componente nuevo (h66) ────────────────────────────────────────────────────
 *
 *   E) lower_high_1h: prevPeakRsi > m1Rsi → +1  (el pico actual es menor al previo en 1h)
 *                     prevPeakRsi ≤ m1Rsi → -1  (higher-high o equal = riesgo)
 *                     sin prevPeak        →  0
 *
 * ── Outputs ───────────────────────────────────────────────────────────────────
 *
 *  1. WR/EV/n por score bruto (sin gate): 0, 1, 2, 3, 4, 5, 6
 *  2. WR/EV por cada componente activado vs no activado (ceteris paribus)
 *  3. Matriz gate × lower_high: WR/n para gate {≥3,≥4} × lower_high {sin,+1/-1}
 *  4. Simulación nuevo score V3 con componente E (+1/-1): WR por gate
 *
 * ── Períodos ─────────────────────────────────────────────────────────────────
 *
 *   IS:  2023-01-01 → 2024-06-30
 *   OOS: 2024-07-01 → 2025-12-31
 *   REC: 2026-01-01 → hoy
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h67-cima-score-breakdown.ts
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

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'LINKUSDT'];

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

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; pnl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0 });

function addCell(a: Cell, b: Cell): Cell {
  return { tp: a.tp + b.tp, sl: a.sl + b.sl, pnl: a.pnl + b.pnl };
}

function wr(c: Cell) { const n = c.tp + c.sl; return n ? c.tp / n * 100 : 0; }
function ev(c: Cell) { const n = c.tp + c.sl; return n ? c.pnl / n : 0; }
function n(c: Cell)  { return c.tp + c.sl; }

function fmtCell(c: Cell, baseline?: Cell): string {
  if (!n(c)) return '   —'.padStart(30);
  const dWR = baseline ? wr(c) - wr(baseline) : 0;
  const dEV = baseline ? ev(c) - ev(baseline) : 0;
  return `n=${n(c).toString().padStart(5)} WR=${wr(c).toFixed(1).padStart(5)}%` +
    ` EV=${ev(c).toFixed(3)}` +
    (baseline ? `  Δ${dWR >= 0 ? '+' : ''}${dWR.toFixed(1)}pp` : '');
}

// ─── Estructura de acumulación ────────────────────────────────────────────────

interface PeriodData {
  // Por score V2 (0..6)
  byScore: Cell[];
  // Por componente activado (A3, A2, A1, B, C_pos, C_neg, D_neg)
  compActive:   Record<string, Cell>;
  compInactive: Record<string, Cell>;
  // Matriz gate × lower_high (gate3, gate4) × (lh_yes, lh_no, lh_unknown)
  gate3_lhYes: Cell; gate3_lhNo: Cell; gate3_lhUnk: Cell;
  gate4_lhYes: Cell; gate4_lhNo: Cell; gate4_lhUnk: Cell;
  // Score V3 (con lower_high E +1/-1): por gate
  v3ByScore: Cell[];
  // Baseline: todas las CIMA que pasan gate ≥3
  baseline: Cell;
}

function mkPeriod(): PeriodData {
  return {
    byScore:  Array.from({ length: 10 }, () => mkCell()),
    compActive:   Object.fromEntries(['A3','A2','A1','B','C_pos','C_neg','D_neg'].map(k => [k, mkCell()])),
    compInactive: Object.fromEntries(['A3','A2','A1','B','C_pos','C_neg','D_neg'].map(k => [k, mkCell()])),
    gate3_lhYes: mkCell(), gate3_lhNo: mkCell(), gate3_lhUnk: mkCell(),
    gate4_lhYes: mkCell(), gate4_lhNo: mkCell(), gate4_lhUnk: mkCell(),
    v3ByScore: Array.from({ length: 12 }, () => mkCell()),
    baseline: mkCell(),
  };
}

function addPeriod(a: PeriodData, b: PeriodData): PeriodData {
  const d = mkPeriod();
  for (let i = 0; i < 10; i++) d.byScore[i]   = addCell(a.byScore[i], b.byScore[i]);
  for (let i = 0; i < 12; i++) d.v3ByScore[i] = addCell(a.v3ByScore[i], b.v3ByScore[i]);
  for (const k of Object.keys(d.compActive)) {
    d.compActive[k]   = addCell(a.compActive[k],   b.compActive[k]);
    d.compInactive[k] = addCell(a.compInactive[k], b.compInactive[k]);
  }
  d.gate3_lhYes = addCell(a.gate3_lhYes, b.gate3_lhYes);
  d.gate3_lhNo  = addCell(a.gate3_lhNo,  b.gate3_lhNo);
  d.gate3_lhUnk = addCell(a.gate3_lhUnk, b.gate3_lhUnk);
  d.gate4_lhYes = addCell(a.gate4_lhYes, b.gate4_lhYes);
  d.gate4_lhNo  = addCell(a.gate4_lhNo,  b.gate4_lhNo);
  d.gate4_lhUnk = addCell(a.gate4_lhUnk, b.gate4_lhUnk);
  d.baseline    = addCell(a.baseline, b.baseline);
  return d;
}

// ─── Helper: prevPeakRsi 1h ───────────────────────────────────────────────────

function getPrevPeakRsi1h(bars1h: Candle[], rsi1h: number[], signalTs: number): number | null {
  const barIdx = bars1h.findIndex(
    (b, i) => b.ts <= signalTs && (i === bars1h.length - 1 || bars1h[i + 1].ts > signalTs),
  );
  if (barIdx < 5) return null;
  return computeRsiShapeContext(rsi1h, barIdx).prevPeakRsi;
}

// ─── Procesar un símbolo/período ──────────────────────────────────────────────

async function runPeriod(
  b15m:  Candle[],
  b1h:   Candle[],
  b4h:   Candle[],
  from:  number,
  to:    number,
): Promise<PeriodData> {
  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const sigs  = scanSignals(b15m, map4h, map1h, { from, to });
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);
  const pd    = mkPeriod();

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA') continue;

    const rsi1h = (sig.ctx1h as any)?.rsi ?? 50;
    const prevPeak = getPrevPeakRsi1h(b1h, rsi1hSeries, sig.ts);
    const lupa = computeCimaLupa(
      rsi1h,
      sig.effectiveDrop ?? 0,
      sig.dir,
      prevPeak,
    );

    const scoreV2 = lupa.score;
    const passV2  = scoreV2 >= 3;

    // Simular trade (necesario para clasificar WR)
    const base = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
    if (base.result === 'OPEN') continue;

    const cell: Cell = base.result === 'TP'
      ? { tp: 1, sl: 0, pnl: RR }
      : { tp: 0, sl: 1, pnl: -1 };

    // ── 1. Por score V2 (TODOS, no solo los que pasan) ──
    const si = Math.max(0, Math.min(9, scoreV2 + 3)); // offset para scores negativos
    pd.byScore[si] = addCell(pd.byScore[si], cell);

    // ── 2. Baseline (gate ≥3) ──
    if (passV2) pd.baseline = addCell(pd.baseline, cell);

    // ── 3. Componentes — qué tiene activado esta señal ──
    const norm = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
    const hasA3   = norm <= 40;
    const hasA2   = norm <= 45 && norm > 40;
    const hasA1   = norm <= 50 && norm > 45;
    const hasB    = (sig.effectiveDrop ?? 0) >= 8;
    // shape1h/shape15m removidos de V3a — shapes nunca se activaban en backtesting

    const comps: Record<string, boolean> = {
      A3: hasA3, A2: hasA2, A1: hasA1, B: hasB,
    };

    // Solo medir componentes en señales que pasan gate ≥3
    if (passV2) {
      for (const [k, active] of Object.entries(comps)) {
        if (active) pd.compActive[k]   = addCell(pd.compActive[k], cell);
        else        pd.compInactive[k] = addCell(pd.compInactive[k], cell);
      }
    }

    // ── 4. Matriz gate × lower_high ──
    const lhYes   = prevPeak != null && (sig.dir === 'SHORT' ? prevPeak > sig.m1Rsi : prevPeak < sig.m1Rsi);
    const lhUnk   = prevPeak == null;
    const lhNo    = !lhYes && !lhUnk;

    if (passV2) {
      if (lhYes) pd.gate3_lhYes = addCell(pd.gate3_lhYes, cell);
      else if (lhUnk) pd.gate3_lhUnk = addCell(pd.gate3_lhUnk, cell);
      else pd.gate3_lhNo = addCell(pd.gate3_lhNo, cell);
    }
    if (scoreV2 >= 4) {
      if (lhYes) pd.gate4_lhYes = addCell(pd.gate4_lhYes, cell);
      else if (lhUnk) pd.gate4_lhUnk = addCell(pd.gate4_lhUnk, cell);
      else pd.gate4_lhNo = addCell(pd.gate4_lhNo, cell);
    }

    // ── 5. Score V3 con componente E ──
    const lhScore  = prevPeak == null ? 0 : lhYes ? 1 : -1;
    const scoreV3  = scoreV2 + lhScore;
    const sv3i     = Math.max(0, Math.min(11, scoreV3 + 4)); // offset
    pd.v3ByScore[sv3i] = addCell(pd.v3ByScore[sv3i], cell);
  }

  return pd;
}

// ─── Reporte ──────────────────────────────────────────────────────────────────

function reportPeriod(label: string, pd: PeriodData): void {
  console.log(`\n${'═'.repeat(80)}`);
  console.log(` ${label}`);
  console.log(`${'═'.repeat(80)}`);

  // 1. Por score V2 (offset=3, índice 0=score-3, índice 3=score0, índice 6=score3...)
  console.log(`\n  ── WR por score V2 (todos los trades CIMA, gate actual ≥3) ──────────────────`);
  console.log(`  ${'Score'.padEnd(8)} ${fmtCell(mkCell())}`);
  for (let si = 0; si < 10; si++) {
    const score = si - 3;
    const c = pd.byScore[si];
    if (!n(c)) continue;
    const gate = score >= 3 ? ' ← gate' : score >= 4 ? ' ← gate+' : '';
    console.log(`  score=${score.toString().padStart(2)}  ${fmtCell(c, pd.baseline)}${gate}`);
  }
  console.log(`  ── baseline (gate≥3): ${fmtCell(pd.baseline)}`);

  // 2. Por componente
  console.log(`\n  ── Efecto de cada componente (en trades que pasan gate ≥3) ─────────────────`);
  console.log(`  ${'Componente'.padEnd(12)} ${'CON componente'.padEnd(40)} ${'SIN componente'}`);
  const compLabels: Record<string, string> = {
    A3: 'rsi1h ≤40  (+3)', A2: 'rsi1h ≤45  (+2)', A1: 'rsi1h ≤50  (+1)',
    B:  'drop ≥8pp  (+1)',
    C_pos: 'shape1h pos (+1)', C_neg: 'shape1h neg (-1)', D_neg: 'shape15m neg(-1)',
  };
  for (const k of Object.keys(compLabels)) {
    const withComp    = pd.compActive[k];
    const withoutComp = pd.compInactive[k];
    console.log(
      `  ${compLabels[k].padEnd(22)} ${fmtCell(withComp, pd.baseline).padEnd(44)} ${fmtCell(withoutComp, pd.baseline)}`,
    );
  }

  // 3. Matriz gate × lower_high
  console.log(`\n  ── Gate × lower-high 1h ──────────────────────────────────────────────────`);
  console.log(`  ${''.padEnd(20)} lower-high=SÍ             lower-high=NO            sin prevPeak`);
  console.log(
    `  gate≥3 (actual)      ${fmtCell(pd.gate3_lhYes).padEnd(32)} ${fmtCell(pd.gate3_lhNo).padEnd(32)} ${fmtCell(pd.gate3_lhUnk)}`,
  );
  console.log(
    `  gate≥4               ${fmtCell(pd.gate4_lhYes).padEnd(32)} ${fmtCell(pd.gate4_lhNo).padEnd(32)} ${fmtCell(pd.gate4_lhUnk)}`,
  );

  // 4. Score V3 acumulado por gate
  console.log(`\n  ── Score V3 (score V2 + lower-high ±1) — WR por gate ───────────────────────`);
  // acumular por gate
  const v3gates: Record<number, Cell> = {};
  for (let si = 0; si < 12; si++) {
    const score = si - 4;
    if (!n(pd.v3ByScore[si])) continue;
    for (const g of [1,2,3,4,5,6]) {
      if (score >= g) {
        v3gates[g] = v3gates[g] ? addCell(v3gates[g], pd.v3ByScore[si]) : { ...pd.v3ByScore[si] };
      }
    }
  }
  console.log(`  ${'V3 gate'.padEnd(12)} ${fmtCell(mkCell())}`);
  for (const g of [2,3,4,5]) {
    const c = v3gates[g];
    if (!c || !n(c)) continue;
    const mark = g === 3 ? ' ← actual equiv.' : '';
    console.log(`  V3 ≥${g}        ${fmtCell(c, pd.baseline)}${mark}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh67 — CIMA score breakdown + lower-high | ATR=${ATR} RR=${RR}`);
  console.log(`  Símbolos: ${SYMBOLS.join(', ')}\n`);

  const FETCH_FROM = IS_FROM - CTX;
  const FETCH_TO   = REC_TO;

  let isAgg  = mkPeriod();
  let oosAgg = mkPeriod();
  let recAgg = mkPeriod();

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...`);
    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FETCH_FROM, FETCH_TO),
      fetchCandles(sym, '1h',  FETCH_FROM, FETCH_TO),
      fetchCandles(sym, '4h',  FETCH_FROM, FETCH_TO),
    ]);

    const [pIs, pOos, pRec] = await Promise.all([
      runPeriod(b15m, b1h, b4h, IS_FROM,  IS_TO),
      runPeriod(b15m, b1h, b4h, OOS_FROM, OOS_TO),
      runPeriod(b15m, b1h, b4h, REC_FROM, REC_TO),
    ]);

    isAgg  = addPeriod(isAgg,  pIs);
    oosAgg = addPeriod(oosAgg, pOos);
    recAgg = addPeriod(recAgg, pRec);

    console.log(` IS baseline n=${n(pIs.baseline)}`);
  }

  reportPeriod('IS  2023-01 → 2024-06', isAgg);
  reportPeriod('OOS 2024-07 → 2025-12', oosAgg);
  reportPeriod('REC 2026-01 → hoy',     recAgg);

  // Resumen IS↔OOS por gate V3
  console.log(`\n${'═'.repeat(80)}`);
  console.log(` Consistencia IS↔OOS por gate V3`);
  console.log(`${'═'.repeat(80)}`);
  const v3gatesIs: Record<number, Cell>  = {};
  const v3gatesOos: Record<number, Cell> = {};
  for (let si = 0; si < 12; si++) {
    const score = si - 4;
    for (const g of [2,3,4,5]) {
      if (score >= g) {
        v3gatesIs[g]  = v3gatesIs[g]  ? addCell(v3gatesIs[g],  isAgg.v3ByScore[si])  : { ...isAgg.v3ByScore[si] };
        v3gatesOos[g] = v3gatesOos[g] ? addCell(v3gatesOos[g], oosAgg.v3ByScore[si]) : { ...oosAgg.v3ByScore[si] };
      }
    }
  }
  console.log(`  ${'Gate'.padEnd(10)} ${'WR IS'.padStart(7)} ${'n IS'.padStart(7)} ${'WR OOS'.padStart(8)} ${'n OOS'.padStart(7)} ${'ΔWR IS↔OOS'.padStart(12)}`);
  console.log(`  ${'─'.repeat(58)}`);
  console.log(`  ${'V2 ≥3 base'.padEnd(10)} ${(wr(isAgg.baseline).toFixed(1)+'%').padStart(7)} ${n(isAgg.baseline).toString().padStart(7)} ${(wr(oosAgg.baseline).toFixed(1)+'%').padStart(8)} ${n(oosAgg.baseline).toString().padStart(7)} ${(Math.abs(wr(isAgg.baseline)-wr(oosAgg.baseline)).toFixed(1)+'pp').padStart(12)}`);
  for (const g of [2,3,4,5]) {
    const ci = v3gatesIs[g];
    const co = v3gatesOos[g];
    if (!ci || !co || !n(ci) || !n(co)) continue;
    const delta = Math.abs(wr(ci) - wr(co));
    const ok    = delta <= 3.0 ? '✅' : '⚠️ ';
    console.log(
      `  ${'V3 ≥'+g+'      '.slice(0,8-('V3 ≥'+g).length)}.padEnd(10)} ${(wr(ci).toFixed(1)+'%').padStart(7)} ${n(ci).toString().padStart(7)} ${(wr(co).toFixed(1)+'%').padStart(8)} ${n(co).toString().padStart(7)} ${(delta.toFixed(1)+'pp').padStart(12)}  ${ok}`,
    );
  }
}

main().catch(console.error);
