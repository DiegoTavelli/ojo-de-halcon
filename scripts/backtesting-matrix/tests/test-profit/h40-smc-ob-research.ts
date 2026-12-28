/**
 * h40-smc-ob-research.ts
 *
 * Investiga si las Order Blocks SMC (15m) tienen correlación con el outcome de
 * las entradas M1A y CIMA del IC Matrix. Objetivo: saber si agregar OB como factor
 * de Lupa o gate de inhibición mejora el WR.
 *
 * Modelo productivo completo: M1A (score≥7) + CIMA (score≥5)
 *
 * Variables SMC calculadas por trade (al momento del pico M1):
 *   demandObDist    — distancia % al demand OB (bullish) más cercano DEBAJO del entry
 *                     (para SHORT: soporte que podría frenar la caída antes del TP)
 *   supplyObDist    — distancia % al supply OB (bearish) más cercano ENCIMA del entry
 *                     (para SHORT: resistencia que el precio no debería superar)
 *   demandObFresh   — el demand OB fue tocado en las últimas 5 velas 15m (bool)
 *   obBlocksTP      — demandObDist < tp_pct (el OB está entre entry y TP)
 *   internalDemandDist  — igual pero usando OBs internos (size=5, más granulares)
 *   noActiveOB      — no hay demand OB activo debajo del entry
 *
 * Salida:
 *   1. Baseline M1A+CIMA IS+OOS
 *   2. WR por bucket de demandObDist (0-0.5%, 0.5-1%, 1-2%, 2-5%, >5%, sin OB)
 *   3. obBlocksTP: WR cuando OB bloquea TP vs cuando el camino está libre
 *   4. demandObFresh: WR cuando OB fue tocado recientemente vs no (hipótesis CIMA)
 *   5. Matriz de correlación numérica: cada variable vs outcome
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h40-smc-ob-research.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { buildBar15mIndicators, extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcAtrRatio } from '../../framework/indicators/index';
import { detectM1A, detectCimaProd } from '../../framework/model/detector';
import { calcSmc } from '../../../motor/src/smc/smc-engine';
import { SYMBOLS } from '../../framework/model/symbols';
import type { BarContext4h } from '../../framework/data/context-builder';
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
const M1A_THRESHOLD  = 7;
// CIMA V2: no hay threshold de score — entra siempre que pase gates (drop≥5, S1, slope).
// Score máx = 4 (rsi1hScore 0-3 + drop1Score 0-1). capitalRatio según score.

// Cuántas velas 15m pasar al SMC engine (300 = 75h de warmup)
const SMC_LOOKBACK = 300;
// Cuántas velas 15m hacia atrás mirar para "OB fresh" (tocado recientemente)
const OB_FRESH_BARS = 5;

// ─── Trade extendido con features SMC ────────────────────────────────────────

interface ObTrade extends ModelTrade {
  tp_pct:             number;
  demandObDist:       number;   // % entry → demand OB debajo (NaN si no hay)
  supplyObDist:       number;   // % demand OB encima → entry (NaN si no hay)
  demandObFresh:      boolean;  // demand OB tocado en últimas 5 velas
  obBlocksTP:         boolean;  // demandObDist < tp_pct (OB entre entry y TP)
  internalDemandDist: number;   // distancia al demand OB interno (size=5) (NaN si no hay)
  noActiveOB:         boolean;  // no hay demand OB activo
}

// ─── Mapeo de candle del fetcher → candle del SMC engine ─────────────────────

function toSmcCandle(b: { ts: number; o: number; h: number; l: number; c: number }) {
  return { time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c };
}

// ─── Calcular features OB SMC para una señal ─────────────────────────────────

function calcObFeatures(
  dir: 'SHORT' | 'LONG',
  i: number,
  bars15m: Array<{ ts: number; o: number; h: number; l: number; c: number }>,
  tp_pct: number,
): Pick<ObTrade, 'demandObDist' | 'supplyObDist' | 'demandObFresh' | 'obBlocksTP' | 'internalDemandDist' | 'noActiveOB'> {
  let demandObDist       = NaN;
  let supplyObDist       = NaN;
  let demandObFresh      = false;
  let obBlocksTP         = false;
  let internalDemandDist = NaN;
  let noActiveOB         = true;

  try {
    const startIdx = Math.max(0, i - SMC_LOOKBACK + 1);
    const smcBars  = bars15m.slice(startIdx, i + 1).map(toSmcCandle);
    const smcResult = calcSmc(smcBars, 50, 5);

    if (dir === 'SHORT') {
      const nearDemand = smcResult.nearestBullishOB;
      if (nearDemand && nearDemand.distPct > 0) {
        demandObDist = nearDemand.distPct;
        noActiveOB   = false;
        obBlocksTP   = demandObDist < tp_pct;
        const recentBars = bars15m.slice(Math.max(0, i - OB_FRESH_BARS), i + 1);
        demandObFresh = recentBars.some(b => b.l <= nearDemand.high * 1.003);
      }
      const nearSupply = smcResult.nearestBearishOB;
      if (nearSupply && nearSupply.distPct < 0) {
        supplyObDist = Math.abs(nearSupply.distPct);
      }
      const nearInternal = smcResult.internalOrderBlocks
        .filter(ob => ob.bias === 'BULLISH')
        .sort((a, b) => a.distPct - b.distPct)
        .find(ob => ob.distPct > 0);
      if (nearInternal) internalDemandDist = nearInternal.distPct;

    } else {
      const nearSupply = smcResult.nearestBearishOB;
      if (nearSupply && nearSupply.distPct < 0) {
        demandObDist = Math.abs(nearSupply.distPct);
        noActiveOB   = false;
        obBlocksTP   = demandObDist < tp_pct;
        const recentBars = bars15m.slice(Math.max(0, i - OB_FRESH_BARS), i + 1);
        demandObFresh = recentBars.some(b => b.h >= nearSupply.low * 0.997);
      }
      const nearDemand = smcResult.nearestBullishOB;
      if (nearDemand && nearDemand.distPct > 0) {
        supplyObDist = nearDemand.distPct;
      }
      const nearInternal = smcResult.internalOrderBlocks
        .filter(ob => ob.bias === 'BEARISH')
        .sort((a, b) => Math.abs(a.distPct) - Math.abs(b.distPct))
        .find(ob => ob.distPct < 0);
      if (nearInternal) internalDemandDist = Math.abs(nearInternal.distPct);
    }
  } catch {
    // SMC falla con pocas velas — usar NaN
  }

  return { demandObDist, supplyObDist, demandObFresh, obBlocksTP, internalDemandDist, noActiveOB };
}

// ─── Colector por símbolo ─────────────────────────────────────────────────────

async function collectSymbol(sym: string): Promise<ObTrade[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 10 * 3600_000, TO, false);
  if (bars15m.length < SMC_LOOKBACK + 50) return [];

  const map4h  = build4hContextMap(bars4h);
  const map1h  = build1hContextMap(bars1h);

  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);
  const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatioArr = calcAtrRatio(atr4hArr);
  const bars4hTs    = bars4h.map(b => b.ts);
  const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as string);

  // slope RSI 1h: diferencia RSI1h[now] - RSI1h[now-4h] para el gate CIMA (h39)
  // Usada en detectCimaProd — se calcula por señal en el loop de abajo.

  // threshold 52/48 captura M1A (≥60/≤40) y CIMA ([48,62)/[38,52]) en una sola pasada
  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 52,
    thresholdLong:  48,
    from: FROM,
    to:   TO,
  });

  const trades: ObTrade[] = [];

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
    const tp_pct = sim.tp_pct ?? 0;

    // ── Intentar M1A (pico ≥60 SHORT / ≤40 LONG) ─────────────────────────────
    if ((dir === 'SHORT' && m1Rsi >= 60) || (dir === 'LONG' && m1Rsi <= 40)) {
      const features = extractFeatures(signal, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h, bars4hTs);
      if (!features) continue;

      const m1aResult = detectM1A(signal, features, drop);
      if (m1aResult && m1aResult.fires && m1aResult.score >= M1A_THRESHOLD) {
        const ob = calcObFeatures(dir, i, bars15m, tp_pct);
        trades.push({
          ts: signal.ts, sym, dir,
          mechanism:    'M1A',
          score:        m1aResult.score,
          capitalRatio: m1aResult.capitalRatio,
          conviction:   m1aResult.conviction,
          isOos, win,
          validated:    m1aResult.validated,
          tp_pct,
          ...ob,
        });
      }
      continue;  // pico M1A no puede ser CIMA a la vez
    }

    // ── Intentar CIMA (pico [48,62) SHORT / [38,52] LONG) ────────────────────
    // Gate slope RSI 1h: RSI1h[ahora] - RSI1h[hace 4h] — como en producción (h39)
    const signalTs  = signal.ts;
    const slotMs    = 4 * 3_600_000;
    let idxNow = -1, idxPrev = -1;
    for (let j = bars1h.length - 1; j >= 0; j--) {
      if (idxNow === -1 && bars1h[j].ts <= signalTs) idxNow = j;
      if (idxNow !== -1 && bars1h[j].ts <= signalTs - slotMs) { idxPrev = j; break; }
    }
    const rsi1hSlope4h = (idxNow >= 0 && idxPrev >= 0)
      ? rsi1hArr[idxNow] - rsi1hArr[idxPrev]
      : undefined;

    const cimaResult = detectCimaProd(signal, drop, rsi1hSlope4h);
    if (!cimaResult || !cimaResult.fires) continue;

    const ob = calcObFeatures(dir, i, bars15m, tp_pct);
    trades.push({
      ts: signal.ts, sym, dir,
      mechanism:    'CIMA',
      score:        cimaResult.score,
      capitalRatio: cimaResult.capitalRatio,
      conviction:   cimaResult.conviction,
      isOos, win,
      validated:    cimaResult.validated,
      tp_pct,
      ...ob,
    });
  }

  return trades;
}

// ─── Correlación de Pearson entre variable numérica y outcome (0/1) ──────────

function pearson(vals: number[], outcomes: number[]): number {
  const n = vals.length;
  if (n < 3) return NaN;
  const mx = vals.reduce((a, b) => a + b, 0) / n;
  const my = outcomes.reduce((a, b) => a + b, 0) / n;
  let num = 0, dxSq = 0, dySq = 0;
  for (let i = 0; i < n; i++) {
    const dx = vals[i] - mx;
    const dy = outcomes[i] - my;
    num  += dx * dy;
    dxSq += dx * dx;
    dySq += dy * dy;
  }
  const denom = Math.sqrt(dxSq * dySq);
  return denom === 0 ? 0 : num / denom;
}

// ─── Helpers de formato ───────────────────────────────────────────────────────

const W = 130;

function fmt(b: Bucket): string {
  if (b.n === 0) return '    0 │   —   │    —   │     —   │  —  │   —   ';
  const d = pDelta(b);
  return (
    `${String(b.n).padStart(5)} │ ${pWr(b).toFixed(1).padStart(5)} │` +
    ` ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │` +
    `  ${pStab(b)}  │ ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp`
  );
}

const HDR = ' Variante                                              │     N │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS';
const SEP = '─'.repeat(W);

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('═'.repeat(W));
  console.log(' H40 — SMC Order Block Research: correlación OB 15m con outcome IC Matrix M1A+CIMA');
  console.log(' Variables: demandObDist, supplyObDist, obBlocksTP, demandObFresh, internalOBDist');
  console.log(` Baseline: M1A score≥${M1A_THRESHOLD} + CIMA (gates: drop≥5, S1, slope1h) | IS: 2024-06→2025-06 | OOS: 2025-06→hoy`);
  console.log('═'.repeat(W));

  const allTrades: ObTrade[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} cargando...\r`);
    const trades = await collectSymbol(sym);
    allTrades.push(...trades);
    const withOB = trades.filter(t => !t.noActiveOB).length;
    const m1aN   = trades.filter(t => t.mechanism === 'M1A').length;
    const cimaN  = trades.filter(t => t.mechanism === 'CIMA').length;
    process.stdout.write(`  ${sym.padEnd(16)} n=${trades.length} (M1A=${m1aN} CIMA=${cimaN}) conOB=${withOB}\n`);
  }

  const total    = allTrades.length;
  const m1aTrades  = allTrades.filter(t => t.mechanism === 'M1A');
  const cimaTrades = allTrades.filter(t => t.mechanism === 'CIMA');
  console.log(`\nTotal: ${total} (M1A=${m1aTrades.length} CIMA=${cimaTrades.length})\n`);

  // ─── 1. BASELINE por mecanismo ────────────────────────────────────────────

  console.log('═'.repeat(W));
  console.log(' 1. BASELINE — por mecanismo');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  const bAll  = mkBucket();
  const bM1A  = mkBucket();
  const bCima = mkBucket();
  allTrades.forEach(t => addTrade(bAll, t));
  m1aTrades.forEach(t => addTrade(bM1A, t));
  cimaTrades.forEach(t => addTrade(bCima, t));
  console.log(` TODOS (M1A+CIMA)${''.padEnd(35)}  │ ${fmt(bAll)}`);
  console.log(` M1A  score≥${M1A_THRESHOLD}${''.padEnd(39)}  │ ${fmt(bM1A)}`);
  console.log(` CIMA (gates prod)${''.padEnd(34)}  │ ${fmt(bCima)}`);

  // ─── 2. DEMAND OB DIST — buckets ──────────────────────────────────────────

  const printObBuckets = (label: string, subset: ObTrade[]) => {
    console.log('\n' + '═'.repeat(W));
    console.log(` 2. demandObDist — ${label}`);
    console.log('    Para SHORT: OB cerca debajo = soporte que puede frenar la caída antes del TP');
    console.log('═'.repeat(W));
    console.log(HDR);
    console.log(SEP);

    const obDistBuckets = [
      { label: 'sin demand OB activo',     filter: (t: ObTrade) => t.noActiveOB },
      { label: 'dist < 0.5%  (muy cerca)', filter: (t: ObTrade) => !t.noActiveOB && t.demandObDist < 0.5 },
      { label: 'dist 0.5-1.0%',            filter: (t: ObTrade) => !t.noActiveOB && t.demandObDist >= 0.5 && t.demandObDist < 1.0 },
      { label: 'dist 1.0-2.0%',            filter: (t: ObTrade) => !t.noActiveOB && t.demandObDist >= 1.0 && t.demandObDist < 2.0 },
      { label: 'dist 2.0-5.0%',            filter: (t: ObTrade) => !t.noActiveOB && t.demandObDist >= 2.0 && t.demandObDist < 5.0 },
      { label: 'dist ≥ 5.0%  (libre)',     filter: (t: ObTrade) => !t.noActiveOB && t.demandObDist >= 5.0 },
    ];

    for (const { label: lbl, filter } of obDistBuckets) {
      const b = mkBucket();
      subset.filter(filter).forEach(t => addTrade(b, t));
      console.log(` ${lbl.padEnd(52)} │ ${fmt(b)}`);
    }
  };

  printObBuckets('TODOS (M1A+CIMA)', allTrades);
  printObBuckets('Solo M1A',         m1aTrades);
  printObBuckets('Solo CIMA',        cimaTrades);

  // ─── 3. OB BLOCKS TP ──────────────────────────────────────────────────────

  const printObBlocksTP = (label: string, subset: ObTrade[]) => {
    console.log('\n' + '═'.repeat(W));
    console.log(` 3. obBlocksTP — ${label}`);
    console.log('    Si true: el soporte está en el camino antes de que se llegue al TP');
    console.log('═'.repeat(W));
    console.log(HDR);
    console.log(SEP);

    const bBlocked = mkBucket();
    const bFree    = mkBucket();
    const bNoOb    = mkBucket();
    subset.forEach(t => {
      if (t.noActiveOB)     addTrade(bNoOb, t);
      else if (t.obBlocksTP) addTrade(bBlocked, t);
      else                   addTrade(bFree, t);
    });
    console.log(` OB bloquea TP (dist < tp_pct)${''.padEnd(22)}  │ ${fmt(bBlocked)}`);
    console.log(` Camino libre  (dist ≥ tp_pct)${''.padEnd(22)}  │ ${fmt(bFree)}`);
    console.log(` Sin OB activo${''.padEnd(38)}  │ ${fmt(bNoOb)}`);
  };

  printObBlocksTP('TODOS (M1A+CIMA)', allTrades);
  printObBlocksTP('Solo CIMA — hipótesis: fresh OB bounce = SHORT contra soporte', cimaTrades);

  // ─── 4. DEMAND OB FRESH ───────────────────────────────────────────────────

  const printFresh = (label: string, subset: ObTrade[]) => {
    console.log('\n' + '═'.repeat(W));
    console.log(` 4. demandObFresh — ${label}`);
    console.log(`    Si true: el soporte fue probado en las últimas ${OB_FRESH_BARS} velas 15m (rebote activo)`);
    console.log('    Hipótesis CIMA: si OB fresh → CIMA es contra soporte → más SL_HIT');
    console.log('═'.repeat(W));
    console.log(HDR);
    console.log(SEP);

    const withOb = subset.filter(t => !t.noActiveOB);
    const bFresh    = mkBucket();
    const bNotFresh = mkBucket();
    withOb.forEach(t => {
      if (t.demandObFresh) addTrade(bFresh, t);
      else                 addTrade(bNotFresh, t);
    });
    console.log(` OB tocado recientemente (fresh)${''.padEnd(21)}  │ ${fmt(bFresh)}`);
    console.log(` OB no tocado (virgen)${''.padEnd(30)}  │ ${fmt(bNotFresh)}`);
  };

  printFresh('TODOS (M1A+CIMA)', allTrades);
  printFresh('Solo CIMA', cimaTrades);

  // ─── 5. INTERNAL OB vs SWING OB ───────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 5. internalDemandDist — demand OB interno (size=5, granular) TODOS');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  const iObBuckets = [
    { label: 'sin OB interno',              filter: (t: ObTrade) => isNaN(t.internalDemandDist) },
    { label: 'OB interno dist < 0.5%',      filter: (t: ObTrade) => !isNaN(t.internalDemandDist) && t.internalDemandDist < 0.5 },
    { label: 'OB interno dist 0.5-1.5%',    filter: (t: ObTrade) => !isNaN(t.internalDemandDist) && t.internalDemandDist >= 0.5 && t.internalDemandDist < 1.5 },
    { label: 'OB interno dist ≥ 1.5%',      filter: (t: ObTrade) => !isNaN(t.internalDemandDist) && t.internalDemandDist >= 1.5 },
  ];

  for (const { label, filter } of iObBuckets) {
    const b = mkBucket();
    allTrades.filter(filter).forEach(t => addTrade(b, t));
    console.log(` ${label.padEnd(52)} │ ${fmt(b)}`);
  }

  // ─── 6. CORRELACIÓN NUMÉRICA ──────────────────────────────────────────────

  const printCorr = (label: string, subset: ObTrade[]) => {
    const oosSubset = subset.filter(t => t.isOos);
    console.log('\n' + '═'.repeat(W));
    console.log(` 6. MATRIZ DE CORRELACIÓN — ${label} (solo OOS, n=${oosSubset.length})`);
    console.log('    Pearson r: positivo = más dist → más WIN | negativo = OB cerca → más WIN');
    console.log('═'.repeat(W));
    console.log(` ${'Variable'.padEnd(25)} │ Corr(r) │ MeanWIN │ MeanLOSS │ MeanALL`);
    console.log(SEP);

    const numVars: Array<{ name: string; getter: (t: ObTrade) => number }> = [
      { name: 'demandObDist',       getter: t => isNaN(t.demandObDist) ? 0 : t.demandObDist },
      { name: 'supplyObDist',       getter: t => isNaN(t.supplyObDist) ? 0 : t.supplyObDist },
      { name: 'internalDemandDist', getter: t => isNaN(t.internalDemandDist) ? 0 : t.internalDemandDist },
      { name: 'tp_pct',             getter: t => t.tp_pct },
      { name: 'obBlocksTP (0/1)',   getter: t => t.obBlocksTP ? 1 : 0 },
      { name: 'demandObFresh (0/1)',getter: t => t.demandObFresh ? 1 : 0 },
      { name: 'noActiveOB (0/1)',   getter: t => t.noActiveOB ? 1 : 0 },
      { name: 'score',              getter: t => t.score },
    ];

    for (const { name, getter } of numVars) {
      const vals     = oosSubset.map(getter);
      const outcomes = oosSubset.map(t => t.win ? 1 : 0);
      const r        = pearson(vals, outcomes);
      const wVals    = oosSubset.filter(t => t.win).map(getter);
      const lVals    = oosSubset.filter(t => !t.win).map(getter);
      const meanAll  = vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
      const meanW    = wVals.length > 0 ? wVals.reduce((a, b) => a + b, 0) / wVals.length : NaN;
      const meanL    = lVals.length > 0 ? lVals.reduce((a, b) => a + b, 0) / lVals.length : NaN;
      const rStr     = isNaN(r) ? '   NaN ' : (r >= 0 ? ' +' : ' ') + r.toFixed(4);
      console.log(
        ` ${name.padEnd(25)} │ ${rStr} │ ${meanW.toFixed(3).padStart(7)} │ ${meanL.toFixed(3).padStart(8)} │ ${meanAll.toFixed(3).padStart(7)}`
      );
    }
  };

  printCorr('TODOS (M1A+CIMA)', allTrades);
  printCorr('Solo CIMA',        cimaTrades);

  // ─── 7. RESUMEN INTERPRETATIVO ────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 7. RESUMEN — Impacto del OB en el WR OOS');
  console.log('═'.repeat(W));

  const oosAll  = allTrades.filter(t => t.isOos);
  const oosCima = cimaTrades.filter(t => t.isOos);

  const wrOf = (arr: ObTrade[]) => arr.length > 0
    ? (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%'
    : '—';

  const printSummary = (label: string, subset: ObTrade[]) => {
    const blocked = subset.filter(t => t.obBlocksTP);
    const free    = subset.filter(t => !t.obBlocksTP && !t.noActiveOB);
    const noOb    = subset.filter(t => t.noActiveOB);
    const fresh   = subset.filter(t => t.demandObFresh && !t.noActiveOB);
    console.log(`\n[${label}] OOS n=${subset.length}`);
    console.log(` OB bloquea TP:      WR=${wrOf(blocked).padStart(6)}  n=${blocked.length}`);
    console.log(` Camino libre:       WR=${wrOf(free).padStart(6)}  n=${free.length}`);
    console.log(` Sin OB:             WR=${wrOf(noOb).padStart(6)}  n=${noOb.length}`);
    console.log(` OB fresh (rebote):  WR=${wrOf(fresh).padStart(6)}  n=${fresh.length}`);
    if (blocked.length > 0 && free.length > 0) {
      const delta = (parseFloat(wrOf(free)) - parseFloat(wrOf(blocked))).toFixed(1);
      console.log(` Delta (libre - bloqueado): ${delta}pp`);
    }
  };

  printSummary('TODOS OOS', oosAll);
  printSummary('CIMA OOS',  oosCima);

  console.log('\n Interpretación:');
  console.log('   Si Δ(libre-bloqueado) > 5pp y n > 30 → OB es un filtro válido para el sistema');
  console.log('   Si demandObFresh CIMA WR < baseline CIMA → confirma hipótesis: CIMA vs soporte es error');
  console.log('\n' + '═'.repeat(W));
}

run().catch(console.error);
