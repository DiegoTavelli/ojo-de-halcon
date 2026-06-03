'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// Colibrí — Early BB Touch Backtest v1  (2026-06-02)
//
// CONCEPTO: detectar señal ANTES del squeeze release clásico.
// Durante un squeeze activo (BB dentro de KC), si el precio se acerca a la
// BB 2σ dentro del umbral → "early touch" → simular TP/SL 1%/1%
//
// EARLY TOUCH SHORT: high >= bb_up * (1 - touch_pct)  → precio toca BB superior
// EARLY TOUCH LONG:  low  <= bb_dn * (1 + touch_pct)  → precio toca BB inferior
//
// Filtros mínimos:
//   - sqz_on = true (BB dentro de KC)
//   - sqz_dur >= sqz_min_v (energía acumulada mínima)
//   - CI(14) < ci_thr
//   - No se repite señal en el mismo squeeze (solo primera vez que toca)
//
// Comparación: para cada early touch, registra si un T1 confirmed siguió
// dentro de max_follow_bars barras.
// ─────────────────────────────────────────────────────────────────────────────

const fs   = require('fs');
const path = require('path');

// ── CONFIG ───────────────────────────────────────────────────────────────────
const SYMBOLS = [
  'AVAXUSDT', 'APTUSDT', 'INJUSDT', 'OPUSDT',
  'PENDLEUSDT', 'ATOMUSDT', 'WLDUSDT', 'LDOUSDT',
  'SOLUSDT', 'LINKUSDT', 'DOTUSDT', 'SUIUSDT',
  'NEARUSDT', 'TIAUSDT', 'SEIUSDT',
  'RUNEUSDT', 'STXUSDT', 'ARBUSDT',
  // ENA descartada. FTM excluida (renombrado a Sonic, 0 señales).
];

const DATA_DIR  = path.join(__dirname, '../colibri/sim/data');
const BB_LEN    = 20;
const BB_MULT   = 2.0;
const KC_ATR_P  = 20;
const KC_MULT   = 1.5;
const CI_LEN    = 14;
const CI_THR    = 45;
const SQZ_MIN_V = 6;     // mínimo bars de squeeze antes del touch
const TOUCH_PCT = 0.0095; // precio dentro del 0.95% de la BB → "toca"
const TP_PCT    = 0.01;
const SL_PCT    = 0.01;
const MAX_BARS  = 96;    // máximo bars para simular resultado (24h en 15m)
const MAX_FOLLOW = 20;   // max bars para que aparezca el T1 confirmed después

// ── HELPERS ──────────────────────────────────────────────────────────────────

function ema(arr, period) {
  const k = 2 / (period + 1);
  const out = new Array(arr.length).fill(NaN);
  let e = arr[0];
  out[0] = e;
  for (let i = 1; i < arr.length; i++) {
    e = arr[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

function sma(arr, period) {
  const out = new Array(arr.length).fill(NaN);
  for (let i = period - 1; i < arr.length; i++) {
    let s = 0;
    for (let j = i - period + 1; j <= i; j++) s += arr[j];
    out[i] = s / period;
  }
  return out;
}

function stdev(arr, period) {
  const out = new Array(arr.length).fill(NaN);
  const m = sma(arr, period);
  for (let i = period - 1; i < arr.length; i++) {
    let s = 0;
    for (let j = i - period + 1; j <= i; j++) s += (arr[j] - m[i]) ** 2;
    out[i] = Math.sqrt(s / period);
  }
  return out;
}

function atr(highs, lows, closes, period) {
  const tr = closes.map((c, i) => {
    if (i === 0) return highs[i] - lows[i];
    return Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i-1]), Math.abs(lows[i] - closes[i-1]));
  });
  return ema(tr, period);
}

function ci(highs, lows, closes, period) {
  const out = new Array(closes.length).fill(50);
  for (let i = period - 1; i < closes.length; i++) {
    const slice_h = highs.slice(i - period + 1, i + 1);
    const slice_l = lows.slice(i - period + 1, i + 1);
    const slice_c = closes.slice(i - period + 1, i + 1);
    let trSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const prev = j === 0 ? closes[j] : closes[j-1];
      trSum += Math.max(highs[j] - lows[j], Math.abs(highs[j] - prev), Math.abs(lows[j] - prev));
    }
    const rng = Math.max(...slice_h) - Math.min(...slice_l);
    out[i] = rng > 0 ? Math.max(0, Math.min(100, 100 * Math.log10(trSum / rng) / Math.log10(period))) : 50;
  }
  return out;
}

