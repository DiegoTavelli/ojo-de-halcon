'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// IC Matrix — Out-Of-Sample Validation
//
// Prueba de integridad estadística: ¿los parámetros calibrados en el pasado
// se sostienen en datos que nunca vimos al diseñar los filtros?
//
// Metodología:
//   Split 70/30 temporal (NO aleatorio — respeta causalidad temporal):
//   IN-SAMPLE  (IS):  2022-01-01 → 2024-05-31  (donde se diseñaron los filtros)
//   OUT-OF-SAMPLE (OOS): 2024-06-01 → hoy       (datos "del futuro" al momento del diseño)
//
// Parámetros fijos (NO se reoptimiza en OOS — eso sería trampa):
//   - ATR multiplier × 0.20
//   - Capas: C0 (4h BEAR/BULL), noH3, RSI extremo ≥65/≤35, Fresh Gate (2+ velas 1h)
//   - Score ≥ 4 para señal "fuerte"
//
// Símbolos: OPUSDT + 4 más del universo de 24 para robustez cross-símbolo
//
// Si WR_OOS ≈ WR_IS → hay edge real (los filtros generalizan)
// Si WR_OOS << WR_IS → curve fitting (los filtros estaban sintonizados al pasado)
//
// Umbral de alarma: caída > 5pp en WR OOS vs IS → señal de overfitting
// ══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const KEY     = process.env.BINANCE_API_KEY || '';
const LEV     = 5;          // leverage de producción actual
const MAX_BARS = 192;       // cap 48h
const SL_MULT  = 0.20;      // parámetro ATR calibrado IS — NO cambiar

// Partición temporal
const IS_START  = new Date('2022-01-01').getTime();
const IS_END    = new Date('2024-05-31').getTime();
const OOS_START = new Date('2024-06-01').getTime();
const OOS_END   = Date.now();

// Nuevos candidatos a producción + SOL como referencia
const SYMBOLS = ['XRPUSDT', 'ETHUSDT', 'TAOUSDT', 'TONUSDT', 'SOLUSDT'];

