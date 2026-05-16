'use strict';
/**
 * colibri-scanner.cjs — Scanner multi-símbolo Colibrí
 *
 * Detecta señales SMC+BB en múltiples pares en paralelo cada 1 min.
 * Score ≥ threshold → ALERT:COLIBRI:ENTRY_SIGNAL con entry/tp/sl exactos.
 * TP y SL fijos → Binance los gestiona nativamente.
 * Post-entrada: registrar en Operador con colibri-operador.cjs (fixedCallback=0.3).
 *
 * Estado de trades abiertos: colibri-state.json (Claude escribe al entrar/salir).
 * Si un símbolo tiene trade abierto → se saltea hasta que Claude lo cierre.
 *
 * Uso:
 *   node colibri-scanner.cjs
 *   node colibri-scanner.cjs --symbols=SOLUSDT,XRPUSDT,ADAUSDT
 *   node colibri-scanner.cjs --mode=once   ← un tick y termina (backtest / debug)
 *
 * Salidas stdout:
 *   [TICK]  ts | SYM:rsi|bias ...          → sin señal en ningún símbolo
 *   ALERT:COLIBRI:ENTRY_SIGNAL  ...        → señal de entrada (score ≥ threshold)
 *   ALERT:COLIBRI:PARTIAL_SIGNAL ...       → señal débil (score threshold-2)
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../build/.env') });

// ─── CLI ──────────────────────────────────────────────────────────────────────
const argv = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  })
);

const SYMBOLS   = (argv.symbols || 'SOLUSDT,XRPUSDT,ADAUSDT').split(',').map(s => s.trim());
const INTERVAL  = parseInt(argv.interval || 1);   // minutos entre ticks
const RUN_ONCE  = argv.mode === 'once';
const TP_PCT    = parseFloat(argv.tp       || 1.0); // % take profit (validado backtest 365d)
const SL_PCT    = parseFloat(argv.sl       || 1.0); // % stop loss  (1% = sin ruido estadístico)
const CAPITAL   = parseFloat(argv.capital  || 20);  // $20/trade → riesgo $1/trade a 5x
const LEVERAGE  = parseInt(argv.leverage   || 5);   // 5x → $1 riesgo por trade con SL 1%
const THRESHOLD         = parseInt(argv.threshold || 6);
const THRESHOLD_PARTIAL = THRESHOLD - 2;

const STATE_FILE = path.resolve(__dirname, 'colibri-state.json');

// ─── Estado de trades abiertos ────────────────────────────────────────────────
// Claude escribe en este archivo al entrar/salir de un trade:
//   { "SOLUSDT": { "open": true, "direction": "LONG", "entry": 150.0, "ts": "..." } }
// El scanner lee este archivo en cada tick para saber si ya hay posición abierta.

function readState() {
  try {
    if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {}
  return {};
}

function isOpen(symbol) {
  const s = readState();
  return !!(s[symbol] && s[symbol].open);
}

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
  return fetchJSON(`/fapi/v1/fundingRate?symbol=${symbol}&limit=1`)
    .then(d => (d.length ? parseFloat(d[0].fundingRate) * 100 : null))
    .catch(() => null);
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
  if (closes.length < period + 1) return null;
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

// ─── SMC ──────────────────────────────────────────────────────────────────────
function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const highs = candles.slice(i - size, i + 1).map(c => c.h);
  const lows  = candles.slice(i - size, i + 1).map(c => c.l);
  if (candles[i].h > Math.max(...highs.slice(0, -1))) return 0; // swing high
  if (candles[i].l < Math.min(...lows.slice(0, -1)))  return 1; // swing low
  return -1;
}

function smcDetectPivots(candles, size = 5) {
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
    const recent = pivots.slice(-4);
    let b = 0, r = 0;
    for (const p of recent) {
      if (p.label === 'HH' || p.label === 'HL') b++;
      if (p.label === 'LL' || p.label === 'LH') r++;
    }
    const trendCtx = b > r ? 'BULLISH' : r > b ? 'BEARISH' : 'NEUTRAL';
    pivots.push({ level: val, type, label, trendCtx, idx: i });
    prevLeg = leg;
  }
  return pivots;
}

function smcBias(pivots) {
  if (pivots.length < 4) return null;
  const recent = pivots.slice(-6);
  let b = 0, r = 0;
  for (const p of recent) {
    if (p.label === 'HH' || p.label === 'HL') b++;
    if (p.label === 'LL' || p.label === 'LH') r++;
  }
  if (b > r) return 'BULLISH';
  if (r > b) return 'BEARISH';
  const last = [...pivots].reverse().find(p => p.label);
  if (!last) return null;
  return (last.label === 'HH' || last.label === 'HL') ? 'BULLISH' : 'BEARISH';
}

// Verifica si hay OB activo o CHoCH reciente en la dirección dada
function smcHasConfluence(candles, pivots, price, side) {
  const OB_TOL = 0.01; // 1%
  for (let i = pivots.length - 1; i >= 1; i--) {
    const prev = pivots[i - 1], curr = pivots[i];
    if (!curr.label) continue;

    if (side === 'SHORT' && prev.type === 'high' && curr.type === 'low' && curr.label === 'LL') {
      // CHoCH bearish: LL en contexto bullish
      if (curr.trendCtx === 'BULLISH') return true;
      // OB bearish: última vela alcista antes del LL
      for (let j = curr.idx - 1; j >= Math.max(0, curr.idx - 10); j--) {
        if (candles[j] && candles[j].c > candles[j].o) {
          const mid = (candles[j].h + candles[j].l) / 2;
          if (Math.abs(price - mid) / price <= OB_TOL) return true;
        }
      }
    }

    if (side === 'LONG' && prev.type === 'low' && curr.type === 'high' && curr.label === 'HH') {
      // CHoCH bullish: HH en contexto bearish
      if (curr.trendCtx === 'BEARISH') return true;
      // OB bullish: última vela bajista antes del HH
      for (let j = curr.idx - 1; j >= Math.max(0, curr.idx - 10); j--) {
        if (candles[j] && candles[j].c < candles[j].o) {
          const mid = (candles[j].h + candles[j].l) / 2;
          if (Math.abs(price - mid) / price <= OB_TOL) return true;
        }
      }
    }
  }
  return false;
}

// ─── Score ────────────────────────────────────────────────────────────────────
// LONG max útil: 2+2+3+1+1+1+1 = 11  (con BTC bull)
// SHORT max útil: 2+2+1+1+1+1+1 = 9
// Threshold entrada: 6 (default)
// Threshold partial: 4

function scoreSignal(direction, snap) {
  let score = 0;
  const reasons = [];

  // BB touch — REQUERIDO (veto si falta)
  const bbOk = direction === 'SHORT' ? snap.bbShortSignal : snap.bbLongSignal;
  if (!bbOk) return { score: -99, reasons: ['VETO:NO_BB'] };
  score += 2; reasons.push('bb+2');

  // SMC 1h alineado — REQUERIDO (veto si falta o neutral)
  const smcOk = direction === 'SHORT'
    ? snap.symBias === 'BEARISH'
    : snap.symBias === 'BULLISH';
  if (!smcOk) return { score: -99, reasons: [`VETO:SMC_${snap.symBias ?? 'NULL'}`] };
  score += 2; reasons.push('smc+2');

  // BTC 4h bias — discriminador fuerte para LONG, bonus suave para SHORT
  if (direction === 'LONG') {
    if (snap.btcBias === 'BULLISH') { score += 3; reasons.push('btc_bull+3'); }
    if (snap.btcBias === 'BEARISH') { score -= 4; reasons.push('btc_bear-4'); }
    // NEUTRAL: sin puntos, sin penalización
  } else {
    // SHORT: BTC bajista es bonus, alcista no penaliza (counter-trend válidos)
    if (snap.btcBias === 'BEARISH') { score += 1; reasons.push('btc_bear+1'); }
  }

  // RSI 1h lateral (35–65): +1
  if (snap.rsi1h !== null && snap.rsi1h >= 35 && snap.rsi1h <= 65) {
    score += 1; reasons.push('rsi1h_lat+1');
  }

  // Funding neutro (−0.05% a +0.05%): +1
  if (snap.funding !== null && Math.abs(snap.funding) <= 0.05) {
    score += 1; reasons.push('fund_ok+1');
  }

  // Volumen sin spike (< 2x promedio): +1
  if (snap.volRatio < 2.0) {
    score += 1; reasons.push('vol_ok+1');
  }

  // OB o CHoCH presente: +1
  if (snap.hasConfluence) {
    score += 1; reasons.push('ob_choch+1');
  }

  return { score, reasons };
}

// ─── Snapshot por símbolo ─────────────────────────────────────────────────────
async function buildSnap(symbol, btc4hCandles) {
  const [raw15m, rawSym1h, funding] = await Promise.all([
    getKlines(symbol, '15m', 120),
    getKlines(symbol, '1h', 150),
    getFunding(symbol),
  ]);

  // 15m — velas principales (BB + RSI 15m)
  const closes15 = raw15m.map(k => parseFloat(k[4]));
  const opens15  = raw15m.map(k => parseFloat(k[1]));
  const highs15  = raw15m.map(k => parseFloat(k[2]));
  const lows15   = raw15m.map(k => parseFloat(k[3]));
  const vols15   = raw15m.map(k => parseFloat(k[5]));

  const cur = {
    c: closes15.at(-1), o: opens15.at(-1),
    h: highs15.at(-1),  l: lows15.at(-1),  v: vols15.at(-1),
  };

  // Double Bollinger Bands (parámetros del modelo validado)
  const bbFast = calcBB(opens15.slice(0, -1), 4, 4);   // rápida sobre opens
  const bbSlow = calcBB(closes15.slice(0, -1), 20, 2);  // lenta sobre closes

  const range   = cur.h - cur.l;
  const wickTop = cur.h - Math.max(cur.c, cur.o);
  const wickBot = Math.min(cur.c, cur.o) - cur.l;
  const WICK_MIN = 0.002; // 0.2% del rango

  const bbShortSignal = bbFast && bbSlow
    && cur.h >= bbFast.upper && cur.h >= bbSlow.upper
    && cur.c < cur.o                                       // vela bajista
    && range > 0 && (wickTop / range) >= WICK_MIN;

  const bbLongSignal = bbFast && bbSlow
    && cur.l <= bbFast.lower && cur.l <= bbSlow.lower
    && cur.c > cur.o                                       // vela alcista
    && range > 0 && (wickBot / range) >= WICK_MIN;

  // Volumen ratio vs promedio 20 velas
  const avg20vol = vols15.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const volRatio = avg20vol > 0 ? cur.v / avg20vol : 0;

  // RSI 15m y 1h
  const rsi15 = calcRSI(closes15);
  const closes1h = rawSym1h.map(k => parseFloat(k[4]));
  const rsi1h  = calcRSI(closes1h);

  // SMC 1h símbolo
  const sym1h = rawSym1h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]),
  }));
  const symPivots = smcDetectPivots(sym1h);
  const symBias   = smcBias(symPivots);

  // BTC 4h bias (candles compartidas entre todos los símbolos del tick)
  const btcPivots = smcDetectPivots(btc4hCandles);
  const btcBias   = smcBias(btcPivots);

  // OB/CHoCH en la dirección de la señal BB detectada
  const bbDir = bbShortSignal ? 'SHORT' : bbLongSignal ? 'LONG' : null;
  const hasConfluence = bbDir ? smcHasConfluence(sym1h, symPivots, cur.c, bbDir) : false;

  return {
    symbol, price: cur.c,
    bbShortSignal, bbLongSignal,
    rsi15: rsi15 !== null ? rsi15.toFixed(1) : null,
    rsi1h: rsi1h !== null ? rsi1h : null,
    volRatio, funding,
    symBias, btcBias, hasConfluence,
    wickTopPct: range > 0 ? (wickTop / range * 100).toFixed(1) : '0',
    wickBotPct: range > 0 ? (wickBot / range * 100).toFixed(1) : '0',
  };
}

// ─── Tick principal ───────────────────────────────────────────────────────────
async function tick() {
  const now = new Date().toISOString().slice(0, 16);

  // BTC 4h — una sola llamada compartida entre todos los símbolos
  let btc4hCandles;
  try {
    const raw = await getKlines('BTCUSDT', '4h', 60);
    btc4hCandles = raw.map(k => ({
      o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]),
    }));
  } catch (e) {
    process.stdout.write(`[TICK] ${now} BTC_ERROR: ${e.message}\n`);
    return;
  }

  // Snapshots en paralelo para todos los símbolos
  const results = await Promise.allSettled(
    SYMBOLS.map(sym => buildSnap(sym, btc4hCandles))
  );

  const tickParts = [];
  let hasAlert = false;

  for (let i = 0; i < SYMBOLS.length; i++) {
    const sym = SYMBOLS[i];
    const res = results[i];

    if (res.status === 'rejected') {
      tickParts.push(`${sym}:ERR(${res.reason?.message?.slice(0,20) ?? '?'})`);
      continue;
    }

    const snap = res.value;

    // Símbolo con trade abierto → saltar
    if (isOpen(sym)) {
      tickParts.push(`${sym}:OPEN`);
      continue;
    }

    // Sin señal BB → solo reportar estado
    const direction = snap.bbShortSignal ? 'SHORT' : snap.bbLongSignal ? 'LONG' : null;
    if (!direction) {
      const bias = snap.symBias?.slice(0, 4) ?? '?';
      const btc  = snap.btcBias?.slice(0, 4) ?? '?';
      tickParts.push(`${sym}:${snap.rsi15}rsi|${bias}|btc=${btc}`);
      continue;
    }

    // Score
    const { score, reasons } = scoreSignal(direction, snap);

    if (score < 0) {
      // Veto por BB o SMC — BB tocó pero estructura no acompañó
      tickParts.push(`${sym}:${direction}_VETO(${reasons[0]})`);
      continue;
    }

    // Calcular precios TP y SL exactos
    const entry = snap.price;
    const tp = direction === 'LONG'
      ? +(entry * (1 + TP_PCT / 100)).toFixed(6)
      : +(entry * (1 - TP_PCT / 100)).toFixed(6);
    const sl = direction === 'LONG'
      ? +(entry * (1 - SL_PCT / 100)).toFixed(6)
      : +(entry * (1 + SL_PCT / 100)).toFixed(6);

    if (score >= THRESHOLD) {
      hasAlert = true;
      const lines = [
        `ALERT:COLIBRI:ENTRY_SIGNAL`,
        `sym=${sym} dir=${direction} score=${score} ts=${now}`,
        `entry=${entry} tp=${tp} sl=${sl}`,
        `capital=${CAPITAL} leverage=${LEVERAGE}x tp_pct=${TP_PCT}% sl_pct=${SL_PCT}%`,
        `rsi15m=${snap.rsi15} rsi1h=${snap.rsi1h?.toFixed(1) ?? 'N/A'}`,
        `vol=${snap.volRatio.toFixed(2)}x fund=${snap.funding?.toFixed(4) ?? 'N/A'}%`,
        `smcBias=${snap.symBias ?? 'N/A'} btcBias=${snap.btcBias ?? 'N/A'} confluence=${snap.hasConfluence}`,
        `reasons=[${reasons.join(',')}]`,
      ];
      process.stdout.write(lines.join('\n') + '\n');

    } else if (score >= THRESHOLD_PARTIAL) {
      hasAlert = true;
      process.stdout.write(
        `ALERT:COLIBRI:PARTIAL_SIGNAL sym=${sym} dir=${direction} score=${score}/${THRESHOLD} ts=${now} ` +
        `entry=${entry} reasons=[${reasons.join(',')}]\n`
      );

    } else {
      // BB tocó pero score bajo
      tickParts.push(`${sym}:${direction}_score${score}(${reasons.join(',')})`);
    }
  }

  if (!hasAlert) {
    process.stdout.write(`[TICK] ${now} | ${tickParts.join(' | ')}\n`);
  }
}

// ─── Run ──────────────────────────────────────────────────────────────────────
async function run() {
  process.stdout.write(
    `[START] colibri-scanner syms=${SYMBOLS.join(',')} ` +
    `interval=${INTERVAL}min tp=${TP_PCT}% sl=${SL_PCT}% ` +
    `threshold=${THRESHOLD} capital=$${CAPITAL} ${LEVERAGE}x\n`
  );
  await tick();
  if (RUN_ONCE) return;
  setInterval(tick, INTERVAL * 60 * 1000);
}

run().catch(e => {
  process.stdout.write(`[FATAL] ${e.message}\n`);
  process.exit(1);
});
