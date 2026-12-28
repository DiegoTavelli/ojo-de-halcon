/**
 * tests/mfs-1m-sol-oos.ts
 *
 * MFS-1m backtest sobre SOLUSDT — período OOS completo (2024-06-01 → hoy).
 *
 * Metodología:
 *   1. Descarga klines 15m + 4h + 1h para detectar señales IC Matrix (mismo
 *      detector que ic-matrix-oos-validation.cjs, filtros: C0 + noH3 + RSI≥65 + score≥4)
 *   2. Descarga TODOS los 1m del período OOS en una sola sesión paginada → .cache/
 *   3. Para cada señal detectada, slicea el array 1m en memoria (sin red extra)
 *      y simula MFS-1m tick a tick en la ventana de 30 minutos post-señal
 *   4. Reporta por señal: bloqueó / entrada MFS / precio / outcome desde ese precio
 *   5. Compara WR: entrada naive (close M1) vs entrada MFS
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/mfs-1m-sol-oos.ts
 *
 * Primera corrida: ~3-5 min (descarga ~1M velas 1m + 15m/4h/1h).
 * Corridas siguientes: segundos (todo desde .cache/).
 */

import { fetchCandles } from '../framework/data/fetcher';

// ─── Constantes ───────────────────────────────────────────────────────────────

const SYMBOL    = 'SOLUSDT';
const OOS_START = new Date('2024-06-01').getTime();
const OOS_END   = Date.now();

const MS_1M  = 60_000;
const MS_15M = 15 * 60_000;
const MS_1H  = 60 * 60_000;
const MS_4H  = 4 * 60 * 60_000;

// Ventana MFS-1m: 30 minutos post-señal (2 velas 15m)
const TRIGGER_WINDOW_MS = 30 * MS_1M;

// Parámetros MFS-1m (primera corrida: Δ_min dinámico = drop15m × 0.5)
const RSI_PERIOD_1M = 7;
const DELTA_RATIO   = 0.5;   // Δ_min = drop15m × DELTA_RATIO

// Backtesting SL/TP: simula outcome desde precio de entrada MFS
// (mismo método que OOS validation: SL/TP en klines 15m siguientes)
const SL_ATR_MULT = 0.20;
const MAX_BARS_15M = 192;   // cap 48h = 192 × 15m
const LEV = 10;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface Kline { ts: number; o: number; h: number; l: number; c: number; v: number; }

interface IcSignal {
  ts:        number;   // ts de la vela 15m donde se detectó M1
  direction: 'SHORT' | 'LONG';
  m1Rsi:     number;   // RSI del pico
  drop15m:   number;   // caída desde el pico (pp)
  score:     number;   // Lupa score simplificado (RSI height + peakCount + timing)
  entryNaive: number;  // precio de entrada naive (close de la vela M1 en 15m)
  sl:        number;
  tp:        number;
  outcome?:  'TP' | 'SL' | 'UNRESOLVED';
  pnlPct?:   number;
}

interface MfsResult {
  signal:         IcSignal;
  mfsConfirmed:   boolean;
  mfsEntryPrice:  number | null;
  mfsEntryMin:    number | null;   // minuto dentro de la ventana (0-29)
  activationRsi:  number;
  miniPeak:       number;
  deltaAchieved:  number;
  deltaMin:       number;
  fairPoint:      number;
  mfsOutcome?:    'TP' | 'SL' | 'UNRESOLVED';
  mfsPnlPct?:     number;
}

// ─── RSI Wilder ───────────────────────────────────────────────────────────────

