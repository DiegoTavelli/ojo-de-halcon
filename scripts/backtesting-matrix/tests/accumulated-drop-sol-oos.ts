/**
 * tests/accumulated-drop-sol-oos.ts
 *
 * Backtest OOS SOLUSDT — VELA_A_VELA vs ACUMULADO con modelo productivo exacto.
 *
 * MODELO PRODUCTIVO replicado:
 *   - S1 4h: BEAR o NEUTRAL para SHORT (producción: cimaS1Gate, línea ~458 FS)
 *   - RSI 1h slope < 0 SHORT (producción: checkCimaGateBSlope, línea ~146 FS)
 *   - Zona CIMA: [48,62) SHORT / (38,52] LONG (línea ~454 FS)
 *   - noH3: hora dentro de vela 4h < 3 (línea ~174 mfs-1m-sol-oos)
 *   - Lupa CIMA V2: score = rsi1hScore (0-3) + drop1Score (0-1)
 *     capitalRatio: score≥3→1.0, score=2→0.75, score≤1→0.50
 *
 * DOS DETECTORES:
 *
 *   A) VELA_A_VELA — producción actual:
 *      PRODUCCIÓN: failure-swing-entry.service.ts línea ~462
 *      const cimaDrop = prevRsi - currentRsi;
 *      isCima = ... && cimaDrop >= 5;
 *
 *   B) ACUMULADO — propuesta:
 *      En lugar de medir el drop vela-a-vela, trackea el running peak
 *      en una ventana de PEAK_LOOKBACK velas y dispara cuando el drop
 *      acumulado desde ese peak alcanza ≥ DROP_THRESHOLD.
 *      PARCHE PRODUCTIVO: en checkSwing WAITING_M1, reemplazar:
 *        const cimaDrop = prevRsi - currentRsi;
 *        isCima = ... && cimaDrop >= 5;
 *      por:
 *        const { peakRsi, peakBarIdx, drop: cimaDrop } = findAccumulatedPeak(rsiArr, i, direction);
 *        isCima = ... && cimaDrop >= 5;
 *      El resto del flujo (slope gate, Lupa CIMA V2, WAITING_M1_CONFIRMATION) no cambia.
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/accumulated-drop-sol-oos.ts
 */

import { fetchCandles } from '../framework/data/fetcher';

// ─── Constantes ───────────────────────────────────────────────────────────────

const SYMBOL    = 'SOLUSDT';
const OOS_START = new Date('2024-06-01').getTime();
const OOS_END   = Date.now();

const MS_1H  = 60 * 60_000;
const MS_4H  = 4 * 60 * 60_000;

// Threshold drop — mismo en ambos detectores para comparación justa
// PRODUCCIÓN: failure-swing-entry.service.ts línea ~468 `cimaDrop >= 5`
const DROP_THRESHOLD = 5; // pp

// Zona CIMA SHORT
// PRODUCCIÓN: failure-swing-entry.service.ts línea ~454 `prevRsi >= 48 && prevRsi < 62`
const CIMA_ZONE_MIN = 48;
const CIMA_ZONE_MAX = 62;

// Ventana de búsqueda del peak acumulado (ACUMULADO only)
// 8 velas = 2h hacia atrás. Si el peak tiene más de 2h, ya no es relevante.
const PEAK_LOOKBACK = 8;

// Simulación SL/TP
// PRODUCCIÓN: failure-swing-entry.service.ts calcSlDistAbs, línea ~1262
const SL_ATR_MULT = 0.20;
const MAX_BARS_15M = 192; // cap 48h

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Kline { ts: number; o: number; h: number; l: number; c: number; v: number; }

interface DetectedSignal {
  barIdx:      number;
  ts:          number;
  direction:   'SHORT' | 'LONG';
  peakRsi:     number;
  peakBarIdx:  number;
  currentRsi:  number;
  drop:        number;
  velasDesde:  number;  // cuántas velas desde el peak hasta la detección
  detector:    'VELA_A_VELA' | 'ACUMULADO';
  capitalRatio: number; // Lupa CIMA V2
  lupaScore:   number;
  entry:       number;
  sl:          number;
  tp:          number;
  outcome:     'TP' | 'SL' | 'UNRESOLVED';
  pnlPct:      number;
}

