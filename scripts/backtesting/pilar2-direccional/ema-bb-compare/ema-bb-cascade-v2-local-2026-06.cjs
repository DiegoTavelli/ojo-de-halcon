#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// EMA+BB Cascade — Backtest Local v2 2026-06
//
// Igual que v1 pero lee datos locales (~13 meses, 37k velas por símbolo)
// en lugar de descargar de Binance. No bajar más velas.
//
// Datos: scripts/backtesting/pilar2-direccional/colibri/sim/data/
//   SOLUSDT-15m.json | AVAXUSDT-15m.json | NEARUSDT-15m.json
//   Período: 2025-04-30 → 2026-05-24
//
// ESTRATEGIA BASE:
//   CI(14) < 42  →  régimen trending
//   EMA20 slope en dirección
//
// TRIGGER T1 — Squeeze expansion:
//   BBW% percentil cruza de ≤15% a >15% (expansión desde squeeze)
//   Es la señal más temprana de la cascada.
//
// FILTROS probados:
//   pure     — solo base + T1
//   +E50     — EMA20 alineada con EMA50
//   +orig    — precio vino de banda 2σ en últimas 8 velas
//   +E50+org — ambos filtros
//
// TP/SL simétrico 1%/1%  |  Cooldown 3 velas  |  Max 50 velas timeout
// ─────────────────────────────────────────────────────────────────────────────

'use strict';
const fs   = require('fs');
const path = require('path');

// ─── CONFIG ──────────────────────────────────────────────────────────────────
const SYMBOLS = ['SOLUSDT', 'AVAXUSDT', 'NEARUSDT'];

const DATA_DIR = path.join(
  __dirname,
  '../colibri/sim/data'
);

const TP_PCT   = 0.010;
const SL_PCT   = 0.010;
const MAX_BARS = 50;
const COOLDOWN = 3;

// Indicadores
const BB_LEN   = 20;
const BB_MULT  = 2.0;
const EMA20_P  = 20;
const EMA50_P  = 50;
const ATR_P    = 14;
const RSI_P    = 14;
const CI_P     = 14;
const CI_MAX   = 42;
const SQZ_LB   = 20;
const SQZ_PCT  = 15;
const ORIG_WIN = 8;

