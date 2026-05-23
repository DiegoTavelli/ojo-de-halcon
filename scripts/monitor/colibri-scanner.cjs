'use strict';
/**
 * colibri-scanner.cjs — Scanner multi-símbolo Colibrí
 *
 * Detecta señales BB en múltiples pares en paralelo cada 1 min.
 * Al detectar BB touch → POST /colibri/signal al motor NestJS.
 * El motor aplica filtro per-símbolo, decide si ejecutar y gestiona el estado.
 *
 * Uso:
 *   node colibri-scanner.cjs
 *   node colibri-scanner.cjs --symbols=SOLUSDT,NEARUSDT,AVAXUSDT
 *   node colibri-scanner.cjs --mode=once   ← un tick y termina (debug)
 *
 * Salidas stdout:
 *   [TICK]  ts | SYM:rsi|bias ...          → sin señal BB en ningún símbolo
 *   [POST]  sym dir score → motor:accepted  → señal enviada al motor
 *   [POST]  sym dir score → motor:rejected  → motor rechazó (filtro/posición abierta)
 *   [ERR]   ...                            → error de conexión al motor
 */

const https = require('https');
const http  = require('http');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

// ─── CLI ──────────────────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  })
);

const SYMBOLS  = (argv.symbols || 'SOLUSDT,NEARUSDT,AVAXUSDT').split(',').map(s => s.trim());
const INTERVAL = parseInt(argv.interval || 1);   // minutos entre ticks
const RUN_ONCE = argv.mode === 'once';
const MOTOR_PORT = parseInt(argv.port || 7331);

// ─── API Binance Futures ──────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      {
        hostname: 'fapi.binance.com',
        path: urlPath,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' },
      },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => {
          try { resolve(JSON.parse(d)); } catch (e) { reject(e); }
        });
      }
    ).on('error', reject);
  });
}

