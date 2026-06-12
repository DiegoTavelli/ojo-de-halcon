/**
 * h36-cima-bidireccional.ts
 *
 * CIMA completo: SHORT (lower high RSI 1h) + LONG (higher low RSI 1h)
 *
 * Cardwell 1994:
 *   SHORT → Negative Reversal:  RSI 15m pico < pico 1h previo  → distribución débil
 *   LONG  → Positive Reversal:  RSI 15m trough > trough 1h previo → acumulación activa
 *
 * Score adaptado del Lupa M1B (misma arquitectura, barsSinceFlip → lhMagnitude):
 *   lhMagnitude   >15pp→+3 | >10pp→+2 | >5pp→+1
 *   rsi1h         ≤40→+3  | ≤45→+2  | ≤50→+1  | ≤55→+0  (normalizado por dir)
 *   peakPos       <53→+2  | <57→+1              (normalizado por dir)
 *   wick          <0.20→+2 | <0.35→+1
 *   macdComboA    slope4h<0 AND slope1h<0→+1
 *   Total 0-12, umbrales candidatos: ≥4 / ≥5 / ≥6 / ≥7
 *
 * Tablas:
 *   1. Baseline zona [48,62)/[38,52] vs CIMA lower/higher high
 *   2. SHORT + LONG por magnitud (0-5 / 5-10 / 10-15 / 15-20 / 20+pp)
 *   3. Score compuesto: por valor y por threshold ≥N
 *   4. SHORT vs LONG separados
 *   5. Por símbolo
 *
 * IS:  2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h36-cima-bidireccional.ts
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

const LOOKBACK_1H_MS  = 16 * 3_600_000;  // ventana máxima hacia atrás para pico/trough 1h
const RSI_PEAK_MIN_1H = 48;              // mínimo RSI para considerar un máximo local 1h (SHORT)
const RSI_TROUGH_MAX_1H = 52;           // máximo RSI para considerar un mínimo local 1h (LONG)
const DROP_MIN = 3;                      // drop mínimo confirmación 15m

// ─── Detección picos y troughs 1h ────────────────────────────────────────────

interface Rsi1hExtreme { ts: number; rsi: number; }

function build1hRsiPeaks(bars1h: Array<{ts: number}>, rsi1h: number[]): Rsi1hExtreme[] {
  const out: Rsi1hExtreme[] = [];
  for (let i = 1; i < bars1h.length - 1; i++) {
    if (isNaN(rsi1h[i])) continue;
    if (rsi1h[i] > rsi1h[i-1] && rsi1h[i] > rsi1h[i+1] && rsi1h[i] >= RSI_PEAK_MIN_1H)
      out.push({ ts: bars1h[i].ts, rsi: rsi1h[i] });
  }
  return out;
}

function build1hRsiTroughs(bars1h: Array<{ts: number}>, rsi1h: number[]): Rsi1hExtreme[] {
  const out: Rsi1hExtreme[] = [];
  for (let i = 1; i < bars1h.length - 1; i++) {
    if (isNaN(rsi1h[i])) continue;
    if (rsi1h[i] < rsi1h[i-1] && rsi1h[i] < rsi1h[i+1] && rsi1h[i] <= RSI_TROUGH_MAX_1H)
      out.push({ ts: bars1h[i].ts, rsi: rsi1h[i] });
  }
  return out;
}

function findMostRecent(arr: Rsi1hExtreme[], signalTs: number): Rsi1hExtreme | null {
  const cutoff = signalTs - LOOKBACK_1H_MS;
  let best: Rsi1hExtreme | null = null;
  for (const p of arr) {
    if (p.ts < signalTs && p.ts >= cutoff)
      if (!best || p.ts > best.ts) best = p;
  }
  return best;
}

// ─── Score CIMA (inspirado en Lupa M1B) ──────────────────────────────────────

interface CimaResult {
  isCardwell:   boolean;   // hay patrón (lower high SHORT / higher low LONG)
  lhMagnitude:  number;    // pp de diferencia; 0 si no hay patrón
  score:        number;    // 0-12
}

function scoreCima(
  m1Rsi:    number,
  dir:      'SHORT' | 'LONG',
  ctx1h:    BarContext1h,
  prev1h:   Rsi1hExtreme | null,   // peak (SHORT) o trough (LONG) previo
  wickRatio?: number,
  macdSlope4h?: number,
  macdSlope1h?: number,
): CimaResult {
  // ── Detección Cardwell y lhMagnitude
  let lhMagnitude = 0;
  let isCardwell  = false;

  if (prev1h) {
    // SHORT: lower high → prevPeak.rsi > m1Rsi
    // LONG:  higher low → prevTrough.rsi < m1Rsi
    lhMagnitude = dir === 'SHORT'
      ? prev1h.rsi - m1Rsi       // positivo si current < prev (lower high)
      : m1Rsi - prev1h.rsi;      // positivo si current > prev (higher low)
    isCardwell = lhMagnitude > 0;
  }

  // ── lhScore (reemplaza barsSinceFlip del Lupa M1B)
  const lhScore = lhMagnitude > 15 ? 3 : lhMagnitude > 10 ? 2 : lhMagnitude > 5 ? 1 : 0;

  // ── RSI 1h normalizado (mismo que Lupa M1B)
  const rsi1hNorm = dir === 'SHORT' ? ctx1h.rsi : 100 - ctx1h.rsi;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;

  // ── Posición del pico en la zona [48,62) normalizada
  const peakNorm  = dir === 'SHORT' ? m1Rsi : 100 - m1Rsi;
  const peakScore = peakNorm < 53 ? 2 : peakNorm < 57 ? 1 : 0;

  // ── Wick
  let wickScore = 0;
  if (wickRatio !== undefined)
    wickScore = wickRatio < 0.20 ? 2 : wickRatio < 0.35 ? 1 : 0;

  // ── MACD combo (mismo que Lupa M1B)
  const macdScore = (
    macdSlope4h !== undefined && macdSlope4h < 0 &&
    macdSlope1h !== undefined && macdSlope1h < 0
  ) ? 1 : 0;

  const score = lhScore + rsi1hScore + peakScore + wickScore + macdScore;
  return { isCardwell, lhMagnitude, score };
}

// ─── Trade record ─────────────────────────────────────────────────────────────

interface CimaTrade {
  ts:          number;
  sym:         string;
  dir:         'SHORT' | 'LONG';
  m1Rsi:       number;
  isCardwell:  boolean;
  lhMagnitude: number;
  score:       number;
  isOos:       boolean;
  win:         boolean;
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

  // Extremos 1h separados por dirección
  const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);    // SHORT
  const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);  // LONG

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48,
    thresholdLong:  52,
    from: FROM,
    to:   TO,
  });

  const trades: CimaTrade[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;

    // Zona CIMA
    const inZone = dir === 'SHORT'
      ? m1Rsi >= 48 && m1Rsi < 62
      : m1Rsi > 38 && m1Rsi <= 52;
    if (!inZone) continue;

    if (i + 1 >= bars15m.length) continue;
    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;
    if (drop < DROP_MIN) continue;

    // S1 4h alineado
    const s1Gate = dir === 'SHORT'
      ? signal.ctx4h.s1 === 'BEAR'
      : signal.ctx4h.s1 === 'BULL';
    if (!s1Gate) continue;

    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    // Buscar extremo 1h previo según dirección
    const prev1h = dir === 'SHORT'
      ? findMostRecent(peaks1h, signal.ts)
      : findMostRecent(troughs1h, signal.ts);

    const bbEntry   = bb15m[i];
    const wickRatio = bbEntry?.wickRatio;

    const cima = scoreCima(
      m1Rsi, dir, signal.ctx1h, prev1h,
      wickRatio,
      signal.ctx4h.macdHistSlope,
      signal.ctx1h.macdHistSlope,
    );

    trades.push({
      ts: signal.ts, sym, dir, m1Rsi,
      isCardwell:  cima.isCardwell,
      lhMagnitude: cima.lhMagnitude,
      score:       cima.score,
      isOos:       signal.ts >= FROM_OOS,
      win:         sim.result === 'TP',
    });
  }

  return trades;
}

// ─── Print helpers ────────────────────────────────────────────────────────────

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

const HDR = ' Categoría                        │     N │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS';
const SEP = '─'.repeat(W);

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('═'.repeat(W));
  console.log(' H36 — CIMA Bidireccional: Cardwell Negative/Positive Reversal');
  console.log(' SHORT: lower high RSI 1h | LONG: higher low RSI 1h (simétrico)');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log('═'.repeat(W));

  const allTrades: CimaTrade[] = [];
  const bySymbol: Record<string, CimaTrade[]> = {};

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} cargando...\r`);
    const trades = await collectSymbol(sym);
    bySymbol[sym] = trades;
    allTrades.push(...trades);
    const cS = trades.filter(t => t.dir === 'SHORT' && t.isCardwell).length;
    const cL = trades.filter(t => t.dir === 'LONG'  && t.isCardwell).length;
    process.stdout.write(`  ${sym.padEnd(16)} SHORT_C=${cS}  LONG_C=${cL}  total=${trades.length}\n`);
  }

  const carda = allTrades.filter(t => t.isCardwell);

  // ─── TABLA 1: Baseline vs Cardwell ─────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 1 — Baseline zona vs CIMA Cardwell (SHORT + LONG combinados)');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  const bAll = mkBucket(); allTrades.forEach(t => addTrade(bAll, t));
  console.log(` ${'TOTAL zona [48,62)/[38,52]'.padEnd(33)} │ ${fmt(bAll)}`);

  const bCarda = mkBucket(); carda.forEach(t => addTrade(bCarda, t));
  console.log(` ${'CIMA Cardwell (con patrón)'.padEnd(33)} │ ${fmt(bCarda)}`);

  const bNoCarda = mkBucket(); allTrades.filter(t => !t.isCardwell).forEach(t => addTrade(bNoCarda, t));
  console.log(` ${'Sin patrón Cardwell (control)'.padEnd(33)} │ ${fmt(bNoCarda)}`);

  // ─── TABLA 2: Por magnitud SHORT y LONG ────────────────────────────────────

  const magnitudes = [
    { label: 'LH  0-5pp  (inicio)',      min:  0, max:  5 },
    { label: 'LH  5-10pp (moderado)',    min:  5, max: 10 },
    { label: 'LH 10-15pp (fuerte)',      min: 10, max: 15 },
    { label: 'LH 15-20pp (muy fuerte)', min: 15, max: 20 },
    { label: 'LH 20+pp   (extremo)',    min: 20, max: 999 },
  ];

  for (const dir of ['SHORT', 'LONG'] as const) {
    console.log('\n' + '═'.repeat(W));
    console.log(` TABLA 2${dir === 'LONG' ? 'b' : 'a'} — CIMA ${dir}: por magnitud del patrón Cardwell`);
    console.log('═'.repeat(W));
    console.log(HDR);
    console.log(SEP);

    const bDir = mkBucket();
    allTrades.filter(t => t.dir === dir).forEach(t => addTrade(bDir, t));
    console.log(` ${'Baseline ' + dir.padEnd(24)} │ ${fmt(bDir)}`);

    const bCardaDir = mkBucket();
    carda.filter(t => t.dir === dir).forEach(t => addTrade(bCardaDir, t));
    console.log(` ${'Cardwell ' + dir.padEnd(24)} │ ${fmt(bCardaDir)}`);
    console.log(SEP);

    for (const { label, min, max } of magnitudes) {
      const b = mkBucket();
      carda.filter(t => t.dir === dir && t.lhMagnitude > min && t.lhMagnitude <= max)
           .forEach(t => addTrade(b, t));
      console.log(` ${label.padEnd(33)} │ ${fmt(b)}`);
    }
  }

  // ─── TABLA 3: Score compuesto (combinado SHORT+LONG) ──────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 3 — Score CIMA (Lupa adaptado): solo trades con patrón Cardwell');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (let s = 0; s <= 11; s++) {
    const b = mkBucket();
    carda.filter(t => t.score === s).forEach(t => addTrade(b, t));
    if (b.n > 0)
      console.log(` ${'Score = ' + s.toString().padEnd(25)} │ ${fmt(b)}`);
  }

  console.log(SEP);
  for (const th of [3, 4, 5, 6, 7, 8]) {
    const b = mkBucket();
    carda.filter(t => t.score >= th).forEach(t => addTrade(b, t));
    console.log(` ${'Score ≥ ' + th + ' + Cardwell'.padEnd(25)} │ ${fmt(b)}`);
  }

  // ─── TABLA 3b: Score sin restricción Cardwell (score actúa como gate) ──────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 3b — Score ≥ N sin restricción Cardwell (score como filtro total)');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (const th of [3, 4, 5, 6, 7]) {
    const b = mkBucket();
    allTrades.filter(t => t.score >= th).forEach(t => addTrade(b, t));
    console.log(` ${'Score ≥ ' + th + ' (todos)'.padEnd(25)} │ ${fmt(b)}`);
  }

  // ─── TABLA 4: SHORT vs LONG con score ─────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 4 — CIMA Cardwell SHORT vs LONG con score ≥ 5');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (const dir of ['SHORT', 'LONG'] as const) {
    for (const th of [4, 5, 6, 7]) {
      const b = mkBucket();
      carda.filter(t => t.dir === dir && t.score >= th).forEach(t => addTrade(b, t));
      console.log(` ${(dir + ' score≥' + th).padEnd(33)} │ ${fmt(b)}`);
    }
    console.log(SEP);
  }

  // ─── TABLA 5: Por símbolo ─────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 5 — Por símbolo: CIMA Cardwell score≥5');
  console.log('═'.repeat(W));
  console.log(' Símbolo          │  N S≥5 │ WR S≥5 │ OOS S≥5 │ N base │ WR base │ Δ OOS');
  console.log(SEP);

  const totS5  = mkBucket();
  const totBase2 = mkBucket();

  for (const sym of SYMBOLS) {
    const trades = bySymbol[sym] ?? [];
    const bS5 = mkBucket();
    trades.filter(t => t.isCardwell && t.score >= 5).forEach(t => { addTrade(bS5, t); addTrade(totS5, t); });
    const bBase2 = mkBucket();
    trades.forEach(t => { addTrade(bBase2, t); addTrade(totBase2, t); });

    if (bBase2.n === 0) continue;

    const d = pOosWr(bS5) - pOosWr(bBase2);
    console.log(
      ` ${sym.padEnd(16)} │ ${String(bS5.n).padStart(6)} │ ${(bS5.n > 0 ? pWr(bS5).toFixed(1) : '—').padStart(6)} │` +
      ` ${(bS5.n > 0 ? pOosWr(bS5).toFixed(1) : '—').padStart(7)} │` +
      ` ${String(bBase2.n).padStart(6)} │ ${pWr(bBase2).toFixed(1).padStart(7)} │` +
      ` ${bS5.n > 0 ? (d >= 0 ? '+' : '') + d.toFixed(1) + 'pp' : '—'}`,
    );
  }

  console.log(SEP);
  const dTot = pOosWr(totS5) - pOosWr(totBase2);
  console.log(
    ` ${'TOTAL'.padEnd(16)} │ ${String(totS5.n).padStart(6)} │ ${pWr(totS5).toFixed(1).padStart(6)} │` +
    ` ${pOosWr(totS5).toFixed(1).padStart(7)} │` +
    ` ${String(totBase2.n).padStart(6)} │ ${pWr(totBase2).toFixed(1).padStart(7)} │` +
    ` ${(dTot >= 0 ? '+' : '') + dTot.toFixed(1)}pp`,
  );

  // ─── Resumen ejecutivo ─────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' RESUMEN EJECUTIVO');
  console.log('═'.repeat(W));

  const nShort = allTrades.filter(t => t.dir === 'SHORT').length;
  const nLong  = allTrades.filter(t => t.dir === 'LONG').length;
  const nShortC = carda.filter(t => t.dir === 'SHORT').length;
  const nLongC  = carda.filter(t => t.dir === 'LONG').length;

  console.log(` Zona total: SHORT=${nShort}  LONG=${nLong}`);
  console.log(` Cardwell:   SHORT=${nShortC} (${(nShortC/nShort*100).toFixed(1)}%)  LONG=${nLongC} (${nLong > 0 ? (nLongC/nLong*100).toFixed(1) : '—'}%)`);

  const bS5Short = mkBucket(); carda.filter(t => t.dir === 'SHORT' && t.score >= 5).forEach(t => addTrade(bS5Short, t));
  const bS5Long  = mkBucket(); carda.filter(t => t.dir === 'LONG'  && t.score >= 5).forEach(t => addTrade(bS5Long, t));
  const bS5All   = mkBucket(); carda.filter(t => t.score >= 5).forEach(t => addTrade(bS5All, t));

  console.log(`\n Score ≥ 5 + Cardwell:`);
  console.log(`   SHORT:  N=${bS5Short.n}  OOS=${pOosWr(bS5Short).toFixed(1)}%  Stab=${pStab(bS5Short)}`);
  console.log(`   LONG:   N=${bS5Long.n}  OOS=${pOosWr(bS5Long).toFixed(1)}%  Stab=${pStab(bS5Long)}`);
  console.log(`   TOTAL:  N=${bS5All.n}  OOS=${pOosWr(bS5All).toFixed(1)}%  Stab=${pStab(bS5All)}`);
  console.log('═'.repeat(W));
}

run().catch(console.error);
