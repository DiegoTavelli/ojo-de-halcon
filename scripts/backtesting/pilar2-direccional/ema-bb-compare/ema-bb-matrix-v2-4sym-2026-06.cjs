#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// EMA+BB Matrix Backtest v1 — 2026-06
//
// Registra TODAS las variables por señal T1 para construir matriz de confluencia.
// Implementa el modelo completo del overlay-v5: BB+KC+CI+EMA+MACD1h
//
// VARIABLES REGISTRADAS POR SEÑAL:
//   BB:    bb_pct (%B), bb_width_pct, dist_to_3sigma, bb_inside_kc (squeeze TTM)
//   KC:    sqz_dur (duración squeeze en velas), kc_width
//   CI:    valor exacto, categoría (fuerte/trend/trans/lateral)
//   EMA:   slope20_pct (fuerza del slope), dist_ema_pct, e50_align (bool)
//   MACD1h: hist_value, hist_dir (bull/bear/neut), hist_growing (bool)
//   Vol:   vol_ratio_expansion (en vela de expansión), vol_ratio_signal
//   Score: t1_score (0-4) desglosado por componente
//   Outcome: result (TP/SL/TIMEOUT), pct_move, bars_to_result
//
// Datos: colibri/sim/data/*.json (~13 meses, 37k velas 15m)
// MACD 1h: calculado resampleando las velas 15m a 1h nativamente
// ─────────────────────────────────────────────────────────────────────────────

'use strict';
const fs   = require('fs');
const path = require('path');

