'use strict';
/**
 * pilar2-colibri-v2-meanrev-2026-04.cjs
 * Backtest Pilar 2 — Colibrí v2 | Mean Reversion (señal 5m, display 15m)
 *
 * Señal LONG:  RSI(14) 5m < RSI_LOW  + low ≤ BB(20,2) inferior 5m + vela alcista + precio < VWAP diario
 * Señal SHORT: RSI(14) 5m > RSI_HIGH + high ≥ BB(20,2) superior 5m + vela bajista + precio > VWAP diario
 * Filtro:      ATR(14) 4h / precio < ATR_MAX_PCT  (confirma lateralización)
 * SMC 1h:      solo contexto para snapshot de Claude — no filtra entradas.
 *
 * Diferencia clave vs v1 (SMC+BB):
 *   v1 requiere CHoCH o OB en 1h → señal de estructura institucional (OdH)
 *   v2 solo mira agotamiento de momentum en 5m → rebote estadístico (Colibrí puro)
 *
 * Export: colibri-v2-${SYMBOL}-15m-candles.csv  +  colibri-v2-${SYMBOL}-trades.json
 *
 * Uso:
 *   node pilar2-colibri-v2-meanrev-2026-04.cjs [--symbol=SOLUSDT] [--days=365]
 *   node pilar2-colibri-v2-meanrev-2026-04.cjs --symbol=SOLUSDT --direction=BOTH --leverage=7 --capital=1000 --days=365 --export
 *   node pilar2-colibri-v2-meanrev-2026-04.cjs --symbol=SOLUSDT --days=365 --export --populate
 */

const https = require('https');
const path  = require('path');
const fs    = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── Parámetros ───────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);
const SYMBOL        = args.symbol     || 'SOLUSDT';
const CAPITAL       = parseFloat(args.capital    || 100);
const LEVERAGE      = parseFloat(args.leverage   || 7);
const DAYS          = parseInt(args.days         || 365);
const DIRECTION     = (args.direction || 'BOTH').toUpperCase(); // SHORT | LONG | BOTH
const EXPORT        = 'export' in args;
const POPULATE      = 'populate' in args;
const END_TS        = args.to ? new Date(args.to).getTime() : Date.now();

// Señal 5m
const RSI_OVERSOLD   = parseInt(args['rsi-low']   || 28);   // LONG cuando RSI < umbral
const RSI_OVERBOUGHT = parseInt(args['rsi-high']  || 72);   // SHORT cuando RSI > umbral
const BB_PERIOD      = parseInt(args['bb-per']    || 20);
const BB_STD         = parseFloat(args['bb-std']  || 2);
const ATR_MAX_PCT    = parseFloat(args['atr-max'] || 4.0);  // ATR 4h / precio % máximo
const WICK_MIN_PCT   = parseFloat(args['wick-min']|| 15);   // mecha mínima como % del rango vela

// Filtro VWAP 1h slope — anti-trending intradía
// Si el VWAP 1h tiene pendiente bajista (>min%) → skip LONG | pendiente alcista → skip SHORT
// Usar --vwap-slope-min=0 para desactivar (comparación baseline)
const VWAP_SLOPE_N   = parseInt(args['vwap-slope-n']   || 4);    // velas 1h de lookback (4h)
const VWAP_SLOPE_MIN = parseFloat(args['vwap-slope-min'] || 0.1); // umbral % de cambio para activar

// Salidas — TP fijo (default) o Trailing Stop (--ts)
// TP: salida fija al alcanzar el objetivo
// TS: activa cuando precio se mueve ACT% a favor, luego traiea con callback CB%
//     permite capturar rebotes grandes (mean reversion al 50% BB o más)
const TP_PCT      = parseFloat(args['tp']          || 0.6);
const SL_PCT      = parseFloat(args['sl']          || 0.6);
const MAX_CANDLES = parseInt(args['max-candles']   || 12);   // 12 × 5m = 60 min
const USE_TS      = 'ts' in args;                            // --ts activa modo trailing stop
const TS_ACT_PCT  = parseFloat(args['ts-act']      || 0.2); // % de movimiento para activar TS
const TS_CB_PCT   = parseFloat(args['ts-cb']       || 0.3); // % de callback desde el pico para salir

// SMC (solo para snapshot de Claude, no filtra señales)
const SMC_PIVOT_SIZE = parseInt(args['smc-pivot'] || 5);
const OB_TOLERANCE   = parseFloat(args['ob-tol']  || 0.01);

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d))); }
    ).on('error', reject);
  });
}