// ─── Indicadores ──────────────────────────────────────────────────────────────

// PRODUCCIÓN: failure-swing-entry.service.ts calcRsiArray (línea ~94)
function calcRsiArray(closes: number[], period = 14): number[] {
  const r = new Array<number>(closes.length).fill(50);
  if (closes.length <= period) return r;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  r[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + Math.max(d, 0)) / period;
    al = (al * 13 + Math.max(-d, 0)) / period;
    r[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return r;
}

function ema(values: number[], p: number): number[] {
  const k = 2 / (p + 1), out = [...values];
  for (let i = 1; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
  return out;
}

// PRODUCCIÓN: failure-swing-entry.service.ts calcS1Last (línea ~185)
function calcImpulse(closes: number[]): 'BULL' | 'BEAR' | 'NEUTRAL' {
  if (closes.length < 35) return 'NEUTRAL';
  const e13  = ema(closes, 13);
  const ml   = ema(closes, 12).map((v, i) => v - ema(closes, 26)[i]);
  const hist = ml.map((v, i) => v - ema(ml, 9)[i]);
  const n    = closes.length - 1;
  if (e13[n] > e13[n-1] && hist[n] > hist[n-1]) return 'BULL';
  if (e13[n] < e13[n-1] && hist[n] < hist[n-1]) return 'BEAR';
  return 'NEUTRAL';
}

// PRODUCCIÓN: failure-swing-entry.service.ts calcAtr14 (línea ~221)
function calcAtr14(klines: Kline[]): number {
  if (klines.length < 15) return 0;
  const sl = klines.slice(-15);
  let atr = sl[0].h - sl[0].l;
  for (let i = 1; i < sl.length; i++) {
    const tr = Math.max(sl[i].h - sl[i].l, Math.abs(sl[i].h - sl[i-1].c), Math.abs(sl[i].l - sl[i-1].c));
    atr = (atr * 13 + tr) / 14;
  }
  return atr;
}

// PRODUCCIÓN: failure-swing-entry.service.ts checkCimaGateBSlope (línea ~146)
// SHORT: slope < 0 (RSI 1h bajando en las últimas 4h)
function calcRsi1hSlope(rsi1h: number[], idx1h: number): number | undefined {
  if (idx1h < 4) return undefined;
  return rsi1h[idx1h] - rsi1h[idx1h - 4];
}

// PRODUCCIÓN: ic-matrix-lupa-cima.service.ts evaluate
// V2: rsi1hScore (0-3) + drop1Score (0-1)
// capitalRatio: score≥3→1.0, score=2→0.75, score≤1→0.50
function lupacimaV2(rsi1h: number, drop1: number, direction: 'SHORT' | 'LONG'): {
  score: number; capitalRatio: number;
} {
  // rsi1h score: normalizado por dirección
  // SHORT: rsi1h≤40→3, ≤50→2, ≤60→1, >60→0
  // LONG:  rsi1h≥60→3, ≥50→2, ≥40→1, <40→0
  let rsi1hScore = 0;
  if (direction === 'SHORT') {
    if (rsi1h <= 40) rsi1hScore = 3;
    else if (rsi1h <= 50) rsi1hScore = 2;
    else if (rsi1h <= 60) rsi1hScore = 1;
  } else {
    if (rsi1h >= 60) rsi1hScore = 3;
    else if (rsi1h >= 50) rsi1hScore = 2;
    else if (rsi1h >= 40) rsi1hScore = 1;
  }
  // drop1 score: ≥8pp → 1, else 0
  const drop1Score = drop1 >= 8 ? 1 : 0;
  const score = rsi1hScore + drop1Score;
  const capitalRatio = score >= 3 ? 1.0 : score === 2 ? 0.75 : 0.50;
  return { score, capitalRatio };
}

// ─── Simulación de outcome ────────────────────────────────────────────────────

function simOutcome(
  bars15m: Kline[], startIdx: number,
  entry: number, sl: number, tp: number,
  direction: 'SHORT' | 'LONG',
): { outcome: 'TP' | 'SL' | 'UNRESOLVED'; pnlPct: number } {
  for (let k = 1; k <= MAX_BARS_15M && startIdx + k < bars15m.length; k++) {
    const b = bars15m[startIdx + k];
    if (direction === 'SHORT') {
      if (b.h >= sl) return { outcome: 'SL', pnlPct: -Math.abs((sl - entry) / entry * 100) };
      if (b.l <= tp) return { outcome: 'TP', pnlPct:  Math.abs((entry - tp) / entry * 100) };
    } else {
      if (b.l <= sl) return { outcome: 'SL', pnlPct: -Math.abs((entry - sl) / entry * 100) };
      if (b.h >= tp) return { outcome: 'TP', pnlPct:  Math.abs((tp - entry) / entry * 100) };
    }
  }
  return { outcome: 'UNRESOLVED', pnlPct: 0 };
}

// PRODUCCIÓN: failure-swing-entry.service.ts calcSlDistAbs (línea ~1262)
// SL = |m1High - entry| + ATR_4h × 0.20, TP = same (1:1 R:R)
function buildSlTp(
  bars15m: Kline[], peakBarIdx: number, entryBarIdx: number,
  direction: 'SHORT' | 'LONG', atr4h: number,
): { entry: number; sl: number; tp: number } | null {
  const peakBar  = bars15m[peakBarIdx];
  const entryBar = bars15m[entryBarIdx];
  const entry    = entryBar.c;
  const m1High   = direction === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist   = Math.abs(m1High - entry) + atr4h * SL_ATR_MULT;
  const sl = direction === 'SHORT' ? entry + slDist : entry - slDist;
  const tp = direction === 'SHORT' ? entry - slDist : entry + slDist;
  if (direction === 'SHORT' && (sl <= entry || tp >= entry)) return null;
  if (direction === 'LONG'  && (sl >= entry || tp <= entry)) return null;
  return { entry, sl, tp };
}

// ─── Lookups contextuales ─────────────────────────────────────────────────────

function buildLookups(bars4h: Kline[], bars1h: Kline[]) {
  const sorted4h = [...bars4h].sort((a, b) => a.ts - b.ts);
  const sorted1h = [...bars1h].sort((a, b) => a.ts - b.ts);
  const rsi1hArr = calcRsiArray(sorted1h.map(b => b.c), 14);

  // S1 4h — PRODUCCIÓN: cimaS1Gate en WAITING_M1 línea ~458 FS
  const get4hImpulse = (ts: number): 'BULL' | 'BEAR' | 'NEUTRAL' => {
    const slot = Math.floor(ts / MS_4H) * MS_4H;
    const subset = sorted4h.filter(b => b.ts <= slot).slice(-35);
    return subset.length >= 35 ? calcImpulse(subset.map(b => b.c)) : 'NEUTRAL';
  };

  // ATR 4h — PRODUCCIÓN: calcSlDistAbs línea ~1267 FS
  const get4hAtr = (ts: number): number => {
    const slot = Math.floor(ts / MS_4H) * MS_4H;
    const subset = sorted4h.filter(b => b.ts <= slot).slice(-15);
    return calcAtr14(subset);
  };

  // RSI 1h al momento de la señal — PRODUCCIÓN: signal.context.rsi1h
  const get1hRsi = (ts: number): number => {
    const slot = Math.floor(ts / MS_1H) * MS_1H;
    let best = -1;
    for (let i = sorted1h.length - 1; i >= 0; i--) {
      if (sorted1h[i].ts <= slot) { best = i; break; }
    }
    return best >= 0 ? rsi1hArr[best] : 50;
  };

  // RSI 1h slope (4 velas = 4h atrás) — PRODUCCIÓN: rsi1hSlope4h, línea ~1244 FS
  const get1hSlope = (ts: number): number | undefined => {
    const slot = Math.floor(ts / MS_1H) * MS_1H;
    let best = -1;
    for (let i = sorted1h.length - 1; i >= 0; i--) {
      if (sorted1h[i].ts <= slot) { best = i; break; }
    }
    return calcRsi1hSlope(rsi1hArr, best);
  };

  return { get4hImpulse, get4hAtr, get1hRsi, get1hSlope };
}

// ─── Gates productivos comunes ─────────────────────────────────────────────────

interface ProductionGates {
  get4hImpulse: (ts: number) => 'BULL' | 'BEAR' | 'NEUTRAL';
  get4hAtr:     (ts: number) => number;
  get1hRsi:     (ts: number) => number;
  get1hSlope:   (ts: number) => number | undefined;
}

function checkProductionGates(
  ts: number, peakRsi: number, direction: 'SHORT' | 'LONG',
  h4win: number, gates: ProductionGates,
): { pass: boolean; s1: string; slopeOk: boolean; rsi1h: number; slope: number | undefined } {
  // noH3 — PRODUCCIÓN: línea ~174 (hora dentro de vela 4h < 3)
  if (h4win >= 3) return { pass: false, s1: '', slopeOk: false, rsi1h: 0, slope: undefined };

  // Zona CIMA — PRODUCCIÓN: línea ~454 FS
  const inZone = direction === 'SHORT'
    ? peakRsi >= CIMA_ZONE_MIN && peakRsi < CIMA_ZONE_MAX
    : peakRsi > (100 - CIMA_ZONE_MAX) && peakRsi <= (100 - CIMA_ZONE_MIN);
  if (!inZone) return { pass: false, s1: '', slopeOk: false, rsi1h: 0, slope: undefined };

  // S1 4h — PRODUCCIÓN: cimaS1Gate línea ~458 FS
  const s1 = gates.get4hImpulse(ts);
  const s1ok = direction === 'SHORT' ? s1 === 'BEAR' : s1 === 'BULL';
  if (!s1ok) return { pass: false, s1, slopeOk: false, rsi1h: 0, slope: undefined };

  // RSI 1h slope — PRODUCCIÓN: checkCimaGateBSlope línea ~146 FS
  const slope  = gates.get1hSlope(ts);
  const slopeOk = slope === undefined || (direction === 'SHORT' ? slope < 0 : slope > 0);
  const rsi1h  = gates.get1hRsi(ts);

  return { pass: slopeOk, s1, slopeOk, rsi1h, slope };
}

// ─── Detector A: VELA_A_VELA (modelo productivo) ──────────────────────────────

function detectVelaAVela(
  bars15m: Kline[], rsi: number[], gates: ProductionGates,
): DetectedSignal[] {
  const signals: DetectedSignal[] = [];
  const usedPeaks = new Set<number>();

  for (let i = 16; i < bars15m.length - MAX_BARS_15M - 1; i++) {
    const ts = bars15m[i].ts;
    if (ts < OOS_START || ts > OOS_END) continue;

    // PRODUCCIÓN: failure-swing-entry.service.ts WAITING_M1 detection, línea ~444
    const rCur   = rsi[i];
    const rPrev  = rsi[i - 1]; // candidato pico
    const rPrev2 = rsi[i - 2];

    // Pico local (prevRsi)
    // PRODUCCIÓN: línea ~450 `isLocalPeakCima`
    const isLocalPeak = rPrev > rPrev2 && rPrev > rCur;
    if (!isLocalPeak) continue;

    // Drop vela-a-vela
    // PRODUCCIÓN: línea ~462 `cimaDrop = prevRsi - currentRsi`
    const drop = rPrev - rCur;
    if (drop < DROP_THRESHOLD) continue;

    const h4win = Math.floor((ts % MS_4H) / MS_1H);
    const { pass, rsi1h, slope } = checkProductionGates(ts, rPrev, 'SHORT', h4win, gates);
    if (!pass) continue;

    const peakBarIdx = i - 1;
    if (usedPeaks.has(peakBarIdx)) continue;
    usedPeaks.add(peakBarIdx);

    const atr4h   = gates.get4hAtr(ts);
    const prices  = buildSlTp(bars15m, peakBarIdx, i, 'SHORT', atr4h);
    if (!prices) continue;

    // Lupa CIMA V2 — PRODUCCIÓN: ic-matrix-lupa-cima.service.ts
    const lupa = lupacimaV2(rsi1h, drop, 'SHORT');
    const { outcome, pnlPct } = simOutcome(bars15m, i, prices.entry, prices.sl, prices.tp, 'SHORT');

    signals.push({
      barIdx: i, ts, direction: 'SHORT',
      peakRsi: rPrev, peakBarIdx,
      currentRsi: rCur, drop,
      velasDesde: 1,
      detector: 'VELA_A_VELA',
      capitalRatio: lupa.capitalRatio, lupaScore: lupa.score,
      ...prices, outcome, pnlPct,
    });
  }
  return signals;
}

// ─── Detector B: ACUMULADO (modelo productivo, solo cambia la medición del drop) ──

/**
 * PARCHE PRODUCTIVO para failure-swing-entry.service.ts WAITING_M1:
 *
 * ACTUAL (líneas ~449-468):
 *   const isLocalPeakCima = rPrev > prevPrevRsi && rPrev > currentRsi;
 *   const cimaDrop = prevRsi - currentRsi;
 *   const isCima = ... && cimaDrop >= 5;
 *
 * PROPUESTO:
 *   const { peakRsi, peakBarIdx, drop: cimaDrop } = findAccumulatedPeak(rsiArr, i, 'SHORT');
 *   const isCima = peakRsi !== 0 && ... && cimaDrop >= 5;
 *   // m1High se toma de bars[peakBarIdx].h en lugar de peakBar.h (ya es peakBar en producción)
 *
 * Todo lo demás (slope gate, Lupa CIMA V2, WAITING_M1_CONFIRMATION) no cambia.
 */
function findAccumulatedPeak(
  rsi: number[], currentIdx: number, direction: 'SHORT' | 'LONG',
): { peakRsi: number; peakBarIdx: number; drop: number } {
  let bestPeakRsi    = direction === 'SHORT' ? -Infinity : Infinity;
  let bestPeakBarIdx = -1;

  for (let j = Math.max(16, currentIdx - PEAK_LOOKBACK); j < currentIdx; j++) {
    const rj = rsi[j];
    // Zona CIMA
    const inZone = direction === 'SHORT'
      ? rj >= CIMA_ZONE_MIN && rj < CIMA_ZONE_MAX
      : rj > (100 - CIMA_ZONE_MAX) && rj <= (100 - CIMA_ZONE_MIN);
    if (!inZone) continue;
    // Pico local — al menos mayor que su vecino anterior
    if (rsi[j - 1] === undefined) continue;
    const isLocalPeak = direction === 'SHORT'
      ? rj >= rsi[j - 1] && (j + 1 >= currentIdx || rj >= rsi[j + 1])
      : rj <= rsi[j - 1] && (j + 1 >= currentIdx || rj <= rsi[j + 1]);
    if (!isLocalPeak) continue;
    // El mejor peak (más extremo)
    if (direction === 'SHORT' && rj > bestPeakRsi) { bestPeakRsi = rj; bestPeakBarIdx = j; }
    if (direction === 'LONG'  && rj < bestPeakRsi) { bestPeakRsi = rj; bestPeakBarIdx = j; }
  }

  if (bestPeakBarIdx === -1) return { peakRsi: 0, peakBarIdx: -1, drop: 0 };

  const drop = direction === 'SHORT'
    ? bestPeakRsi - rsi[currentIdx]
    : rsi[currentIdx] - bestPeakRsi;

  return { peakRsi: bestPeakRsi, peakBarIdx: bestPeakBarIdx, drop };
}

function detectAcumulado(
  bars15m: Kline[], rsi: number[], gates: ProductionGates,
): DetectedSignal[] {
  const signals: DetectedSignal[] = [];
  const usedPeaks = new Set<number>();

  for (let i = 16; i < bars15m.length - MAX_BARS_15M - 1; i++) {
    const ts = bars15m[i].ts;
    if (ts < OOS_START || ts > OOS_END) continue;

    const rCur = rsi[i];

    // RSI actual debe estar bajando — gate de dirección (no entrar en rebote)
    // PRODUCCIÓN equivalente: la vela confirmatoria ya bajó (currentRsi < prevRsi)
    if (rCur >= rsi[i - 1]) continue;

    // Buscar peak acumulado
    const { peakRsi, peakBarIdx, drop } = findAccumulatedPeak(rsi, i, 'SHORT');
    if (peakBarIdx === -1 || drop < DROP_THRESHOLD) continue;

    const h4win = Math.floor((ts % MS_4H) / MS_1H);
    const { pass, rsi1h } = checkProductionGates(ts, peakRsi, 'SHORT', h4win, gates);
    if (!pass) continue;

    // Un peak solo genera una señal (primera vez que se alcanza el threshold)
    if (usedPeaks.has(peakBarIdx)) continue;
    usedPeaks.add(peakBarIdx);

    const atr4h  = gates.get4hAtr(ts);
    const prices = buildSlTp(bars15m, peakBarIdx, i, 'SHORT', atr4h);
    if (!prices) continue;

    const lupa = lupacimaV2(rsi1h, drop, 'SHORT');
    const { outcome, pnlPct } = simOutcome(bars15m, i, prices.entry, prices.sl, prices.tp, 'SHORT');

    signals.push({
      barIdx: i, ts, direction: 'SHORT',
      peakRsi, peakBarIdx,
      currentRsi: rCur, drop,
      velasDesde: i - peakBarIdx,
      detector: 'ACUMULADO',
      capitalRatio: lupa.capitalRatio, lupaScore: lupa.score,
      ...prices, outcome, pnlPct,
    });
  }
  return signals;
}

// ─── Reporte ──────────────────────────────────────────────────────────────────

function report(signals: DetectedSignal[], label: string): void {
  const resolved = signals.filter(s => s.outcome !== 'UNRESOLVED');
  const tp  = resolved.filter(s => s.outcome === 'TP').length;
  const wr  = resolved.length ? (tp / resolved.length * 100).toFixed(1) : '—';
  const avgDrop = signals.length
    ? (signals.reduce((s, x) => s + x.drop, 0) / signals.length).toFixed(1) : '—';
  const avgVelas = signals.length
    ? (signals.reduce((s, x) => s + x.velasDesde, 0) / signals.length).toFixed(1) : '—';

  // Desglose por capitalRatio (Lupa CIMA V2)
  const byRatio = (r: number) => {
    const g = resolved.filter(s => s.capitalRatio === r);
    const t = g.filter(s => s.outcome === 'TP').length;
    return g.length ? `${(t/g.length*100).toFixed(0)}% (n=${g.length})` : '—';
  };

  console.log(`\n[${label}]`);
  console.log(`  Señales   : ${signals.length}  →  Resueltas: ${resolved.length}`);
  console.log(`  WR total  : ${wr}%  (TP=${tp} SL=${resolved.length - tp})`);
  console.log(`  Drop avg  : ${avgDrop}pp  |  Velas desde peak avg: ${avgVelas}`);
  console.log(`  Lupa WR por capitalRatio:`);
  console.log(`    ratio=1.00 (score≥3): ${byRatio(1.0)}`);
  console.log(`    ratio=0.75 (score=2): ${byRatio(0.75)}`);
  console.log(`    ratio=0.50 (score≤1): ${byRatio(0.5)}`);
}

function compareExclusivas(
  vav: DetectedSignal[], acc: DetectedSignal[],
): void {
  const MATCH = 2; // ±2 velas = señal compartida
  const sharedV = new Set<number>();
  const sharedA = new Set<number>();

  for (let i = 0; i < vav.length; i++)
    for (let j = 0; j < acc.length; j++)
      if (Math.abs(vav[i].barIdx - acc[j].barIdx) <= MATCH) { sharedV.add(i); sharedA.add(j); }

  const accOnly = acc.filter((_, j) => !sharedA.has(j));
  const vavOnly = vav.filter((_, i) => !sharedV.has(i));

  console.log(`\n── Señales exclusivas ACUMULADO (las que hoy se pierden) ──`);
  {
    const resolved = accOnly.filter(s => s.outcome !== 'UNRESOLVED');
    const tp = resolved.filter(s => s.outcome === 'TP').length;
    console.log(`  Total: ${accOnly.length}  WR: ${resolved.length ? (tp/resolved.length*100).toFixed(1) : '—'}%`);
    console.log(`  Drop avg acumulado: ${accOnly.length ? (accOnly.reduce((s,x)=>s+x.drop,0)/accOnly.length).toFixed(1) : '—'}pp`);
    console.log(`  Velas desde peak avg: ${accOnly.length ? (accOnly.reduce((s,x)=>s+x.velasDesde,0)/accOnly.length).toFixed(1) : '—'}`);
    console.log(`  Ejemplos (primeros 10):`);
    accOnly.slice(0, 10).forEach(s => {
      const date = new Date(s.ts).toISOString().slice(0, 16);
      console.log(`    ${date}  peak=${s.peakRsi.toFixed(1)} → now=${s.currentRsi.toFixed(1)}  drop=${s.drop.toFixed(1)}pp en ${s.velasDesde}v  ratio=${s.capitalRatio}  ${s.outcome} ${s.pnlPct.toFixed(2)}%`);
    });
  }

  console.log(`\n── Señales exclusivas VELA_A_VELA (descartadas por ACUMULADO) ──`);
  {
    const resolved = vavOnly.filter(s => s.outcome !== 'UNRESOLVED');
    const tp = resolved.filter(s => s.outcome === 'TP').length;
    console.log(`  Total: ${vavOnly.length}  WR: ${resolved.length ? (tp/resolved.length*100).toFixed(1) : '—'}%`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nDescargando datos ${SYMBOL} OOS (modelo productivo)...`);

  const [bars15m, bars4h, bars1h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', OOS_START, OOS_END),
    fetchCandles(SYMBOL, '4h',  OOS_START - MS_4H * 40, OOS_END),
    fetchCandles(SYMBOL, '1h',  OOS_START - MS_1H * 100, OOS_END),
  ]);

  console.log(`  15m: ${bars15m.length} | 4h: ${bars4h.length} | 1h: ${bars1h.length}`);

  const gates = buildLookups(bars4h, bars1h);
  const rsi15m = calcRsiArray(bars15m.map(b => b.c), 14);

  console.log(`\nEjecutando detectores con modelo productivo exacto...`);

  const vav = detectVelaAVela(bars15m, rsi15m, gates);
  const acc = detectAcumulado(bars15m, rsi15m, gates);

  console.log(`  VELA_A_VELA: ${vav.length} señales`);
  console.log(`  ACUMULADO:   ${acc.length} señales`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' ACCUMULATED DROP — MODELO PRODUCTIVO — SOLUSDT OOS');
  console.log(' (mismos gates: S1 4h + slope 1h + Lupa CIMA V2)');
  console.log('══════════════════════════════════════════════════════════');

  report(vav, 'A) VELA_A_VELA — producción actual');
  report(acc, 'B) ACUMULADO — propuesta (mismo modelo, distinto drop)');
  compareExclusivas(vav, acc);

  console.log('\n══════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
