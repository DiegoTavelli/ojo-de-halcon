/**
 * h66-cima-lower-high-matrix.ts
 *
 * Validación IS/OOS: filtro "lower high" en RSI 1h para señales CIMA.
 *
 * ── Hipótesis ─────────────────────────────────────────────────────────────────
 *
 * Una señal CIMA cuyo pico RSI en 1h es MENOR al pico previo en 1h (lower high)
 * tiene mayor probabilidad de ser un agotamiento real. Si el pico actual es
 * igual o mayor al previo, puede ser continuación alcista disfrazada de CIMA.
 *
 * ── Implementación ────────────────────────────────────────────────────────────
 *
 * prevPeakRsi viene de computeRsiShapeContext() aplicado sobre la serie RSI 1h
 * hasta el bar del pico M1 (mapeado de 15m a 1h por timestamp).
 * rsiShape en RawSignal es opcional y no se popula en scanSignals por defecto,
 * por eso lo computamos explícitamente en este test.
 *
 * ── Matriz de tolerancias ─────────────────────────────────────────────────────
 *
 *   tolerance=0   → pico actual estrictamente menor al previo
 *   tolerance=1   → hasta 1pp mayor permitido
 *   tolerance=2   → hasta 2pp mayor permitido
 *   tolerance=3   → hasta 3pp mayor permitido
 *   tolerance=999 → sin filtro (baseline)
 *
 * ── Períodos (IS/OOS idénticos a h65) ────────────────────────────────────────
 *
 *   IS:       2023-01-01 → 2024-06-30
 *   OOS:      2024-07-01 → 2025-12-31
 *   Reciente: 2026-01-01 → hoy
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h66-cima-lower-high-matrix.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators/index';
import { computeRsiShapeContext }               from '../../framework/indicators/rsi-shape';
import type { Candle }                          from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS_ISOOS = ['SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'LINKUSDT'];

const IS_FROM  = new Date('2023-01-01').getTime();
const IS_TO    = new Date('2024-06-30').getTime();
const OOS_FROM = new Date('2024-07-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const REC_FROM = new Date('2026-01-01').getTime();
const REC_TO   = Date.now();
const CTX      = 90 * 86_400_000;

const TOLERANCES = [0, 1, 2, 3, 999];
const ATR        = 0.05;
const RR         = 1.2;
const MAX_BARS   = 192;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; pnl: number; noShape: number; filtered: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0, noShape: 0, filtered: 0 });

// ─── Helper: encontrar prevPeakRsi en 1h para el timestamp de la señal ────────

function getPrevPeakRsi1h(
  bars1h:     Candle[],
  rsi1h:      number[],
  signalTs:   number,   // timestamp ms de la vela 15m del pico M1
): number | null {
  // Encontrar el bar 1h que contiene el timestamp de la señal
  const barIdx = bars1h.findIndex(
    (b, i) => b.ts <= signalTs && (i === bars1h.length - 1 || bars1h[i + 1].ts > signalTs),
  );
  if (barIdx < 5) return null;

  // computeRsiShapeContext sobre serie RSI 1h hasta ese bar
  const ctx = computeRsiShapeContext(rsi1h, barIdx);
  return ctx.prevPeakRsi;
}

// ─── Filtro lower-high ────────────────────────────────────────────────────────

function passesFilter(
  m1Rsi:       number,
  prevPeakRsi: number | null,
  dir:         'SHORT' | 'LONG',
  tolerance:   number,
): 'PASS' | 'FILTERED' | 'NO_SHAPE' {
  if (tolerance >= 999) return 'PASS';
  if (prevPeakRsi == null) return 'NO_SHAPE';

  // SHORT: lower high = pico actual < previo. diff > 0 = es lower high.
  // LONG:  higher low = pico actual > previo. diff > 0 = es higher low.
  const diff = dir === 'SHORT'
    ? prevPeakRsi - m1Rsi
    : m1Rsi - prevPeakRsi;

  return diff >= -tolerance ? 'PASS' : 'FILTERED';
}

// ─── Correr un período ────────────────────────────────────────────────────────

async function runPeriod(
  b15m:  Candle[],
  b1h:   Candle[],
  b4h:   Candle[],
  from:  number,
  to:    number,
): Promise<Cell[]> {
  const map4h  = build4hContextMap(b4h);
  const map1h  = build1hContextMap(b1h);
  const sigs   = scanSignals(b15m, map4h, map1h, { from, to });
  const rsi1h  = calcWilderRsi(b1h.map(c => c.c), 14);

  const cells: Cell[] = TOLERANCES.map(() => mkCell());

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA') continue;

    const shapeCtx = sig.rsiShape ?? { shape: undefined };
    if (!evaluateCIMA(sig, shapeCtx as unknown as Parameters<typeof evaluateCIMA>[1]).gate) continue;

    const base = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
    if (base.result === 'OPEN') continue;

    const prevPeak = getPrevPeakRsi1h(b1h, rsi1h, sig.ts);

    for (let ti = 0; ti < TOLERANCES.length; ti++) {
      const verdict = passesFilter(sig.m1Rsi, prevPeak, sig.dir, TOLERANCES[ti]);
      const cell    = cells[ti];

      if (verdict === 'NO_SHAPE') { cell.noShape++; continue; }
      if (verdict === 'FILTERED') { cell.filtered++; continue; }

      if (base.result === 'TP') { cell.tp++; cell.pnl += RR; }
      else                      { cell.sl++; cell.pnl -= 1.0; }
    }
  }

  return cells;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function addCells(a: Cell[], b: Cell[]): Cell[] {
  return a.map((c, i) => ({
    tp:       c.tp       + b[i].tp,
    sl:       c.sl       + b[i].sl,
    pnl:      c.pnl      + b[i].pnl,
    noShape:  c.noShape  + b[i].noShape,
    filtered: c.filtered + b[i].filtered,
  }));
}

function reportPeriod(label: string, cells: Cell[]): void {
  const base = cells[cells.length - 1];
  const baseN  = base.tp + base.sl;
  const baseWR = baseN ? base.tp / baseN * 100 : 0;
  const baseEV = baseN ? base.pnl / baseN : 0;

  console.log(`\n  ── ${label} ─────────────────────────────────────────────────`);
  console.log(`  ${'Tolerancia'.padEnd(14)} ${'n'.padStart(5)} ${'filtrado'.padStart(9)} ${'sinShape'.padStart(9)} ${'WR'.padStart(7)} ${'EV'.padStart(7)}  Δ WR     Δ EV`);
  console.log(`  ${'─'.repeat(78)}`);

  for (let ti = 0; ti < TOLERANCES.length; ti++) {
    const c   = cells[ti];
    const n   = c.tp + c.sl;
    const wr  = n ? c.tp / n * 100 : 0;
    const ev  = n ? c.pnl / n : 0;
    const dWR = wr - baseWR;
    const dEV = ev - baseEV;
    const tol = TOLERANCES[ti] >= 999 ? 'Sin filtro ★' : `≤+${TOLERANCES[ti]}pp`;

    console.log(
      `  ${tol.padEnd(14)} ${n.toString().padStart(5)} ${c.filtered.toString().padStart(9)} ${c.noShape.toString().padStart(9)}` +
      ` ${(wr.toFixed(1)+'%').padStart(7)} ${ev.toFixed(3).padStart(7)}` +
      `  ${TOLERANCES[ti] >= 999 ? '  base ' : (dWR >= 0 ? '+' : '') + dWR.toFixed(1) + 'pp'}` +
      `  ${TOLERANCES[ti] >= 999 ? '  base ' : (dEV >= 0 ? '+' : '') + dEV.toFixed(3)}`,
    );
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh66 — CIMA lower-high 1h matrix | ATR=${ATR} RR=${RR}`);
  console.log(`  prevPeakRsi: computeRsiShapeContext() sobre RSI 1h hasta bar del pico M1\n`);

  const FETCH_FROM = IS_FROM - CTX;
  const FETCH_TO   = REC_TO;

  let isCells:  Cell[] = TOLERANCES.map(() => mkCell());
  let oosCells: Cell[] = TOLERANCES.map(() => mkCell());
  let recCells: Cell[] = TOLERANCES.map(() => mkCell());

  for (const sym of SYMBOLS_ISOOS) {
    process.stdout.write(`  ${sym}...`);
    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FETCH_FROM, FETCH_TO),
      fetchCandles(sym, '1h',  FETCH_FROM, FETCH_TO),
      fetchCandles(sym, '4h',  FETCH_FROM, FETCH_TO),
    ]);

    const [cIs, cOos, cRec] = await Promise.all([
      runPeriod(b15m, b1h, b4h, IS_FROM,  IS_TO),
      runPeriod(b15m, b1h, b4h, OOS_FROM, OOS_TO),
      runPeriod(b15m, b1h, b4h, REC_FROM, REC_TO),
    ]);

    isCells  = addCells(isCells,  cIs);
    oosCells = addCells(oosCells, cOos);
    recCells = addCells(recCells, cRec);

    const bl = cIs[TOLERANCES.length - 1];
    console.log(` IS n=${bl.tp+bl.sl} filt@0pp=${cIs[0].filtered} noShape=${cIs[0].noShape}`);
  }

  console.log(`\n${'═'.repeat(80)}`);
  console.log(` CIMA lower-high filter — 5 símbolos`);
  console.log(`${'═'.repeat(80)}`);

  reportPeriod('IS  2023-01 → 2024-06', isCells);
  reportPeriod('OOS 2024-07 → 2025-12', oosCells);
  reportPeriod('REC 2026-01 → hoy',     recCells);

  console.log(`\n${'═'.repeat(80)}`);
  console.log(` Consistencia IS ↔ OOS`);
  console.log(`${'═'.repeat(80)}`);
  console.log(`  ${'Tolerancia'.padEnd(14)} ${'WR IS'.padStart(7)} ${'WR OOS'.padStart(7)} ${'ΔWR IS↔OOS'.padStart(12)} ${'n IS'.padStart(6)} ${'n OOS'.padStart(6)}`);
  console.log(`  ${'─'.repeat(62)}`);

  for (let ti = 0; ti < TOLERANCES.length; ti++) {
    const ci  = isCells[ti];
    const co  = oosCells[ti];
    const ni  = ci.tp + ci.sl;
    const no  = co.tp + co.sl;
    const wri = ni ? ci.tp / ni * 100 : 0;
    const wro = no ? co.tp / no * 100 : 0;
    const tol = TOLERANCES[ti] >= 999 ? 'Sin filtro ★' : `≤+${TOLERANCES[ti]}pp`;
    const ok  = Math.abs(wri - wro) <= 3.0 ? '✅' : '⚠️ ';

    console.log(
      `  ${tol.padEnd(14)} ${(wri.toFixed(1)+'%').padStart(7)} ${(wro.toFixed(1)+'%').padStart(7)}` +
      ` ${(Math.abs(wri-wro).toFixed(1)+'pp').padStart(12)} ${ni.toString().padStart(6)} ${no.toString().padStart(6)}  ${ok}`,
    );
  }
}

main().catch(console.error);
