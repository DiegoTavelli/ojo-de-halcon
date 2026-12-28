'use strict';
// ══════════════════════════════════════════════════════════════════════════════
// IC Matrix — M1 Threshold & Lupa Score Sweep
//
// Pregunta: ¿cuánto ganamos/perdemos bajando el umbral M1 de 60/40 a 55/45?
// ¿Y si bajamos el mínimo de score Lupa de 7 a 5?
//
// Metodología:
//   - Sin filtro de estrategia — cualquier pico M1 en cualquier contexto S1+S2
//   - Capa 0 (S1 4h) siempre activa — mínimo de cordura
//   - Fresh Gate siempre activo — protección probada (+3.5pp WR)
//   - ATR SL/TP × 0.20 — mismo que producción
//   - Período: 2024-06-01 → hoy (OOS real — datos nunca vistos en diseño)
//   - Símbolos: 10 representativos del universo completo
//
// Sweep:
//   Eje 1 — Umbral RSI M1: 60, 57, 55, 53
//   Eje 2 — Score Lupa mínimo: sin filtro, ≥4, ≥5, ≥7 (producción)
//
// Output: tabla comparativa por configuración con N, WR%, avgPnL, trades nuevos vs base
// ══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const KEY      = process.env.BINANCE_API_KEY || '';
const SL_MULT  = 0.20;
const MAX_BARS = 192;  // cap 48h — igual que OOS validation

const OOS_START = new Date('2024-06-01').getTime();
const OOS_END   = Date.now();

const SYMBOLS = [
  'SOLUSDT', 'INJUSDT', 'LINKUSDT', 'ATOMUSDT', 'NEARUSDT',
  'AVAXUSDT', 'DOTUSDT', 'ARBUSDT', 'ENAUSDT', 'XRPUSDT',
];

// Umbrales a testear
const RSI_THRESHOLDS = [60, 57, 55, 53];
const SCORE_MINIMUMS = [0, 4, 5, 7]; // 0 = sin filtro score

// ── Fetch ─────────────────────────────────────────────────────────────────────

