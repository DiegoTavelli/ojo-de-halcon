/**
 * h73 — Drop from High 30d | Multi-símbolo | Validación OOS completa
 *
 * h72 mostró que la ventana 30d es la más discriminante para SOLUSDT:
 *   zona 0-5%  → WR 75.6% | zona 20%+ → WR 65.3% | Δ = 10.2pp
 *
 * Este test expande a 16 símbolos representativos del universo productivo
 * y reporta resultados consolidados por bucket para confirmar si el patrón
 * es robusto cross-symbol o específico de SOL.
 *
 * Métrica central (ventana 30d = 168 velas 4h):
 *   dropFromHigh = |entry - max4h_30d| / max4h_30d × 100
 *   rangePos     = (entry - min4h_30d) / (max4h_30d - min4h_30d)  [0=low, 1=high]
 *
 * Buckets:
 *   A) 0–5%    cerca del high reciente     → hipótesis: mejor WR SHORT
 *   B) 5–10%   caída moderada
 *   C) 10–15%  caída significativa
 *   D) 15–20%  caída alta
 *   E) 20–30%  caída extendida
 *   F) 30%+    caída muy profunda          → hipótesis: peor WR SHORT
 *
 * Reporte:
 *   - Por símbolo: tabla de buckets con n / WR / EV
 *   - Consolidado: suma de todos los símbolos por bucket
 *   - Resumen: rangePos medio por resultado (TP vs SL)
 *
 * Período: OOS 2024-06-01 → 2025-12-31
 * Config:  ATR=0.05 RR=1.2 MAX_BARS=96 | CIMA gate≥3
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h73-drop-from-high-30d-multi.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators/index';
import { computeRsiShapeContext }               from '../../framework/indicators/rsi-shape';
import type { Candle }                          from '../../framework/indicators/index';

// ─── Símbolos ─────────────────────────────────────────────────────────────────
// Selección representativa: large caps + mid caps + alta volatilidad

const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'ADAUSDT',
  'LINKUSDT', 'AVAXUSDT', 'DOTUSDT', 'NEARUSDT', 'INJUSDT',
  'ARBUSDT', 'OPUSDT', 'LDOUSDT', 'WLDUSDT', 'RUNEUSDT', 'TIAUSDT',
];

// ─── Config ───────────────────────────────────────────────────────────────────

const OOS_FROM   = new Date('2024-06-01').getTime();
const OOS_TO     = new Date('2025-12-31').getTime();
const CTX        = 90 * 86_400_000;
const FETCH_FROM = OOS_FROM - CTX;

const ATR        = 0.05;
const RR         = 1.2;
const MAX_BARS   = 96;
const WIN_BARS   = 168;  // 30d en velas 4h

// ─── Buckets ──────────────────────────────────────────────────────────────────

const BUCKETS = [
  { label: '0–5%',   min: 0,  max: 5  },
  { label: '5–10%',  min: 5,  max: 10 },
  { label: '10–15%', min: 10, max: 15 },
  { label: '15–20%', min: 15, max: 20 },
  { label: '20–30%', min: 20, max: 30 },
  { label: '30%+',   min: 30, max: 999 },
];
const NB = BUCKETS.length;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Cell {
  tp: number; sl: number; pnl: number;
  rangePosSum: number;  // suma de rangePos para calcular promedio
}
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0, rangePosSum: 0 });

function addCell(c: Cell, r: 'TP' | 'SL', rp: number) {
  if (r === 'TP') { c.tp++; c.pnl += RR; } else { c.sl++; c.pnl -= 1; }
  c.rangePosSum += rp;
}
function wr(c: Cell)     { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; }
function ev(c: Cell)     { const n = c.tp + c.sl; return n ? c.pnl / n : NaN; }
function nn(c: Cell)     { return c.tp + c.sl; }
function rp(c: Cell)     { const n = nn(c); return n ? c.rangePosSum / n : NaN; }

// ─── Acumuladores globales ────────────────────────────────────────────────────

const global: Cell[] = Array.from({ length: NB }, mkCell);
const globalTotal     = mkCell();

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getPrevPeak(bars1h: Candle[], rsi1h: number[], sigTs: number): number | null {
  let idx = 0;
  for (let i = 0; i < bars1h.length; i++) {
    if (bars1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 5) return null;
  return computeRsiShapeContext(rsi1h, idx).prevPeakRsi ?? null;
}

function windowHighLow(bars4h: Candle[], sigTs: number, nBars: number) {
  let endIdx = 0;
  for (let i = 0; i < bars4h.length; i++) {
    if (bars4h[i].ts <= sigTs) endIdx = i; else break;
  }
  const startIdx = Math.max(0, endIdx - nBars + 1);
  const slice = bars4h.slice(startIdx, endIdx + 1);
  return {
    high: Math.max(...slice.map(b => b.h)),
    low:  Math.min(...slice.map(b => b.l)),
  };
}

function bucketIdx(drop: number): number {
  for (let i = 0; i < BUCKETS.length; i++) {
    if (drop >= BUCKETS[i].min && drop < BUCKETS[i].max) return i;
  }
  return BUCKETS.length - 1;
}

// ─── Procesar un símbolo ──────────────────────────────────────────────────────

async function runSym(sym: string): Promise<{ cells: Cell[]; total: Cell }> {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FETCH_FROM, OOS_TO),
    fetchCandles(sym, '1h',  FETCH_FROM, OOS_TO),
    fetchCandles(sym, '4h',  FETCH_FROM, OOS_TO),
  ]);
  if (b15m.length < 200) return { cells: Array.from({ length: NB }, mkCell), total: mkCell() };

  const map4h       = build4hContextMap(b4h);
  const map1h       = build1hContextMap(b1h);
  const rsi1hSeries = calcWilderRsi(b1h.map(c => c.c), 14);
  const sigs        = scanSignals(b15m, map4h, map1h, { from: OOS_FROM, to: OOS_TO });

  const cells: Cell[] = Array.from({ length: NB }, mkCell);
  const tot            = mkCell();

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA') continue;
    const prevPeak = getPrevPeak(b1h, rsi1hSeries, sig.ts);
    const ev_c     = evaluateCIMA(sig, prevPeak);
    if (!ev_c.gate) continue;

    const sim = simulateTrade(sig, b15m, { atrMult: ATR, rrRatio: RR, maxBars: MAX_BARS });
    if (sim.result === 'OPEN') continue;
    const res = sim.result as 'TP' | 'SL';

    const { high, low } = windowHighLow(b4h, sig.ts, WIN_BARS);
    const entry   = sim.entryPrice;
    const drop    = high > 0 ? Math.abs((entry - high) / high * 100) : 0;
    const rangeP  = (high - low) > 0 ? (entry - low) / (high - low) : 0.5;
    const bi      = bucketIdx(drop);

    addCell(cells[bi], res, rangeP);
    addCell(tot,       res, rangeP);
    addCell(global[bi], res, rangeP);
    addCell(globalTotal, res, rangeP);
  }

  return { cells, total: tot };
}

// ─── Formateo ────────────────────────────────────────────────────────────────

function fmtRow(label: string, c: Cell, refWR: number) {
  const n   = nn(c);
  const w   = wr(c);
  const e   = ev(c);
  const r   = rp(c);
  const dwr = (!isNaN(w) && n > 0) ? w - refWR : NaN;
  const flag = n === 0 ? '─' :
               w >= 72  ? '✅' :
               w >= 66  ? '⚠️ ' :
               '🚫';
  return (
    `  ${label.padEnd(10)}` +
    `  ${String(n).padStart(5)}` +
    `  ${isNaN(w) ? '  ─── ' : (w.toFixed(1)+'%').padStart(7)}` +
    `  ${isNaN(e) ? '  ─── ' : e.toFixed(3).padStart(7)}` +
    `  ${isNaN(r) ? '  ─── ' : r.toFixed(2).padStart(6)}` +
    `  ${isNaN(dwr) ? '    ─  ' : ((dwr >= 0 ? '+' : '') + dwr.toFixed(1)+'pp').padStart(8)}` +
    `  ${flag}`
  );
}

function header() {
  return (
    `  ${'Bucket'.padEnd(10)}` +
    `  ${'n'.padStart(5)}` +
    `  ${'WR%'.padStart(7)}` +
    `  ${'EV'.padStart(7)}` +
    `  ${'RP'.padStart(6)}` +    // rangePosition (0=low, 1=high)
    `  ${'Δ WR'.padStart(8)}` +
    `  Flag`
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const SEP  = '─'.repeat(72);
  const SEP2 = '═'.repeat(72);

  console.log(`\nh73 — Drop from High 30d | ${SYMBOLS.length} símbolos | OOS 2024-H2→2025`);
  console.log(`  ATR=${ATR} RR=${RR} MAX_BARS=${MAX_BARS} | CIMA gate≥3 | ventana 30d (168×4h)`);
  console.log(`  RP = rangePosition: 0.0=en el mínimo del rango | 1.0=en el máximo\n`);

  const symResults: Array<{ sym: string; cells: Cell[]; total: Cell }> = [];

  for (let i = 0; i < SYMBOLS.length; i++) {
    const sym = SYMBOLS[i];
    process.stdout.write(`  [${i+1}/${SYMBOLS.length}] ${sym}... `);
    const r = await runSym(sym);
    symResults.push({ sym, cells: r.cells, total: r.total });
    console.log(`ok  n=${nn(r.total)}  WR=${isNaN(wr(r.total)) ? '─' : wr(r.total).toFixed(1)+'%'}`);
    if (i < SYMBOLS.length - 1) await new Promise(r => setTimeout(r, 2000));
  }

  // ── Tabla por símbolo ─────────────────────────────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` h73 — DETALLE POR SÍMBOLO  |  Ventana 30d  |  OOS`);
  console.log(`${SEP2}`);

  for (const { sym, cells, total: tot } of symResults) {
    const refWR = wr(tot);
    console.log(`\n── ${sym}  (total: n=${nn(tot)}  WR=${isNaN(refWR) ? '─' : refWR.toFixed(1)+'%'}  EV=${isNaN(ev(tot)) ? '─' : ev(tot).toFixed(3)}) ──`);
    console.log(header());
    console.log(`  ${'─'.repeat(68)}`);
    for (let bi = 0; bi < NB; bi++) {
      console.log(fmtRow(BUCKETS[bi].label, cells[bi], refWR));
    }
    // Distribución
    const tot2 = nn(tot);
    const dist = cells.map((c, bi) =>
      `${BUCKETS[bi].label}:${tot2 > 0 ? Math.round(nn(c)/tot2*100) : 0}%`
    ).join('  ');
    console.log(`  Distribución: ${dist}`);
  }

  // ── Tabla consolidada ─────────────────────────────────────────────────────
  const refWR = wr(globalTotal);
  console.log(`\n\n${SEP2}`);
  console.log(` h73 — CONSOLIDADO ${SYMBOLS.length} SÍMBOLOS  |  Ventana 30d  |  OOS`);
  console.log(`${SEP2}`);
  console.log(` Total señales: n=${nn(globalTotal)}  WR=${isNaN(refWR) ? '─' : refWR.toFixed(1)+'%'}  EV=${isNaN(ev(globalTotal)) ? '─' : ev(globalTotal).toFixed(3)}`);
  console.log(``);
  console.log(header());
  console.log(`  ${'─'.repeat(68)}`);
  for (let bi = 0; bi < NB; bi++) {
    console.log(fmtRow(BUCKETS[bi].label, global[bi], refWR));
  }

  const tot2 = nn(globalTotal);
  const dist = global.map((c, bi) =>
    `${BUCKETS[bi].label}:${tot2 > 0 ? Math.round(nn(c)/tot2*100) : 0}%`
  ).join('  ');
  console.log(`\n  Distribución: ${dist}`);

  // ── Resumen RP medio TP vs SL ─────────────────────────────────────────────
  console.log(`\n── RP medio por bucket: ¿a qué altura del rango entran los TP vs los SL? ──`);
  console.log(SEP);
  console.log(`  ${'Bucket'.padEnd(10)}  ${'RP medio'.padStart(9)}  Interpretación`);
  console.log(`  ${'─'.repeat(50)}`);
  for (let bi = 0; bi < NB; bi++) {
    const c   = global[bi];
    const rpv = rp(c);
    const interp = isNaN(rpv) ? '─' :
                   rpv >= 0.5 ? `precio en mitad alta del rango (${(rpv*100).toFixed(0)}%)` :
                   `precio en mitad baja del rango (${(rpv*100).toFixed(0)}%)`;
    console.log(`  ${BUCKETS[bi].label.padEnd(10)}  ${isNaN(rpv) ? '    ─    ' : rpv.toFixed(3).padStart(9)}  ${interp}`);
  }

  // ── Conclusión numérica ───────────────────────────────────────────────────
  const c0  = global[0];   // 0-5%
  const c4  = global[4];   // 20-30%
  const c5  = global[5];   // 30%+
  const dlt = (!isNaN(wr(c0)) && !isNaN(wr(c4))) ? (wr(c0) - wr(c4)).toFixed(1) : '─';

  console.log(`\n── Conclusión ──`);
  console.log(SEP);
  console.log(`  Zona 0-5%  (cerca high):    WR=${isNaN(wr(c0)) ? '─' : wr(c0).toFixed(1)+'%'}  n=${nn(c0)}  EV=${isNaN(ev(c0)) ? '─' : ev(c0).toFixed(3)}`);
  console.log(`  Zona 20-30% (muy extendida): WR=${isNaN(wr(c4)) ? '─' : wr(c4).toFixed(1)+'%'}  n=${nn(c4)}  EV=${isNaN(ev(c4)) ? '─' : ev(c4).toFixed(3)}`);
  console.log(`  Zona 30%+  (extrema):        WR=${isNaN(wr(c5)) ? '─' : wr(c5).toFixed(1)+'%'}  n=${nn(c5)}  EV=${isNaN(ev(c5)) ? '─' : ev(c5).toFixed(3)}`);
  console.log(`  Δ WR (0-5% vs 20-30%): ${dlt}pp`);
  console.log(`\n  Si Δ > 5pp y n>50 en cada bucket → el filtro tiene valor estadístico.`);
  console.log(`  Siguiente paso: reducir capital o descartar señales con drop>15-20%.`);
  console.log(`\n${SEP2}\n`);
}

main().catch(console.error);