// MACD 1h via resampling 15m → 1h
function macd1h(bars) {
  const buckets = new Map();
  for (const b of bars) {
    const key = Math.floor(b.t / 3600000) * 3600000;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(b.c);
  }
  const keys = [...buckets.keys()].sort((a, b) => a - b);
  const h1closes = keys.map(k => { const v = buckets.get(k); return v[v.length - 1]; });

  const fast = ema(h1closes, 12);
  const slow = ema(h1closes, 26);
  const macdLine = fast.map((f, i) => f - slow[i]);
  const signal9  = ema(macdLine, 9);
  const hist     = macdLine.map((m, i) => m - signal9[i]);

  const byKey = new Map();
  keys.forEach((k, i) => byKey.set(k, hist[i]));
  const prev = new Map();
  keys.forEach((k, i) => prev.set(k, i > 0 ? hist[i-1] : NaN));

  return bars.map(b => {
    const key = Math.floor(b.t / 3600000) * 3600000;
    return { h: byKey.get(key) ?? NaN, p: prev.get(key) ?? NaN };
  });
}

// ── MAIN ─────────────────────────────────────────────────────────────────────
const results = [];

for (const sym of SYMBOLS) {
  const file = path.join(DATA_DIR, `${sym}-15m.json`);
  if (!fs.existsSync(file)) { console.log(`SKIP ${sym} — no data`); continue; }

  const raw  = JSON.parse(fs.readFileSync(file, 'utf8'));
  const isArray = Array.isArray(raw[0]);
  const bars = raw.map(b => isArray
    ? { t: b[0], o: +b[1], h: +b[2], l: +b[3], c: +b[4], v: +b[5] }
    : { t: b.openTime, o: +b.open, h: +b.high, l: +b.low, c: +b.close, v: +b.volume }
  );

  const closes = bars.map(b => b.c);
  const highs  = bars.map(b => b.h);
  const lows   = bars.map(b => b.l);
  const vols   = bars.map(b => b.v);

  const bbMid  = sma(closes, BB_LEN);
  const bbDev  = stdev(closes, BB_LEN);
  const bbUp   = bbMid.map((m, i) => m + BB_MULT * bbDev[i]);
  const bbDn   = bbMid.map((m, i) => m - BB_MULT * bbDev[i]);

  const ema20  = ema(closes, 20);
  const atrVec = atr(highs, lows, closes, KC_ATR_P);
  const kcUp   = ema20.map((e, i) => e + KC_MULT * atrVec[i]);
  const kcDn   = ema20.map((e, i) => e - KC_MULT * atrVec[i]);
  const sqzOn  = bbUp.map((u, i) => u <= kcUp[i] && bbDn[i] >= kcDn[i]);

  const ciVec  = ci(highs, lows, closes, CI_LEN);
  const volSma = sma(vols, 20);
  const mh     = macd1h(bars);

  // Detectar T1 confirmed signals (para saber si siguen al early touch)
  const slope = closes.map((c, i) => i < 3 ? 0 : (ema20[i] - ema20[i-3]) / ema20[i-3]);
  const sqzEnd = sqzOn.map((s, i) => i > 0 && !s && sqzOn[i-1]);

  const t1confirmed = new Set();
  for (let i = CI_LEN + BB_LEN; i < bars.length - 1; i++) {
    if (!sqzEnd[i]) continue;
    if (ciVec[i] >= CI_THR) continue;
    const slopeUp = slope[i] > 0.0001;
    const slopeDn = slope[i] < -0.0001;
    if (!slopeUp && !slopeDn) continue;
    t1confirmed.add(i);
  }

  // Detectar squeeze duration en cada bar
  const sqzDur = new Array(bars.length).fill(0);
  let dur = 0;
  for (let i = 0; i < bars.length; i++) {
    if (sqzOn[i]) { dur++; sqzDur[i] = dur; }
    else { dur = 0; sqzDur[i] = 0; }
  }

  // Detectar early touch signals
  // Una vez por squeeze — tracking de qué squeeze produjo señal
  let lastSqzTouchBar = { SHORT: -999, LONG: -999 };
  let sqzStartBar = 0;

  for (let i = Math.max(CI_LEN, BB_LEN, KC_ATR_P) + 1; i < bars.length - MAX_BARS; i++) {
    // Nuevo squeeze inicio
    if (sqzOn[i] && !sqzOn[i-1]) {
      sqzStartBar = i;
      lastSqzTouchBar = { SHORT: -999, LONG: -999 };
    }

    if (!sqzOn[i]) continue;
    if (ciVec[i] >= CI_THR) continue;
    if (sqzDur[i] < SQZ_MIN_V) continue;
    if (isNaN(bbUp[i]) || isNaN(bbDn[i])) continue;

    const mhVal  = mh[i].h;
    const mhPrev = mh[i].p;
    const m1hBull = !isNaN(mhVal) && mhVal > 0 && mhVal > mhPrev;
    const m1hBear = !isNaN(mhVal) && mhVal < 0 && mhVal < mhPrev;

    const volRatio = volSma[i] > 0 ? vols[i] / volSma[i] : 1;

    // SHORT early: precio CRUZA la BB superior (como BB dual productivo)
    const touchShort = highs[i] >= bbUp[i];
    // LONG early: precio se acerca 0.95% a la BB inferior (approach — rara vez cruza)
    const touchLong  = lows[i]  <= bbDn[i] * (1 + TOUCH_PCT);

    for (const dir of ['SHORT', 'LONG']) {
      const touch = dir === 'SHORT' ? touchShort : touchLong;
      if (!touch) continue;
      // MACD 1h aligned obligatorio
      if (dir === 'SHORT' && !m1hBear) continue;
      if (dir === 'LONG'  && !m1hBull) continue;
      if (i - lastSqzTouchBar[dir] < 4) continue; // anti-spam mismo squeeze

      lastSqzTouchBar[dir] = i;

      // Simular TP/SL desde cierre de la vela de touch
      const entry = closes[i];
      const tp    = dir === 'SHORT' ? entry * (1 - TP_PCT) : entry * (1 + TP_PCT);
      const sl    = dir === 'SHORT' ? entry * (1 + SL_PCT) : entry * (1 - SL_PCT);

      let outcome = 'OPEN', exitBar = -1, exitPrice = NaN;
      for (let j = i + 1; j < Math.min(i + MAX_BARS + 1, bars.length); j++) {
        if (dir === 'SHORT') {
          if (bars[j].l <= tp) { outcome = 'TP'; exitBar = j; exitPrice = tp; break; }
          if (bars[j].h >= sl) { outcome = 'SL'; exitBar = j; exitPrice = sl; break; }
        } else {
          if (bars[j].h >= tp) { outcome = 'TP'; exitBar = j; exitPrice = tp; break; }
          if (bars[j].l <= sl) { outcome = 'SL'; exitBar = j; exitPrice = sl; break; }
        }
      }

      // ¿Siguió un T1 confirmed en las próximas MAX_FOLLOW barras?
      let t1follows = false;
      for (let j = i + 1; j <= Math.min(i + MAX_FOLLOW, bars.length - 1); j++) {
        if (t1confirmed.has(j)) { t1follows = true; break; }
      }

      // ¿Hubo un T1 en las barras anteriores (mismo squeeze)?
      let t1preceded = false;
      for (let j = Math.max(0, sqzStartBar); j < i; j++) {
        if (t1confirmed.has(j)) { t1preceded = true; break; }
      }

      results.push({
        symbol: sym,
        bar: i,
        ts: new Date(bars[i].t).toISOString().slice(0, 16),
        dir,
        entry: +entry.toFixed(6),
        sqz_dur: sqzDur[i],
        ci14: +ciVec[i].toFixed(1),
        vol_ratio: +volRatio.toFixed(2),
        m1h_bull: m1hBull ? 1 : 0,
        m1h_bear: m1hBear ? 1 : 0,
        m1h_aligned: (dir === 'SHORT' && m1hBear) || (dir === 'LONG' && m1hBull) ? 1 : 0,
        touch_side: highs[i] >= bbUp[i] ? 'CROSS' : 'NEAR',
        outcome,
        t1_follows: t1follows ? 1 : 0,
        t1_preceded: t1preceded ? 1 : 0,
        pnl: outcome === 'TP' ? 1 : outcome === 'SL' ? -1 : 0
      });
    }
  }
}