function fetchKlines(symbol, interval, start, end) {
  return new Promise((res, rej) => {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${start}&endTime=${end}&limit=1000`;
    https.get(
      { hostname: 'fapi.binance.com', path: url, headers: { 'X-MBX-APIKEY': KEY } },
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

function buildS1Map(bars) {
  const c = bars.map(b => +b[4]);
  const e13 = ema(c, 13);
  const ml  = ema(c, 12).map((v, i) => v - ema(c, 26)[i]);
  const sig = ema(ml, 9);
  const hist = ml.map((v, i) => v - sig[i]);
  const map = new Map();
  bars.forEach((b, i) => {
    if (i < 30) { map.set(+b[0], 'NEUTRAL'); return; }
    const bull = e13[i] > e13[i - 1] && hist[i] > hist[i - 1];
    const bear = e13[i] < e13[i - 1] && hist[i] < hist[i - 1];
    map.set(+b[0], bull ? 'BULL' : bear ? 'BEAR' : 'NEUTRAL');
  });
  return map;
}

const SLOT_4H = 4 * 3600 * 1000;
const SLOT_1H =     3600 * 1000;

function getNearest4h(ts, map4h) {
  const slot = Math.floor(ts / SLOT_4H) * SLOT_4H;
  let best = null, bt = -Infinity;
  for (const [t, v] of map4h) if (t <= slot && t > bt) { bt = t; best = v; }
  return best;
}

function get1h(ts, map1h) {
  return map1h.get(Math.floor(ts / SLOT_1H) * SLOT_1H) || null;
}

function getNearest4hATR(ts, atrMap) {
  const slot = Math.floor(ts / SLOT_4H) * SLOT_4H;
  let best = null, bt = -Infinity;
  for (const [t, v] of atrMap) if (t <= slot && t > bt) { bt = t; best = v; }
  return best;
}

// Fresh Gate: 2+ velas 1h consecutivas con S1 opuesto → bloquear
function freshGateOk(ts, map1h, dir) {
  const slotNow = Math.floor(ts / SLOT_1H) * SLOT_1H;
  let count = 0;
  for (let back = 1; back <= 3; back++) {
    const prev = map1h.get(slotNow - back * SLOT_1H);
    if (!prev) break;
    const isOpposite = dir === 'SHORT' ? prev === 'BULL' : prev === 'BEAR';
    if (isOpposite) count++;
    else break;
  }
  return count < 2; // true = gate OK (no bloqueado)
}

// Score Lupa simplificado — igual que producción pero sin features 4h extra
// (en backtest no tenemos acceso a RSI 4h por vela 15m histórica de forma exacta)
function lupaScore(rsiVal, peakCount, hInWindow, dir) {
  let s = 0;
  // Eje RSI height
  if (dir === 'SHORT') {
    if (rsiVal >= 75) s += 3;
    else if (rsiVal >= 70) s += 2;
    else if (rsiVal >= 65) s += 1;
  } else {
    if (rsiVal <= 25) s += 3;
    else if (rsiVal <= 30) s += 2;
    else if (rsiVal <= 35) s += 1;
  }
  // Eje picos previos
  if (peakCount >= 3) s += 2;
  else if (peakCount >= 2) s += 1;
  // Eje timing 4h
  if (hInWindow <= 1) s += 1;
  return s;
}

// ── Simulación ────────────────────────────────────────────────────────────────

function simulate(bars15m, idx, entry, sl, tp, dir) {
  for (let k = 1; k <= MAX_BARS && idx + k < bars15m.length; k++) {
    const b = bars15m[idx + k];
    const high = +b[2], low = +b[3], close = +b[4];
    if (dir === 'SHORT') {
      if (high >= sl) return { outcome: 'SL', pnlPct: -(sl - entry) / entry * 100 };
      if (low  <= tp) return { outcome: 'TP', pnlPct:  (entry - tp) / entry * 100 };
    } else {
      if (low  <= sl) return { outcome: 'SL', pnlPct: -(entry - sl) / entry * 100 };
      if (high >= tp) return { outcome: 'TP', pnlPct:  (tp - entry) / entry * 100 };
    }
    if (k === MAX_BARS) {
      const pnl = dir === 'SHORT'
        ? (entry - close) / entry * 100
        : (close - entry) / entry * 100;
      return { outcome: 'UNRESOLVED', pnlPct: pnl };
    }
  }
  return { outcome: 'UNRESOLVED', pnlPct: 0 };
}

// ── Core: recolectar todas las señales con sus features ───────────────────────

function collectSignals(bars15m, map4h, map1h, atrMap) {
  const closes = bars15m.map(b => +b[4]);
  const rsi15m = calcRsi(closes);
  const LOOKBACK = 40;
  const signals = [];

  for (let i = LOOKBACK + 1; i < bars15m.length - MAX_BARS - 2; i++) {
    const ts = +bars15m[i][0];
    if (ts < OOS_START || ts > OOS_END) continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (rNow === null || rPrev === null || rNext === null) continue;

    // Pico local en cualquier umbral — guardamos el RSI y decidimos después
    const isPeakHigh = rNow > rPrev && rNow > rNext && rNow > 50;
    const isPeakLow  = rNow < rPrev && rNow < rNext && rNow < 50;
    if (!isPeakHigh && !isPeakLow) continue;

    const dir = isPeakHigh ? 'SHORT' : 'LONG';

    // Contexto macro
    const s4h = getNearest4h(ts, map4h);
    const s1h = get1h(ts, map1h);
    const atr4 = getNearest4hATR(ts, atrMap);
    if (!s4h || !atr4) continue;

    // Capa 0: S1 4h debe acompañar la dirección (sin esto no hay edge base)
    const c0ok = dir === 'SHORT'
      ? (s4h === 'BEAR' || s4h === 'NEUTRAL')
      : (s4h === 'BULL' || s4h === 'NEUTRAL');
    if (!c0ok) continue;

    // Fresh Gate
    if (!freshGateOk(ts, map1h, dir)) continue;

    // Posición en ventana 4h
    const hInWindow = Math.floor((ts % SLOT_4H) / SLOT_1H);

    // Peak count en lookback (usando umbral base 55/45 para conteo)
    let peakCount = 0;
    const peakZone = dir === 'SHORT' ? 55 : 45;
    for (let j = Math.max(0, i - LOOKBACK); j < i; j++) {
      if (rsi15m[j] === null || rsi15m[j - 1] === null || rsi15m[j + 1] === null) continue;
      const isPeak = dir === 'SHORT'
        ? rsi15m[j] > peakZone && rsi15m[j] > rsi15m[j - 1] && rsi15m[j] > rsi15m[j + 1]
        : rsi15m[j] < peakZone && rsi15m[j] < rsi15m[j - 1] && rsi15m[j] < rsi15m[j + 1];
      if (isPeak) peakCount++;
    }

    const score = lupaScore(rNow, peakCount, hInWindow, dir);

    // SL/TP ATR-dinámico
    const extreme = dir === 'SHORT' ? +bars15m[i][2] : +bars15m[i][3];
    const entry   = +bars15m[i][4];
    const slDist  = Math.abs(extreme - entry) + atr4 * SL_MULT;
    const sl = dir === 'SHORT' ? entry + slDist : entry - slDist;
    const tp = dir === 'SHORT' ? entry - slDist : entry + slDist;
    if (dir === 'SHORT' && (sl <= entry || tp >= entry)) continue;
    if (dir === 'LONG'  && (sl >= entry || tp <= entry)) continue;

    const sim = simulate(bars15m, i, entry, sl, tp, dir);

    signals.push({
      ts, dir, rNow, s4h, s1h: s1h || 'NEUTRAL', hInWindow, peakCount, score,
      entry, sl, tp, ...sim,
    });
  }

  return signals;
}

// ── Stats ─────────────────────────────────────────────────────────────────────

function stats(arr) {
  if (!arr.length) return { n: 0, wr: 0, avgPnl: 0, totalPnl: 0 };
  const wins = arr.filter(t => t.outcome === 'TP').length;
  const totalPnl = arr.reduce((a, t) => a + t.pnlPct, 0);
  return {
    n:        arr.length,
    wr:       (wins / arr.length * 100).toFixed(1),
    avgPnl:   (totalPnl / arr.length).toFixed(3),
    totalPnl: totalPnl.toFixed(1),
  };
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n══════════════════════════════════════════════════════════════════════════════');
  console.log('  IC Matrix — M1 Threshold & Lupa Score Sweep');
  console.log('  OOS: 2024-06-01 → hoy | C0+FreshGate siempre activos');
  console.log(`  Símbolos: ${SYMBOLS.join(', ')}`);
  console.log('══════════════════════════════════════════════════════════════════════════════\n');

  // Acumulador global de señales por símbolo
  let allSignals = [];

  for (const symbol of SYMBOLS) {
    process.stdout.write(`  Procesando ${symbol}...`);

    const [bars4h, bars1h, bars15m] = await Promise.all([
      fetchAll(symbol, '4h', OOS_START - SLOT_4H * 60, OOS_END),
      fetchAll(symbol, '1h', OOS_START - SLOT_1H * 60, OOS_END),
      fetchAll(symbol, '15m', OOS_START - 60 * 15 * 60 * 1000, OOS_END),
    ]);

    const map4h  = buildS1Map(bars4h);
    const map1h  = buildS1Map(bars1h);
    const atr4h  = calcATR(bars4h);
    const atrMap = new Map();
    bars4h.forEach((b, i) => { if (atr4h[i] !== null) atrMap.set(+b[0], atr4h[i]); });

    const sigs = collectSignals(bars15m, map4h, map1h, atrMap);
    allSignals = allSignals.concat(sigs);
    console.log(` ${sigs.length} señales candidatas`);
  }

  console.log(`\n  Total señales (C0+FG, cualquier RSI): ${allSignals.length}\n`);

  // ── Tabla principal: RSI threshold × Score mínimo ─────────────────────────
  console.log('══════════════════════════════════════════════════════════════════════════════');
  console.log('  SWEEP RSI THRESHOLD × SCORE LUPA MÍNIMO');
  console.log('══════════════════════════════════════════════════════════════════════════════');

  const BASE_RSI   = 60;
  const BASE_SCORE = 7;
  const base = allSignals.filter(s =>
    (s.dir === 'SHORT' ? s.rNow >= BASE_RSI : s.rNow <= (100 - BASE_RSI)) &&
    s.score >= BASE_SCORE
  );
  const baseStats = stats(base);

  const header = '  Umbral RSI │ Score min │    N  │  WR%  │ avgPnL │ totalPnL │ vs base N';
  const sep    = '  ───────────┼───────────┼───────┼───────┼────────┼──────────┼───────────';
  console.log(header);
  console.log(sep);

  for (const rsiThr of RSI_THRESHOLDS) {
    const oppThr = 100 - rsiThr; // para LONG
    for (const scoreMin of SCORE_MINIMUMS) {
      const filtered = allSignals.filter(s => {
        const rsiOk = s.dir === 'SHORT' ? s.rNow >= rsiThr : s.rNow <= oppThr;
        const scoreOk = scoreMin === 0 || s.score >= scoreMin;
        return rsiOk && scoreOk;
      });
      const st = stats(filtered);
      const deltaN = st.n - base.n;
      const deltaNStr = deltaN >= 0 ? `+${deltaN}` : `${deltaN}`;
      const isBase = rsiThr === BASE_RSI && scoreMin === BASE_SCORE;
      const marker = isBase ? ' ◄ PROD' : '';

      console.log(
        `  ${String(rsiThr).padStart(7)}/` +
        `${String(oppThr).padEnd(3)}│` +
        `  ${scoreMin === 0 ? 'ninguno  ' : ('≥' + scoreMin).padEnd(9)}│` +
        `  ${String(st.n).padStart(4)} │` +
        `  ${String(st.wr).padStart(5)}│` +
        `  ${String(st.avgPnl).padStart(6)}│` +
        `  ${String(st.totalPnl).padStart(8)}│` +
        `  ${deltaNStr.padStart(7)}${marker}`
      );
    }
    console.log(sep);
  }

  // ── Detalle por dirección en la config base vs mejor candidata ───────────
  console.log('\n══════════════════════════════════════════════════════════════════════════════');
  console.log('  DETALLE SHORT vs LONG — por umbral (score ≥4 como referencia intermedia)');
  console.log('══════════════════════════════════════════════════════════════════════════════');
  console.log('  Umbral RSI │ Dir   │    N  │  WR%  │ avgPnL │ totalPnL');
  console.log('  ───────────┼───────┼───────┼───────┼────────┼──────────');

  for (const rsiThr of RSI_THRESHOLDS) {
    for (const dir of ['SHORT', 'LONG']) {
      const oppThr = 100 - rsiThr;
      const filtered = allSignals.filter(s => {
        const rsiOk = s.dir === 'SHORT' ? s.rNow >= rsiThr : s.rNow <= oppThr;
        return s.dir === dir && rsiOk && s.score >= 4;
      });
      const st = stats(filtered);
      console.log(
        `  ${String(rsiThr).padStart(7)}/` +
        `${String(oppThr).padEnd(3)}│ ${dir.padEnd(5)} │` +
        `  ${String(st.n).padStart(4)} │` +
        `  ${String(st.wr).padStart(5)}│` +
        `  ${String(st.avgPnl).padStart(6)}│` +
        `  ${String(st.totalPnl).padStart(8)}`
      );
    }
    console.log('  ───────────┼───────┼───────┼───────┼────────┼──────────');
  }

  // ── Distribución RSI de señales nuevas (55-59) ────────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════════════════════');
  console.log('  SEÑALES NUEVAS QUE AGREGA 55/45 vs 60/40 — distribución RSI (score ≥4)');
  console.log('══════════════════════════════════════════════════════════════════════════════');

  const newSignals = allSignals.filter(s => {
    const isNew = s.dir === 'SHORT'
      ? s.rNow >= 55 && s.rNow < 60
      : s.rNow > 40 && s.rNow <= 45;
    return isNew && s.score >= 4;
  });

  const buckets = {};
  for (const s of newSignals) {
    const bucket = s.dir === 'SHORT'
      ? Math.floor(s.rNow).toString()
      : (100 - Math.ceil(s.rNow)).toString() + ' (inv)';
    buckets[bucket] = buckets[bucket] || { n: 0, wins: 0, pnl: 0 };
    buckets[bucket].n++;
    if (s.outcome === 'TP') buckets[bucket].wins++;
    buckets[bucket].pnl += s.pnlPct;
  }

  console.log('  RSI bucket │    N  │  WR%  │ avgPnL');
  console.log('  ───────────┼───────┼───────┼────────');
  for (const [bucket, b] of Object.entries(buckets).sort()) {
    console.log(
      `  ${bucket.padEnd(10)} │  ${String(b.n).padStart(4)} │` +
      `  ${(b.wins / b.n * 100).toFixed(1).padStart(5)}│` +
      `  ${(b.pnl / b.n).toFixed(3).padStart(6)}`
    );
  }

  console.log('\n══════════════════════════════════════════════════════════════════════════════');
  console.log('  Lectura clave:');
  console.log('  - Si WR de 55/45 con score≥4 ≥ WR de 60/40: bajar umbral es seguro');
  console.log('  - Si avgPnL cae mucho: los picos 55-59 son más débiles (esperado)');
  console.log('  - Objetivo: maximizar totalPnL manteniendo WR > 65%');
  console.log('══════════════════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
