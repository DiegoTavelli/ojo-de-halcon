/**
 * h42-cima-rsi1h-level.ts
 *
 * Hipótesis (caso TIA 2026-06-14): CIMA SHORT entró con RSI 1h ~68.
 * El slope gate (RSI 1h declinando) pasó porque el RSI bajó levemente,
 * pero el NIVEL absoluto seguía siendo alcista (>60 = contexto 1h BULL).
 *
 * Variables:
 *   rsi1hLevel      RSI 1h en el momento de la señal (nivel absoluto)
 *   slopeSpeed4h    magnitud del slope RSI 1h en 4h (|RSI1h[now] - RSI1h[-4h]|)
 *                   — slope lento (-2pp) vs rápido (-15pp) son contextos distintos
 *   rsi1hSlope2h    slope RSI 1h en ventana corta (2h) — más reactivo al giro reciente
 *   rsi1hSlope1h    slope RSI 1h en ventana muy corta (1h) — giro actual
 *   slopeCombo      slope4h negativo Y nivel > 55 (el caso TIA: slope ok pero nivel alto)
 *
 * Modelo productivo: detectCimaProd con slope4h gate ya aplicado.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h42-cima-rsi1h-level.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { calcWilderRsi } from '../../framework/indicators/index';
import { detectCimaProd } from '../../framework/model/detector';
import { SYMBOLS } from '../../framework/model/symbols';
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

// ─── Trade extendido ──────────────────────────────────────────────────────────

interface CimaTrade extends ModelTrade {
  rsi1hLevel:   number;  // RSI 1h en el momento de la señal (nivel absoluto)
  slope4h:      number;  // RSI1h[now] - RSI1h[now-4h] (producción gate, ya filtrado)
  slopeSpeed4h: number;  // |slope4h| — magnitud del declive
  slope2h:      number;  // RSI1h[now] - RSI1h[now-2h] — ventana 2h
  slope1h:      number;  // RSI1h[now] - RSI1h[now-1h] — giro más reciente
  levelHighSlope: boolean; // nivel>55 pero slope lento (|slope4h|<5) — caso TIA
}

// ─── Helper slope ─────────────────────────────────────────────────────────────

function computeSlope(
  bars1h: Array<{ ts: number }>,
  rsi1hArr: number[],
  signalTs: number,
  windowMs: number,
): number {
  let idxNow = -1, idxPrev = -1;
  for (let j = bars1h.length - 1; j >= 0; j--) {
    if (idxNow === -1 && bars1h[j].ts <= signalTs) idxNow = j;
    if (idxNow !== -1 && bars1h[j].ts <= signalTs - windowMs) { idxPrev = j; break; }
  }
  return (idxNow >= 0 && idxPrev >= 0)
    ? rsi1hArr[idxNow] - rsi1hArr[idxPrev]
    : 0;
}

// ─── Colector ─────────────────────────────────────────────────────────────────

async function collectSymbol(sym: string): Promise<CimaTrade[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 10 * 3600_000, TO, false);
  if (bars15m.length < 200) return [];

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 52,
    thresholdLong:  48,
    from: FROM,
    to:   TO,
  });

  const trades: CimaTrade[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (i + 1 >= bars15m.length) continue;
    if ((dir === 'SHORT' && m1Rsi >= 60) || (dir === 'LONG' && m1Rsi <= 40)) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;
    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

    const signalTs = signal.ts;

    // Gate producción slope 4h
    const slope4h = computeSlope(bars1h, rsi1hArr, signalTs, 4 * 3_600_000);
    const cimaResult = detectCimaProd(signal, drop, slope4h !== 0 ? slope4h : undefined);
    if (!cimaResult || !cimaResult.fires) continue;

    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const win   = sim.result === 'TP';
    const isOos = signal.ts >= FROM_OOS;

    // RSI 1h nivel absoluto al momento de la señal
    let idxNow1h = -1;
    for (let j = bars1h.length - 1; j >= 0; j--) {
      if (bars1h[j].ts <= signalTs) { idxNow1h = j; break; }
    }
    const rsi1hLevel = idxNow1h >= 0 ? rsi1hArr[idxNow1h] : signal.ctx1h.rsi;

    // Normalizar para LONG (espejado)
    const rsi1hNorm = dir === 'SHORT' ? rsi1hLevel : 100 - rsi1hLevel;

    // Slopes en distintas ventanas
    const slope2h = computeSlope(bars1h, rsi1hArr, signalTs, 2 * 3_600_000);
    const slope1h = computeSlope(bars1h, rsi1hArr, signalTs, 1 * 3_600_000);

    // Caso TIA: slope negativo pero lento + nivel alto
    const slopeSpeed4h  = Math.abs(slope4h);
    const levelHighSlope = rsi1hNorm > 55 && slopeSpeed4h < 5;

    trades.push({
      ts: signal.ts, sym, dir,
      mechanism:    'CIMA',
      score:        cimaResult.score,
      capitalRatio: cimaResult.capitalRatio,
      conviction:   cimaResult.conviction,
      isOos, win,
      validated:    true,
      rsi1hLevel:   rsi1hNorm,   // normalizado: SHORT=rsi1h, LONG=100-rsi1h
      slope4h,
      slopeSpeed4h,
      slope2h,
      slope1h,
      levelHighSlope,
    });
  }

  return trades;
}

// ─── Pearson ──────────────────────────────────────────────────────────────────

function pearson(vals: number[], outcomes: number[]): number {
  const n = vals.length;
  if (n < 3) return NaN;
  const mx = vals.reduce((a, b) => a + b, 0) / n;
  const my = outcomes.reduce((a, b) => a + b, 0) / n;
  let num = 0, dxSq = 0, dySq = 0;
  for (let i = 0; i < n; i++) {
    const dx = vals[i] - mx, dy = outcomes[i] - my;
    num += dx * dy; dxSq += dx * dx; dySq += dy * dy;
  }
  const denom = Math.sqrt(dxSq * dySq);
  return denom === 0 ? 0 : num / denom;
}

// ─── Formato ──────────────────────────────────────────────────────────────────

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
  console.log(' H42 — CIMA RSI 1h Level: nivel absoluto + magnitud slope');
  console.log(' Caso TIA: RSI 1h ~68 (alcista) + slope lento → CIMA SHORT entró → SL');
  console.log(' Hipótesis: nivel RSI 1h alto + slope lento = contexto 1h BULL → filtrar');
  console.log('═'.repeat(W));

  const allTrades: CimaTrade[] = [];
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} cargando...\r`);
    const trades = await collectSymbol(sym);
    allTrades.push(...trades);
    process.stdout.write(`  ${sym.padEnd(16)} n=${trades.length}\n`);
  }

  const total  = allTrades.length;
  const oosAll = allTrades.filter(t => t.isOos);
  console.log(`\nTotal CIMA prod: ${total} | OOS: ${oosAll.length}\n`);

  // Baseline
  console.log('═'.repeat(W));
  console.log(' 1. BASELINE');
  console.log('═'.repeat(W));
  console.log(HDR); console.log(SEP);
  const bAll = mkBucket(); allTrades.forEach(t => addTrade(bAll, t));
  console.log(` CIMA todos${''.padEnd(41)}  │ ${fmt(bAll)}`);

  // ─── 2. RSI 1h nivel absoluto (normalizado SHORT/LONG) ───────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 2. rsi1hLevel (normalizado: SHORT=rsi1h, LONG=100-rsi1h)');
  console.log('    TIA: rsi1hNorm ~68 → contexto 1h alcista al entrar SHORT');
  console.log('    Hipótesis: nivel > 55 = contexto alcista = peor WR para SHORT');
  console.log('═'.repeat(W));
  console.log(HDR); console.log(SEP);

  const lvlBuckets = [
    { label: '≤ 35  (RSI 1h muy bajista)',       lo: 0,  hi: 35 },
    { label: '35-45 (RSI 1h bajista)',            lo: 35, hi: 45 },
    { label: '45-55 (RSI 1h neutro)',             lo: 45, hi: 55 },
    { label: '55-65 (RSI 1h alcista moderado)',   lo: 55, hi: 65 },
    { label: '> 65  (RSI 1h alcista fuerte — caso TIA)', lo: 65, hi: 200 },
  ];
  for (const { label, lo, hi } of lvlBuckets) {
    const b = mkBucket();
    allTrades.filter(t => t.rsi1hLevel >= lo && t.rsi1hLevel < hi).forEach(t => addTrade(b, t));
    console.log(` ${label.padEnd(52)} │ ${fmt(b)}`);
  }

  // ─── 3. slope4h magnitud — velocidad del declive ─────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 3. slopeSpeed4h — magnitud |slope| en 4h (declive lento vs rápido)');
  console.log('    Slope lento: RSI 1h cayó solo -2pp en 4h (gira pero desde nivel alto)');
  console.log('    Slope rápido: RSI 1h cayó -15pp en 4h (caída real de contexto)');
  console.log('═'.repeat(W));
  console.log(HDR); console.log(SEP);

  const speedBuckets = [
    { label: '< 2pp  (declive casi imperceptible)',  lo: 0,  hi: 2  },
    { label: '2-5pp  (declive lento)',               lo: 2,  hi: 5  },
    { label: '5-10pp (declive moderado)',            lo: 5,  hi: 10 },
    { label: '10-20pp (declive fuerte)',             lo: 10, hi: 20 },
    { label: '> 20pp  (declive muy fuerte)',         lo: 20, hi: 999 },
  ];
  for (const { label, lo, hi } of speedBuckets) {
    const b = mkBucket();
    allTrades.filter(t => t.slopeSpeed4h >= lo && t.slopeSpeed4h < hi).forEach(t => addTrade(b, t));
    console.log(` ${label.padEnd(52)} │ ${fmt(b)}`);
  }

  // ─── 4. slope2h — ventana corta, más reactiva ────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 4. slope2h — RSI 1h slope ventana 2h (más reactivo al giro reciente)');
  console.log('    Negativo = gate OK igual que slope4h pero más sensible al giro actual');
  console.log('═'.repeat(W));
  console.log(HDR); console.log(SEP);

  const slope2hBuckets = [
    { label: '< -10pp (giro bajista fuerte en 2h)',   lo: -999, hi: -10 },
    { label: '-10 a -5pp (giro bajista moderado)',     lo: -10,  hi: -5  },
    { label: '-5 a -2pp  (giro bajista leve)',         lo: -5,   hi: -2  },
    { label: '-2 a 0pp   (neutral-bajista)',           lo: -2,   hi: 0   },
    { label: '0 a +5pp   (neutral-alcista)',           lo: 0,    hi: 5   },
    { label: '> +5pp     (giro alcista — ya bloqueado por slope4h gate)', lo: 5, hi: 999 },
  ];
  for (const { label, lo, hi } of slope2hBuckets) {
    const b = mkBucket();
    allTrades.filter(t => t.slope2h >= lo && t.slope2h < hi).forEach(t => addTrade(b, t));
    console.log(` ${label.padEnd(52)} │ ${fmt(b)}`);
  }

  // ─── 5. slope1h — el giro más reciente ───────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 5. slope1h — RSI 1h slope en 1h (giro más reciente, muy reactivo)');
  console.log('═'.repeat(W));
  console.log(HDR); console.log(SEP);

  const slope1hBuckets = [
    { label: '< -8pp  (caída fuerte en 1h)',        lo: -999, hi: -8 },
    { label: '-8 a -3pp (caída moderada en 1h)',    lo: -8,   hi: -3 },
    { label: '-3 a 0pp  (caída leve en 1h)',        lo: -3,   hi: 0  },
    { label: '0 a +3pp  (subida leve en 1h)',       lo: 0,    hi: 3  },
    { label: '> +3pp    (subida activa en 1h)',     lo: 3,    hi: 999 },
  ];
  for (const { label, lo, hi } of slope1hBuckets) {
    const b = mkBucket();
    allTrades.filter(t => t.slope1h >= lo && t.slope1h < hi).forEach(t => addTrade(b, t));
    console.log(` ${label.padEnd(52)} │ ${fmt(b)}`);
  }

  // ─── 6. CASO TIA: nivel alto + slope lento ───────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 6. levelHighSlope — RSI 1h nivel > 55 Y slope lento (|slope4h| < 5pp)');
  console.log('    Exactamente el caso TIA: slope pasa el gate pero nivel sigue alcista');
  console.log('═'.repeat(W));
  console.log(HDR); console.log(SEP);

  const bHigh = mkBucket(), bOther = mkBucket();
  allTrades.forEach(t => t.levelHighSlope ? addTrade(bHigh, t) : addTrade(bOther, t));
  console.log(` RSI 1h > 55 + slope lento (<5pp) — caso TIA${''.padEnd(8)}  │ ${fmt(bHigh)}`);
  console.log(` Resto (nivel ok o slope rápido)${''.padEnd(21)}  │ ${fmt(bOther)}`);

  // ─── 7. CORRELACIÓN PEARSON ───────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(` 7. CORRELACIÓN PEARSON — solo OOS n=${oosAll.length}`);
  console.log('    r negativo = variable alta → peor WR (para SHORT: nivel alto = malo)');
  console.log('═'.repeat(W));
  console.log(` ${'Variable'.padEnd(25)} │ Corr(r) │ MeanWIN │ MeanLOSS │ Delta(W-L)`);
  console.log(SEP);

  const numVars: Array<{ name: string; getter: (t: CimaTrade) => number }> = [
    { name: 'rsi1hLevel (norm)',  getter: t => t.rsi1hLevel },
    { name: 'slope4h',           getter: t => t.slope4h },
    { name: 'slopeSpeed4h',      getter: t => t.slopeSpeed4h },
    { name: 'slope2h',           getter: t => t.slope2h },
    { name: 'slope1h',           getter: t => t.slope1h },
    { name: 'levelHighSlope 0/1',getter: t => t.levelHighSlope ? 1 : 0 },
    { name: 'score',             getter: t => t.score },
  ];

  for (const { name, getter } of numVars) {
    const vals     = oosAll.map(getter);
    const outcomes = oosAll.map(t => t.win ? 1 : 0);
    const r        = pearson(vals, outcomes);
    const wVals    = oosAll.filter(t => t.win).map(getter);
    const lVals    = oosAll.filter(t => !t.win).map(getter);
    const meanW    = wVals.length ? wVals.reduce((a, b) => a + b, 0) / wVals.length : NaN;
    const meanL    = lVals.length ? lVals.reduce((a, b) => a + b, 0) / lVals.length : NaN;
    const delta    = isNaN(meanW) || isNaN(meanL) ? NaN : meanW - meanL;
    const rStr     = isNaN(r) ? '   NaN ' : (r >= 0 ? ' +' : ' ') + r.toFixed(4);
    const dStr     = isNaN(delta) ? '   NaN' : (delta >= 0 ? '+' : '') + delta.toFixed(2);
    console.log(` ${name.padEnd(25)} │ ${rStr} │ ${meanW.toFixed(2).padStart(7)} │ ${meanL.toFixed(2).padStart(8)} │ ${dStr.padStart(10)}`);
  }

  // ─── 8. RESUMEN ───────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' 8. RESUMEN — variables RSI 1h candidatas a gate');
  console.log('═'.repeat(W));

  const wrOf = (arr: CimaTrade[]) => arr.length > 0
    ? (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%'
    : '—';

  const oos = oosAll;

  const lvlHigh = oos.filter(t => t.rsi1hLevel > 65);
  const lvlMed  = oos.filter(t => t.rsi1hLevel >= 55 && t.rsi1hLevel <= 65);
  const lvlLow  = oos.filter(t => t.rsi1hLevel < 45);
  const slowDrop = oos.filter(t => t.slopeSpeed4h < 5);
  const fastDrop = oos.filter(t => t.slopeSpeed4h >= 10);
  const slope2hNeg = oos.filter(t => t.slope2h < -5);
  const slope2hPos = oos.filter(t => t.slope2h > 0);
  const tiaCase  = oos.filter(t => t.levelHighSlope);

  console.log(`\n rsi1hNorm > 65 (contexto 1h muy alcista): WR=${wrOf(lvlHigh).padStart(6)}  n=${lvlHigh.length}`);
  console.log(` rsi1hNorm 55-65 (contexto 1h alcista):    WR=${wrOf(lvlMed).padStart(6)}  n=${lvlMed.length}`);
  console.log(` rsi1hNorm < 45  (contexto 1h bajista):    WR=${wrOf(lvlLow).padStart(6)}  n=${lvlLow.length}`);
  console.log(`\n slopeSpeed4h < 5pp (declive lento):       WR=${wrOf(slowDrop).padStart(6)}  n=${slowDrop.length}`);
  console.log(` slopeSpeed4h ≥ 10pp (declive fuerte):     WR=${wrOf(fastDrop).padStart(6)}  n=${fastDrop.length}`);
  console.log(`\n slope2h < -5pp (giro bajista en 2h):      WR=${wrOf(slope2hNeg).padStart(6)}  n=${slope2hNeg.length}`);
  console.log(` slope2h > 0pp  (aún subiendo en 2h):      WR=${wrOf(slope2hPos).padStart(6)}  n=${slope2hPos.length}`);
  console.log(`\n CASO TIA (nivel>55 + slope lento<5pp):    WR=${wrOf(tiaCase).padStart(6)}  n=${tiaCase.length}`);

  console.log('\n Criterio de gate válido: Δ > 5pp vs baseline (92.9%) y n > 50 OOS');
  console.log('═'.repeat(W));
}

run().catch(console.error);
