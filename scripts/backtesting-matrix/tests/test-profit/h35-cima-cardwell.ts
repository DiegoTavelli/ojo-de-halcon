/**
 * h35-cima-cardwell.ts
 *
 * Validación del patrón CIMA (Cardwell Impulso Medio Agotado):
 * un pico RSI 15m en [48,62) que es un LOWER HIGH frente al pico RSI 1h previo.
 *
 * Hipótesis (Cardwell 1994 — Negative Reversal):
 *   Si el impulso actual no puede alcanzar el pico RSI 1h anterior,
 *   la presión compradora se agotó antes — señal bajista (o alcista invertido para LONG).
 *
 * Tablas:
 *   1. WR por magnitud del lower high (0-5pp / 5-10pp / 10-15pp / 15+pp)
 *   2. WR comparativo: con lower high vs sin lower high (pico dentro de zona pero NOT lower high)
 *   3. Por símbolo — WR CIMA vs baseline zona [48,62)
 *   4. Score compuesto: combinación lower high + rsi1h + wick + macd
 *
 * IS:  2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h35-cima-cardwell.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import type { BarContext1h } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { SYMBOLS } from '../../framework/model/symbols';
import {
  mkBucket, addTrade, pWr, pIsWr, pOosWr, pDelta, pStab,
  type Bucket,
} from '../../framework/model/stats';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

// Ventana máxima hacia atrás para buscar pico 1h previo (16 horas)
const LOOKBACK_1H_MS = 16 * 3_600_000;
// RSI mínimo para que una barra 1h sea considerada "pico"
const RSI_PEAK_1H_MIN = 48;
// Drop mínimo en 15m post-pico (más permisivo que M1B para capturar más señales)
const DROP_MIN = 3;

// ─── Detección de picos locales RSI 1h ───────────────────────────────────────

interface Rsi1hPeak {
  ts:  number;
  rsi: number;
}

function build1hRsiPeaks(
  bars1h:  Array<{ ts: number }>,
  rsi1h:   number[],
): Rsi1hPeak[] {
  const peaks: Rsi1hPeak[] = [];
  for (let i = 1; i < bars1h.length - 1; i++) {
    if (isNaN(rsi1h[i])) continue;
    const isLocalMax = rsi1h[i] > rsi1h[i - 1] && rsi1h[i] > rsi1h[i + 1];
    if (isLocalMax && rsi1h[i] >= RSI_PEAK_1H_MIN) {
      peaks.push({ ts: bars1h[i].ts, rsi: rsi1h[i] });
    }
  }
  return peaks;
}

function findPrev1hPeak(
  peaks: Rsi1hPeak[],
  signalTs: number,
): Rsi1hPeak | null {
  const cutoff = signalTs - LOOKBACK_1H_MS;
  let best: Rsi1hPeak | null = null;
  for (const p of peaks) {
    if (p.ts < signalTs && p.ts >= cutoff) {
      if (!best || p.ts > best.ts) best = p;
    }
  }
  return best;
}

// ─── Score CIMA ───────────────────────────────────────────────────────────────

interface CimaScore {
  score:        number;
  lhMagnitude:  number;  // lower high en pp (prevPeak1h.rsi - m1Rsi); 0 si no hay lower high
  isLowerHigh:  boolean;
  breakdown: {
    lhScore:    number;  // 1-3 según magnitud del lower high
    rsi1hScore: number;  // 0-3 según nivel RSI 1h al momento del pico
    peakPos:    number;  // 0-2: posición dentro de [48,62) — más bajo = más agotado
    wickScore:  number;  // 0-2
    macdScore:  number;  // 0-1
  };
}

function scoreCima(
  m1Rsi:    number,
  dir:      'SHORT' | 'LONG',
  ctx1h:    BarContext1h,
  prev1hPeak: Rsi1hPeak | null,
  wickRatio?: number,
  macdHistSlope4h?: number,
  macdHistSlope1h?: number,
): CimaScore {
  // ── Lower high score
  let lhMagnitude = 0;
  let isLowerHigh = false;
  let lhScore = 0;

  if (prev1hPeak) {
    const rsiPrev = prev1hPeak.rsi;
    const rsiCurr = dir === 'SHORT' ? m1Rsi : 100 - m1Rsi;
    const rsiPrevNorm = dir === 'SHORT' ? rsiPrev : 100 - rsiPrev;
    lhMagnitude = rsiPrevNorm - rsiCurr;
    isLowerHigh = lhMagnitude > 0;
    if      (lhMagnitude > 15) lhScore = 3;
    else if (lhMagnitude > 10) lhScore = 2;
    else if (lhMagnitude >  5) lhScore = 1;
  }

  // ── RSI 1h al momento del pico
  const rsi1hNorm = dir === 'SHORT' ? ctx1h.rsi : 100 - ctx1h.rsi;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;

  // ── Posición dentro de la zona [48,62): más bajo = rebote se agotó antes
  const peakNorm = dir === 'SHORT' ? m1Rsi : 100 - m1Rsi;
  const peakPos = peakNorm < 53 ? 2 : peakNorm < 57 ? 1 : 0;

  // ── Wick
  let wickScore = 0;
  if (wickRatio !== undefined) {
    if      (wickRatio < 0.20) wickScore = 2;
    else if (wickRatio < 0.35) wickScore = 1;
  }

  // ── MACD combo
  const macdScore = (
    macdHistSlope4h !== undefined && macdHistSlope4h < 0 &&
    macdHistSlope1h !== undefined && macdHistSlope1h < 0
  ) ? 1 : 0;

  const score = lhScore + rsi1hScore + peakPos + wickScore + macdScore;

  return {
    score, lhMagnitude, isLowerHigh,
    breakdown: { lhScore, rsi1hScore, peakPos, wickScore, macdScore },
  };
}

// ─── Trade record CIMA ────────────────────────────────────────────────────────

interface CimaTrade {
  ts:           number;
  sym:          string;
  dir:          'SHORT' | 'LONG';
  m1Rsi:        number;
  isLowerHigh:  boolean;
  lhMagnitude:  number;   // pp
  score:        number;
  isOos:        boolean;
  win:          boolean;
  ctx1hRsi:     number;
}

// ─── Colector por símbolo ─────────────────────────────────────────────────────

async function collectSymbol(sym: string): Promise<CimaTrade[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

  if (bars15m.length < 200) return [];

  const map4h   = build4hContextMap(bars4h);
  const map1h   = build1hContextMap(bars1h);
  const rsi15m  = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);

  // Picos locales RSI 1h para lookup rápido
  const peaks1h = build1hRsiPeaks(bars1h, rsi1hArr);

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48,   // captura zona completa CIMA + M1A
    thresholdLong:  52,
    from: FROM,
    to:   TO,
  });

  const trades: CimaTrade[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;

    // Solo zona CIMA: [48,62) SHORT / (38,52] LONG
    const inCimaZone = dir === 'SHORT'
      ? m1Rsi >= 48 && m1Rsi < 62
      : m1Rsi > 38 && m1Rsi <= 52;
    if (!inCimaZone) continue;

    if (i + 1 >= bars15m.length) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;
    if (drop < DROP_MIN) continue;

    // S1 4h como filtro mínimo (el más potente estadísticamente, +9.8pp)
    const s1Gate = dir === 'SHORT'
      ? signal.ctx4h.s1 === 'BEAR'
      : signal.ctx4h.s1 === 'BULL';
    if (!s1Gate) continue;

    // Simular trade
    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const win   = sim.result === 'TP';
    const isOos = signal.ts >= FROM_OOS;

    // Buscar pico 1h previo
    const prev1hPeak = findPrev1hPeak(peaks1h, signal.ts);

    // Calcular score CIMA
    const ctx1h = signal.ctx1h;

    // wickRatio desde bb15m (si disponible)
    const bbEntry = bb15m[i];
    const wickRatio = bbEntry ? bbEntry.wickRatio : undefined;

    const cima = scoreCima(
      m1Rsi, dir, ctx1h, prev1hPeak,
      wickRatio,
      signal.ctx4h.macdHistSlope,
      ctx1h.macdHistSlope,
    );

    trades.push({
      ts: signal.ts, sym, dir, m1Rsi,
      isLowerHigh: cima.isLowerHigh,
      lhMagnitude: cima.lhMagnitude,
      score: cima.score,
      isOos, win,
      ctx1hRsi: ctx1h.rsi,
    });
  }

  return trades;
}

// ─── Helpers de print ─────────────────────────────────────────────────────────

const W = 110;

function fmtBucket(b: Bucket): string {
  if (b.n === 0) return '    0 │   —   │    —   │     —   │  —  │   —   ';
  const d = pDelta(b);
  return (
    `${String(b.n).padStart(5)} │ ${pWr(b).toFixed(1).padStart(5)} │` +
    ` ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │` +
    `  ${pStab(b)}  │ ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp`
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('═'.repeat(W));
  console.log(' H35 — CIMA: Cardwell Negative Reversal en zona [48,62)');
  console.log(' Hipótesis: lower high RSI 1h → pico 15m es agotamiento del rebote');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log(' Filtro base: zona [48,62) + S1 4h alineado + drop ≥ 3pp');
  console.log('═'.repeat(W));

  const allTrades: CimaTrade[] = [];
  const bySymbol: Record<string, CimaTrade[]> = {};

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} cargando...\r`);
    const trades = await collectSymbol(sym);
    bySymbol[sym] = trades;
    allTrades.push(...trades);
    const lh = trades.filter(t => t.isLowerHigh).length;
    const noLh = trades.length - lh;
    process.stdout.write(`  ${sym.padEnd(16)} N=${trades.length}  LH=${lh}  no-LH=${noLh}\n`);
  }

  const hdr = ' Categoría                   │     N │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS';
  const sep = '─'.repeat(W);

  // ─── TABLA 1: Baseline vs Lower High ───────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 1 — Baseline zona [48,62) vs CIMA (lower high RSI 1h)');
  console.log('═'.repeat(W));
  console.log(hdr);
  console.log(sep);

  const bAll = mkBucket();
  allTrades.forEach(t => addTrade(bAll, t));
  console.log(` ${'TOTAL zona [48,62)'.padEnd(28)} │ ${fmtBucket(bAll)}`);

  const bLh = mkBucket();
  allTrades.filter(t => t.isLowerHigh).forEach(t => addTrade(bLh, t));
  console.log(` ${'CIMA — con lower high'.padEnd(28)} │ ${fmtBucket(bLh)}`);

  const bNoLh = mkBucket();
  allTrades.filter(t => !t.isLowerHigh).forEach(t => addTrade(bNoLh, t));
  console.log(` ${'Sin lower high (control)'.padEnd(28)} │ ${fmtBucket(bNoLh)}`);

  // ─── TABLA 2: Por magnitud del lower high ──────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 2 — CIMA: WR por magnitud del lower high');
  console.log('═'.repeat(W));
  console.log(hdr);
  console.log(sep);

  const buckets: Array<{ label: string; min: number; max: number }> = [
    { label: 'LH  0-5pp  (muy débil)',  min:  0, max:  5 },
    { label: 'LH  5-10pp (moderado)',   min:  5, max: 10 },
    { label: 'LH 10-15pp (fuerte)',     min: 10, max: 15 },
    { label: 'LH 15-20pp (muy fuerte)', min: 15, max: 20 },
    { label: 'LH 20+pp   (extremo)',    min: 20, max: 999 },
  ];

  for (const { label, min, max } of buckets) {
    const b = mkBucket();
    allTrades
      .filter(t => t.isLowerHigh && t.lhMagnitude > min && t.lhMagnitude <= max)
      .forEach(t => addTrade(b, t));
    console.log(` ${label.padEnd(28)} │ ${fmtBucket(b)}`);
  }

  // ─── TABLA 3: Por score CIMA ───────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 3 — CIMA: WR por score (solo trades con lower high)');
  console.log('═'.repeat(W));
  console.log(hdr);
  console.log(sep);

  for (let s = 0; s <= 9; s++) {
    const b = mkBucket();
    allTrades.filter(t => t.isLowerHigh && t.score === s).forEach(t => addTrade(b, t));
    if (b.n > 0) {
      console.log(` ${'Score = ' + s.toString().padEnd(21)} │ ${fmtBucket(b)}`);
    }
  }

  console.log(sep);
  for (let minS = 3; minS <= 7; minS++) {
    const b = mkBucket();
    allTrades.filter(t => t.isLowerHigh && t.score >= minS).forEach(t => addTrade(b, t));
    console.log(` ${'Score ≥ ' + minS.toString() + ' (LH only)'.padEnd(20)} │ ${fmtBucket(b)}`);
  }

  // ─── TABLA 4: SHORT vs LONG separados ─────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 4 — CIMA lower high: SHORT vs LONG');
  console.log('═'.repeat(W));
  console.log(hdr);
  console.log(sep);

  for (const dir of ['SHORT', 'LONG'] as const) {
    const b = mkBucket();
    allTrades.filter(t => t.isLowerHigh && t.dir === dir).forEach(t => addTrade(b, t));
    console.log(` ${'CIMA ' + dir.padEnd(23)} │ ${fmtBucket(b)}`);

    // Por magnitud dentro de cada dirección
    for (const { label, min, max } of buckets.slice(1)) {
      const bb = mkBucket();
      allTrades
        .filter(t => t.isLowerHigh && t.dir === dir && t.lhMagnitude > min && t.lhMagnitude <= max)
        .forEach(t => addTrade(bb, t));
      if (bb.n > 0) {
        console.log(`   ${('  ' + label).padEnd(26)} │ ${fmtBucket(bb)}`);
      }
    }
  }

  // ─── TABLA 5: Por símbolo ──────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 5 — Por símbolo: CIMA lower high (cualquier magnitud)');
  console.log('═'.repeat(W));
  console.log(' Símbolo          │   N LH │ WR LH% │ OOS LH% │ N base │ WR base │ ΔWR');
  console.log(sep);

  const totLh   = mkBucket();
  const totBase = mkBucket();

  for (const sym of SYMBOLS) {
    const trades = bySymbol[sym] ?? [];
    const bLhSym = mkBucket();
    trades.filter(t => t.isLowerHigh).forEach(t => { addTrade(bLhSym, t); addTrade(totLh, t); });
    const bBaseSym = mkBucket();
    trades.forEach(t => { addTrade(bBaseSym, t); addTrade(totBase, t); });

    if (bBaseSym.n === 0) {
      console.log(` ${sym.padEnd(16)} │      0 │    —   │      —  │      0 │     —   │  —`);
      continue;
    }

    const deltaWR = pOosWr(bLhSym) - pOosWr(bBaseSym);
    console.log(
      ` ${sym.padEnd(16)} │ ${String(bLhSym.n).padStart(6)} │ ${(bLhSym.n > 0 ? pWr(bLhSym).toFixed(1) : '—').padStart(6)} │` +
      ` ${(bLhSym.n > 0 ? pOosWr(bLhSym).toFixed(1) : '—').padStart(7)} │` +
      ` ${String(bBaseSym.n).padStart(6)} │ ${pWr(bBaseSym).toFixed(1).padStart(7)} │` +
      ` ${bLhSym.n > 0 ? (deltaWR >= 0 ? '+' : '') + deltaWR.toFixed(1) + 'pp' : '—'}`,
    );
  }

  console.log(sep);
  const deltaWRTot = pOosWr(totLh) - pOosWr(totBase);
  console.log(
    ` ${'TOTAL'.padEnd(16)} │ ${String(totLh.n).padStart(6)} │ ${pWr(totLh).toFixed(1).padStart(6)} │` +
    ` ${pOosWr(totLh).toFixed(1).padStart(7)} │` +
    ` ${String(totBase.n).padStart(6)} │ ${pWr(totBase).toFixed(1).padStart(7)} │` +
    ` ${(deltaWRTot >= 0 ? '+' : '') + deltaWRTot.toFixed(1)}pp`,
  );

  // ─── Resumen ejecutivo ─────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' RESUMEN EJECUTIVO');
  console.log('═'.repeat(W));
  console.log(` Total señales zona [48,62) con S1+drop3pp: ${allTrades.length}`);
  console.log(` Con lower high RSI 1h (CIMA):              ${allTrades.filter(t => t.isLowerHigh).length} (${(allTrades.filter(t => t.isLowerHigh).length / allTrades.length * 100).toFixed(1)}%)`);
  console.log(` Sin lower high (control):                  ${allTrades.filter(t => !t.isLowerHigh).length}`);
  if (bLh.n > 0) {
    console.log(` CIMA OOS WR:   ${pOosWr(bLh).toFixed(1)}%  (baseline: ${pOosWr(bAll).toFixed(1)}%)`);
    console.log(` CIMA Δ vs base: ${(pOosWr(bLh) - pOosWr(bAll) >= 0 ? '+' : '') + (pOosWr(bLh) - pOosWr(bAll)).toFixed(1)}pp`);
  }
  console.log('═'.repeat(W));
}

run().catch(console.error);