// ─── CONFIG ──────────────────────────────────────────────────────────────────
const SYMBOLS = ['SOLUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const DATA_DIR = path.join(__dirname, '../colibri/sim/data');

const TP_PCT       = 0.010;
const SL_PCT       = 0.010;
const MAX_BARS     = 50;
const COOLDOWN     = 3;

// BB
const BB_LEN       = 20;
const BB_MULT      = 2.0;
const BB_MULT3     = 3.0;
// KC
const KC_LEN       = 20;
const KC_MULT      = 1.5;
const KC_ATR_P     = 20;
// CI
const CI_P         = 14;
const CI_TREND     = 42;
const CI_STRONG    = 35;
// EMA
const EMA20_P      = 20;
const EMA50_P      = 50;
// ATR
const ATR_P        = 14;
// T1 quality
const SQZ_MIN_BARS = 5;
const VOL_EXP_THR  = 1.2;
// MACD 1h (calculado sobre velas 1h resampleadas)
const MACD_FAST    = 12;
const MACD_SLOW    = 26;
const MACD_SIG     = 9;

// ─── LOAD ────────────────────────────────────────────────────────────────────
function loadBars(symbol) {
  const file = path.join(DATA_DIR, `${symbol}-15m.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')).map(r => ({
    t: r.openTime, o: +r.open, h: +r.high, l: +r.low, c: +r.close, v: +r.volume,
  }));
}

// ─── INDICATORS ──────────────────────────────────────────────────────────────
function emaArr(arr, p) {
  const k = 2 / (p + 1);
  const out = new Array(arr.length).fill(NaN);
  if (arr.length < p) return out;
  let sum = 0;
  for (let i = 0; i < p; i++) sum += arr[i];
  out[p - 1] = sum / p;
  for (let i = p; i < arr.length; i++) out[i] = arr[i] * k + out[i-1] * (1 - k);
  return out;
}
function smaVal(arr, p, i) {
  if (i < p - 1) return NaN;
  let s = 0; for (let j = i - p + 1; j <= i; j++) s += arr[j]; return s / p;
}
function stdevVal(arr, p, i) {
  const m = smaVal(arr, p, i); if (isNaN(m)) return NaN;
  let s = 0; for (let j = i - p + 1; j <= i; j++) s += (arr[j] - m) ** 2;
  return Math.sqrt(s / p);
}
function atrVal(bars, p, i) {
  if (i < p) return NaN;
  let s = 0;
  for (let j = i - p + 1; j <= i; j++)
    s += Math.max(bars[j].h - bars[j].l, Math.abs(bars[j].h - bars[j-1].c), Math.abs(bars[j].l - bars[j-1].c));
  return s / p;
}
function ciVal(bars, p, i) {
  if (i < p) return 50;
  let trSum = 0;
  for (let j = i - p + 1; j <= i; j++)
    trSum += Math.max(bars[j].h - bars[j].l, Math.abs(bars[j].h - bars[j-1].c), Math.abs(bars[j].l - bars[j-1].c));
  const hh = Math.max(...bars.slice(i-p+1, i+1).map(b => b.h));
  const ll = Math.min(...bars.slice(i-p+1, i+1).map(b => b.l));
  const range = hh - ll;
  if (range <= 0) return 50;
  return Math.max(0, Math.min(100, 100 * Math.log10(trSum / range) / Math.log10(p)));
}
function bbwRankVal(closes, p, mult, lb, i) {
  if (i < lb + p - 1) return 50;
  const widths = [];
  for (let j = i - lb + 1; j <= i; j++) {
    const m = smaVal(closes, p, j), s = stdevVal(closes, p, j);
    if (isNaN(m) || isNaN(s)) continue;
    widths.push((m + mult*s - (m - mult*s)) / m);
  }
  if (!widths.length) return 50;
  const lo = Math.min(...widths), hi = Math.max(...widths);
  if (hi === lo) return 50;
  return (widths[widths.length-1] - lo) / (hi - lo) * 100;
}

// ─── RESAMPLE 15m → 1h ───────────────────────────────────────────────────────
function resampleTo1h(bars15m) {
  const h1map = new Map();
  for (const b of bars15m) {
    const key = Math.floor(b.t / 3600000) * 3600000;
    if (!h1map.has(key)) h1map.set(key, { t: key, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
    else {
      const h = h1map.get(key);
      h.h = Math.max(h.h, b.h);
      h.l = Math.min(h.l, b.l);
      h.c = b.c;
      h.v += b.v;
    }
  }
  return [...h1map.values()].sort((a, b) => a.t - b.t);
}

// Construir lookup: para cada timestamp 15m, ¿qué índice 1h corresponde?
function build1hLookup(bars15m, bars1h) {
  const lookup = new Array(bars15m.length);
  let h = 0;
  for (let i = 0; i < bars15m.length; i++) {
    const key = Math.floor(bars15m[i].t / 3600000) * 3600000;
    while (h < bars1h.length - 1 && bars1h[h].t < key) h++;
    lookup[i] = h;
  }
  return lookup;
}

// ─── MACD sobre array de closes ──────────────────────────────────────────────
function computeMACDHist(closes1h) {
  const fast = emaArr(closes1h, MACD_FAST);
  const slow = emaArr(closes1h, MACD_SLOW);
  const macdLine = closes1h.map((_, i) => isNaN(fast[i]) || isNaN(slow[i]) ? NaN : fast[i] - slow[i]);
  const signal   = emaArr(macdLine.map(v => isNaN(v) ? 0 : v), MACD_SIG);
  return macdLine.map((v, i) => isNaN(v) || isNaN(signal[i]) ? NaN : v - signal[i]);
}

// ─── SIMULATE ────────────────────────────────────────────────────────────────
function sim(bars, idx, dir) {
  const entry = bars[idx].c;
  const tp = dir === 'SHORT' ? entry * (1 - TP_PCT) : entry * (1 + TP_PCT);
  const sl = dir === 'SHORT' ? entry * (1 + SL_PCT) : entry * (1 - SL_PCT);
  let maxMove = 0;
  for (let i = idx + 1; i < bars.length && i <= idx + MAX_BARS; i++) {
    const pct = dir === 'SHORT' ? (entry - bars[i].c) / entry : (bars[i].c - entry) / entry;
    if (pct > maxMove) maxMove = pct;
    if (dir === 'SHORT') {
      if (bars[i].l <= tp) return { result: 'TP', bars: i - idx, pct_move: TP_PCT };
      if (bars[i].h >= sl) return { result: 'SL', bars: i - idx, pct_move: -SL_PCT };
    } else {
      if (bars[i].h >= tp) return { result: 'TP', bars: i - idx, pct_move: TP_PCT };
      if (bars[i].l <= sl) return { result: 'SL', bars: i - idx, pct_move: -SL_PCT };
    }
  }
  return { result: 'TIMEOUT', bars: MAX_BARS, pct_move: maxMove };
}

// ─── BUILD SIGNALS ────────────────────────────────────────────────────────────
function buildSignals(bars, symbol) {
  const closes = bars.map(b => b.c);
  const bars1h = resampleTo1h(bars);
  const closes1h = bars1h.map(b => b.c);
  const macdHist1h = computeMACDHist(closes1h);
  const lookup1h = build1hLookup(bars, bars1h);

  // Pre-calcular EMA20 y EMA50 sobre todo el array
  const ema20arr = emaArr(closes, EMA20_P);
  const ema50arr = emaArr(closes, EMA50_P);

  const WARMUP = Math.max(BB_LEN, EMA20_P, EMA50_P, ATR_P, CI_P, KC_LEN, MACD_SLOW * 4) + 20;
  const signals = [];
  let lastShort = -99, lastLong = -99;

  for (let i = WARMUP; i < bars.length - MAX_BARS - 1; i++) {
    // ── BB ──
    const bb_mid   = smaVal(closes, BB_LEN, i);
    const bb_dev   = stdevVal(closes, BB_LEN, i);
    if (isNaN(bb_mid) || isNaN(bb_dev)) continue;
    const bb_up    = bb_mid + BB_MULT  * bb_dev;
    const bb_dn    = bb_mid - BB_MULT  * bb_dev;
    const bb_up3   = bb_mid + BB_MULT3 * bb_dev;
    const bb_dn3   = bb_mid - BB_MULT3 * bb_dev;
    const bb_pct   = (closes[i] - bb_dn) / (bb_up - bb_dn);
    const bb_width_pct = (bb_up - bb_dn) / bb_mid;
    const dist_3su = (bb_up3 - closes[i]) / closes[i]; // distancia a 3σ up
    const dist_3sd = (closes[i] - bb_dn3) / closes[i]; // distancia a 3σ dn

    // ── KC ──
    const kc_ema   = ema20arr[i]; // usamos EMA20 como base KC
    const kc_atr   = atrVal(bars, KC_ATR_P, i);
    if (isNaN(kc_atr)) continue;
    const kc_up    = kc_ema + KC_MULT * kc_atr;
    const kc_dn    = kc_ema - KC_MULT * kc_atr;
    const sqz_on   = bb_up <= kc_up && bb_dn >= kc_dn;
    const sqz_on_1 = (() => {
      if (i < 1) return false;
      const bu1 = smaVal(closes, BB_LEN, i-1) + BB_MULT * stdevVal(closes, BB_LEN, i-1);
      const bd1 = smaVal(closes, BB_LEN, i-1) - BB_MULT * stdevVal(closes, BB_LEN, i-1);
      const ka1 = atrVal(bars, KC_ATR_P, i-1);
      if (isNaN(ka1)) return false;
      return bu1 <= (ema20arr[i-1] + KC_MULT*ka1) && bd1 >= (ema20arr[i-1] - KC_MULT*ka1);
    })();
    const sqz_end_ttm = !sqz_on && sqz_on_1;
    if (!sqz_end_ttm) continue;

    // Duración del squeeze
    let sqz_dur = 0;
    for (let j = i - 1; j >= i - 60; j--) {
      const buj = smaVal(closes, BB_LEN, j) + BB_MULT * stdevVal(closes, BB_LEN, j);
      const bdj = smaVal(closes, BB_LEN, j) - BB_MULT * stdevVal(closes, BB_LEN, j);
      const kaj = atrVal(bars, KC_ATR_P, j);
      if (isNaN(kaj)) break;
      const ej  = ema20arr[j];
      if (buj <= ej + KC_MULT*kaj && bdj >= ej - KC_MULT*kaj) sqz_dur++;
      else break;
    }

    // ── CI ──
    const ci = ciVal(bars, CI_P, i);
    if (ci >= CI_TREND) continue;
    const ci_cat = ci < CI_STRONG ? 'fuerte' : 'trending';

    // ── EMA ──
    const e20  = ema20arr[i];
    const e20b = ema20arr[i-3];
    const e50  = ema50arr[i];
    if (isNaN(e20) || isNaN(e20b) || isNaN(e50)) continue;
    const slope20_pct = (e20 - e20b) / e20b;
    const slope_up    = slope20_pct >  0.0001;
    const slope_dn    = slope20_pct < -0.0001;
    if (!slope_up && !slope_dn) continue;
    const e50_align_bull = e20 > e50;
    const e50_align_bear = e20 < e50;
    const dist_ema_pct   = (closes[i] - e20) / e20;

    // ── MACD 1h ──
    const h1idx        = lookup1h[i];
    const mh1h         = macdHist1h[h1idx] ?? NaN;
    const mh1h_prev    = macdHist1h[h1idx - 1] ?? NaN;
    const macd1h_bull  = !isNaN(mh1h) && mh1h > 0 && mh1h > mh1h_prev;
    const macd1h_bear  = !isNaN(mh1h) && mh1h < 0 && mh1h < mh1h_prev;
    const macd1h_pos   = !isNaN(mh1h) && mh1h > 0;
    const macd1h_neg   = !isNaN(mh1h) && mh1h < 0;
    const macd1h_dir   = macd1h_bull ? 'bull' : macd1h_bear ? 'bear' : 'neut';

    // ── Vol ──
    const vol_sma       = smaVal(bars.map(b => b.v), 20, i);
    const vol_ratio_exp = bars[i].v / vol_sma;
    const vol_break     = vol_ratio_exp >= VOL_EXP_THR;

    // ── Score T1 ──
    const s_ci_strong = ci < CI_STRONG ? 1 : 0;
    const s_sqz_dur   = sqz_dur >= SQZ_MIN_BARS ? 1 : 0;
    const s_vol_exp   = vol_break ? 1 : 0;

    for (const dir of ['SHORT', 'LONG']) {
      if (dir === 'SHORT' && !slope_dn) continue;
      if (dir === 'LONG'  && !slope_up) continue;

      const lastSig = dir === 'SHORT' ? lastShort : lastLong;
      if (i - lastSig < COOLDOWN) continue;

      const s_macd1h = (dir === 'SHORT' && macd1h_bear) || (dir === 'LONG' && macd1h_bull) ? 1 : 0;
      const t1_score = s_ci_strong + s_sqz_dur + s_vol_exp + s_macd1h;

      const { result, bars: bars_to, pct_move } = sim(bars, i, dir);

      signals.push({
        symbol,
        ts:    new Date(bars[i].t).toISOString().slice(0,16),
        dir,
        // BB
        bb_pct:       +bb_pct.toFixed(4),
        bb_width_pct: +bb_width_pct.toFixed(4),
        dist_3s_up:   +dist_3su.toFixed(4),
        dist_3s_dn:   +dist_3sd.toFixed(4),
        // KC / Squeeze
        sqz_dur,
        kc_width_pct: +((kc_up - kc_dn) / kc_ema).toFixed(4),
        // CI
        ci:     +ci.toFixed(1),
        ci_cat,
        // EMA
        slope20_pct: +slope20_pct.toFixed(6),
        dist_ema_pct:+(dist_ema_pct).toFixed(4),
        e50_align:   dir === 'SHORT' ? (e50_align_bear ? 1 : 0) : (e50_align_bull ? 1 : 0),
        // MACD 1h
        macd1h_hist: +mh1h.toFixed(6),
        macd1h_dir,
        macd1h_pos:  macd1h_pos ? 1 : 0,
        macd1h_aligned: s_macd1h,
        // Vol
        vol_ratio_exp: +vol_ratio_exp.toFixed(3),
        // Score
        t1_score,
        s_ci_strong,
        s_sqz_dur,
        s_vol_exp,
        s_macd1h,
        // Outcome
        result,
        bars_to,
        pct_move: +pct_move.toFixed(4),
      });

      if (dir === 'SHORT') lastShort = i; else lastLong = i;
    }
  }
  return signals;
}

// ─── STATS GROUP ─────────────────────────────────────────────────────────────
function statsGroup(sigs, label) {
  if (!sigs.length) return `  ${label}: sin datos`;
  const tp  = sigs.filter(s => s.result === 'TP').length;
  const sl  = sigs.filter(s => s.result === 'SL').length;
  const n   = tp + sl;
  const wr  = n > 0 ? (tp / n * 100).toFixed(1) + '%' : '-';
  const pnl = ((tp * TP_PCT - sl * SL_PCT) * 100).toFixed(1) + '%';
  const avgBars = n > 0 ? (sigs.filter(s=>s.result!=='TIMEOUT').reduce((a,s)=>a+s.bars_to,0)/n).toFixed(1) : '-';
  return `  ${label.padEnd(30)} N=${String(sigs.length).padEnd(4)} WR=${wr.padEnd(7)} PnL=${pnl.padEnd(8)} avgBars=${avgBars}`;
}

// ─── MAIN ────────────────────────────────────────────────────────────────────
const allSignals = [];

console.log('\n══════════════════════════════════════════════════════════════════════════');
console.log(' EMA+BB Matrix Backtest v1 — 2026-06');
console.log(' Modelo completo: BB+KC(TTM)+CI+EMA20/50+MACD1h | ~13 meses 15m');
console.log(' TP1%/SL1% | Cooldown 3v | Todas las variables registradas por señal');
console.log('══════════════════════════════════════════════════════════════════════════');

for (const sym of SYMBOLS) {
  const bars = loadBars(sym);
  if (!bars) { console.log(`\n${sym}: sin datos`); continue; }

  const desde = new Date(bars[0].t).toISOString().slice(0,10);
  const hasta = new Date(bars[bars.length-1].t).toISOString().slice(0,10);
  console.log(`\n${'═'.repeat(74)}\n  ${sym}  (${bars.length} velas | ${desde} → ${hasta})\n${'═'.repeat(74)}`);

  const sigs = buildSignals(bars, sym);
  allSignals.push(...sigs);

  console.log(`\n  Total señales T1: ${sigs.length}  (SHORT: ${sigs.filter(s=>s.dir==='SHORT').length} | LONG: ${sigs.filter(s=>s.dir==='LONG').length})`);
  console.log();

  // ── Por score total ──
  console.log('  — Por score T1 (0-4):');
  for (let sc = 0; sc <= 4; sc++)
    console.log(statsGroup(sigs.filter(s => s.t1_score === sc), `score=${sc}`));
  console.log(statsGroup(sigs.filter(s => s.t1_score >= 2), 'score≥2'));
  console.log(statsGroup(sigs.filter(s => s.t1_score >= 3), 'score≥3'));

  // ── Por MACD 1h ──
  console.log('\n  — Por MACD 1h:');
  console.log(statsGroup(sigs.filter(s => s.macd1h_aligned === 1), 'MACD1h alineado'));
  console.log(statsGroup(sigs.filter(s => s.macd1h_aligned === 0), 'MACD1h no alineado'));
  console.log(statsGroup(sigs.filter(s => s.macd1h_pos === 1 && s.dir === 'LONG'), 'MACD1h positivo + LONG'));
  console.log(statsGroup(sigs.filter(s => s.macd1h_pos === 0 && s.dir === 'SHORT'), 'MACD1h negativo + SHORT'));

  // ── Por CI ──
  console.log('\n  — Por CI:');
  console.log(statsGroup(sigs.filter(s => s.ci_cat === 'fuerte'), 'CI fuerte (<35)'));
  console.log(statsGroup(sigs.filter(s => s.ci_cat === 'trending'), 'CI trending (35-42)'));

  // ── Por E50 ──
  console.log('\n  — Por EMA50 alineación:');
  console.log(statsGroup(sigs.filter(s => s.e50_align === 1), 'E50 alineado'));
  console.log(statsGroup(sigs.filter(s => s.e50_align === 0), 'E50 contra'));

  // ── Por squeeze duración ──
  console.log('\n  — Por duración squeeze:');
  console.log(statsGroup(sigs.filter(s => s.sqz_dur < 3),  'sqz_dur <3v'));
  console.log(statsGroup(sigs.filter(s => s.sqz_dur >= 3 && s.sqz_dur < 7), 'sqz_dur 3-7v'));
  console.log(statsGroup(sigs.filter(s => s.sqz_dur >= 7), 'sqz_dur ≥7v'));

  // ── Por vol expansión ──
  console.log('\n  — Por vol en expansión:');
  console.log(statsGroup(sigs.filter(s => s.vol_ratio_exp >= VOL_EXP_THR), `vol_exp ≥${VOL_EXP_THR}x`));
  console.log(statsGroup(sigs.filter(s => s.vol_ratio_exp < VOL_EXP_THR),  `vol_exp <${VOL_EXP_THR}x`));

  // ── Combinaciones top ──
  console.log('\n  — Combinaciones clave:');
  console.log(statsGroup(sigs.filter(s => s.macd1h_aligned===1 && s.t1_score>=2), 'MACD1h✅ + score≥2'));
  console.log(statsGroup(sigs.filter(s => s.macd1h_aligned===1 && s.e50_align===1), 'MACD1h✅ + E50✅'));
  console.log(statsGroup(sigs.filter(s => s.ci_cat==='fuerte' && s.macd1h_aligned===1), 'CI<35 + MACD1h✅'));
  console.log(statsGroup(sigs.filter(s => s.s_sqz_dur===1 && s.macd1h_aligned===1), 'sqz≥5v + MACD1h✅'));
}

// ─── ANÁLISIS AGREGADO MULTI-SÍMBOLO ─────────────────────────────────────────
if (allSignals.length > 0) {
  console.log('\n\n' + '═'.repeat(74));
  console.log('  AGREGADO — todos los símbolos');
  console.log('═'.repeat(74));
  console.log(`  Total señales: ${allSignals.length}`);
  console.log();
  console.log('  — Score T1:');
  for (let sc = 0; sc <= 4; sc++)
    console.log(statsGroup(allSignals.filter(s => s.t1_score === sc), `score=${sc}`));
  console.log(statsGroup(allSignals.filter(s => s.t1_score >= 2), 'score≥2 (threshold sugerido)'));
  console.log('\n  — MACD 1h:');
  console.log(statsGroup(allSignals.filter(s => s.macd1h_aligned===1), 'MACD1h alineado'));
  console.log(statsGroup(allSignals.filter(s => s.macd1h_aligned===0), 'MACD1h no alineado'));
  console.log('\n  — Combinaciones:');
  console.log(statsGroup(allSignals.filter(s => s.macd1h_aligned===1 && s.t1_score>=2), 'MACD1h✅ + score≥2'));
  console.log(statsGroup(allSignals.filter(s => s.ci_cat==='fuerte' && s.macd1h_aligned===1), 'CI<35 + MACD1h✅'));
  console.log(statsGroup(allSignals.filter(s => s.e50_align===1 && s.macd1h_aligned===1), 'E50✅ + MACD1h✅'));
  console.log(statsGroup(allSignals.filter(s => s.t1_score===4), 'score=4 (máxima convicción)'));
}

// ─── EXPORTAR JSON ────────────────────────────────────────────────────────────
const outFile = path.join(__dirname, 'matrix-signals-v2-4sym-2026-06.json');
fs.writeFileSync(outFile, JSON.stringify(allSignals, null, 2));
console.log(`\n\n  Dataset completo exportado: ${outFile}`);
console.log(`  ${allSignals.length} señales × ${Object.keys(allSignals[0] ?? {}).length} variables\n`);
console.log('Fin.\n');