function getKlines(symbol, interval, limit) {
  return fetchJSON(`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
}

function getFunding(symbol) {
  return fetchJSON(`/fapi/v1/premiumIndex?symbol=${symbol}`)
    .then(d => (d && d.lastFundingRate != null ? parseFloat(d.lastFundingRate) * 100 : 0))
    .catch(() => 0);
}

function getObRatio(symbol) {
  return fetchJSON(`/fapi/v1/depth?symbol=${symbol}&limit=20`)
    .then(d => {
      const bidVol = d.bids.reduce((s, [, q]) => s + parseFloat(q), 0);
      const askVol = d.asks.reduce((s, [, q]) => s + parseFloat(q), 0);
      return askVol > 0 ? parseFloat((bidVol / askVol).toFixed(3)) : 1;
    })
    .catch(() => 1);
}

// ─── POST al motor ────────────────────────────────────────────────────────────
function postSignal(signal) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(signal);
    const req = http.request(
      {
        hostname: 'localhost',
        port: MOTOR_PORT,
        path: '/colibri/signal',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => {
          try { resolve(JSON.parse(d)); } catch { resolve({ accepted: false, reason: d }); }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcBB(values, period, stdMult) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean  = slice.reduce((a, b) => a + b, 0) / period;
  const std   = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
  return { upper: mean + stdMult * std, lower: mean - stdMult * std, mean };
}

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// ─── SMC bias ─────────────────────────────────────────────────────────────────
function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const highs = candles.slice(i - size, i + 1).map(c => c.h);
  const lows  = candles.slice(i - size, i + 1).map(c => c.l);
  if (candles[i].h > Math.max(...highs.slice(0, -1))) return 0;
  if (candles[i].l < Math.min(...lows.slice(0, -1)))  return 1;
  return -1;
}

function smcBias(candles, size = 5) {
  const pivots = []; let prevLeg = -1;
  for (let i = size; i < candles.length - size; i++) {
    const leg = smcLeg(candles, i, size);
    if (leg === -1 || leg === prevLeg) continue;
    const type = leg === 0 ? 'high' : 'low';
    const val  = type === 'high' ? candles[i].h : candles[i].l;
    const last = [...pivots].reverse().find(p => p.type === type);
    let label;
    if (last) label = type === 'high'
      ? (val > last.level ? 'HH' : 'LH')
      : (val < last.level ? 'LL' : 'HL');
    pivots.push({ level: val, type, label, idx: i });
    prevLeg = leg;
  }
  if (pivots.length < 4) return 'NEUTRAL';
  const recent = pivots.slice(-6);
  let b = 0, r = 0;
  for (const p of recent) {
    if (p.label === 'HH' || p.label === 'HL') b++;
    if (p.label === 'LL' || p.label === 'LH') r++;
  }
  if (b > r) return 'BULLISH';
  if (r > b) return 'BEARISH';
  const last = [...pivots].reverse().find(p => p.label);
  if (!last) return 'NEUTRAL';
  return (last.label === 'HH' || last.label === 'HL') ? 'BULLISH' : 'BEARISH';
}

// ─── Snapshot por símbolo ─────────────────────────────────────────────────────
async function buildSnap(symbol, btcBias) {
  const [raw15m, rawSym1h, funding, obRatio] = await Promise.all([
    getKlines(symbol, '15m', 120),
    getKlines(symbol, '1h', 150),
    getFunding(symbol),
    getObRatio(symbol),
  ]);

  const closes15 = raw15m.map(k => parseFloat(k[4]));
  const opens15  = raw15m.map(k => parseFloat(k[1]));
  const highs15  = raw15m.map(k => parseFloat(k[2]));
  const lows15   = raw15m.map(k => parseFloat(k[3]));
  const vols15   = raw15m.map(k => parseFloat(k[5]));

  // Vela actual (incompleta)
  const cur = {
    c: closes15.at(-1), o: opens15.at(-1),
    h: highs15.at(-1),  l: lows15.at(-1),  v: vols15.at(-1),
  };

  // Double Bollinger Bands — parámetros validados en backtest 365d
  const bbFast = calcBB(opens15.slice(0, -1), 4, 4);
  const bbSlow = calcBB(closes15.slice(0, -1), 20, 2);

  const range    = cur.h - cur.l;
  const wickTop  = cur.h - Math.max(cur.c, cur.o);
  const wickBot  = Math.min(cur.c, cur.o) - cur.l;
  const WICK_MIN = 0.002; // 0.2% del rango mínimo para considerar rechazo

  const bbShortSignal = !!(bbFast && bbSlow
    && cur.h >= bbFast.upper && cur.h >= bbSlow.upper
    && cur.c < cur.o
    && range > 0 && (wickTop / range) >= WICK_MIN);

  const bbLongSignal = !!(bbFast && bbSlow
    && cur.l <= bbFast.lower && cur.l <= bbSlow.lower
    && cur.c > cur.o
    && range > 0 && (wickBot / range) >= WICK_MIN);

  const direction = bbShortSignal ? 'SHORT' : bbLongSignal ? 'LONG' : null;

  // Volumen ratio vs promedio 20 velas previas
  const avg20vol = vols15.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const volRatio = avg20vol > 0 ? cur.v / avg20vol : 0;

  // mechaPct: wick de rechazo como % del rango total de la vela
  const mechaPct = range > 0
    ? (direction === 'SHORT' ? wickTop / range : wickBot / range) * 100
    : 0;

  // RSI 15m y 1h
  const rsi15m = calcRSI(closes15);
  const closes1h = rawSym1h.map(k => parseFloat(k[4]));
  const rsi1h   = calcRSI(closes1h);

  // bb_pct: profundidad del toque BB usando bbSlow (20,2)
  // SHORT: (price - bbMid) / (bbUpper - bbMid)  → positivo, mayor = más sobreextendido
  // LONG:  (price - bbMid) / (bbMid - bbLower)  → negativo (precio bajo la banda)
  let bb_pct = 0;
  if (bbSlow && (bbSlow.upper - bbSlow.mean > 0)) {
    if (direction === 'SHORT') {
      bb_pct = parseFloat(((cur.c - bbSlow.mean) / (bbSlow.upper - bbSlow.mean)).toFixed(3));
    } else if (direction === 'LONG') {
      bb_pct = parseFloat(((cur.c - bbSlow.mean) / (bbSlow.mean - bbSlow.lower)).toFixed(3));
    }
  }

  return {
    symbol, direction, price: cur.c,
    volRatio, mechaPct, funding,
    rsi15m, rsi1h, btcBias, bb_pct, obRatio,
  };
}

// ─── Tick principal ───────────────────────────────────────────────────────────
async function tick() {
  const now = new Date();
  const ts  = now.toISOString().slice(0, 16);
  const hourUTC  = now.getUTCHours();
  const monthUTC = now.getUTCMonth() + 1; // 1-12

  // BTC 4h bias — una sola llamada compartida
  let btcBias = 'NEUTRAL';
  try {
    const rawBtc = await getKlines('BTCUSDT', '4h', 60);
    const btcCandles = rawBtc.map(k => ({
      o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]),
    }));
    btcBias = smcBias(btcCandles);
  } catch (e) {
    process.stdout.write(`[TICK] ${ts} BTC_ERROR: ${e.message}\n`);
  }

  // Snapshots en paralelo — todos los símbolos simultáneamente.
  // buildSnap ya usa Promise.all internamente, y cada símbolo hace 3 llamadas a Binance.
  // Con 5 símbolos en paralelo el burst total es 15 req/tick — bien dentro del rate limit.
  const results = await Promise.allSettled(
    SYMBOLS.map(sym => buildSnap(sym, btcBias).then(snap => ({ sym, snap })))
  );

  const tickParts = [];

  // POST al motor también en paralelo — el motor tiene su propio lock por símbolo
  await Promise.allSettled(results.map(async (res) => {
    if (res.status === 'rejected') {
      const sym = res.reason?.sym ?? '?';
      tickParts.push(`${sym}:ERR(${(res.reason?.message ?? '?').slice(0, 20)})`);
      return;
    }

    const { sym, snap } = res.value;

    if (!snap.direction) {
      const rsi = snap.rsi15m.toFixed(1);
      tickParts.push(`${sym}:${rsi}rsi|${snap.btcBias.slice(0,4)}`);
      return;
    }

    // BB detectado → construir señal y POST al motor
    const entry = snap.price;
    const TP_PCT = 1.0;
    const SL_PCT = 1.0;
    const tp = snap.direction === 'LONG'
      ? +(entry * (1 + TP_PCT / 100)).toFixed(6)
      : +(entry * (1 - TP_PCT / 100)).toFixed(6);
    const sl = snap.direction === 'LONG'
      ? +(entry * (1 - SL_PCT / 100)).toFixed(6)
      : +(entry * (1 + SL_PCT / 100)).toFixed(6);

    /** @type {import('../motor/src/colibri/colibri.config').ColibriSignal} */
    const signal = {
      symbol: sym,
      direction: snap.direction,
      score: 0,        // motor calcula el score real con el filtro per-símbolo
      entry,
      tp,
      sl,
      volRatio: snap.volRatio,
      mechaPct: snap.mechaPct,
      btcBias: snap.btcBias,
      rsi15m: snap.rsi15m,
      rsi1h: snap.rsi1h,
      hourUTC,
      monthUTC,
      funding: snap.funding,
      bb_pct: snap.bb_pct,
      obRatio: snap.obRatio,
    };

    try {
      const resp = await postSignal(signal);
      const status = resp.accepted ? 'accepted' : 'rejected';
      process.stdout.write(
        `[POST] ${ts} ${sym} ${snap.direction} vol=${snap.volRatio.toFixed(2)}x mecha=${snap.mechaPct.toFixed(1)}% → motor:${status} — ${resp.reason ?? ''}\n`
      );
    } catch (err) {
      process.stdout.write(
        `[ERR]  ${ts} ${sym} motor_unreachable: ${err.message}\n`
      );
    }
  }));

  process.stdout.write(`[TICK] ${ts} btc=${btcBias.slice(0,4)} | ${tickParts.join(' | ')}\n`);
}

// ─── Run ──────────────────────────────────────────────────────────────────────
async function run() {
  process.stdout.write(
    `[START] colibri-scanner syms=${SYMBOLS.join(',')} interval=${INTERVAL}min motor=localhost:${MOTOR_PORT}\n`
  );
  await tick();
  if (RUN_ONCE) return;
  setInterval(tick, INTERVAL * 60 * 1000);
}

run().catch(e => {
  process.stdout.write(`[FATAL] ${e.message}\n`);
  process.exit(1);
});