// ── OUTPUT ───────────────────────────────────────────────────────────────────
const total = results.length;
const wins  = results.filter(r => r.outcome === 'TP').length;
const wr    = total > 0 ? (wins / total * 100).toFixed(1) : '0';

console.log(`\n${'='.repeat(60)}`);
console.log(`EARLY BB TOUCH — Tier 1 × 8 símbolos`);
console.log(`Touch threshold: ${(TOUCH_PCT*100).toFixed(2)}% | SQZ_MIN: ${SQZ_MIN_V}v | CI<${CI_THR}`);
console.log(`TP/SL: ${(TP_PCT*100)}% / ${(SL_PCT*100)}%`);
console.log(`${'='.repeat(60)}`);
console.log(`Total señales: ${total} | WR global: ${wr}% | Wins: ${wins}\n`);

// Por símbolo
const bySymbol = {};
for (const r of results) {
  if (!bySymbol[r.symbol]) bySymbol[r.symbol] = [];
  bySymbol[r.symbol].push(r);
}

console.log(`${'Symbol'.padEnd(12)} ${'N'.padStart(5)} ${'WR%'.padStart(6)} ${'PnL'.padStart(6)} ${'T1follows%'.padStart(11)} ${'M1h✅WR'.padStart(8)}`);
console.log('-'.repeat(58));
for (const [sym, arr] of Object.entries(bySymbol)) {
  const n   = arr.length;
  const w   = arr.filter(r => r.outcome === 'TP').length;
  const pnl = arr.reduce((s, r) => s + r.pnl, 0);
  const wr_ = (w/n*100).toFixed(1);
  const tf  = arr.filter(r => r.t1_follows).length;
  const tfp = (tf/n*100).toFixed(0);
  const ma  = arr.filter(r => r.m1h_aligned);
  const maw = ma.length > 0 ? (ma.filter(r => r.outcome==='TP').length / ma.length * 100).toFixed(1) : '-';
  console.log(`${sym.replace('USDT','').padEnd(12)} ${String(n).padStart(5)} ${wr_.padStart(6)} ${String(pnl).padStart(6)} ${(tfp+'%').padStart(11)} ${maw.padStart(8)}`);
}