async function fetchAllKlines(symbol, interval, days) {
  const msPerInterval = { '1m': 60000, '5m': 300000, '15m': 900000, '1h': 3600000, '4h': 14400000 };
  const msPerCandle = msPerInterval[interval] || 3600000;
  const total   = Math.ceil(days * 86400000 / msPerCandle);
  const batches = Math.ceil(total / 1000);
  let all = [], endTime = END_TS;
  process.stdout.write(`  [${interval}] ${total} velas en ${batches} lotes...\n`);
  for (let b = 0; b < batches; b++) {
    let url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1000`;
    if (endTime) url += `&endTime=${endTime}`;
    const batch = await fetchJSON(url);
    if (!batch.length) break;
    all = [...batch, ...all];
    endTime = batch[0][0] - 1;
    process.stdout.write(`  [${interval}] lote ${b+1}/${batches}: ${all.length} velas\r`);
    await new Promise(r => setTimeout(r, 200));
  }
  process.stdout.write('\n');
  return all;
}

// ─── Indicadores ─────────────────────────────────────────────────────────────

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) { const d = closes[i]-closes[i-1]; if(d>0)ag+=d; else al-=d; }
  ag /= period; al /= period;
  for (let i = period+1; i < closes.length; i++) {
    const d = closes[i]-closes[i-1];
    ag = (ag*(period-1)+Math.max(d,0))/period;
    al = (al*(period-1)+Math.max(-d,0))/period;
  }
  return al === 0 ? 100 : 100 - 100/(1+ag/al);
}

function calcBB(values, period, stdMult) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean  = slice.reduce((a,b) => a+b, 0) / period;
  const std   = Math.sqrt(slice.reduce((a,b) => a+(b-mean)**2, 0) / period);
  return { upper: mean + stdMult*std, lower: mean - stdMult*std, mid: mean };
}

function calcATR(candles, period = 14) {
  if (candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].h, l = candles[i].l, pc = candles[i-1].c;
    trs.push(Math.max(h-l, Math.abs(h-pc), Math.abs(l-pc)));
  }
  if (trs.length < period) return null;
  let atr = trs.slice(0, period).reduce((a,b)=>a+b,0) / period;
  for (let i = period; i < trs.length; i++) atr = (atr*(period-1)+trs[i])/period;
  return atr;
}

/** VWAP diario ancla en medianoche UTC — precalculado para todo el array */
function buildVWAP(rawCandles) {
  const vwap = new Array(rawCandles.length).fill(null);
  let cumTPV = 0, cumVol = 0, lastDay = -1;
  for (let i = 0; i < rawCandles.length; i++) {
    const ts = parseInt(rawCandles[i][0]);
    const d  = new Date(ts);
    d.setUTCHours(0, 0, 0, 0);
    const day = d.getTime();
    if (day !== lastDay) { cumTPV = 0; cumVol = 0; lastDay = day; }
    const h = parseFloat(rawCandles[i][2]), l = parseFloat(rawCandles[i][3]);
    const c = parseFloat(rawCandles[i][4]), v = parseFloat(rawCandles[i][5]);
    cumTPV += ((h+l+c)/3) * v;
    cumVol += v;
    vwap[i] = cumVol > 0 ? cumTPV / cumVol : null;
  }
  return vwap;
}

// ─── SMC (portado desde v1 — solo para snapshot de Claude) ───────────────────

function smcHighest(v) { return Math.max(...v); }
function smcLowest(v)  { return Math.min(...v); }

function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const highs = candles.slice(i-size, i+1).map(c => c.h);
  const lows  = candles.slice(i-size, i+1).map(c => c.l);
  if (candles[i].h > smcHighest(highs.slice(0,-1))) return 0;
  if (candles[i].l < smcLowest(lows.slice(0,-1)))   return 1;
  return -1;
}

function smcTrendContext(pivots) {
  if (pivots.length < 4) return 'NEUTRAL';
  const recent = pivots.slice(-4);
  let bull = 0, bear = 0;
  for (const p of recent) {
    if (p.label === 'HH' || p.label === 'HL') bull++;
    if (p.label === 'LL' || p.label === 'LH') bear++;
  }
  return bull > bear ? 'BULLISH' : bear > bull ? 'BEARISH' : 'NEUTRAL';
}

function smcDetectPivots(candles, size) {
  const pivots = [];
  if (candles.length < size * 2 + 1) return pivots;
  let prevLeg = -1;
  for (let i = size; i < candles.length - size; i++) {
    const curLeg = smcLeg(candles, i, size);
    if (curLeg === -1 || curLeg === prevLeg) continue;
    const type  = curLeg === 0 ? 'high' : 'low';
    const value = type === 'high' ? candles[i].h : candles[i].l;
    let label;
    const lastSame = [...pivots].reverse().find(p => p.type === type);
    if (lastSame) {
      if (type === 'high') label = value > lastSame.level ? 'HH' : 'LH';
      else                 label = value < lastSame.level ? 'LL' : 'HL';
    }
    pivots.push({ level: value, type, label, trendCtx: smcTrendContext(pivots), idx: i, ts: candles[i].ts });
    prevLeg = curLeg;
  }
  return pivots;
}

function smcDetectOrderBlocks(candles, pivots) {
  const obs = [];
  for (let i = 1; i < pivots.length; i++) {
    const prev = pivots[i-1], curr = pivots[i];
    if (prev.type === 'low' && curr.type === 'high' && curr.label === 'HH') {
      for (let j = curr.idx-1; j >= 0; j--) {
        if (candles[j].c < candles[j].o) {
          obs.push({ high: candles[j].h, low: candles[j].l, ts: candles[j].ts, bias: 'BULLISH', invalidatedAt: null });
          break;
        }
      }
    }
    if (prev.type === 'high' && curr.type === 'low' && curr.label === 'LL') {
      for (let j = curr.idx-1; j >= 0; j--) {
        if (candles[j].c > candles[j].o) {
          obs.push({ high: candles[j].h, low: candles[j].l, ts: candles[j].ts, bias: 'BEARISH', invalidatedAt: null });
          break;
        }
      }
    }
  }
  for (const ob of obs) {
    for (let j = 0; j < candles.length; j++) {
      if (candles[j].ts <= ob.ts) continue;
      if (ob.bias === 'BEARISH' && candles[j].c > ob.high) { ob.invalidatedAt = candles[j].ts; break; }
      if (ob.bias === 'BULLISH' && candles[j].c < ob.low)  { ob.invalidatedAt = candles[j].ts; break; }
    }
  }
  return obs;
}

function smcDetectStructureBreaks(pivots) {
  const breaks = [];
  for (let i = 2; i < pivots.length; i++) {
    const curr = pivots[i];
    const trend = curr.trendCtx;
    if (trend === 'NEUTRAL' || !curr.label) continue;
    let type = null, dir = null;
    if (curr.type === 'high' && curr.label === 'HH') { type = trend === 'BULLISH' ? 'BOS' : 'CHoCH'; dir = 'BULLISH'; }
    if (curr.type === 'low'  && curr.label === 'LL') { type = trend === 'BEARISH' ? 'BOS' : 'CHoCH'; dir = 'BEARISH'; }
    if (type) breaks.push({ type, dir, price: curr.level, ts: curr.ts });
  }
  return breaks;
}

function smcCurrentBias(pivots, structureBreaks) {
  if (structureBreaks.length === 0) {
    if (pivots.length < 2) return null;
    const recent = pivots.slice(-6);
    let bull = 0, bear = 0;
    for (const p of recent) {
      if (p.label === 'HH' || p.label === 'HL') bull++;
      if (p.label === 'LL' || p.label === 'LH') bear++;
    }
    return bull > bear ? 'BULLISH' : bear > bull ? 'BEARISH' : null;
  }
  for (let i = structureBreaks.length-1; i >= 0; i--) {
    if (structureBreaks[i].type === 'CHoCH') return structureBreaks[i].dir;
  }
  const recent = structureBreaks.slice(-4);
  let bull = 0, bear = 0;
  for (const sb of recent) { if (sb.dir === 'BULLISH') bull++; else bear++; }
  return bull > bear ? 'BULLISH' : bear > bull ? 'BEARISH' : null;
}

function smcNearOB(price, obs, tolerance, currentTs) {
  for (const ob of obs) {
    if (ob.invalidatedAt && currentTs && ob.invalidatedAt <= currentTs) continue;
    if (price >= ob.low && price <= ob.high) return ob;
    const mid = (ob.high + ob.low) / 2;
    if (Math.abs(price - mid) / price <= tolerance) return ob;
  }
  return null;
}

function calcSMCAtTime(h1Candles, ts, pivotSize, obTolerance, price) {
  const relevant = h1Candles.filter(c => c.ts < ts);
  if (relevant.length < pivotSize * 2 + 1) return null;
  const pivots  = smcDetectPivots(relevant, pivotSize);
  const obs     = smcDetectOrderBlocks(relevant, pivots);
  const breaks  = smcDetectStructureBreaks(pivots);
  const bias    = smcCurrentBias(pivots, breaks);
  const recentCHoCH = breaks.slice(-3).filter(b => b.type === 'CHoCH');
  const nearOB  = smcNearOB(price, obs, obTolerance, ts);
  return { bias, obs, breaks, recentCHoCH, nearOB };
}

// ─── Simulación de trade (sobre 5m candles) ───────────────────────────────────
function simulateTrade(candles, entryIdx, side, capital) {
  const entry    = parseFloat(candles[entryIdx][4]); // cierre vela de señal = precio de entrada
  const notional = capital * LEVERAGE;
  const limitIdx = entryIdx + MAX_CANDLES;
  // Estado del trailing stop (solo en modo --ts)
  let tsActive  = false;
  let bestPrice = entry; // highest para LONG, lowest para SHORT

  for (let i = entryIdx + 1; i < candles.length && i <= limitIdx; i++) {
    const low  = parseFloat(candles[i][3]);
    const high = parseFloat(candles[i][2]);

    if (side === 'SHORT') {
      // SL siempre primero (hard stop)
      const slPrice = entry * (1 + SL_PCT/100);
      if (high >= slPrice)
        return { result:'SL', pnl:-(SL_PCT/100)*notional, candles:i-entryIdx, entry, exit:slPrice };
      if (USE_TS) {
        if (low < bestPrice) bestPrice = low;
        if (!tsActive && bestPrice <= entry * (1 - TS_ACT_PCT/100)) tsActive = true;
        if (tsActive) {
          const tsExit = bestPrice * (1 + TS_CB_PCT/100);
          if (high >= tsExit)
            return { result:'TS', pnl:(entry - tsExit)/entry*notional, candles:i-entryIdx, entry, exit:tsExit };
        }
      } else {
        const tpPrice = entry * (1 - TP_PCT/100);
        if (low <= tpPrice)
          return { result:'TP', pnl:(TP_PCT/100)*notional, candles:i-entryIdx, entry, exit:tpPrice };
      }
    } else {
      // SL siempre primero (hard stop)
      const slPrice = entry * (1 - SL_PCT/100);
      if (low <= slPrice)
        return { result:'SL', pnl:-(SL_PCT/100)*notional, candles:i-entryIdx, entry, exit:slPrice };
      if (USE_TS) {
        if (high > bestPrice) bestPrice = high;
        if (!tsActive && bestPrice >= entry * (1 + TS_ACT_PCT/100)) tsActive = true;
        if (tsActive) {
          const tsExit = bestPrice * (1 - TS_CB_PCT/100);
          if (low <= tsExit)
            return { result:'TS', pnl:(tsExit - entry)/entry*notional, candles:i-entryIdx, entry, exit:tsExit };
        }
      } else {
        const tpPrice = entry * (1 + TP_PCT/100);
        if (high >= tpPrice)
          return { result:'TP', pnl:(TP_PCT/100)*notional, candles:i-entryIdx, entry, exit:tpPrice };
      }
    }
  }
  const exitIdx   = Math.min(limitIdx, candles.length-1);
  const exitClose = parseFloat(candles[exitIdx][4]);
  const pnl = side === 'SHORT'
    ? (entry - exitClose) / entry * notional
    : (exitClose - entry) / entry * notional;
  return { result:'MAX_TIME', pnl, candles:exitIdx-entryIdx, entry, exit:exitClose };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\nDescargando ${SYMBOL} — ${DAYS} días (5m señal + 15m display + 1h SMC + 4h ATR)...\n`);

  const [raw5m, raw15m, raw1h, raw4h] = await Promise.all([
    fetchAllKlines(SYMBOL, '5m',  DAYS),
    fetchAllKlines(SYMBOL, '15m', DAYS),
    fetchAllKlines(SYMBOL, '1h',  DAYS),
    fetchAllKlines(SYMBOL, '4h',  DAYS),
  ]);
  console.log(`  5m: ${raw5m.length} | 15m: ${raw15m.length} | 1h: ${raw1h.length} | 4h: ${raw4h.length}\n`);

  // VWAP diario anclado sobre 1h (para filtro de slope intradía)
  const vwap1h = buildVWAP(raw1h);

  // Convertir 1h a formato SMC
  const h1Candles = raw1h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]),
    l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));

  // Convertir 4h a formato ATR
  const sol4h = raw4h.map(k => ({
    h: parseFloat(k[2]), l: parseFloat(k[3]),
    c: parseFloat(k[4]), ts: parseInt(k[0]),
  }));

  // Precalcular ATR(14) por vela 4h
  const atr4hArr = sol4h.map((_, i) => {
    const slice = sol4h.slice(Math.max(0, i - 20), i + 1);
    return calcATR(slice, 14);
  });

  // Precalcular VWAP diario sobre 5m
  const vwap5m = buildVWAP(raw5m);

  const WARMUP = 50; // necesita ≥ 20 closes para BB(20) + RSI(14)
  const trades = [];
  let rejNo = 0, rejATR = 0, rejSlope = 0, rejSMC = 0;
  let cumulativePnl = 0;

  // Punteros de timeframes superiores (avanzan en paralelo con el loop 5m)
  let ptr4h = 0;
  let ptr1h = 0;

  for (let i = WARMUP; i < raw5m.length - 1; i++) {
    const ts    = parseInt(raw5m[i][0]);
    const close = parseFloat(raw5m[i][4]);
    const open  = parseFloat(raw5m[i][1]);
    const high  = parseFloat(raw5m[i][2]);
    const low   = parseFloat(raw5m[i][3]);
    const range = high - low;

    // Avanzar punteros de timeframes superiores
    while (ptr4h + 1 < sol4h.length && sol4h[ptr4h + 1].ts <= ts) ptr4h++;
    while (ptr1h + 1 < raw1h.length && parseInt(raw1h[ptr1h + 1][0]) <= ts) ptr1h++;

    // BB(20,2) sobre los cierres PREVIOS (sin lookahead)
    const closes5m = raw5m.slice(i - BB_PERIOD - 1, i + 1).map(k => parseFloat(k[4]));
    if (closes5m.length < BB_PERIOD + 1) { rejNo++; continue; }
    const bb = calcBB(closes5m.slice(0, -1), BB_PERIOD, BB_STD);
    if (!bb) { rejNo++; continue; }

    // RSI(14) sobre últimos 15 cierres
    const rsiCloses = raw5m.slice(i - 15, i + 1).map(k => parseFloat(k[4]));
    const rsi = calcRSI(rsiCloses, 14);
    if (rsi === null) { rejNo++; continue; }

    // VWAP
    const vwap = vwap5m[i];
    if (!vwap) { rejNo++; continue; }

    // Mechas
    const wickBot = Math.min(close, open) - low;
    const wickTop = high - Math.max(close, open);

    // ── Condiciones de señal ────────────────────────────────────────────────
    const condLong  = (DIRECTION === 'LONG' || DIRECTION === 'BOTH')
      && rsi < RSI_OVERSOLD                          // RSI oversold
      && low <= bb.lower                             // toca banda inferior BB
      && close > open                                // vela alcista (rebote iniciado)
      && range > 0 && (wickBot/range) >= WICK_MIN_PCT/100  // mecha inferior visible
      && close < vwap;                               // precio bajo el VWAP (infravalorado)

    const condShort = (DIRECTION === 'SHORT' || DIRECTION === 'BOTH')
      && rsi > RSI_OVERBOUGHT                        // RSI overbought
      && high >= bb.upper                            // toca banda superior BB
      && close < open                                // vela bajista
      && range > 0 && (wickTop/range) >= WICK_MIN_PCT/100  // mecha superior visible
      && close > vwap;                               // precio sobre el VWAP (sobrevalorado)

    if (!condLong && !condShort) { rejNo++; continue; }

    // ── Filtro ATR 4h (lateralización) ─────────────────────────────────────
    const atr4h = atr4hArr[ptr4h];
    if (atr4h && (atr4h / close * 100) > ATR_MAX_PCT) { rejATR++; continue; }

    const side = condLong ? 'LONG' : 'SHORT';

    // ── Filtro VWAP 1h slope — anti-trending intradía ──────────────────────
    if (VWAP_SLOPE_MIN > 0 && ptr1h >= VWAP_SLOPE_N) {
      const vNow  = vwap1h[ptr1h];
      const vPrev = vwap1h[ptr1h - VWAP_SLOPE_N];
      if (vNow && vPrev) {
        // Solo comparar dentro del mismo día UTC (VWAP resetea a medianoche)
        const dayNow  = new Date(parseInt(raw1h[ptr1h][0]));
        const dayPrev = new Date(parseInt(raw1h[ptr1h - VWAP_SLOPE_N][0]));
        dayNow.setUTCHours(0, 0, 0, 0);
        dayPrev.setUTCHours(0, 0, 0, 0);
        if (dayNow.getTime() === dayPrev.getTime()) {
          const slopePct = (vNow - vPrev) / vPrev * 100;
          if (side === 'LONG'  && slopePct < -VWAP_SLOPE_MIN) { rejSlope++; continue; }
          if (side === 'SHORT' && slopePct >  VWAP_SLOPE_MIN) { rejSlope++; continue; }
        }
      }
    }

    // ── Snapshot SMC 1h (contexto para Claude, no filtra) ──────────────────
    const smc = calcSMCAtTime(h1Candles, ts, SMC_PIVOT_SIZE, OB_TOLERANCE, close);
    if (!smc) { rejSMC++; continue; }
    const { bias, nearOB, recentCHoCH } = smc;
    const obZone   = nearOB ? `${nearOB.low.toFixed(3)}-${nearOB.high.toFixed(3)}` : null;
    const chochDir = recentCHoCH.length ? recentCHoCH.at(-1).dir : null;
    const obInfo   = nearOB ? `OB@${((nearOB.high+nearOB.low)/2).toFixed(2)}` : `CHoCH:${chochDir ?? '-'}`;

    // ── Indicadores extra para snapshot ────────────────────────────────────
    const vols      = raw5m.slice(i-10, i+1).map(k => parseFloat(k[5]));
    const avgVol    = vols.slice(0,-1).reduce((a,b)=>a+b,0) / (vols.length-1);
    const volRatio  = avgVol > 0 ? (vols.at(-1)/avgVol).toFixed(2) : 'N/A';
    const vwapDev   = ((close - vwap) / vwap * 100).toFixed(2);
    const atr4hPct  = atr4h ? (atr4h / close * 100).toFixed(2) : 'N/A';
    const dt        = new Date(ts).toISOString().slice(0,16).replace('T',' ');
    const wickSide  = side === 'LONG' ? wickBot : wickTop;

    const detectorSnapshot =
`[ALERT:${side}:MEANREV_BB_V2]
sym=${SYMBOL} ts=${dt} price=${close.toFixed(3)}
rsi5m=${rsi.toFixed(1)} vwap_dev=${vwapDev}% vol=${volRatio}x
bb_${side.toLowerCase()}=TOUCH mecha=${range > 0 ? (wickSide/range*100).toFixed(1) : 0}%
atr4h_pct=${atr4hPct}% (lateral)
sym_bias_1h=${bias ?? 'NEUTRAL'}${chochDir ? ` choch=${chochDir}` : ''}${obZone ? `\nob_zone=${obZone}` : ''}`;

    // ── Simular trade ──────────────────────────────────────────────────────
    const trade = simulateTrade(raw5m, i, side, CAPITAL);

    trades.push({
      date: new Date(ts).toISOString().slice(0,10),
      side, bias,
      smcDetail: obInfo,
      _entryIdx5m: i,
      capitalUsed: CAPITAL,
      detectorSnapshot,
      claudeResponse: '',
      rsi5m:    parseFloat(rsi.toFixed(1)),
      vwapDev:  parseFloat(vwapDev),
      atr4hPct: atr4h ? parseFloat(atr4hPct) : null,
      ...trade,
    });
    cumulativePnl += trade.pnl;
    i += trade.candles; // avanzar para no solapar trades
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────
  const total   = trades.length;
  const wins    = trades.filter(t => t.pnl > 0).length;
  const losses  = total - wins;
  const totalPnl  = trades.reduce((a,t) => a+t.pnl, 0);
  const avgWin    = wins   ? trades.filter(t=>t.pnl>0).reduce((a,t)=>a+t.pnl,0)/wins   : 0;
  const avgLoss   = losses ? Math.abs(trades.filter(t=>t.pnl<=0).reduce((a,t)=>a+t.pnl,0)/losses) : 0;
  const wr        = total  ? (wins/total*100).toFixed(1) : 0;
  const rr        = avgLoss > 0 ? (avgWin/avgLoss).toFixed(2) : '∞';
  const exp       = total  ? ((wins/total*avgWin)-(losses/total*avgLoss)).toFixed(2) : 0;

  const shorts = trades.filter(t=>t.side==='SHORT');
  const longs  = trades.filter(t=>t.side==='LONG');

  console.log(`
══════════════════════════════════════════════════════════════════════
 BACKTEST — Pilar 2 | Colibrí v2 | Mean Reversion 5m
 ${SYMBOL} | $${CAPITAL} × ${LEVERAGE}x | ${DAYS} días | dirección: ${DIRECTION}
 Señal: RSI ${RSI_OVERSOLD}/${RSI_OVERBOUGHT} | BB(${BB_PERIOD},${BB_STD}) | mecha≥${WICK_MIN_PCT}% | VWAP diario | ATR 4h <${ATR_MAX_PCT}%
 Salida: ${USE_TS ? `TS act=${TS_ACT_PCT}%/cb=${TS_CB_PCT}%` : `TP ±${TP_PCT}%`} | SL ±${SL_PCT}% | MAX ${MAX_CANDLES} velas 5m (${MAX_CANDLES*5}min)
══════════════════════════════════════════════════════════════════════

 SEÑALES RECHAZADAS:
   Sin condición BB/RSI/VWAP/mecha: ${rejNo}
   Filtro ATR 4h (trending):         ${rejATR}
   Filtro VWAP 1h slope (trending):  ${rejSlope}${VWAP_SLOPE_MIN === 0 ? ' (DESACTIVADO)' : ` (n=${VWAP_SLOPE_N}h, min=${VWAP_SLOPE_MIN}%)`}
   Sin datos SMC 1h:                 ${rejSMC}
   ─────────────────────────────
   Trades ejecutados:   ${total}  (${(total/DAYS*30).toFixed(1)}/mes estimado)
   Shorts: ${shorts.length} | Longs: ${longs.length}

 RESULTADOS COMBINADOS:
   Win rate:    ${wr}%  (${wins}W / ${losses}L)
   PnL total:   ${totalPnl>=0?'+':''}$${totalPnl.toFixed(2)}
   PnL/trade:   ${total?(totalPnl/total>=0?'+':'')+'$'+(totalPnl/total).toFixed(2):'N/A'}
   Avg win:     $${avgWin.toFixed(2)}
   Avg loss:    $${avgLoss.toFixed(2)}
   R:R:         ${rr}x
   Expectancy:  ${exp>=0?'+':''}$${exp}/trade
   Salidas:     ${trades.filter(t=>t.result==='TP').length} TP | ${trades.filter(t=>t.result==='TS').length} TS | ${trades.filter(t=>t.result==='SL').length} SL | ${trades.filter(t=>t.result==='MAX_TIME').length} MAX_TIME
   Capital fijo: $${CAPITAL.toFixed(2)}/trade × ${LEVERAGE}x
   P&L neto:    ${cumulativePnl>=0?'+':''}$${cumulativePnl.toFixed(2)} acumulado
${shorts.length > 0 ? `
 SHORTS (${shorts.length} trades):
   Win rate: ${(shorts.filter(t=>t.pnl>0).length/shorts.length*100).toFixed(1)}% | PnL: ${shorts.reduce((a,t)=>a+t.pnl,0)>=0?'+':''}$${shorts.reduce((a,t)=>a+t.pnl,0).toFixed(2)}` : ''}
${longs.length > 0 ? `
 LONGS (${longs.length} trades):
   Win rate: ${(longs.filter(t=>t.pnl>0).length/longs.length*100).toFixed(1)}% | PnL: ${longs.reduce((a,t)=>a+t.pnl,0)>=0?'+':''}$${longs.reduce((a,t)=>a+t.pnl,0).toFixed(2)}` : ''}

 DETALLE DE TRADES:
 ${'─'.repeat(95)}
 Fecha       Lado   Bias      SMC-Detail         Entry       RSI    VWAP-Dev  PnL        Salida
 ${'─'.repeat(95)}
${trades.map(t =>
  ` ${t.date}  ${(t.side??'').padEnd(5)}  ${(t.bias??'NEUTRAL').padEnd(8)}  ${(t.smcDetail??'').padEnd(18)}` +
  `  $${t.entry.toFixed(3).padStart(8)}  ${String(t.rsi5m??'').padStart(5)}  ${String(t.vwapDev??'').padStart(7)}%  ` +
  `${((t.pnl>=0?'+$':'-$')+Math.abs(t.pnl).toFixed(2)).padEnd(10)}  ${t.result}`
).join('\n')}
══════════════════════════════════════════════════════════════════════
`);

  // ─── Export para frontend ────────────────────────────────────────────────
  if (!EXPORT) return;

  const outDir = path.resolve(__dirname, '../../../../../..', 'binance bot', 'binance-front', 'public', 'pilar2');
  fs.mkdirSync(outDir, { recursive: true });

  // VWAP sobre 15m para el chart (mismo algoritmo, ancla diaria)
  const vwap15m = buildVWAP(raw15m);

  // Velas 15m + BB(20,2) en 15m + VWAP — para el chart display
  const closes15m = raw15m.map(k => parseFloat(k[4]));
  const candlesCsv = ['timestamp,open,high,low,close,volume,bb20_upper,bb20_lower,vwap',
    ...raw15m.map((k, i) => {
      const bb  = calcBB(closes15m.slice(0, i+1), BB_PERIOD, BB_STD);
      return [
        parseInt(k[0]), k[1], k[2], k[3], k[4], k[5],
        bb ? bb.upper.toFixed(4) : '', bb ? bb.lower.toFixed(4) : '',
        vwap15m[i] ? vwap15m[i].toFixed(4) : '',
      ].join(',');
    })
  ].join('\n');
  fs.writeFileSync(path.join(outDir, `colibri-v2-${SYMBOL}-15m-candles.csv`), candlesCsv);

  // SMC completo sobre todo el dataset 1h para visualización
  const fullPivots = smcDetectPivots(h1Candles, SMC_PIVOT_SIZE);
  const fullOBs    = smcDetectOrderBlocks(h1Candles, fullPivots);
  const fullBreaks = smcDetectStructureBreaks(fullPivots);

  // Construir trades JSON
  const MAINT = 0.004;
  const exportTrades = trades.map((t, idx) => {
    const entry5mTs  = parseInt(raw5m[t._entryIdx5m]?.[0] ?? 0);
    const exit5mIdx  = Math.min(t._entryIdx5m + t.candles, raw5m.length - 1);
    const exit5mTs   = parseInt(raw5m[exit5mIdx]?.[0] ?? 0);
    // Mapear a límite 15m para que los marcadores caigan en velas existentes del chart
    const entry15mTs = Math.floor(entry5mTs / 900000) * 900000;
    const exit15mTs  = Math.floor(exit5mTs  / 900000) * 900000;
    const tpPrice = t.side === 'SHORT' ? t.entry*(1-TP_PCT/100) : t.entry*(1+TP_PCT/100);
    const slPrice = t.side === 'SHORT' ? t.entry*(1+SL_PCT/100) : t.entry*(1-SL_PCT/100);
    const liqPrice = t.side === 'SHORT'
      ? parseFloat((t.entry * (1 + (1-MAINT)/LEVERAGE)).toFixed(3))
      : parseFloat((t.entry * (1 - (1-MAINT)/LEVERAGE)).toFixed(3));
    return {
      id: idx + 1,
      direction: t.side,
      bias: t.bias,
      smcDetail: t.smcDetail,
      entryTime:  Math.floor(entry15mTs / 1000),
      entryPrice: t.entry,
      exitTime:   Math.floor(exit15mTs  / 1000),
      exitPrice:  t.exit,
      tpPrice, slPrice, liqPrice,
      liqDistancePct: parseFloat(((1-MAINT)/LEVERAGE*100).toFixed(2)),
      result: t.result,
      pnl: parseFloat(t.pnl.toFixed(2)),
      win: t.pnl > 0,
      capitalUsed: parseFloat(t.capitalUsed.toFixed(2)),
      detectorSnapshot: t.detectorSnapshot || '',
      claudeResponse:   t.claudeResponse   || '',
      rsi5m:    t.rsi5m,
      vwapDev:  t.vwapDev,
      atr4hPct: t.atr4hPct,
    };
  });

  const exportJson = {
    symbol: SYMBOL,
    mode: 'colibri-v2',
    generatedAt: Date.now(),
    params: { tp: TP_PCT, sl: SL_PCT, leverage: LEVERAGE, capital: CAPITAL, maxCandles: MAX_CANDLES,
              rsiOversold: RSI_OVERSOLD, rsiOverbought: RSI_OVERBOUGHT, bbPeriod: BB_PERIOD,
              bbStd: BB_STD, atrMaxPct: ATR_MAX_PCT },
    stats: { total, wins, losses, wr: parseFloat(wr), totalPnl: parseFloat(totalPnl.toFixed(2)),
             avgWin: parseFloat(avgWin.toFixed(2)), avgLoss: parseFloat(avgLoss.toFixed(2)) },
    trades: exportTrades,
    orderBlocks: fullOBs.map(ob => ({
      high: ob.high, low: ob.low, bias: ob.bias,
      ts: Math.floor(ob.ts / 1000),
      invalidatedAt: ob.invalidatedAt ? Math.floor(ob.invalidatedAt / 1000) : null,
    })),
    structureBreaks: fullBreaks.map(sb => ({
      type: sb.type, direction: sb.dir, price: sb.price,
      ts: Math.floor(sb.ts / 1000),
    })),
  };

  const tradesFile = `colibri-v2-${SYMBOL}-trades.json`;
  fs.writeFileSync(path.join(outDir, tradesFile), JSON.stringify(exportJson, null, 2));
  console.log(`\n✅ Exportado: ${tradesFile} + colibri-v2-${SYMBOL}-15m-candles.csv → ${outDir}`);

  if (POPULATE) {
    console.log('\n⚙️  Corriendo populate-colibri-v2...\n');
    const { execSync } = require('child_process');
    const populateScript = path.join(__dirname, 'populate-colibri-v2.cjs');
    execSync(`node "${populateScript}" --symbol=${SYMBOL}`, { stdio: 'inherit' });
  }
}

main().catch(e => { console.error('[ERROR]', e.message); process.exit(1); });