// ─── LOAD LOCAL DATA ─────────────────────────────────────────────────────────
function loadBars(symbol) {
  const file = path.join(DATA_DIR, `${symbol}-15m.json`);
  const raw  = JSON.parse(fs.readFileSync(file, 'utf8'));
  // Formato local: { openTime, open, high, low, close, volume }
  return raw.map(r => ({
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
function calcATR(bars, p, i) {
  let s = 0;
  for (let j = i - p + 1; j <= i; j++)
    s += Math.max(bars[j].h - bars[j].l, Math.abs(bars[j].h - bars[j-1].c), Math.abs(bars[j].l - bars[j-1].c));
  return s / p;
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

// ─── SIMULATE ────────────────────────────────────────────────────────────────
function sim(bars, idx, dir) {
  const entry = bars[idx].c;
  const tp = dir === 'SHORT' ? entry * (1 - TP_PCT) : entry * (1 + TP_PCT);
  const sl = dir === 'SHORT' ? entry * (1 + SL_PCT) : entry * (1 - SL_PCT);
  for (let i = idx + 1; i < bars.length && i <= idx + MAX_BARS; i++) {
    if (dir === 'SHORT') {
      if (bars[i].l <= tp) return { r: 'TP', b: i - idx };
      if (bars[i].h >= sl) return { r: 'SL', b: i - idx };
    } else {
      if (bars[i].h >= tp) return { r: 'TP', b: i - idx };
      if (bars[i].l <= sl) return { r: 'SL', b: i - idx };
    }
  }
  return { r: 'TIMEOUT', b: MAX_BARS };
}

// ─── BASE CONDITIONS ─────────────────────────────────────────────────────────
function baseOk(bars, closes, i, dir) {
  const ci = calcCI(bars, CI_P, i);
  if (ci >= CI_MAX) return false;
  const e  = ema(closes, EMA20_P, i);
  const e3 = ema(closes, EMA20_P, i - 3);
  if (dir === 'SHORT') return (e - e3) / e3 < -0.0001;
  return (e - e3) / e3 > 0.0001;
}

// ─── OPTIONAL FILTERS ────────────────────────────────────────────────────────
function filterE50(closes, i, dir) {
  const e20 = ema(closes, EMA20_P, i);
  const e50 = ema(closes, EMA50_P, i);
  return dir === 'SHORT' ? e20 < e50 : e20 > e50;
}
function filterOrig(bars, closes, i, dir) {
  const m = sma(closes, BB_LEN, i), s = stdev(closes, BB_LEN, i);
  const upper = m + BB_MULT * s, lower = m - BB_MULT * s;
  if (dir === 'SHORT') {
    for (let j = i - ORIG_WIN; j < i; j++) if (bars[j].h >= upper) return true;
  } else {
    for (let j = i - ORIG_WIN; j < i; j++) if (bars[j].l <= lower) return true;
  }
  return false;
}

// ─── TRIGGER T1: SQUEEZE EXPANSION ───────────────────────────────────────────
function triggerT1(closes, i) {
  const rank     = calcBBWRank(closes, BB_LEN, BB_MULT, SQZ_LB, i);
  const rankPrev = calcBBWRank(closes, BB_LEN, BB_MULT, SQZ_LB, i - 1);
  return rankPrev <= SQZ_PCT && rank > SQZ_PCT;
}

// ─── RUN ONE CONFIG ──────────────────────────────────────────────────────────
function runConfig(bars, closes, useE50, useOrig) {
  const WARMUP = Math.max(BB_LEN, EMA20_P, EMA50_P, ATR_P, RSI_P, CI_P, SQZ_LB) + 10;
  const trades = [];
  let lastShort = -99, lastLong = -99;

  for (let i = WARMUP; i < bars.length - MAX_BARS - 1; i++) {
    for (const dir of ['SHORT', 'LONG']) {
      const lastSig = dir === 'SHORT' ? lastShort : lastLong;
      if (i - lastSig < COOLDOWN) continue;
      if (!baseOk(bars, closes, i, dir)) continue;
      if (useE50 && !filterE50(closes, i, dir)) continue;
      if (!triggerT1(closes, i)) continue;
      if (useOrig && !filterOrig(bars, closes, i, dir)) continue;

      const result = sim(bars, i, dir);
      trades.push({ dir, ...result });
      if (dir === 'SHORT') lastShort = i; else lastLong = i;
    }
  }
  return trades;
}

// ─── STATS ───────────────────────────────────────────────────────────────────
function stats(trades) {
  if (!trades.length) return { n: 0, wr: '-   ', pnl: '-      ', shorts: 0, longs: 0 };
  const tp  = trades.filter(t => t.r === 'TP').length;
  const sl  = trades.filter(t => t.r === 'SL').length;
  const to  = trades.filter(t => t.r === 'TIMEOUT').length;
  const wr  = tp + sl > 0 ? (tp / (tp + sl) * 100).toFixed(1) + '%' : '-   ';
  const pnl = ((tp * TP_PCT - sl * SL_PCT) * 100).toFixed(2) + '%';
  return {
    n: trades.length,
    wr,
    pnl,
    to,
    shorts: trades.filter(t => t.dir === 'SHORT').length,
    longs:  trades.filter(t => t.dir === 'LONG').length,
  };
}

// ─── CONFIGS ─────────────────────────────────────────────────────────────────
const CONFIGS = [
  { label: 'pure    ', e50: false, orig: false },
  { label: '+E50    ', e50: true,  orig: false },
  { label: '+orig   ', e50: false, orig: true  },
  { label: '+E50+org', e50: true,  orig: true  },
];

// ─── MAIN ────────────────────────────────────────────────────────────────────
function runSymbol(symbol) {
  process.stdout.write(`\nCargando ${symbol}...`);
  const bars   = loadBars(symbol);
  const closes = bars.map(b => b.c);
  const desde  = new Date(bars[0].t).toISOString().slice(0, 10);
  const hasta  = new Date(bars[bars.length - 1].t).toISOString().slice(0, 10);
  process.stdout.write(` ${bars.length} velas (${desde} → ${hasta})\n`);

  console.log(`\n  ${'Config'.padEnd(12)} ${'N'.padEnd(6)} ${'WR'.padEnd(8)} ${'PnL'.padEnd(9)} ${'S/L'.padEnd(10)} ${'TO'}`);
  console.log(`  ${'─'.repeat(55)}`);

  for (const cfg of CONFIGS) {
    const t = stats(runConfig(bars, closes, cfg.e50, cfg.orig));
    const sl = `${t.shorts}S/${t.longs}L`;
    console.log(`  ${cfg.label.padEnd(12)} ${String(t.n).padEnd(6)} ${t.wr.padEnd(8)} ${t.pnl.padEnd(9)} ${sl.padEnd(10)} ${t.to ?? '-'}`);
  }
}

console.log('\n══════════════════════════════════════════════════════════════════');
console.log(' EMA+BB Cascade — T1 Backtest Local v2 2026-06');
console.log(' ~13 meses 15m | TP1%/SL1% | Cooldown 3v | CI<42 + EMA slope');
console.log(' T1 = squeeze expansion (BBW% cruce ≤15% → >15%)');
console.log('══════════════════════════════════════════════════════════════════');

for (const sym of SYMBOLS) {
  console.log(`\n${'═'.repeat(66)}\n  ${sym}\n${'═'.repeat(66)}`);
  try { runSymbol(sym); }
  catch(e) { console.error(`  ERROR: ${e.message}`); }
}
console.log('\nFin.\n');