// ── Fetching ─────────────────────────────────────────────────────────────────
function fetchKlines(symbol, interval, start, end) {
  return new Promise((res, rej) => {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${start}&endTime=${end}&limit=1000`;
    https.get({ hostname: 'fapi.binance.com', path: url, headers: { 'X-MBX-APIKEY': KEY } },
      r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } }); }
    ).on('error', rej);
  });
}

async function fetchAll(symbol, interval, start, end) {
  const bars = []; let cur = start;
  while (cur < end) {
    const batch = await fetchKlines(symbol, interval, cur, end);
    if (!Array.isArray(batch) || !batch.length) break;
    bars.push(...batch);
    cur = +batch[batch.length - 1][0] + 1;
    if (batch.length < 1000) break;
  }
  return bars;
}

// ── Indicadores ───────────────────────────────────────────────────────────────
function ema(arr, p) {
  const k = 2 / (p + 1), out = [...arr];
  for (let i = 1; i < arr.length; i++) out[i] = arr[i] * k + out[i - 1] * (1 - k);
  return out;
}

function calcRsi(closes, p = 14) {
  const r = new Array(closes.length).fill(null);
  if (closes.length <= p) return r;
  let ag = 0, al = 0;
  for (let i = 1; i <= p; i++) { const d = closes[i] - closes[i - 1]; d > 0 ? ag += d : al -= d; }
  ag /= p; al /= p;
  r[p] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = p + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (p - 1) + Math.max(d, 0)) / p;
    al = (al * (p - 1) + Math.max(-d, 0)) / p;
    r[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return r;
}

function calcATR(bars, p = 14) {
  const atr = new Array(bars.length).fill(null);
  const tr = i => { const h = +bars[i][2], l = +bars[i][3], pc = +bars[i - 1][4]; return Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); };
  let sum = 0;
  for (let i = 1; i <= p && i < bars.length; i++) sum += tr(i);
  if (bars.length > p) {
    atr[p] = sum / p;
    for (let i = p + 1; i < bars.length; i++) atr[i] = (atr[i - 1] * (p - 1) + tr(i)) / p;
  }
  return atr;
}

function buildContextMap(bars) {
  const c = bars.map(b => +b[4]);
  const e13 = ema(c, 13);
  const ml = ema(c, 12).map((v, i) => v - ema(c, 26)[i]);
  const sig = ema(ml, 9);
  const hist = ml.map((v, i) => v - sig[i]);
  const rsi = calcRsi(c);
  const map = new Map();
  for (let i = 30; i < bars.length; i++) {
    const bull = e13[i] > e13[i - 1] && hist[i] > hist[i - 1];
    const bear = e13[i] < e13[i - 1] && hist[i] < hist[i - 1];
    map.set(+bars[i][0], { s1: bull ? 'BULL' : bear ? 'BEAR' : 'NEUTRAL', rsi: rsi[i] });
  }
  return map;
}

const SLOT_4H = 4 * 3600 * 1000;
const SLOT_1H = 3600 * 1000;

function get4h(ts, map4h) {
  const slot = Math.floor(ts / SLOT_4H) * SLOT_4H;
  let best = null, bt = -Infinity;
  for (const [t, v] of map4h) if (t <= slot && t > bt) { bt = t; best = v; }
  return best;
}

function get1h(ts, map1h) {
  return map1h.get(Math.floor(ts / SLOT_1H) * SLOT_1H) || null;
}

function getATR4h(ts, atrMap) {
  const slot = Math.floor(ts / SLOT_4H) * SLOT_4H;
  let best = null, bt = -Infinity;
  for (const [t, v] of atrMap) if (t <= slot && t > bt) { bt = t; best = v; }
  return best;
}

function hourIn4hWindow(ts) { return Math.floor((ts % SLOT_4H) / SLOT_1H); }

// Fresh Gate: ¿las últimas 2+ velas 1h cerradas tienen S1 opuesto a la dirección?
function freshGateOk(ts, map1h, dir) {
  const slotNow = Math.floor(ts / SLOT_1H) * SLOT_1H;
  let count = 0;
  for (let back = 1; back <= 3; back++) {
    const prev = map1h.get(slotNow - back * SLOT_1H);
    if (!prev) break;
    const isOpposite = dir === 'SHORT' ? prev.s1 === 'BULL' : prev.s1 === 'BEAR';
    if (isOpposite) count++;
    else break;
  }
  return count >= 2;
}

// Simulación SL/TP
function simulate(bars15m, idx, entry, sl, tp, dir) {
  let mae = 0, mfe = 0;
  for (let k = 1; k <= MAX_BARS && idx + k < bars15m.length; k++) {
    const b = bars15m[idx + k];
    const high = +b[2], low = +b[3], close = +b[4];
    const adv = dir === 'SHORT' ? (high - entry) / entry * 100 : (entry - low) / entry * 100;
    const fav = dir === 'SHORT' ? (entry - low) / entry * 100 : (high - entry) / entry * 100;
    if (adv > mae) mae = adv;
    if (fav > mfe) mfe = fav;
    if (dir === 'SHORT') {
      if (high >= sl) return { outcome: 'SL', pnlPct: (entry - sl) / entry * 100, mae, mfe };
      if (low <= tp) return { outcome: 'TP', pnlPct: (entry - tp) / entry * 100, mae, mfe };
    } else {
      if (low <= sl) return { outcome: 'SL', pnlPct: (sl - entry) / entry * 100, mae, mfe };
      if (high >= tp) return { outcome: 'TP', pnlPct: (tp - entry) / entry * 100, mae, mfe };
    }
    if (k === MAX_BARS) {
      const pnl = dir === 'SHORT' ? (entry - close) / entry * 100 : (close - entry) / entry * 100;
      return { outcome: 'UNRESOLVED', pnlPct: pnl, mae, mfe };
    }
  }
  return { outcome: 'UNRESOLVED', pnlPct: 0, mae: 0, mfe: 0 };
}

// Score Lupa (simplificado — igual que master)
function computeScore(rsiVal, peakCount, h4win, dir) {
  let s = 0;
  if (dir === 'SHORT') { if (rsiVal >= 75) s += 3; else if (rsiVal >= 70) s += 2; else if (rsiVal >= 65) s += 1; }
  else { if (rsiVal <= 25) s += 3; else if (rsiVal <= 30) s += 2; else if (rsiVal <= 35) s += 1; }
  if (peakCount >= 3) s += 2; else if (peakCount >= 2) s += 1;
  if (h4win <= 1) s += 1;
  return s;
}

function stats(arr) {
  if (!arr.length) return null;
  const n = arr.length;
  const tp = arr.filter(t => t.outcome === 'TP').length;
  const sl = arr.filter(t => t.outcome === 'SL').length;
  const ur = arr.filter(t => t.outcome === 'UNRESOLVED').length;
  const wins = arr.filter(t => t.pnlPct > 0).length;
  const sumP = arr.reduce((a, t) => a + t.pnlPct, 0);
  return { n, wins, wr: wins / n * 100, avgPnl: sumP / n, totalPnl: sumP, tp, sl, ur };
}

// Corre el backtest completo en un array de velas 15m ya filtradas por período
function runPeriod(bars15m, map4h, map1h, atrMap, periodStart, periodEnd) {
  const closes15m = bars15m.map(b => +b[4]);
  const rsi15m = calcRsi(closes15m);
  const LOOKBACK = 40;
  const signals = [];

  for (let i = LOOKBACK + 1; i < bars15m.length - MAX_BARS - 2; i++) {
    const ts = +bars15m[i][0];
    if (ts < periodStart || ts > periodEnd) continue;
    if (rsi15m[i] === null || rsi15m[i - 1] === null || rsi15m[i + 1] === null) continue;

    const rNow = rsi15m[i], rPrev = rsi15m[i - 1], rNext = rsi15m[i + 1];
    const isM1 = rNow > 60 && rNow > rPrev && rNow > rNext;
    const isL1 = rNow < 40 && rNow < rPrev && rNow < rNext;
    if (!isM1 && !isL1) continue;

    const dir = isM1 ? 'SHORT' : 'LONG';
    const ctx4h = get4h(ts, map4h);
    const ctx1h = get1h(ts, map1h);
    const atr4 = getATR4h(ts, atrMap);
    if (!ctx4h || !ctx1h || !atr4) continue;

    const entry = +bars15m[i][4];
    const extreme = dir === 'SHORT' ? +bars15m[i][2] : +bars15m[i][3];
    const slDist = Math.abs(extreme - entry) + atr4 * SL_MULT;
    const sl = dir === 'SHORT' ? entry + slDist : entry - slDist;
    const tp = dir === 'SHORT' ? entry - slDist : entry + slDist;
    if (dir === 'SHORT' && (sl <= entry || tp >= entry)) continue;
    if (dir === 'LONG' && (sl >= entry || tp <= entry)) continue;

    const { s1: s4h } = ctx4h;
    const { s1: s1h } = ctx1h;
    const h4win = hourIn4hWindow(ts);

    const c0ok = dir === 'SHORT' ? (s4h === 'BEAR' || s4h === 'NEUTRAL') : (s4h === 'BULL' || s4h === 'NEUTRAL');
    const notH3 = h4win < 3;
    const rsiStrong = dir === 'SHORT' ? rNow >= 65 : rNow <= 35;
    const fg = freshGateOk(ts, map1h, dir);

    // peakCount para score
    let peakCount = 0;
    if (dir === 'SHORT') {
      for (let j = Math.max(0, i - LOOKBACK); j < i; j++) {
        if (rsi15m[j] !== null && rsi15m[j] > 55 && rsi15m[j - 1] !== null && rsi15m[j + 1] !== null &&
          rsi15m[j] > rsi15m[j - 1] && rsi15m[j] > rsi15m[j + 1]) peakCount++;
      }
    } else {
      for (let j = Math.max(0, i - LOOKBACK); j < i; j++) {
        if (rsi15m[j] !== null && rsi15m[j] < 45 && rsi15m[j - 1] !== null && rsi15m[j + 1] !== null &&
          rsi15m[j] < rsi15m[j - 1] && rsi15m[j] < rsi15m[j + 1]) peakCount++;
      }
    }

    const score = computeScore(rNow, peakCount, h4win, dir);
    const sim = simulate(bars15m, i, entry, sl, tp, dir);

    signals.push({ dir, ts, rNow, s4h, s1h, h4win, c0ok, notH3, rsiStrong, fg, score, ...sim });
  }
  return signals;
}

function printBlock(label, allSigs) {
  const SEP = '─'.repeat(78);
  console.log(`\n  ${label}`);
  console.log(`  ${SEP}`);

  const layers = [
    { name: 'Sin filtro (M1/L1 15m solo)', fn: () => true },
    { name: '+ Capa 0 (4h BEAR/BULL)', fn: t => t.c0ok },
    { name: '+ No H3', fn: t => t.c0ok && t.notH3 },
    { name: '+ RSI extremo ≥65/≤35', fn: t => t.c0ok && t.notH3 && t.rsiStrong },
    { name: '+ Fresh Gate (2+ velas 1h opuestas)', fn: t => t.c0ok && t.notH3 && t.rsiStrong && t.fg },
    { name: '+ Score ≥4 (capas completas)', fn: t => t.c0ok && t.notH3 && t.rsiStrong && t.fg && t.score >= 4 },
  ];

  let prev = null;
  for (const layer of layers) {
    const subset = allSigs.filter(layer.fn);
    const s = stats(subset);
    if (!s || s.n < 5) { console.log(`  ${layer.name.padEnd(40)}: N<5 (insuficiente)`); prev = null; continue; }
    const dwr = prev ? `  Δ${s.wr - prev.wr >= 0 ? '+' : ''}${(s.wr - prev.wr).toFixed(1)}pp` : '';
    console.log(
      `  ${layer.name.padEnd(40)}` +
      ` N=${String(s.n).padStart(4)}` +
      `  WR=${s.wr.toFixed(1).padStart(5)}%` +
      `  avg5x=${(s.avgPnl * LEV).toFixed(2).padStart(6)}%` +
      `  SL=${(s.sl / s.n * 100).toFixed(0).padStart(2)}%` +
      `  TP=${(s.tp / s.n * 100).toFixed(0).padStart(2)}%` +
      `  UR=${(s.ur / s.n * 100).toFixed(0).padStart(2)}%` +
      dwr
    );
    prev = s;
  }

  // ── Desglose por score Lupa (sobre señales con C0+noH3+RSI+FG) ──────────────
  const baseFilter = t => t.c0ok && t.notH3 && t.rsiStrong && t.fg;
  const baseSigs = allSigs.filter(baseFilter);
  if (baseSigs.length >= 5) {
    console.log(`\n  Lupa score breakdown (base: C0+noH3+RSI+FG, N=${baseSigs.length})`);
    const buckets = [
      { label: 'Score 0-3  (débil,  $25, espera M2)', fn: t => t.score <= 3 },
      { label: 'Score 4-5  (medio,  $38, entra M1) ', fn: t => t.score >= 4 && t.score <= 5 },
      { label: 'Score 6-8  (fuerte, $50, entra M1) ', fn: t => t.score >= 6 },
    ];
    for (const b of buckets) {
      const sub = baseSigs.filter(b.fn);
      const s = stats(sub);
      if (!s || s.n < 3) { console.log(`    ${b.label}  N<3`); continue; }
      console.log(
        `    ${b.label}` +
        `  N=${String(s.n).padStart(3)}` +
        `  WR=${s.wr.toFixed(1).padStart(5)}%` +
        `  avg5x=${(s.avgPnl * LEV).toFixed(2).padStart(6)}%` +
        `  SL=${(s.sl/s.n*100).toFixed(0).padStart(2)}%` +
        `  TP=${(s.tp/s.n*100).toFixed(0).padStart(2)}%`
      );
    }

    // RSI height breakdown dentro del base filter
    console.log(`\n  RSI height breakdown (mismo base):`);
    const rsiB = [
      { label: 'RSI 60-64 (umbral M1, sin score rsi)', fn: t => { const r = t.rNow; return t.dir === 'SHORT' ? r >= 60 && r < 65 : r > 35 && r <= 40; } },
      { label: 'RSI 65-69 (+1pt score)               ', fn: t => { const r = t.rNow; return t.dir === 'SHORT' ? r >= 65 && r < 70 : r > 30 && r <= 35; } },
      { label: 'RSI 70-74 (+2pt score)               ', fn: t => { const r = t.rNow; return t.dir === 'SHORT' ? r >= 70 && r < 75 : r > 25 && r <= 30; } },
      { label: 'RSI ≥75   (+3pt score)               ', fn: t => { const r = t.rNow; return t.dir === 'SHORT' ? r >= 75 : r <= 25; } },
    ];
    // Para RSI incluir todos los que pasaron C0+noH3+FG (sin rsiStrong para ver el 60-64)
    const rsiBase = allSigs.filter(t => t.c0ok && t.notH3 && t.fg);
    for (const b of rsiB) {
      const sub = rsiBase.filter(b.fn);
      const s = stats(sub);
      if (!s || s.n < 3) { console.log(`    ${b.label}  N<3`); continue; }
      console.log(
        `    ${b.label}` +
        `  N=${String(s.n).padStart(3)}` +
        `  WR=${s.wr.toFixed(1).padStart(5)}%` +
        `  avg5x=${(s.avgPnl * LEV).toFixed(2).padStart(6)}%`
      );
    }
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const SEP2 = '═'.repeat(78);

  console.log(`\n${SEP2}`);
  console.log(` IC MATRIX — OUT-OF-SAMPLE VALIDATION — NUEVOS SÍMBOLOS`);
  console.log(` IN-SAMPLE  (IS):  2022-01-01 → 2024-05-31  (donde se diseñaron los filtros)`);
  console.log(` OUT-OF-SAMPLE (OOS): 2024-06-01 → hoy       (datos nunca vistos en el diseño)`);
  console.log(` Símbolos: XRP ETH TAO TON (candidatos) + SOL (referencia)`);
  console.log(` Parámetros fijos: ATR×0.20, Capas C0+noH3+RSI65+FreshGate+Score4`);
  console.log(` Leverage: ${LEV}x  |  Alarma: caída >5pp WR en OOS vs IS = señal de overfitting`);
  console.log(SEP2);

  const summary = [];

  for (const sym of SYMBOLS) {
    console.log(`\n${SEP2}`);
    console.log(` ${sym}`);
    console.log(SEP2);

    // Fetch con warmup amplio (empezar 6 meses antes del IS para calentar indicadores)
    const warmupStart = new Date('2021-06-01').getTime();
    process.stdout.write(`  Fetching 4h...`);
    const bars4h = await fetchAll(sym, '4h', warmupStart, OOS_END);
    process.stdout.write(` ${bars4h.length}\n`);

    process.stdout.write(`  Fetching 1h...`);
    const bars1h = await fetchAll(sym, '1h', warmupStart, OOS_END);
    process.stdout.write(` ${bars1h.length}\n`);

    process.stdout.write(`  Fetching 15m...`);
    const bars15m = await fetchAll(sym, '15m', warmupStart, OOS_END);
    process.stdout.write(` ${bars15m.length}\n`);

    const map4h = buildContextMap(bars4h);
    const map1h = buildContextMap(bars1h);
    const atr4hArr = calcATR(bars4h);
    const atrMap = new Map();
    bars4h.forEach((b, i) => { if (atr4hArr[i] !== null) atrMap.set(+b[0], atr4hArr[i]); });

    const sigIS  = runPeriod(bars15m, map4h, map1h, atrMap, IS_START, IS_END);
    const sigOOS = runPeriod(bars15m, map4h, map1h, atrMap, OOS_START, OOS_END);

    console.log(`\n  Señales detectadas — IS: ${sigIS.length}  OOS: ${sigOOS.length}`);

    printBlock('IN-SAMPLE  (2022-01 → 2024-05)', sigIS);
    printBlock('OUT-OF-SAMPLE (2024-06 → hoy)', sigOOS);

    // Tabla comparativa para la capa que más importa: C0+noH3+RSI+FG+Score4
    const mainFilter = t => t.c0ok && t.notH3 && t.rsiStrong && t.fg && t.score >= 4;
    const sIS  = stats(sigIS.filter(mainFilter));
    const sOOS = stats(sigOOS.filter(mainFilter));

    if (sIS && sOOS && sIS.n >= 5 && sOOS.n >= 5) {
      const delta = sOOS.wr - sIS.wr;
      const alarm = Math.abs(delta) > 5 ? (delta < 0 ? ' ⚠ CAÍDA >5pp — posible overfitting' : ' ✓ OOS SUPERA IS') : ' ✓ estable';
      console.log(`\n  ┌─ COMPARATIVA CAPA COMPLETA (Score≥4 + FreshGate) ─────────────────┐`);
      console.log(`  │  IS  WR=${sIS.wr.toFixed(1).padStart(5)}%  N=${sIS.n}  avg5x=${(sIS.avgPnl * LEV).toFixed(2)}%`);
      console.log(`  │  OOS WR=${sOOS.wr.toFixed(1).padStart(5)}%  N=${sOOS.n}  avg5x=${(sOOS.avgPnl * LEV).toFixed(2)}%`);
      console.log(`  │  ΔWR = ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp${alarm}`);
      console.log(`  └────────────────────────────────────────────────────────────────────┘`);
      summary.push({ sym, isWR: sIS.wr, oosWR: sOOS.wr, delta, isN: sIS.n, oosN: sOOS.n });
    } else {
      const isN = sIS?.n ?? 0, oosN = sOOS?.n ?? 0;
      console.log(`\n  ⚠ N insuficiente en capa completa — IS:${isN} OOS:${oosN} (necesita ≥5 en ambos)`);
      summary.push({ sym, isWR: sIS?.wr ?? 0, oosWR: sOOS?.wr ?? 0, delta: null, isN, oosN });
    }
  }

  // ── Resumen global ────────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(78)}`);
  console.log(` RESUMEN GLOBAL — Veredicto out-of-sample`);
  console.log(`${'═'.repeat(78)}`);
  console.log(` ${'Símbolo'.padEnd(14)} ${'WR_IS'.padStart(8)} ${'WR_OOS'.padStart(8)} ${'ΔWR'.padStart(8)}  ${'N_IS'.padStart(6)}  ${'N_OOS'.padStart(6)}  Veredicto`);
  console.log(` ${'─'.repeat(76)}`);

  let allDeltas = [];
  for (const r of summary) {
    const d = r.delta !== null ? `${r.delta >= 0 ? '+' : ''}${r.delta.toFixed(1)}pp` : 'N/A';
    const v = r.delta === null ? '—' : Math.abs(r.delta) > 5 ? (r.delta < 0 ? '⚠ OVERFITTING?' : '✓ mejor') : '✓ estable';
    console.log(` ${r.sym.padEnd(14)} ${r.isWR.toFixed(1).padStart(7)}%  ${r.oosWR.toFixed(1).padStart(7)}%  ${d.padStart(8)}  ${String(r.isN).padStart(6)}  ${String(r.oosN).padStart(6)}  ${v}`);
    if (r.delta !== null) allDeltas.push(r.delta);
  }

  if (allDeltas.length > 0) {
    const avgDelta = allDeltas.reduce((a, b) => a + b, 0) / allDeltas.length;
    console.log(`\n ${'─'.repeat(76)}`);
    console.log(` ΔWR promedio global: ${avgDelta >= 0 ? '+' : ''}${avgDelta.toFixed(1)}pp`);
    if (avgDelta > -2) console.log(` ✓ EDGE GENERALIZA: caída marginal — los filtros no son overfitting puro`);
    else if (avgDelta > -5) console.log(` ⚡ DEGRADACIÓN MODERADA: hay algo de overfitting pero edge real persiste`);
    else console.log(` ⚠ DEGRADACIÓN SEVERA: WR colapsa OOS — los filtros están sintonizados al pasado`);
  }

  console.log(`\n Interpretación:`);
  console.log(` • ΔWR 0 a -3pp  → edge real (degradación normal por régimen distinto)`);
  console.log(` • ΔWR -3 a -5pp → zona gris (revisar qué filtro degrada más)`);
  console.log(` • ΔWR < -5pp    → overfitting confirmado — no operar con capital real`);
  console.log(` • ΔWR > 0       → OOS supera IS — señal estadísticamente robusta`);
}

main().catch(console.error);
