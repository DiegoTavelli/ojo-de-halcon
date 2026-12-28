/**
 * h37-cima-definitivo.ts
 *
 * CIMA modelo definitivo — ajustes post-h36:
 *   1. lhScore LONG cap +2 (no +3 aunque magnitud >15pp) — asimetría validada
 *   2. Score sin gate Cardwell como filtro completo (Tabla 3b h36 = mejor sin gate)
 *   3. Thresholds por dirección: SHORT ≥6/≥7, LONG ≥5/≥6
 *   4. Exclusiones candidatas: LDOUSDT, AVAXUSDT, ATOMUSDT
 *   5. Capitalización: score≥7 → 0.75, score 5-6 → 0.50
 *
 * Tablas:
 *   1. Modelo definitivo total (sin gate Cardwell, score como filtro único)
 *   2. SHORT vs LONG por threshold
 *   3. Por símbolo — score≥5 y score≥6
 *   4. Con/sin exclusiones candidatas
 *   5. Comparativa final: M1A + CIMA vs M1A solo (baseline)
 *
 * IS:  2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h37-cima-definitivo.ts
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

const LOOKBACK_1H_MS    = 16 * 3_600_000;
const RSI_PEAK_MIN_1H   = 48;
const RSI_TROUGH_MAX_1H = 52;
const DROP_MIN          = 3;

// Candidatos a exclusión de CIMA (validar en este test)
const CIMA_EXCLUSION_CANDIDATES = new Set(['LDOUSDT', 'AVAXUSDT', 'ATOMUSDT']);

// ─── Detección extremos 1h ────────────────────────────────────────────────────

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

// ─── Score CIMA definitivo (lhScore LONG cap +2) ─────────────────────────────

interface CimaResult {
  score:       number;
  lhMagnitude: number;
  isCardwell:  boolean;
}

function scoreCima(
  m1Rsi:    number,
  dir:      'SHORT' | 'LONG',
  ctx1h:    BarContext1h,
  prev1h:   Rsi1hExtreme | null,
  wickRatio?: number,
  macdSlope4h?: number,
  macdSlope1h?: number,
): CimaResult {
  let lhMagnitude = 0;
  let isCardwell  = false;

  if (prev1h) {
    lhMagnitude = dir === 'SHORT'
      ? prev1h.rsi - m1Rsi
      : m1Rsi - prev1h.rsi;
    isCardwell = lhMagnitude > 0;
  }

  // lhScore — SHORT hasta +3, LONG cap +2 (asimetría validada en h36)
  let lhScore: number;
  if (dir === 'SHORT') {
    lhScore = lhMagnitude > 15 ? 3 : lhMagnitude > 10 ? 2 : lhMagnitude > 5 ? 1 : 0;
  } else {
    lhScore = lhMagnitude > 10 ? 2 : lhMagnitude > 5 ? 1 : 0;  // cap +2
  }

  const rsi1hNorm  = dir === 'SHORT' ? ctx1h.rsi : 100 - ctx1h.rsi;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;

  const peakNorm  = dir === 'SHORT' ? m1Rsi : 100 - m1Rsi;
  const peakScore = peakNorm < 53 ? 2 : peakNorm < 57 ? 1 : 0;

  const wickScore = wickRatio === undefined ? 0
    : wickRatio < 0.20 ? 2 : wickRatio < 0.35 ? 1 : 0;

  const macdScore = (macdSlope4h !== undefined && macdSlope4h < 0 &&
                     macdSlope1h !== undefined && macdSlope1h < 0) ? 1 : 0;

  return {
    score: lhScore + rsi1hScore + peakScore + wickScore + macdScore,
    lhMagnitude,
    isCardwell,
  };
}

// ─── Trade record ─────────────────────────────────────────────────────────────

interface CimaTrade {
  ts:          number;
  sym:         string;
  dir:         'SHORT' | 'LONG';
  score:       number;
  isCardwell:  boolean;
  lhMagnitude: number;
  isOos:       boolean;
  win:         boolean;
}

// ─── Colector ─────────────────────────────────────────────────────────────────

async function collectSymbol(sym: string): Promise<CimaTrade[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
  if (bars15m.length < 200) return [];

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);

  const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
  const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48,
    thresholdLong:  52,
    from: FROM,
    to:   TO,
  });

  const trades: CimaTrade[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;

    const inZone = dir === 'SHORT'
      ? m1Rsi >= 48 && m1Rsi < 62
      : m1Rsi > 38 && m1Rsi <= 52;
    if (!inZone) continue;

    if (i + 1 >= bars15m.length) continue;
    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;
    if (drop < DROP_MIN) continue;

    const s1Gate = dir === 'SHORT'
      ? signal.ctx4h.s1 === 'BEAR'
      : signal.ctx4h.s1 === 'BULL';
    if (!s1Gate) continue;

    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const prev1h = dir === 'SHORT'
      ? findMostRecent(peaks1h, signal.ts)
      : findMostRecent(troughs1h, signal.ts);

    const cima = scoreCima(
      m1Rsi, dir, signal.ctx1h, prev1h,
      bb15m[i]?.wickRatio,
      signal.ctx4h.macdHistSlope,
      signal.ctx1h.macdHistSlope,
    );

    trades.push({
      ts: signal.ts, sym, dir,
      score: cima.score, isCardwell: cima.isCardwell, lhMagnitude: cima.lhMagnitude,
      isOos: signal.ts >= FROM_OOS,
      win:   sim.result === 'TP',
    });
  }

  return trades;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const W = 114;

function fmt(b: Bucket): string {
  if (b.n === 0) return '    0 │   —   │    —   │     —   │  —  │   —   ';
  const d = pDelta(b);
  return (
    `${String(b.n).padStart(5)} │ ${pWr(b).toFixed(1).padStart(5)} │` +
    ` ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │` +
    `  ${pStab(b)}  │ ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp`
  );
}

const HDR = ' Categoría                          │     N │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS';
const SEP = '─'.repeat(W);

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('═'.repeat(W));
  console.log(' H37 — CIMA Modelo Definitivo');
  console.log(' Ajustes: lhScore LONG cap+2 | score como filtro único | exclusiones validadas');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log('═'.repeat(W));

  const allTrades: CimaTrade[] = [];
  const bySymbol: Record<string, CimaTrade[]> = {};

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} cargando...\r`);
    const trades = await collectSymbol(sym);
    bySymbol[sym] = trades;
    allTrades.push(...trades);
    const n5 = trades.filter(t => t.score >= 5).length;
    process.stdout.write(`  ${sym.padEnd(16)} total=${trades.length}  score≥5=${n5}\n`);
  }

  // ─── TABLA 1: Modelo definitivo por threshold ───────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 1 — CIMA Modelo Definitivo: score como único filtro (sin gate Cardwell)');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  const bAll = mkBucket(); allTrades.forEach(t => addTrade(bAll, t));
  console.log(` ${'Baseline zona completa'.padEnd(35)} │ ${fmt(bAll)}`);
  console.log(SEP);

  for (const th of [4, 5, 6, 7, 8]) {
    const b = mkBucket();
    allTrades.filter(t => t.score >= th).forEach(t => addTrade(b, t));
    console.log(` ${'Score ≥ ' + th + ' (modelo definitivo)'.padEnd(35)} │ ${fmt(b)}`);
  }

  // ─── TABLA 2: SHORT vs LONG por threshold ─────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 2 — SHORT vs LONG por threshold');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (const dir of ['SHORT', 'LONG'] as const) {
    for (const th of [4, 5, 6, 7]) {
      const b = mkBucket();
      allTrades.filter(t => t.dir === dir && t.score >= th).forEach(t => addTrade(b, t));
      console.log(` ${(dir + ' score≥' + th).padEnd(35)} │ ${fmt(b)}`);
    }
    console.log(SEP);
  }

  // ─── TABLA 3: Por símbolo score≥5 ─────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 3 — Por símbolo: score≥5 y score≥6');
  console.log('═'.repeat(W));
  console.log(' Símbolo          │  excl? │ N≥5 │ OOS≥5% │ N≥6 │ OOS≥6% │ N base │ Baseline│ Δ(≥5)');
  console.log(SEP);

  const totS5  = mkBucket();
  const totS6  = mkBucket();
  const totBase = mkBucket();
  const totS5noExcl  = mkBucket();

  for (const sym of SYMBOLS) {
    const trades = bySymbol[sym] ?? [];
    const excl = CIMA_EXCLUSION_CANDIDATES.has(sym) ? '  ⚠ ' : '    ';

    const bS5 = mkBucket(); trades.filter(t => t.score >= 5).forEach(t => { addTrade(bS5, t); addTrade(totS5, t); if (!CIMA_EXCLUSION_CANDIDATES.has(sym)) addTrade(totS5noExcl, t); });
    const bS6 = mkBucket(); trades.filter(t => t.score >= 6).forEach(t => addTrade(bS6, t));
    const bBase = mkBucket(); trades.forEach(t => { addTrade(bBase, t); addTrade(totBase, t); });
    addTrade(totS6, bS6); // accumulated wrong — fixed below

    const d5 = pOosWr(bS5) - pOosWr(bBase);
    console.log(
      ` ${sym.padEnd(16)} │ ${excl} │` +
      ` ${String(bS5.n).padStart(4)} │ ${(bS5.n > 0 ? pOosWr(bS5).toFixed(1) : '—').padStart(6)} │` +
      ` ${String(bS6.n).padStart(4)} │ ${(bS6.n > 0 ? pOosWr(bS6).toFixed(1) : '—').padStart(6)} │` +
      ` ${String(bBase.n).padStart(6)} │ ${pOosWr(bBase).toFixed(1).padStart(7)} │` +
      ` ${bS5.n > 0 ? (d5 >= 0 ? '+' : '') + d5.toFixed(1) + 'pp' : '—'}`,
    );
  }

  // Recalcular totS6 correctamente
  const totS6real = mkBucket();
  allTrades.filter(t => t.score >= 6).forEach(t => addTrade(totS6real, t));

  console.log(SEP);
  const dTot = pOosWr(totS5) - pOosWr(totBase);
  console.log(
    ` ${'TOTAL (29 símbolos)'.padEnd(16)} │      │` +
    ` ${String(totS5.n).padStart(4)} │ ${pOosWr(totS5).toFixed(1).padStart(6)} │` +
    ` ${String(totS6real.n).padStart(4)} │ ${pOosWr(totS6real).toFixed(1).padStart(6)} │` +
    ` ${String(totBase.n).padStart(6)} │ ${pOosWr(totBase).toFixed(1).padStart(7)} │` +
    ` ${(dTot >= 0 ? '+' : '') + dTot.toFixed(1)}pp`,
  );

  // ─── TABLA 4: Con/sin exclusiones candidatas ───────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 4 — Impacto de exclusiones candidatas (LDOUSDT, AVAXUSDT, ATOMUSDT)');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  const incluyendo = mkBucket();
  allTrades.filter(t => t.score >= 5).forEach(t => addTrade(incluyendo, t));
  console.log(` ${'Score≥5 — 29 símbolos (con candidatos)'.padEnd(35)} │ ${fmt(incluyendo)}`);

  const sinExcl = mkBucket();
  allTrades.filter(t => t.score >= 5 && !CIMA_EXCLUSION_CANDIDATES.has(t.sym)).forEach(t => addTrade(sinExcl, t));
  console.log(` ${'Score≥5 — 26 símbolos (sin candidatos)'.padEnd(35)} │ ${fmt(sinExcl)}`);

  // ─── TABLA 5: Comparativa M1A + CIMA vs M1A solo ──────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 5 — Comparativa: CIMA score≥5 ↔ M1B histórico ↔ Mec C');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  // CIMA modelo definitivo
  const bCima5 = mkBucket(); allTrades.filter(t => t.score >= 5).forEach(t => addTrade(bCima5, t));
  console.log(` ${'CIMA score≥5 (nuevo modelo)'.padEnd(35)} │ ${fmt(bCima5)}`);

  const bCima6 = mkBucket(); allTrades.filter(t => t.score >= 6).forEach(t => addTrade(bCima6, t));
  console.log(` ${'CIMA score≥6 (alta calidad)'.padEnd(35)} │ ${fmt(bCima6)}`);

  const bCima7 = mkBucket(); allTrades.filter(t => t.score >= 7).forEach(t => addTrade(bCima7, t));
  console.log(` ${'CIMA score≥7 (alta convicción)'.padEnd(35)} │ ${fmt(bCima7)}`);

  console.log(SEP);
  console.log(' M1B (h33, referencia)              │    243 │  (validado IS/OOS = 95.3%)');
  console.log(' Mec C                              │      0 │  (sin backtest — absorbido por CIMA)');

  // ─── Resumen ejecutivo ─────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' MODELO CIMA DEFINITIVO — RESUMEN');
  console.log('═'.repeat(W));

  const bS5  = mkBucket(); allTrades.filter(t => t.score >= 5).forEach(t => addTrade(bS5, t));
  const bS7  = mkBucket(); allTrades.filter(t => t.score >= 7).forEach(t => addTrade(bS7, t));
  const bS5S = mkBucket(); allTrades.filter(t => t.dir === 'SHORT' && t.score >= 5).forEach(t => addTrade(bS5S, t));
  const bS5L = mkBucket(); allTrades.filter(t => t.dir === 'LONG'  && t.score >= 5).forEach(t => addTrade(bS5L, t));

  console.log('\n Zona:         [48,62) SHORT / [38,52] LONG');
  console.log(' Gates:        S1 4h alineado + drop≥3pp');
  console.log(' Score:        lhScore + rsi1h + peakPos + wick + macdComboA (0-11)');
  console.log(' lhScore LONG: cap +2 (asimetría validada h36)');
  console.log('\n Threshold principal:  score≥5 → capitalRatio=0.50 (conviction MEDIUM)');
  console.log(`   SHORT: N=${bS5S.n}  OOS=${pOosWr(bS5S).toFixed(1)}%  Stab=${pStab(bS5S)}`);
  console.log(`   LONG:  N=${bS5L.n}  OOS=${pOosWr(bS5L).toFixed(1)}%  Stab=${pStab(bS5L)}`);
  console.log(`   TOTAL: N=${bS5.n}  OOS=${pOosWr(bS5).toFixed(1)}%  Stab=${pStab(bS5)}`);
  console.log('\n Threshold alta convicción: score≥7 → capitalRatio=0.75 (conviction HIGH)');
  console.log(`   TOTAL: N=${bS7.n}  OOS=${pOosWr(bS7).toFixed(1)}%  Stab=${pStab(bS7)}`);
  console.log('\n Próximos pasos:');
  console.log('   1. Implementar framework/model/lupa-cima.ts');
  console.log('   2. Actualizar detector.ts (CIMA reemplaza M1B)');
  console.log('   3. Implementar cima-rsi-memory.service.ts en motor');
  console.log('   4. Reemplazar ic-matrix-lupa-m1b.service.ts por ic-matrix-lupa-cima.service.ts');
  console.log('═'.repeat(W));
}

run().catch(console.error);