function calcRsiArray(closes: number[], period: number): number[] {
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
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
    r[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return r;
}

// ─── Indicadores 15m ──────────────────────────────────────────────────────────

function ema(values: number[], p: number): number[] {
  const k = 2 / (p + 1), out = [...values];
  for (let i = 1; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
  return out;
}

function calcImpulse(closes: number[]): 'BULL' | 'BEAR' | 'NEUTRAL' {
  if (closes.length < 35) return 'NEUTRAL';
  const e13 = ema(closes, 13);
  const ml   = ema(closes, 12).map((v, i) => v - ema(closes, 26)[i]);
  const hist = ml.map((v, i) => v - ema(ml, 9)[i]);
  const n    = closes.length - 1;
  const bullE = e13[n] > e13[n - 1];
  const bullH = hist[n] > hist[n - 1];
  if (bullE && bullH) return 'BULL';
  if (!bullE && !bullH) return 'BEAR';
  return 'NEUTRAL';
}

function calcAtr(klines: Kline[], period = 14): number {
  if (klines.length < period + 1) return 0;
  const trs = klines.slice(-period - 1).map((k, i, arr) => {
    if (i === 0) return k.h - k.l;
    return Math.max(k.h - k.l, Math.abs(k.h - arr[i-1].c), Math.abs(k.l - arr[i-1].c));
  });
  return trs.slice(1).reduce((s, v) => s + v, 0) / period;
}

// ─── Detector de señales IC Matrix (OOS style) ────────────────────────────────

function detectSignals(
  bars15m: Kline[],
  map4h: Map<number, Kline>,
  map1h: Map<number, Kline>,
): IcSignal[] {
  const closes = bars15m.map(b => b.c);
  const rsi    = calcRsiArray(closes, 14);
  const LOOKBACK = 40;
  const signals: IcSignal[] = [];

  for (let i = LOOKBACK + 1; i < bars15m.length - MAX_BARS_15M - 2; i++) {
    const ts  = bars15m[i].ts;
    if (ts < OOS_START || ts > OOS_END) continue;

    const rNow = rsi[i], rPrev = rsi[i-1], rNext = rsi[i+1];
    if (rNow === null || rPrev === null || rNext === null) continue;

    // CIMA SHORT: pico local en zona [48, 62) — señal débil en zona media
    const isCIMA = rNow >= 48 && rNow < 62 && rNow > rPrev && rNow > rNext
                   && (rNow - rsi[i+1]) >= 3; // drop mínimo 3pp post-pico
    if (!isCIMA) continue;

    const dir = 'SHORT' as const;

    // C0: S1 4h
    const slot4h = Math.floor(ts / MS_4H) * MS_4H;
    let best4h: Kline | null = null, bt = -Infinity;
    for (const [t, v] of map4h) if (t <= slot4h && t > bt) { bt = t; best4h = v; }
    if (!best4h) continue;

    const s4hCloses = [...map4h.entries()]
      .filter(([t]) => t <= slot4h)
      .sort(([a], [b]) => a - b)
      .slice(-35).map(([, v]) => v.c);
    const s4h = calcImpulse(s4hCloses);
    const c0ok = dir === 'SHORT'
      ? (s4h === 'BEAR' || s4h === 'NEUTRAL')
      : (s4h === 'BULL' || s4h === 'NEUTRAL');
    if (!c0ok) continue;

    // noH3: hora dentro de ventana 4h
    const h4win = Math.floor((ts % MS_4H) / MS_1H);
    if (h4win >= 3) continue;

    // Score Lupa simplificado (CIMA: sin rsiScore alto, peakCount + timing)
    let score = 0;
    if (dir === 'SHORT') {
      if (rNow >= 75) score += 3; else if (rNow >= 70) score += 2; else score += 1;
    } else {
      if (rNow <= 25) score += 3; else if (rNow <= 30) score += 2; else score += 1;
    }
    let peakCount = 0;
    for (let j = Math.max(0, i - LOOKBACK); j < i; j++) {
      const v = rsi[j];
      if (dir === 'SHORT' && v > 55 && rsi[j-1] !== undefined && rsi[j+1] !== undefined
          && v > rsi[j-1] && v > rsi[j+1]) peakCount++;
      if (dir === 'LONG' && v < 45 && rsi[j-1] !== undefined && rsi[j+1] !== undefined
          && v < rsi[j-1] && v < rsi[j+1]) peakCount++;
    }
    score += Math.min(peakCount, 2);
    score += h4win <= 1 ? 1 : 0;
    if (score < 2) continue; // CIMA: score mínimo 2 (peakCount + timing)

    // drop15m: caída post-pico (usamos próxima vela como proxy)
    const dropPt = Math.abs(rNow - rsi[i+1]);

    // SL/TP con ATR
    const entry = bars15m[i].c;
    const atr4  = calcAtr([...map4h.values()].sort((a,b)=>a.ts-b.ts), 14);
    const slDist = Math.abs(bars15m[i].h - entry) + atr4 * SL_ATR_MULT;
    const sl = dir === 'SHORT' ? entry + slDist : entry - slDist;
    const tp = dir === 'SHORT' ? entry - slDist : entry + slDist;
    if (dir === 'SHORT' && (sl <= entry || tp >= entry)) continue;
    if (dir === 'LONG'  && (sl >= entry || tp <= entry)) continue;

    // Outcome naive desde entry (close M1)
    let outcome: 'TP' | 'SL' | 'UNRESOLVED' = 'UNRESOLVED';
    let pnlPct = 0;
    for (let k = 1; k <= MAX_BARS_15M && i + k < bars15m.length; k++) {
      const b = bars15m[i + k];
      if (dir === 'SHORT') {
        if (b.h >= sl) { outcome = 'SL'; pnlPct = -((sl - entry) / entry * 100); break; }
        if (b.l <= tp) { outcome = 'TP'; pnlPct =  (entry - tp) / entry * 100; break; }
      } else {
        if (b.l <= sl) { outcome = 'SL'; pnlPct = -((entry - sl) / entry * 100); break; }
        if (b.h >= tp) { outcome = 'TP'; pnlPct =  (tp - entry) / entry * 100; break; }
      }
      if (k === MAX_BARS_15M) {
        pnlPct = dir === 'SHORT'
          ? (entry - bars15m[i+k].c) / entry * 100
          : (bars15m[i+k].c - entry) / entry * 100;
      }
    }

    signals.push({ ts, direction: dir, m1Rsi: rNow, drop15m: dropPt,
                   score, entryNaive: entry, sl, tp, outcome, pnlPct });
  }

  return signals;
}

// ─── Simulador MFS-1m ─────────────────────────────────────────────────────────

function simulateMfs(
  candles1m: Kline[],
  rsi1m: number[],
  signalTs: number,
  deltaMin: number,
  direction: 'SHORT' | 'LONG',
): { confirmed: boolean; entryPrice: number | null; entryMin: number | null;
     activationRsi: number; miniPeak: number; fairPoint: number; deltaAchieved: number } {

  const windowStart = signalTs + MS_15M; // empieza en la SIGUIENTE vela 15m (como CIMA)
  const windowEnd   = windowStart + TRIGGER_WINDOW_MS;

  const startIdx = candles1m.findIndex(c => c.ts >= windowStart);
  if (startIdx < 0) return { confirmed: false, entryPrice: null, entryMin: null,
                              activationRsi: 0, miniPeak: 0, fairPoint: 0, deltaAchieved: 0 };

  const activationRsi = rsi1m[startIdx];
  let miniPeak = activationRsi;
  let miniRallyConfirmed = false;
  let confirmed = false;
  let entryPrice: number | null = null;
  let entryMin: number | null = null;

  for (let i = startIdx; i < rsi1m.length && candles1m[i].ts < windowEnd; i++) {
    const rsi = rsi1m[i];
    const minFromStart = Math.round((candles1m[i].ts - windowStart) / MS_1M);

    // Para SHORT: buscamos pico alto (rebote en sobrecompra) → luego caída
    // Para LONG:  buscamos piso bajo (caída a oversold) → luego subida
    if (direction === 'SHORT') {
      if (rsi > miniPeak) miniPeak = rsi;
      if (!miniRallyConfirmed && (miniPeak - activationRsi) >= deltaMin) miniRallyConfirmed = true;
      if (miniRallyConfirmed && !confirmed) {
        const fp = (miniPeak + activationRsi) / 2;
        if (rsi <= fp) {
          confirmed = true; entryPrice = candles1m[i].c; entryMin = minFromStart;
        }
      }
    } else {
      if (rsi < miniPeak) miniPeak = rsi;
      if (!miniRallyConfirmed && (activationRsi - miniPeak) >= deltaMin) miniRallyConfirmed = true;
      if (miniRallyConfirmed && !confirmed) {
        const fp = (activationRsi + miniPeak) / 2;
        if (rsi >= fp) {
          confirmed = true; entryPrice = candles1m[i].c; entryMin = minFromStart;
        }
      }
    }
  }

  const fairPoint = direction === 'SHORT'
    ? (miniPeak + activationRsi) / 2
    : (activationRsi + miniPeak) / 2;
  const deltaAchieved = direction === 'SHORT'
    ? miniPeak - activationRsi
    : activationRsi - miniPeak;

  return { confirmed, entryPrice, entryMin, activationRsi, miniPeak, fairPoint, deltaAchieved };
}

// ─── Simula outcome desde precio MFS ─────────────────────────────────────────

function simOutcome(
  bars15m: Kline[],
  signalIdx: number,
  mfsEntry: number,
  sl: number,
  tp: number,
  dir: 'SHORT' | 'LONG',
): { outcome: 'TP' | 'SL' | 'UNRESOLVED'; pnlPct: number } {
  // Ajustar SL/TP al nuevo precio de entrada (mantiene distancia relativa)
  const naiveEntry = bars15m[signalIdx].c;
  const slDist = Math.abs(sl - naiveEntry);
  const tpDist = Math.abs(tp - naiveEntry);
  const newSl = dir === 'SHORT' ? mfsEntry + slDist : mfsEntry - slDist;
  const newTp = dir === 'SHORT' ? mfsEntry - tpDist : mfsEntry + tpDist;

  for (let k = 1; k <= MAX_BARS_15M && signalIdx + k < bars15m.length; k++) {
    const b = bars15m[signalIdx + k];
    if (dir === 'SHORT') {
      if (b.h >= newSl) return { outcome: 'SL', pnlPct: -((newSl - mfsEntry) / mfsEntry * 100) };
      if (b.l  <= newTp) return { outcome: 'TP', pnlPct:  (mfsEntry - newTp) / mfsEntry * 100 };
    } else {
      if (b.l  <= newSl) return { outcome: 'SL', pnlPct: -((mfsEntry - newSl) / mfsEntry * 100) };
      if (b.h >= newTp)  return { outcome: 'TP', pnlPct:  (newTp - mfsEntry) / mfsEntry * 100 };
    }
  }
  const last = bars15m[Math.min(signalIdx + MAX_BARS_15M, bars15m.length - 1)];
  const pnlPct = dir === 'SHORT'
    ? (mfsEntry - last.c) / mfsEntry * 100
    : (last.c - mfsEntry) / mfsEntry * 100;
  return { outcome: 'UNRESOLVED', pnlPct };
}

// ─── Stats helper ─────────────────────────────────────────────────────────────

function stats(results: Array<{ outcome?: string; pnlPct?: number }>) {
  const n  = results.length;
  if (!n) return null;
  const tp = results.filter(r => r.outcome === 'TP').length;
  const sl = results.filter(r => r.outcome === 'SL').length;
  const ur = results.filter(r => r.outcome === 'UNRESOLVED').length;
  const wr = tp / n * 100;
  const avgPnl = results.reduce((s, r) => s + (r.pnlPct ?? 0), 0) / n;
  return { n, tp, sl, ur, wr, avgPnl, avgPnlLev: avgPnl * LEV };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n' + '═'.repeat(72));
  console.log(' MFS-1m SOL OOS — SOLUSDT CIMA only (m1Rsi [48,62)) 2024-06-01 → hoy');
  console.log(' RSI 1m period: ' + RSI_PERIOD_1M + '  |  Δ_min = drop15m × ' + DELTA_RATIO);
  console.log('═'.repeat(72));

  // 1. Descarga klines
  console.log('\n[1/4] Descargando klines...');

  process.stdout.write('  15m... ');
  const raw15m  = await fetchCandles(SYMBOL, '15m', OOS_START - 2 * MS_4H, OOS_END, false);
  console.log(`${raw15m.length} velas`);

  process.stdout.write('  4h...  ');
  const raw4h   = await fetchCandles(SYMBOL, '4h',  OOS_START - 10 * MS_4H, OOS_END, false);
  console.log(`${raw4h.length} velas`);

  process.stdout.write('  1h...  ');
  const raw1h   = await fetchCandles(SYMBOL, '1h',  OOS_START - 5 * MS_4H, OOS_END, false);
  console.log(`${raw1h.length} velas`);

  process.stdout.write('  1m...  ');
  const raw1m   = await fetchCandles(SYMBOL, '1m',  OOS_START - MS_1H, OOS_END, false);
  console.log(`${raw1m.length} velas  ← descarga completa OOS`);

  // 2. Preparar estructuras
  console.log('\n[2/4] Preparando índices...');

  const bars15m: Kline[] = raw15m.map(k => ({ ts: k.ts, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
  const bars1m:  Kline[] = raw1m.map(k  => ({ ts: k.ts, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));

  const map4h = new Map<number, Kline>();
  for (const k of raw4h) map4h.set(k.ts, { ts: k.ts, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v });

  const map1h = new Map<number, Kline>();
  for (const k of raw1h) map1h.set(k.ts, { ts: k.ts, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v });

  // RSI 1m sobre toda la historia
  const closes1m = bars1m.map(b => b.c);
  const rsi1m    = calcRsiArray(closes1m, RSI_PERIOD_1M);
  console.log(`  RSI 1m calculado sobre ${closes1m.length} velas`);

  // 3. Detectar señales
  console.log('\n[3/4] Detectando señales IC Matrix (OOS)...');
  const signals = detectSignals(bars15m, map4h, map1h);
  console.log(`  ${signals.length} señales detectadas (CIMA: C0 + noH3 + m1Rsi[48,62) + drop≥3pp + score≥2)`);

  // 4. Simular MFS-1m por señal
  console.log('\n[4/4] Simulando MFS-1m...');
  const results: MfsResult[] = [];
  const bars15mTs = bars15m.map(b => b.ts);

  for (const sig of signals) {
    const sigIdx = bars15mTs.indexOf(sig.ts);
    if (sigIdx < 0) continue;

    const deltaMin = sig.drop15m * DELTA_RATIO;

    const mfs = simulateMfs(bars1m, rsi1m, sig.ts, deltaMin, sig.direction);

    let mfsOutcome: 'TP' | 'SL' | 'UNRESOLVED' | undefined;
    let mfsPnlPct: number | undefined;

    if (mfs.confirmed && mfs.entryPrice !== null) {
      const out = simOutcome(bars15m, sigIdx, mfs.entryPrice, sig.sl, sig.tp, sig.direction);
      mfsOutcome = out.outcome;
      mfsPnlPct  = out.pnlPct;
    }

    results.push({
      signal: sig, mfsConfirmed: mfs.confirmed,
      mfsEntryPrice: mfs.entryPrice, mfsEntryMin: mfs.entryMin,
      activationRsi: mfs.activationRsi, miniPeak: mfs.miniPeak,
      deltaAchieved: mfs.deltaAchieved, deltaMin,
      fairPoint: mfs.fairPoint, mfsOutcome, mfsPnlPct,
    });
  }

  // ─── Reporte ────────────────────────────────────────────────────────────────

  const SEP = '─'.repeat(72);
  console.log('\n' + '═'.repeat(72));
  console.log(' RESULTADOS');
  console.log('═'.repeat(72));

  const confirmed = results.filter(r => r.mfsConfirmed);
  const blocked   = results.filter(r => !r.mfsConfirmed);

  console.log(`\n  Total señales analizadas:  ${results.length}`);
  console.log(`  MFS confirmó entrada:      ${confirmed.length} (${(confirmed.length/results.length*100).toFixed(1)}%)`);
  console.log(`  MFS bloqueó:               ${blocked.length} (${(blocked.length/results.length*100).toFixed(1)}%)`);

  // Stats naive (entrada en close M1)
  const sNaive = stats(results.map(r => ({ outcome: r.signal.outcome, pnlPct: r.signal.pnlPct })));
  console.log(`\n${SEP}`);
  console.log('  ENTRADA NAIVE (close M1 en 15m)');
  console.log(SEP);
  if (sNaive) {
    console.log(`  N=${sNaive.n}  WR=${sNaive.wr.toFixed(1)}%  avg${LEV}x=${sNaive.avgPnlLev.toFixed(2)}%`);
    console.log(`  TP=${sNaive.tp}  SL=${sNaive.sl}  UR=${sNaive.ur}`);
  }

  // Stats MFS (solo señales donde MFS confirmó)
  const sMfs = stats(confirmed.map(r => ({ outcome: r.mfsOutcome, pnlPct: r.mfsPnlPct })));
  console.log(`\n${SEP}`);
  console.log('  ENTRADA MFS-1m (cuando confirmó)');
  console.log(SEP);
  if (sMfs) {
    console.log(`  N=${sMfs.n}  WR=${sMfs.wr.toFixed(1)}%  avg${LEV}x=${sMfs.avgPnlLev.toFixed(2)}%`);
    console.log(`  TP=${sMfs.tp}  SL=${sMfs.sl}  UR=${sMfs.ur}`);
  }

  // Naive solo sobre las mismas señales que MFS confirmó (control justo)
  const sNaiveControl = stats(confirmed.map(r => ({ outcome: r.signal.outcome, pnlPct: r.signal.pnlPct })));
  console.log(`\n${SEP}`);
  console.log('  NAIVE sobre mismo subconjunto que MFS confirmó (control)');
  console.log(SEP);
  if (sNaiveControl) {
    console.log(`  N=${sNaiveControl.n}  WR=${sNaiveControl.wr.toFixed(1)}%  avg${LEV}x=${sNaiveControl.avgPnlLev.toFixed(2)}%`);
  }

  // Stats señales bloqueadas (naive) — ¿MFS bloqueó TP o SL?
  const sBlocked = stats(blocked.map(r => ({ outcome: r.signal.outcome, pnlPct: r.signal.pnlPct })));
  console.log(`\n${SEP}`);
  console.log('  SEÑALES BLOQUEADAS por MFS (outcome naive)');
  console.log(SEP);
  if (sBlocked) {
    console.log(`  N=${sBlocked.n}  WR=${sBlocked.wr.toFixed(1)}%  avg${LEV}x=${sBlocked.avgPnlLev.toFixed(2)}%`);
    console.log(`  TP=${sBlocked.tp}  SL=${sBlocked.sl}  UR=${sBlocked.ur}`);
    console.log(`  (si WR bloqueadas < WR confirmadas → MFS discrimina bien)`);
  }

  // Desglose por activationRsi
  console.log(`\n${SEP}`);
  console.log('  DESGLOSE por activationRsi1m al inicio del Trigger');
  console.log(SEP);
  const buckets = [
    { label: 'activationRsi < 30  (oversold profundo)', fn: (r: MfsResult) => r.activationRsi < 30 },
    { label: 'activationRsi 30-45 (oversold moderado)', fn: (r: MfsResult) => r.activationRsi >= 30 && r.activationRsi < 45 },
    { label: 'activationRsi 45-60 (zona media)        ', fn: (r: MfsResult) => r.activationRsi >= 45 && r.activationRsi < 60 },
    { label: 'activationRsi ≥ 60  (zona alta)         ', fn: (r: MfsResult) => r.activationRsi >= 60 },
  ];
  for (const b of buckets) {
    const sub = results.filter(b.fn);
    const conf = sub.filter(r => r.mfsConfirmed).length;
    console.log(`  ${b.label}  N=${sub.length}  MFS_conf=${conf} (${sub.length ? (conf/sub.length*100).toFixed(0) : '-'}%)`);
  }

  // Top 10 casos más interesantes (MFS confirmó con mayor mejora de precio)
  console.log(`\n${SEP}`);
  console.log('  TOP 10 — MFS confirmó, mayor delta activationRsi→miniPeak');
  console.log(SEP);
  const top10 = [...confirmed]
    .sort((a, b) => b.deltaAchieved - a.deltaAchieved)
    .slice(0, 10);
  for (const r of top10) {
    const dt = new Date(r.signal.ts).toISOString().slice(0, 16);
    console.log(
      `  ${dt}  actRsi=${r.activationRsi.toFixed(1)}` +
      `  miniPeak=${r.miniPeak.toFixed(1)}  Δ=${r.deltaAchieved.toFixed(1)}pp` +
      `  entry@min${r.mfsEntryMin}` +
      `  naive=${r.signal.outcome}  mfs=${r.mfsOutcome}`
    );
  }

  console.log('\n' + '═'.repeat(72) + '\n');
}

main().catch(console.error);