// Por dirección
console.log(`\n--- Por dirección ---`);
for (const dir of ['LONG', 'SHORT']) {
  const arr = results.filter(r => r.dir === dir);
  const n = arr.length;
  const w = arr.filter(r => r.outcome === 'TP').length;
  const ma = arr.filter(r => r.m1h_aligned);
  const maw = ma.length > 0 ? (ma.filter(r => r.outcome==='TP').length / ma.length * 100).toFixed(1) : '-';
  console.log(`${dir}: N=${n} WR=${(w/n*100).toFixed(1)}% | M1h✅ N=${ma.length} WR=${maw}%`);
}

// CROSS vs NEAR
console.log(`\n--- Touch type ---`);
for (const ts of ['CROSS', 'NEAR']) {
  const arr = results.filter(r => r.touch_side === ts);
  const n = arr.length;
  if (n === 0) continue;
  const w = arr.filter(r => r.outcome === 'TP').length;
  console.log(`${ts}: N=${n} WR=${(w/n*100).toFixed(1)}%`);
}

// sqz_dur buckets
console.log(`\n--- Squeeze duration al momento del touch ---`);
for (const [label, fn] of [
  ['3-5v',   r => r.sqz_dur >= 3  && r.sqz_dur <= 5],
  ['6-10v',  r => r.sqz_dur >= 6  && r.sqz_dur <= 10],
  ['11-20v', r => r.sqz_dur >= 11 && r.sqz_dur <= 20],
  ['>20v',   r => r.sqz_dur > 20],
]) {
  const arr = results.filter(fn);
  const n = arr.length;
  if (n === 0) continue;
  const w = arr.filter(r => r.outcome === 'TP').length;
  console.log(`  sqz ${label}: N=${n} WR=${(w/n*100).toFixed(1)}%`);
}

// T1 follows breakdown
const withT1  = results.filter(r => r.t1_follows);
const noT1    = results.filter(r => !r.t1_follows);
console.log(`\n--- ¿Sigue un T1 confirmed en ${MAX_FOLLOW} barras? ---`);
console.log(`  T1 sigue: N=${withT1.length} WR=${withT1.length > 0 ? (withT1.filter(r=>r.outcome==='TP').length/withT1.length*100).toFixed(1) : '-'}%`);
console.log(`  T1 NO:    N=${noT1.length}   WR=${noT1.length  > 0 ? (noT1.filter(r=>r.outcome==='TP').length/noT1.length*100).toFixed(1)   : '-'}%`);

// Guardar JSON
const outFile = path.join(__dirname, 'early-touch-signals-v1-2026-06.json');
fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
console.log(`\nJSON guardado: ${outFile} (${results.length} señales)`);
