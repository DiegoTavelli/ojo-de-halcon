/**
 * h98 — Regime Table Builder
 *
 * Captura TODAS las señales RSI Failure Swing (M1A + CIMA) con gates mínimos
 * (c0Ok + fgOk), simula el resultado con velas 1m (sin bias de 15m), y registra
 * el contexto completo S1/S2/S3 por señal.
 *
 * Output:
 *   1. Análisis marginal: WR por cada variable individual en buckets
 *   2. Tabla de régimen: (s1 × ciRegime × rsiZone) → WR IS / OOS
 *   3. CSV exportado: una fila por trade, todas las variables → análisis posterior
 *
 * Por qué 1m: la vela 15m puede contener TP y SL en el mismo bar → bias sistemático
 * (el código chequea SL antes que TP, siempre pierde en ambigüedad). La vela 1m
 * tiene rangos ~15x más chicos — la ambigüedad es prácticamente inexistente.
 *
 * Gates aplicados:
 *   c0Ok  — S1 4h alineado con dirección (Elder S1 = sine qua non)
 *   fgOk  — FreshGate: bloquea señal si 2 barras 1h consecutivas opuestas
 *   Sin Lupa score, sin h3Ok, sin CIMA gate, sin IC_TABLES → máximo N por celda
 *
 * SOLUSDT | IS: 2024-06-01 → 2025-06-01 | OOS: 2025-06-01 → 2026-06-30
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h98-regime-table-builder.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOL   = 'SOLUSDT';
const FROM     = new Date('2024-06-01').getTime();
const IS_END   = new Date('2025-06-01').getTime();
const TO       = new Date('2026-06-30').getTime();
const CTX      = 90 * 86_400_000;
const ATR_MULT = 0.05;
const RR_RATIO = 1.2;
const MAX_BARS_1M = 96 * 15;  // 96 barras 15m equivalen a 1440 barras 1m (24h)
const MIN_N    = 15;
const CSV_PATH = path.resolve(__dirname, '../../.cache/h98-solusdt-trades.csv');

// ─── Simulador 1m inline ──────────────────────────────────────────────────────
// Opera directamente sobre el array de barras 1m, evitando el bias del 15m
// (una vela 15m puede contener TP y SL al mismo tiempo — el 1m no).

interface Sim1mResult {
  outcome:    'TP' | 'SL' | 'LOCK' | 'OPEN';
  barsToExit: number;
  entryPrice: number;
  slPrice:    number;
  tpPrice:    number;
  slDistPct:  number;
}

function simulate1m(
  sig:     RawSignal,
  bars15m: Candle[],
  bars1m:  Candle[],
): Sim1mResult {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = bars15m[entryIdx];
  if (!entryBar) return { outcome: 'OPEN', barsToExit: 0, entryPrice: 0, slPrice: 0, tpPrice: 0, slDistPct: 0 };

  const entry      = entryBar.c;
  const peakBar    = bars15m[m1Idx];
  const m1Extreme  = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist     = Math.abs(m1Extreme - entry) + ctx4h.atr * ATR_MULT;

  if (slDist <= 0 || entry <= 0) {
    return { outcome: 'OPEN', barsToExit: 0, entryPrice: entry, slPrice: entry, tpPrice: entry, slDistPct: 0 };
  }

  const slPrice   = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - slDist * RR_RATIO : entry + slDist * RR_RATIO;
  const slDistPct = slDist / entry * 100;

  // Encontrar el índice del primer bar 1m >= entryBar.ts
  const entryTs = entryBar.ts;
  let start1m = bars1m.findIndex(b => b.ts >= entryTs);
  if (start1m < 0) return { outcome: 'OPEN', barsToExit: 0, entryPrice: entry, slPrice, tpPrice, slDistPct };

  const limit = Math.min(start1m + MAX_BARS_1M, bars1m.length);

  for (let i = start1m; i < limit; i++) {
    const b = bars1m[i];
    if (dir === 'SHORT') {
      if (b.h >= slPrice) return { outcome: 'SL', barsToExit: i - start1m, entryPrice: entry, slPrice, tpPrice, slDistPct };
      if (b.l <= tpPrice) return { outcome: 'TP', barsToExit: i - start1m, entryPrice: entry, slPrice, tpPrice, slDistPct };
    } else {
      if (b.l <= slPrice) return { outcome: 'SL', barsToExit: i - start1m, entryPrice: entry, slPrice, tpPrice, slDistPct };
      if (b.h >= tpPrice) return { outcome: 'TP', barsToExit: i - start1m, entryPrice: entry, slPrice, tpPrice, slDistPct };
    }
  }

  return { outcome: 'OPEN', barsToExit: MAX_BARS_1M, entryPrice: entry, slPrice, tpPrice, slDistPct };
}

// ─── Contadores ───────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0 });
const addR   = (c: Cell, r: string) => { if (r === 'TP') c.tp++; else c.sl++; };
const wr     = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n : 0; };
const wrPct  = (c: Cell) => { const n = c.tp + c.sl; return n ? (c.tp / n * 100).toFixed(1) + '%' : '—'; };
const nn     = (c: Cell) => c.tp + c.sl;

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n${'='.repeat(76)}`);
  console.log(` H98 — Regime Table Builder | ${SYMBOL} | IS: 2024-06 → OOS: 2026-06`);
  console.log(`${'='.repeat(76)}\n`);

  console.log(' Cargando velas...');
  const [bars4h, bars1h, bars15m, bars1m] = await Promise.all([
    fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false),
    fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false),
    fetchCandles(SYMBOL, '15m', FROM - CTX, TO, false),
    fetch1mWindow(SYMBOL, FROM, TO),
  ]);
  console.log(` ✓ 4h=${bars4h.length} | 1h=${bars1h.length} | 15m=${bars15m.length} | 1m=${bars1m.length}\n`);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  // Pre-indexar 4h por ts para lookup temporal (s1_prev, barsInS1)
  const arr4h = bars4h.filter(b => map4h.has(b.ts));

  // Construir lookup: ts → índice en arr4h
  const idx4hMap = new Map<number, number>();
  arr4h.forEach((b, i) => idx4hMap.set(b.ts, i));

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  });

  const signals = allSignals.filter(s => s.c0Ok && s.fgOk);
  console.log(` Señales totales detectadas: ${allSignals.length} | Con c0Ok+fgOk: ${signals.length}\n`);

  // ─── Acumuladores ─────────────────────────────────────────────────────────

  const baseline = { is: mkCell(), oos: mkCell() };

  // Marginal: una celda por valor de cada variable
  const marginalIs  = new Map<string, Cell>();
  const marginalOos = new Map<string, Cell>();

  // Régimen: s1|ciRegime|rsiZone|mech|dir
  const regimeIs  = new Map<string, Cell>();
  const regimeOos = new Map<string, Cell>();

  // CSV rows
  const csvRows: string[] = [];
  csvRows.push([
    'ts', 'period', 'dir', 'mechanism', 'outcome', 'barsToExit',
    // S1
    's1', 's1_prev', 'barsInS1', 'rsi4h', 'rsi4hDelta',
    'ema4hDistPct', 'ema4hSlope', 'macdHist4h', 'macdHistSlope4h',
    // S2
    'ciRegime', 'ci1h', 'adx1h', 'rsiZone', 'rsi1h',
    'rsi1hSlope4h', 's1_1h', 'ema1hDistPct', 'ema1hSlope',
    // S3
    'm1Rsi', 'score', 'peakCount', 'anchorFired', 'obDistPct', 'effectiveDrop',
    // Trade
    'entryPrice', 'slDistPct',
  ].join(','));

  let noResult = 0;

  for (const sig of signals) {
    const sim = simulate1m(sig, bars15m, bars1m);
    if (sim.outcome === 'OPEN') { noResult++; continue; }

    const outcome = sim.outcome;
    const period  = sig.ts < IS_END ? 'is' : 'oos';
    const mIs     = period === 'is' ? marginalIs  : marginalOos;
    const rIs     = period === 'is' ? regimeIs    : regimeOos;

    // Baseline
    addR(baseline[period], outcome);

    // ── Variables S1 temporales ──────────────────────────────────────────────
    const ctx4hTs   = sig.ctx4h.ts;
    const ctx4hIdx  = idx4hMap.get(ctx4hTs) ?? -1;

    // s1_prev: S1 de la vela 4h anterior
    let s1_prev = 'UNKNOWN';
    if (ctx4hIdx > 0) {
      const prevCtx = map4h.get(arr4h[ctx4hIdx - 1].ts);
      if (prevCtx) s1_prev = prevCtx.s1;
    }

    // barsInS1: cuántas velas 4h consecutivas en el S1 actual
    let barsInS1 = 1;
    const curS1  = sig.ctx4h.s1;
    for (let j = ctx4hIdx - 1; j >= 0; j--) {
      const prevC = map4h.get(arr4h[j].ts);
      if (!prevC || prevC.s1 !== curS1) break;
      barsInS1++;
    }

    // rsi4hDelta: cambio del RSI 4h en las últimas 3 barras (momentum)
    let rsi4hDelta = NaN;
    if (ctx4hIdx >= 3) {
      const prev3Ctx = map4h.get(arr4h[ctx4hIdx - 3].ts);
      if (prev3Ctx) rsi4hDelta = sig.ctx4h.rsi - prev3Ctx.rsi;
    }

    // ── Claves marginales ────────────────────────────────────────────────────
    const margKeys: string[] = [
      `s1:${sig.ctx4h.s1}`,
      `s1_prev:${s1_prev}`,
      `barsInS1:${barsInS1 >= 10 ? '10+' : barsInS1 >= 5 ? '5-9' : barsInS1 >= 2 ? '2-4' : '1'}`,
      `rsi4h:${sig.ctx4h.rsi < 40 ? '<40' : sig.ctx4h.rsi < 50 ? '40-50' : sig.ctx4h.rsi < 60 ? '50-60' : sig.ctx4h.rsi < 70 ? '60-70' : '70+'}`,
      `rsi4hDelta:${isNaN(rsi4hDelta) ? 'NA' : rsi4hDelta < -5 ? 'cayendo<-5' : rsi4hDelta < 0 ? 'cayendo0-5' : rsi4hDelta < 5 ? 'plano' : 'subiendo'}`,
      `ema4hDist:${Math.abs(sig.ctx4h.ema4hDistPct) < 0.5 ? '≤0.5%' : Math.abs(sig.ctx4h.ema4hDistPct) < 1 ? '0.5-1%' : Math.abs(sig.ctx4h.ema4hDistPct) < 2 ? '1-2%' : Math.abs(sig.ctx4h.ema4hDistPct) < 5 ? '2-5%' : '>5%'}`,
      `ema4hSlope:${sig.ctx4h.ema4hSlope < 0 ? 'baja' : 'sube'}`,
      `ciRegime:${sig.ctx1h.ciRegime ?? 'null'}`,
      `rsiZone:${sig.ctx1h.rsiZone}`,
      `rsi1h:${sig.ctx1h.rsi < 40 ? '<40' : sig.ctx1h.rsi < 50 ? '40-50' : sig.ctx1h.rsi < 60 ? '50-60' : sig.ctx1h.rsi < 70 ? '60-70' : '70+'}`,
      `rsi1hSlope:${sig.ctx1h.rsi1hSlope4h < -5 ? '<-5' : sig.ctx1h.rsi1hSlope4h < 0 ? '-5-0' : sig.ctx1h.rsi1hSlope4h < 5 ? '0-5' : '>5'}`,
      `s1_1h:${sig.ctx1h.s1}`,
      `mechanism:${sig.mechanism}`,
      `dir:${sig.dir}`,
      `score:${sig.score}`,
      `peakCount:${sig.peakCount >= 3 ? '3+' : sig.peakCount}`,
      `anchorFired:${sig.anchorFired}`,
      `m1Rsi:${sig.m1Rsi < 60 ? '<60' : sig.m1Rsi < 65 ? '60-64' : sig.m1Rsi < 70 ? '65-69' : sig.m1Rsi < 75 ? '70-74' : '75+'}`,
    ];

    for (const mk of margKeys) {
      if (!mIs.has(mk)) mIs.set(mk, mkCell());
      addR(mIs.get(mk)!, outcome);
    }

    // ── Tabla de régimen ─────────────────────────────────────────────────────
    const rk = `${sig.ctx4h.s1}|${sig.ctx1h.ciRegime ?? 'null'}|${sig.ctx1h.rsiZone}|${sig.mechanism}|${sig.dir}`;
    if (!rIs.has(rk)) rIs.set(rk, mkCell());
    addR(rIs.get(rk)!, outcome);

    // ── CSV ──────────────────────────────────────────────────────────────────
    csvRows.push([
      sig.ts, period, sig.dir, sig.mechanism, outcome, sim.barsToExit,
      // S1
      sig.ctx4h.s1, s1_prev, barsInS1,
      sig.ctx4h.rsi.toFixed(2), isNaN(rsi4hDelta) ? '' : rsi4hDelta.toFixed(2),
      sig.ctx4h.ema4hDistPct.toFixed(3), sig.ctx4h.ema4hSlope.toFixed(4),
      sig.ctx4h.macdHist.toFixed(4), sig.ctx4h.macdHistSlope.toFixed(4),
      // S2
      sig.ctx1h.ciRegime ?? '', sig.ctx1h.ci.toFixed(2), sig.ctx1h.adx.toFixed(2),
      sig.ctx1h.rsiZone, sig.ctx1h.rsi.toFixed(2),
      sig.ctx1h.rsi1hSlope4h.toFixed(2), sig.ctx1h.s1,
      sig.ctx1h.ema1hDistPct.toFixed(3), sig.ctx1h.ema1hSlope.toFixed(4),
      // S3
      sig.m1Rsi.toFixed(2), sig.score, sig.peakCount,
      sig.anchorFired ? 1 : 0,
      sig.obDistPct != null ? sig.obDistPct.toFixed(3) : '',
      sig.effectiveDrop != null ? sig.effectiveDrop.toFixed(2) : '',
      // Trade
      sim.entryPrice.toFixed(4), sim.slDistPct.toFixed(3),
    ].join(','));
  }

  // ─── OUTPUT ───────────────────────────────────────────────────────────────

  const baseIsN  = nn(baseline.is);
  const baseOosN = nn(baseline.oos);
  const baseOosWr = wr(baseline.oos);

  console.log('── BASELINE ─────────────────────────────────────────────────────────');
  console.log(`  IS   N=${baseIsN}  WR=${wrPct(baseline.is)}`);
  console.log(`  OOS  N=${baseOosN} WR=${wrPct(baseline.oos)}`);
  console.log(`  Sin resolver (OPEN / max 24h): ${noResult}\n`);

  // ── Análisis marginal OOS ─────────────────────────────────────────────────
  // Ordenar por Δ WR vs baseline OOS
  const margEntries = [...marginalOos.entries()]
    .filter(([, c]) => nn(c) >= MIN_N)
    .map(([k, c]) => ({ k, n: nn(c), wrV: wr(c), diff: wr(c) - baseOosWr }))
    .sort((a, b) => b.diff - a.diff);

  console.log(`── ANÁLISIS MARGINAL OOS (N≥${MIN_N}) — ordenado por Δ WR ─────────────────`);
  console.log(`   ${'Variable:Valor'.padEnd(36)}  WR OOS (N)      Δ vs baseline`);
  console.log(`   ${'-'.repeat(64)}`);
  for (const { k, n, wrV, diff } of margEntries) {
    const diffStr = diff >= 0 ? `+${(diff*100).toFixed(1)}pp` : `${(diff*100).toFixed(1)}pp`;
    const mark = diff >= 0.05 ? ' ✅' : diff <= -0.05 ? ' ❌' : '';
    console.log(`   ${k.padEnd(36)}  ${(wrV*100).toFixed(1)}% (N=${n})${' '.repeat(Math.max(0, 8 - String(n).length))}${diffStr}${mark}`);
  }

  // ── Tabla de régimen ──────────────────────────────────────────────────────
  const allRegimeKeys = new Set([...regimeIs.keys(), ...regimeOos.keys()]);

  interface RegimeRow { key: string; isN: number; isWr: number; oosN: number; oosWr: number; diff: number; }
  const regimeRows: RegimeRow[] = [];

  for (const k of allRegimeKeys) {
    const isC  = regimeIs.get(k)  ?? { tp: 0, sl: 0 };
    const oosC = regimeOos.get(k) ?? { tp: 0, sl: 0 };
    const isN = nn(isC), oosN = nn(oosC);
    if (isN < MIN_N && oosN < MIN_N) continue;
    regimeRows.push({ key: k, isN, isWr: wr(isC), oosN, oosWr: wr(oosC), diff: wr(oosC) - baseOosWr });
  }
  regimeRows.sort((a, b) => b.diff - a.diff);

  console.log(`\n── TABLA DE RÉGIMEN (s1|ciRegime|rsiZone|mech|dir) — N≥${MIN_N} ────────────`);
  console.log(`   ${'Clave'.padEnd(54)}  IS WR (N)     OOS WR (N)    Δ OOS`);
  console.log(`   ${'-'.repeat(96)}`);

  let posCount = 0, negCount = 0;
  for (const r of regimeRows) {
    const isStr  = r.isN  > 0 ? `${(r.isWr*100).toFixed(1)}% (${r.isN})` : '—';
    const oosStr = r.oosN > 0 ? `${(r.oosWr*100).toFixed(1)}% (${r.oosN})` : '—';
    const diff   = r.diff >= 0 ? `+${(r.diff*100).toFixed(1)}pp` : `${(r.diff*100).toFixed(1)}pp`;
    const mark   = r.diff >= 0.05 ? ' ✅' : r.diff <= -0.05 ? ' ❌' : '';
    console.log(`   ${r.key.padEnd(54)}  ${isStr.padEnd(14)} ${oosStr.padEnd(14)} ${diff}${mark}`);
    if (r.oosN >= MIN_N) { if (r.diff >= 0.05) posCount++; if (r.diff <= -0.05) negCount++; }
  }

  // ── Resumen ───────────────────────────────────────────────────────────────
  console.log(`\n── RESUMEN ─────────────────────────────────────────────────────────`);
  console.log(`  Baseline OOS WR: ${(baseOosWr*100).toFixed(1)}%`);
  console.log(`  Celdas OOS ≥ +5pp (habilitar):  ${posCount}`);
  console.log(`  Celdas OOS ≤ -5pp (bloquear):   ${negCount}`);
  console.log(`  Total celdas con datos:          ${regimeRows.filter(r => r.oosN >= MIN_N).length}`);

  // ── CSV ───────────────────────────────────────────────────────────────────
  fs.writeFileSync(CSV_PATH, csvRows.join('\n'), 'utf8');
  console.log(`\n  CSV exportado → ${CSV_PATH}`);
  console.log(`  Filas: ${csvRows.length - 1} trades\n`);

  console.log(`${'='.repeat(76)}\n`);
}

main().catch(e => { console.error(e.message, '\n', e.stack); process.exit(1); });
