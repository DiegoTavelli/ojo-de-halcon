#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// EMA+BB — T1 Quality Score Backtest v3 2026-06
//
// Implementa el score T1 del PineScript t1-quality-overlay-v3.pine
// y compara resultados por nivel de calidad del squeeze expansion.
//
// SCORE T1 (0–3 puntos):
//   +1  CI < 35 en momento de expansión  (trending fuerte)
//   +1  Squeeze duró ≥ sqz_min_bars velas consecutivas antes de expandir
//   +1  Volumen en vela de expansión > vol_exp_thr × promedio
//
// PREREQUISITO (igual que v2 pure):
//   BBW% rank cruza ≤15% → >15% (squeeze end)
//   CI < 42
//   EMA20 slope en dirección
//
// Resultados: por símbolo × por score mínimo (≥0, ≥1, ≥2, ≥3)
// Datos locales: colibri/sim/data/*.json (~13 meses, 37k velas)
// ─────────────────────────────────────────────────────────────────────────────

'use strict';
const fs   = require('fs');
const path = require('path');

// ─── CONFIG ──────────────────────────────────────────────────────────────────
const SYMBOLS = ['SOLUSDT', 'AVAXUSDT', 'NEARUSDT', 'APTUSDT'];

const DATA_DIR = path.join(__dirname, '../colibri/sim/data');

const TP_PCT       = 0.010;
const SL_PCT       = 0.010;
const MAX_BARS     = 50;
const COOLDOWN     = 3;

// BB / EMA / CI
const BB_LEN       = 20;
const BB_MULT      = 2.0;
const EMA20_P      = 20;
const ATR_P        = 14;
const CI_P         = 14;
const CI_MAX       = 42;    // trending
const CI_STRONG    = 35;    // trending fuerte (+1 score)
const SQZ_LB       = 20;
const SQZ_PCT      = 15;

// Score T1 — dimensiones de calidad
const SQZ_MIN_BARS = 5;     // duración mínima de squeeze para +1
const VOL_EXP_THR  = 1.2;  // vol en expansión > 1.2× promedio para +1

// ─── LOAD LOCAL DATA ─────────────────────────────────────────────────────────
function loadBars(symbol) {
  const file = path.join(DATA_DIR, `${symbol}-15m.json`);
  if (!fs.existsSync(file)) {
    // APTUSDT puede no existir localmente — skip
    return null;
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')).map(r => ({
    t: r.openTime,
    o: Number(r.open),
    h: Number(r.high),
    l: Number(r.low),
    c: Number(r.close),
    v: Number(r.volume),
  }));
}

// ─── INDICATORS ──────────────────────────────────────────────────────────────
function ema(arr, p, i) {
  const k = 2 / (p + 1);
  let v = arr[i - p + 1];
  for (let j = i - p + 2; j <= i; j++) v = arr[j] * k + v * (1 - k);
  return v;
}
function sma(arr, p, i) {
  let s = 0;
  for (let j = i - p + 1; j <= i; j++) s += arr[j];
  return s / p;
}
function stdev(arr, p, i) {
  const m = sma(arr, p, i);
  let s = 0;
  for (let j = i - p + 1; j <= i; j++) s += (arr[j] - m) ** 2;
  return Math.sqrt(s / p);
}
function calcCI(bars, p, i) {
  let trSum = 0;
  for (let j = i - p + 1; j <= i; j++)
    trSum += Math.max(bars[j].h - bars[j].l, Math.abs(bars[j].h - bars[j-1].c), Math.abs(bars[j].l - bars[j-1].c));
  const hh = Math.max(...bars.slice(i - p + 1, i + 1).map(b => b.h));
  const ll = Math.min(...bars.slice(i - p + 1, i + 1).map(b => b.l));
  const range = hh - ll;
  if (range <= 0) return 50;
  return Math.max(0, Math.min(100, 100 * Math.log10(trSum / range) / Math.log10(p)));
}
function calcBBWRank(closes, p, mult, lb, i) {
  const widths = [];
  for (let j = i - lb + 1; j <= i; j++) {
    const m = sma(closes, p, j), s = stdev(closes, p, j);
    widths.push((m + mult * s - (m - mult * s)) / m);
  }
  const lo = Math.min(...widths), hi = Math.max(...widths);
  if (hi === lo) return 50;
  return (widths[widths.length - 1] - lo) / (hi - lo) * 100;
}

// Duración consecutiva del squeeze hasta la barra i (inclusive)
// Devuelve cuántas velas seguidas estuvo is_sqz=true ANTES de i
function sqzDurationBefore(closes, p, mult, lb, pct, i) {
  let dur = 0;
  for (let j = i - 1; j >= i - 40; j--) {
    const rank = calcBBWRank(closes, p, mult, lb, j);
    if (rank <= pct) dur++;
    else break;
  }
  return dur;
}

// ─── SIMULATE ────────────────────────────────────────────────────────────────
function sim(bars, idx, dir) {
  const entry = bars[idx].c;
  const tp = dir === 'SHORT' ? entry * (1 - TP_PCT) : entry * (1 + TP_PCT);
  const sl = dir === 'SHORT' ? entry * (1 + SL_PCT) : entry * (1 - SL_PCT);
  for (let i = idx + 1; i < bars.length && i <= idx + MAX_BARS; i++) {
    if (dir === 'SHORT') {
      if (bars[i].l <= tp) return 'TP';
      if (bars[i].h >= sl) return 'SL';
    } else {
      if (bars[i].h >= tp) return 'TP';
      if (bars[i].l <= sl) return 'SL';
    }
  }
  return 'TIMEOUT';
}

// ─── BUILD SIGNALS ────────────────────────────────────────────────────────────
function buildSignals(bars) {
  const closes = bars.map(b => b.c);
  const vols   = bars.map(b => b.v);
  const WARMUP = Math.max(BB_LEN, EMA20_P, ATR_P, CI_P, SQZ_LB) + 15;
  const signals = [];

  let lastShort = -99, lastLong = -99;

  for (let i = WARMUP; i < bars.length - MAX_BARS - 1; i++) {
    // T1 trigger: BBW rank cruza ≤15% → >15%
    const rank     = calcBBWRank(closes, BB_LEN, BB_MULT, SQZ_LB, i);
    const rankPrev = calcBBWRank(closes, BB_LEN, BB_MULT, SQZ_LB, i - 1);
    if (!(rankPrev <= SQZ_PCT && rank > SQZ_PCT)) continue;

    // Base: CI < 42 + EMA slope
    const ci = calcCI(bars, CI_P, i);
    if (ci >= CI_MAX) continue;

    const e20  = ema(closes, EMA20_P, i);
    const e20b = ema(closes, EMA20_P, i - 3);
    const slopeUp = (e20 - e20b) / e20b >  0.0001;
    const slopeDn = (e20 - e20b) / e20b < -0.0001;
    if (!slopeUp && !slopeDn) continue;

    // Score T1
    const ciStrong   = ci < CI_STRONG;                                      // +1
    const sqzDur     = sqzDurationBefore(closes, BB_LEN, BB_MULT, SQZ_LB, SQZ_PCT, i);
    const durLong    = sqzDur >= SQZ_MIN_BARS;                              // +1
    const volSma     = sma(vols, 20, i);
    const volRatio   = bars[i].v / volSma;
    const volBreak   = volRatio >= VOL_EXP_THR;                             // +1
    const t1score    = (ciStrong ? 1 : 0) + (durLong ? 1 : 0) + (volBreak ? 1 : 0);

    for (const dir of ['SHORT', 'LONG']) {
      if (dir === 'SHORT' && !slopeDn) continue;
      if (dir === 'LONG'  && !slopeUp) continue;

      const lastSig = dir === 'SHORT' ? lastShort : lastLong;
      if (i - lastSig < COOLDOWN) continue;

      const result = sim(bars, i, dir);
      signals.push({ i, dir, t1score, result, sqzDur, volRatio, ci });

      if (dir === 'SHORT') lastShort = i; else lastLong = i;
    }
  }
  return signals;
}

// ─── STATS ───────────────────────────────────────────────────────────────────
function stats(sigs) {
  if (!sigs.length) return null;
  const tp  = sigs.filter(s => s.result === 'TP').length;
  const sl  = sigs.filter(s => s.result === 'SL').length;
  const to  = sigs.filter(s => s.result === 'TIMEOUT').length;
  const wr  = tp + sl > 0 ? (tp / (tp + sl) * 100).toFixed(1) : '-';
  const pnl = ((tp * TP_PCT - sl * SL_PCT) * 100).toFixed(1);
  const sh  = sigs.filter(s => s.dir === 'SHORT').length;
  const lo  = sigs.filter(s => s.dir === 'LONG').length;
  return { n: sigs.length, tp, sl, to, wr, pnl, sh, lo };
}

function printRow(label, st) {
  if (!st) { console.log(`  ${label.padEnd(14)} sin datos`); return; }
  const sl = `${st.sh}S/${st.lo}L`;
  console.log(
    `  ${label.padEnd(14)}` +
    ` N=${String(st.n).padEnd(5)}` +
    ` WR=${String(st.wr + '%').padEnd(8)}` +
    ` PnL=${String(st.pnl + '%').padEnd(8)}` +
    ` ${sl.padEnd(10)}` +
    ` TO=${st.to}`
  );
}

// ─── MAIN ────────────────────────────────────────────────────────────────────
console.log('\n══════════════════════════════════════════════════════════════════════');
console.log(' T1 Quality Score Backtest v3 — 2026-06');
console.log(' ~13 meses 15m | TP1%/SL1% | CI<42+slope base | Score 0-3');
console.log(' +1 CI<35  |  +1 squeeze≥5v  |  +1 vol expansión>1.2×');
console.log('══════════════════════════════════════════════════════════════════════');

for (const sym of SYMBOLS) {
  console.log(`\n${'═'.repeat(72)}\n  ${sym}\n${'═'.repeat(72)}`);

  const bars = loadBars(sym);
  if (!bars) { console.log('  Sin datos locales — skip'); continue; }

  const desde = new Date(bars[0].t).toISOString().slice(0, 10);
  const hasta = new Date(bars[bars.length - 1].t).toISOString().slice(0, 10);
  console.log(`  ${bars.length} velas (${desde} → ${hasta})\n`);

  const all = buildSignals(bars);

  printRow('score ≥0 (todo)', stats(all));
  printRow('score ≥1',        stats(all.filter(s => s.t1score >= 1)));
  printRow('score ≥2',        stats(all.filter(s => s.t1score >= 2)));
  printRow('score = 3',       stats(all.filter(s => s.t1score === 3)));

  // Desglose por dimensión individual
  console.log('\n  — Desglose por dimensión (sobre score≥0):');
  printRow('  CI<35 solo',    stats(all.filter(s => s.ci < CI_STRONG)));
  printRow('  dur≥5v solo',   stats(all.filter(s => s.sqzDur >= SQZ_MIN_BARS)));
  printRow('  vol>1.2x solo', stats(all.filter(s => s.volRatio >= VOL_EXP_THR)));

  // Distribución de scores
  const dist = [0,1,2,3].map(sc => all.filter(s => s.t1score === sc).length);
  console.log(`\n  Distribución: score0=${dist[0]}  score1=${dist[1]}  score2=${dist[2]}  score3=${dist[3]}`);
}

console.log('\nFin.\n');
