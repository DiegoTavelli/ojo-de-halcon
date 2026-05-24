'use strict';
/**
 * colibri-smcbb-backtest.cjs — Backtest Colibrí v3 (SMC+BB multi-símbolo)
 *
 * Replica exactamente la lógica de colibri-scanner.cjs:
 *   BB 15m touch → score (SMC 1h bias + BTC 4h bias + RSI 1h + vol + confluence)
 *   TP y SL fijos — sin Trailing Stop (misma arquitectura que producción)
 *   Score ≥ threshold (default 6) → trade ejecutado
 *
 * Nota: funding rate no disponible en histórico — se omite del score.
 *   En producción suma +1 cuando funding es neutro. Ajustar threshold en
 *   producción si hay muchos trades con funding extremo (raro en lateralización).
 *
 * Uso:
 *   node colibri-smcbb-backtest.cjs --symbol=SOLUSDT --days=365 --export
 *   node colibri-smcbb-backtest.cjs --symbol=SOLUSDT --days=365 --er4h --export
 *   node colibri-smcbb-backtest.cjs --symbol=SOLUSDT --days=365 --smc4h --export
 *   node colibri-smcbb-backtest.cjs --symbol=SOLUSDT --days=365 --er4h --smc4h --export
 *   node colibri-smcbb-backtest.cjs --symbol=XRPUSDT --days=180 --direction=BOTH --export
 *   node colibri-smcbb-backtest.cjs --symbol=ADAUSDT --days=365 --tp=1 --sl=0.5 --export
 *
 * Flags de régimen 4h (testear contra baseline sin flags):
 *   --er4h              Bloquea señales counter-trend cuando ER 4h > 0.4
 *   --er4h-threshold=X  Umbral ER (default 0.4)
 *   --smc4h             Bloquea señales cuando SMC 4h contradice la dirección
 *
 * Exporta a binance-front/public/pilar2/:
 *   colibri-smcbb-${SYMBOL}-trades.json
 *   colibri-smcbb-${SYMBOL}-15m-candles.csv
 */

const https  = require('https');
const path   = require('path');
const fs     = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── Parámetros CLI ──────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);

const SYMBOL    = args.symbol    || 'SOLUSDT';
const DAYS      = parseInt(args.days      || 365);
const DIRECTION = (args.direction || 'BOTH').toUpperCase();
const EXPORT      = 'export' in args;
const RAW_EXPORT  = 'raw-export' in args; // guarda TODAS las señales BB antes del threshold
const END_TS    = args.to ? new Date(args.to).getTime() : Date.now();

// ─── Leer colibri-params.json por símbolo (fuente de verdad productiva) ──────
const COLIBRI_PARAMS_PATH = path.resolve(__dirname, '../../../motor/data/colibri-params.json');
const colibriParamsFile   = fs.existsSync(COLIBRI_PARAMS_PATH)
  ? JSON.parse(fs.readFileSync(COLIBRI_PARAMS_PATH, 'utf-8'))
  : { symbols: {} };
const symParams = colibriParamsFile.symbols?.[SYMBOL] ?? {};

// CLI override → colibri-params.json → fallback hardcodeado
const CAPITAL   = parseFloat(args.capital   ?? symParams.capital   ?? 20);
const LEVERAGE  = parseInt(  args.leverage  ?? symParams.leverage  ?? 10);
const TP_PCT_PROD = symParams.tp_pct ?? 1.0;
const SL_PCT_PROD = symParams.sl_pct ?? 1.0;

// Parámetros de señal BB (idénticos al scanner)
const BB_FAST_PER = 4;  const BB_FAST_STD = 4;
const BB_SLOW_PER = 20; const BB_SLOW_STD = 2;
const WICK_MIN_PCT = 0.002; // 0.2% del rango

// Salida de trades
const TP_PCT       = parseFloat(args.tp  ?? TP_PCT_PROD);
const SL_PCT       = parseFloat(args.sl  ?? SL_PCT_PROD);
const TS_ACTIVATE  = parseFloat(args['ts-activate'] || 1.0);  // % ganancia para activar TS
const TS_CALLBACK  = parseFloat(args['ts-callback']  || 0.8); // % callback desde el pico
const MAX_CANDLES  = parseInt(args['max-candles'] || 96); // 24h en 15m como fallback

// Score
const THRESHOLD         = parseInt(args.threshold || 6);
const THRESHOLD_PARTIAL = THRESHOLD - 2;

// BB width percentile filter
// --bb-width-max=0.70  → solo entrar si ancho < percentil 70 de últimos 50 períodos
// --bb-width-min=0.15  → excluir squeeze (ancho < percentil 15) — opcional
const BB_WIDTH_MAX = args['bb-width-max'] ? parseFloat(args['bb-width-max']) : null;
const BB_WIDTH_MIN = args['bb-width-min'] ? parseFloat(args['bb-width-min']) : null;
const BB_WIDTH_WIN = parseInt(args['bb-width-win'] || 50); // ventana rolling

// RSI 1h dirección — filtro de momentum
// --rsi-dir            → VETO: aborta si RSI va en contra
// --rsi-dir-score      → SCORE: suma/resta puntos al score según RSI dirección
// --rsi-dir-lb=N       → lookback en velas 1h (default 3)
// --rsi-dir-pts=N      → puntos a sumar/restar en modo score (default 2)
const RSI_DIR_ENABLED = 'rsi-dir' in args;
const RSI_DIR_SCORE   = 'rsi-dir-score' in args;
const RSI_DIR_LB      = parseInt(args['rsi-dir-lb']  || 3);
const RSI_DIR_PTS     = parseInt(args['rsi-dir-pts'] || 2);

// SMC
const SMC_PIVOT_SIZE = 5;
const OB_TOLERANCE   = 0.01;

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } }); }
    ).on('error', reject);
  });
}

async function fetchAllKlines(symbol, interval, days) {
  const msPerCandle = { '1m': 60000, '15m': 900000, '1h': 3600000, '4h': 14400000 }[interval] || 3600000;
  const total  = Math.ceil(days * 86400000 / msPerCandle);
  const batches = Math.ceil(total / 1000);
  let all = [], endTime = END_TS;
  process.stdout.write(`  Descargando ${symbol} ${interval}: ${total} velas en ${batches} lotes...\n`);
  for (let b = 0; b < batches; b++) {
    let url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1000`;
    if (endTime) url += `&endTime=${endTime}`;
    const batch = await fetchJSON(url);
    if (!batch.length) break;
    all = [...batch, ...all];
    endTime = batch[0][0] - 1;
    await new Promise(r => setTimeout(r, 150));
  }
  process.stdout.write(`  ${symbol} ${interval}: ${all.length} velas OK\n`);
  return all;
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcBB(values, period, stdMult) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean  = slice.reduce((a, b) => a + b, 0) / period;
  const std   = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
  return { upper: mean + stdMult * std, lower: mean - stdMult * std, mean };
}

// Kaufman Efficiency Ratio — mide si el mercado está en tendencia o lateral
// ER → 1: tendencia limpia | ER → 0: ruido/lateral
// Retorna { er, direction: 'UP'|'DOWN'|'FLAT' }
function calcER(closes, period = 20) {
  if (closes.length < period + 1) return { er: 0, direction: 'FLAT' };
  const slice     = closes.slice(-period - 1);
  const netMove   = Math.abs(slice[slice.length - 1] - slice[0]);
  const totalPath = slice.reduce((sum, c, i) => i === 0 ? sum : sum + Math.abs(c - slice[i-1]), 0);
  const er        = totalPath > 0 ? netMove / totalPath : 0;
  const direction = slice[slice.length - 1] > slice[0] ? 'UP' : 'DOWN';
  return { er, direction };
}

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    ag = (ag * (period-1) + Math.max(d, 0)) / period;
    al = (al * (period-1) + Math.max(-d, 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// ─── SMC ──────────────────────────────────────────────────────────────────────
function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const highs = candles.slice(i - size, i + 1).map(c => c.h);
  const lows  = candles.slice(i - size, i + 1).map(c => c.l);
  if (candles[i].h > Math.max(...highs.slice(0, -1))) return 0;
  if (candles[i].l < Math.min(...lows.slice(0, -1)))  return 1;
  return -1;
}

function smcDetectPivots(candles, size = SMC_PIVOT_SIZE) {
  const pivots = []; let prevLeg = -1;
  if (candles.length < size * 2 + 1) return pivots;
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
    pivots.push({ level: val, type, label, trendCtx, idx: i, ts: candles[i].ts });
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

// Verifica OB activo o CHoCH reciente en la dirección dada
function smcHasConfluence(pivots, price, side) {
  for (let i = pivots.length - 1; i >= 1; i--) {
    const prev = pivots[i-1], curr = pivots[i];
    if (!curr.label) continue;
    if (side === 'SHORT' && prev.type === 'high' && curr.type === 'low' && curr.label === 'LL') {
      if (curr.trendCtx === 'BULLISH') return true; // CHoCH bearish
      return true; // OB bearish zone (simplified — pivot pair present)
    }
    if (side === 'LONG' && prev.type === 'low' && curr.type === 'high' && curr.label === 'HH') {
      if (curr.trendCtx === 'BEARISH') return true; // CHoCH bullish
      return true; // OB bullish zone
    }
  }
  return false;
}

// SMC y OBs para export de visualización
function smcDetectOrderBlocks(candles, pivots) {
  const obs = [];
  for (let i = 1; i < pivots.length; i++) {
    const prev = pivots[i-1], curr = pivots[i];
    if (prev.type === 'low' && curr.type === 'high' && curr.label === 'HH') {
      for (let j = curr.idx - 1; j >= 0; j--) {
        if (candles[j] && candles[j].c < candles[j].o) {
          obs.push({ high: candles[j].h, low: candles[j].l, ts: candles[j].ts, bias: 'BULLISH', invalidatedAt: null });
          break;
        }
      }
    }
    if (prev.type === 'high' && curr.type === 'low' && curr.label === 'LL') {
      for (let j = curr.idx - 1; j >= 0; j--) {
        if (candles[j] && candles[j].c > candles[j].o) {
          obs.push({ high: candles[j].h, low: candles[j].l, ts: candles[j].ts, bias: 'BEARISH', invalidatedAt: null });
          break;
        }
      }
    }
  }
  for (const ob of obs) {
    for (const c of candles) {
      if (c.ts <= ob.ts) continue;
      if (ob.bias === 'BEARISH' && c.c > ob.high) { ob.invalidatedAt = c.ts; break; }
      if (ob.bias === 'BULLISH' && c.c < ob.low)  { ob.invalidatedAt = c.ts; break; }
    }
  }
  return obs;
}

function smcDetectStructureBreaks(pivots) {
  const breaks = [];
  for (let i = 2; i < pivots.length; i++) {
    const curr = pivots[i];
    if (!curr.label || curr.trendCtx === 'NEUTRAL') continue;
    if (curr.type === 'high' && curr.label === 'HH')
      breaks.push({ type: curr.trendCtx === 'BULLISH' ? 'BOS' : 'CHoCH', dir: 'BULLISH', price: curr.level, ts: curr.ts });
    if (curr.type === 'low' && curr.label === 'LL')
      breaks.push({ type: curr.trendCtx === 'BEARISH' ? 'BOS' : 'CHoCH', dir: 'BEARISH', price: curr.level, ts: curr.ts });
  }
  return breaks;
}

// ─── Score (idéntico a colibri-scanner.cjs) ────────────────────────────────────
function scoreSignal(direction, symBias, btcBias, rsi1h, volRatio, hasConfluence) {
  let score = 0;
  const reasons = [];

  // BB touch — ya validado antes de llamar esta función (+2, requerido)
  score += 2; reasons.push('bb+2');

  // SMC 1h alineado — REQUERIDO
  const smcOk = direction === 'SHORT' ? symBias === 'BEARISH' : symBias === 'BULLISH';
  if (!smcOk) return { score: -99, reasons: [`VETO:SMC_${symBias ?? 'NULL'}`] };
  score += 2; reasons.push('smc+2');

  // BTC 4h bias
  if (direction === 'LONG') {
    if (btcBias === 'BULLISH') { score += 3; reasons.push('btc_bull+3'); }
    if (btcBias === 'BEARISH') { score -= 4; reasons.push('btc_bear-4'); }
  } else {
    if (btcBias === 'BEARISH') { score += 1; reasons.push('btc_bear+1'); }
  }

  // RSI 1h lateral (35–65)
  if (rsi1h !== null && rsi1h >= 35 && rsi1h <= 65) {
    score += 1; reasons.push('rsi1h_lat+1');
  }

  // Volumen sin spike (< 2x avg) — funding omitido en backtest
  if (volRatio < 2.0) {
    score += 1; reasons.push('vol_ok+1');
  }

  // OB o CHoCH presente
  if (hasConfluence) {
    score += 1; reasons.push('ob_choch+1');
  }

  return { score, reasons };
}

// ─── Simulación de trade con velas 1m ────────────────────────────────────────
// tpPct: TP % para este trade específico
// entryPriceOverride: precio de entrada desde vela 1m virtual (no desde cierre 15m)
function simulateTrade(raw15m, entryIdx, side, raw1m, m1StartIdx, tpPct = TP_PCT, entryPriceOverride = null) {
  const entry    = entryPriceOverride ?? parseFloat(raw15m[entryIdx][4]);
  const notional = CAPITAL * LEVERAGE;
  const slPrice  = side === 'SHORT' ? entry * (1 + SL_PCT / 100) : entry * (1 - SL_PCT / 100);

  const tpPrice = tpPct > 0
    ? (side === 'SHORT' ? entry * (1 - tpPct / 100) : entry * (1 + tpPct / 100))
    : null;

  const activateAt = side === 'SHORT'
    ? entry * (1 - TS_ACTIVATE / 100)
    : entry * (1 + TS_ACTIVATE / 100);
  let tsActive = false;
  let peak     = entry;
  let tsStop   = null;

  // Límite: MAX_CANDLES en 15m = MAX_CANDLES × 15 velas de 1m
  const entryTs15  = parseInt(raw15m[entryIdx][0]);
  const limitTs    = entryTs15 + MAX_CANDLES * 15 * 60 * 1000;
  const m1Limit    = Math.min(m1StartIdx + MAX_CANDLES * 15, raw1m.length - 1);

  let candles15 = 0; // para reportar duración en velas 15m (compatibilidad)
  let lastTs15  = entryTs15;

  for (let i = m1StartIdx; i <= m1Limit; i++) {
    const ts1m = parseInt(raw1m[i][0]);
    if (ts1m > limitTs) break;

    // Contar velas 15m transcurridas (para i += trade.candles en el loop principal)
    const ts15bucket = Math.floor((ts1m - entryTs15) / (15 * 60 * 1000));
    if (ts15bucket > candles15) candles15 = ts15bucket;

    const open = parseFloat(raw1m[i][1]);
    const high = parseFloat(raw1m[i][2]);
    const low  = parseFloat(raw1m[i][3]);

    if (side === 'SHORT') {
      // Dentro de una vela 1m: si open ya superó SL, SL primero
      if (open >= slPrice) return { result: 'SL', pnl: -(SL_PCT/100)*notional, candles: candles15 || 1, entry, exit: slPrice, tpPrice, slPrice };
      // TP primero si low lo toca antes (open OK → price went down first)
      if (tpPrice && low <= tpPrice && high < slPrice) return { result: 'TP', pnl: (tpPct/100)*notional, candles: candles15 || 1, entry, exit: tpPrice, tpPrice, slPrice };
      // Ambos en la misma vela 1m: orden por open
      if (tpPrice && low <= tpPrice && high >= slPrice) {
        // open más cerca de TP → TP; más cerca de SL → SL
        const toTP = Math.abs(open - tpPrice);
        const toSL = Math.abs(open - slPrice);
        if (toTP <= toSL) return { result: 'TP', pnl: (tpPct/100)*notional, candles: candles15 || 1, entry, exit: tpPrice, tpPrice, slPrice };
        else              return { result: 'SL', pnl: -(SL_PCT/100)*notional, candles: candles15 || 1, entry, exit: slPrice, tpPrice, slPrice };
      }
      if (high >= slPrice) return { result: 'SL', pnl: -(SL_PCT/100)*notional, candles: candles15 || 1, entry, exit: slPrice, tpPrice, slPrice };
      // Trailing Stop
      if (low < peak) peak = low;
      if (!tsActive && low <= activateAt) tsActive = true;
      if (tsActive) {
        tsStop = peak * (1 + TS_CALLBACK / 100);
        if (high >= tsStop) {
          return { result: 'TS', pnl: (entry - tsStop) / entry * notional, candles: candles15 || 1, entry, exit: tsStop, tpPrice, slPrice, peak };
        }
      }
    } else { // LONG
      if (open <= slPrice) return { result: 'SL', pnl: -(SL_PCT/100)*notional, candles: candles15 || 1, entry, exit: slPrice, tpPrice, slPrice };
      if (tpPrice && high >= tpPrice && low > slPrice) return { result: 'TP', pnl: (tpPct/100)*notional, candles: candles15 || 1, entry, exit: tpPrice, tpPrice, slPrice };
      if (tpPrice && high >= tpPrice && low <= slPrice) {
        const toTP = Math.abs(open - tpPrice);
        const toSL = Math.abs(open - slPrice);
        if (toTP <= toSL) return { result: 'TP', pnl: (tpPct/100)*notional, candles: candles15 || 1, entry, exit: tpPrice, tpPrice, slPrice };
        else              return { result: 'SL', pnl: -(SL_PCT/100)*notional, candles: candles15 || 1, entry, exit: slPrice, tpPrice, slPrice };
      }
      if (low <= slPrice) return { result: 'SL', pnl: -(SL_PCT/100)*notional, candles: candles15 || 1, entry, exit: slPrice, tpPrice, slPrice };
      if (high > peak) peak = high;
      if (!tsActive && high >= activateAt) tsActive = true;
      if (tsActive) {
        tsStop = peak * (1 - TS_CALLBACK / 100);
        if (low <= tsStop) {
          return { result: 'TS', pnl: (tsStop - entry) / entry * notional, candles: candles15 || 1, entry, exit: tsStop, tpPrice, slPrice, peak };
        }
      }
    }
  }

  const exitClose = parseFloat(raw1m[Math.min(m1StartIdx + MAX_CANDLES * 15, raw1m.length - 1)][4]);
  // Verificar si el precio de cierre cruzó SL o TP (datos 1m insuficientes para cubrir el hold completo)
  if (side === 'SHORT') {
    if (exitClose >= slPrice) return { result: 'SL', pnl: -(SL_PCT/100)*notional, candles: candles15 || MAX_CANDLES, entry, exit: slPrice, tpPrice, slPrice };
    if (tpPrice && exitClose <= tpPrice) return { result: 'TP', pnl: (tpPct/100)*notional, candles: candles15 || MAX_CANDLES, entry, exit: tpPrice, tpPrice, slPrice };
  } else {
    if (exitClose <= slPrice) return { result: 'SL', pnl: -(SL_PCT/100)*notional, candles: candles15 || MAX_CANDLES, entry, exit: slPrice, tpPrice, slPrice };
    if (tpPrice && exitClose >= tpPrice) return { result: 'TP', pnl: (tpPct/100)*notional, candles: candles15 || MAX_CANDLES, entry, exit: tpPrice, tpPrice, slPrice };
  }
  const pnl = side === 'SHORT'
    ? (entry - exitClose) / entry * notional
    : (exitClose - entry) / entry * notional;
  return { result: 'MAX_TIME', pnl, candles: candles15 || MAX_CANDLES, entry, exit: exitClose, tpPrice, slPrice };
}

// ─── Micro-momentum 1m ────────────────────────────────────────────────────────

const MM_DRIFT_MAX = parseFloat(args['mm-drift'] || 0.004); // 0.4% drift máx desde señal
const MM_MAX_WAIT  = parseInt(args['mm-wait']  || 5);        // max velas 1m a esperar
const MM_ENABLED   = 'micro-momentum' in args;

function applyMicroRules(candles, direction) {
  if (candles.length < 3) return { pass: true, reason: 'buffer_insuficiente' };
  const last3 = candles.slice(-3);
  const last8 = candles;

  // Regla 1: ≥2 velas en la dirección del trade en las últimas 3
  const correct = last3.filter(c =>
    direction === 'SHORT' ? c.close < c.open : c.close > c.open
  ).length;
  if (correct < 2) return { pass: false, reason: `r1:${correct}/3` };

  // Regla 2: sin vela explosiva en contra en las últimas 2
  const avgBody = last8.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / last8.length;
  const last2 = candles.slice(-2);
  for (const c of last2) {
    const body = Math.abs(c.close - c.open);
    const against = direction === 'SHORT' ? c.close > c.open : c.close < c.open;
    if (against && body > 2 * avgBody)
      return { pass: false, reason: `r2:explosive(${body.toFixed(4)}>2x${avgBody.toFixed(4)})` };
  }

  // Regla 3: volumen creciente en 2 velas contrarias consecutivas = momentum en contra
  const [prev, last] = candles.slice(-2);
  const prevAgainst = direction === 'SHORT' ? prev.close > prev.open : prev.close < prev.open;
  const lastAgainst = direction === 'SHORT' ? last.close > last.open : last.close < last.open;
  if (prevAgainst && lastAgainst && last.volume > prev.volume)
    return { pass: false, reason: `r3:vol_rising_against(${prev.volume.toFixed(0)}->${last.volume.toFixed(0)})` };

  return { pass: true, reason: `r1:${correct}/3 OK` };
}

function microMomentumSimulate(raw1m, signalIdx, direction, signalPrice) {
  // Extraer hasta 8 velas antes de la señal
  const preSlice = raw1m.slice(Math.max(0, signalIdx - 8), signalIdx).map(r => ({
    open: parseFloat(r[1]), high: parseFloat(r[2]),
    low:  parseFloat(r[3]), close: parseFloat(r[4]), volume: parseFloat(r[5]),
  }));

  const initial = applyMicroRules(preSlice, direction);
  if (initial.pass) return { pass: true, delay: 0, reason: 'immediate', newIdx: signalIdx, newPrice: signalPrice };

  // Pending: revisar hasta MM_MAX_WAIT velas 1m adelante
  for (let step = 1; step <= MM_MAX_WAIT; step++) {
    const checkIdx = signalIdx + step;
    if (checkIdx >= raw1m.length) break;

    const currentPrice = parseFloat(raw1m[checkIdx][4]);
    const drift = Math.abs(currentPrice - signalPrice) / signalPrice;
    if (drift > MM_DRIFT_MAX)
      return { pass: false, delay: step, reason: `drift:${(drift*100).toFixed(2)}%` };

    const slice = raw1m.slice(Math.max(0, checkIdx - 7), checkIdx + 1).map(r => ({
      open: parseFloat(r[1]), high: parseFloat(r[2]),
      low:  parseFloat(r[3]), close: parseFloat(r[4]), volume: parseFloat(r[5]),
    }));
    const result = applyMicroRules(slice, direction);
    if (result.pass)
      return { pass: true, delay: step, reason: `pending_${step}m`, newIdx: checkIdx, newPrice: currentPrice };
  }
  return { pass: false, delay: MM_MAX_WAIT, reason: 'timeout' };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n${'═'.repeat(65)}`);
  console.log(` BACKTEST Colibrí SMC+BB | ${SYMBOL} | ${DAYS} días | ${DIRECTION}`);
  console.log(` TP=${TP_PCT}% SL=${SL_PCT}% | $${CAPITAL} × ${LEVERAGE}x | threshold=${THRESHOLD}`);
  console.log(`${'═'.repeat(65)}\n`);

  const [raw15m, rawSym1h, rawBtc4h, rawSol4h, raw1m, rawBtc1h] = await Promise.all([
    fetchAllKlines(SYMBOL,    '15m', DAYS),
    fetchAllKlines(SYMBOL,    '1h',  DAYS),
    fetchAllKlines('BTCUSDT', '4h',  DAYS),
    fetchAllKlines(SYMBOL,    '4h',  DAYS),
    fetchAllKlines(SYMBOL,    '1m',  DAYS),
    fetchAllKlines('BTCUSDT', '1h',  DAYS),
  ]);

  // Índice 1m: mapa timestamp → índice para lookup O(1)
  const m1TsToIdx = new Map();
  for (let i = 0; i < raw1m.length; i++) m1TsToIdx.set(parseInt(raw1m[i][0]), i);

  // Pre-convertir 1h y 4h a formato SMC
  const sym1hAll = rawSym1h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));
  const btc4hAll = rawBtc4h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));
  const sol4hAll = rawSol4h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));

  // Pre-calcular closes 1h para RSI rolling
  const closes1h    = rawSym1h.map(k => parseFloat(k[4]));
  const closes4h    = rawSol4h.map(k => parseFloat(k[4]));
  const btc1hAll    = rawBtc1h.map(k => ({ ts: parseInt(k[0]), c: parseFloat(k[4]) }));
  const btcCloses1h = btc1hAll.map(k => k.c);

  // Índices para lookup eficiente O(n) en vez de filter() en cada tick
  let h1Idx    = 0;
  let btc4hIdx = 0;
  let sol4hIdx = 0;
  let btc1hIdx = 0;

  const WARMUP = 120;
  const trades = [];
  let rejBB = 0, rejScore = 0, rejPartial = 0, rejFilter = 0;
  const rawSignals = []; // --raw-export: todas las señales BB detectadas antes del threshold
  // Micro-momentum stats
  let mmImmediate = 0, mmDelayed = 0, mmAbortTimeout = 0, mmAbortDrift = 0;
  let mmTotalDelay = 0;
  // BB width percentile — buffer rolling de anchos normalizados
  const bbWidthBuffer = []; // últimos BB_WIDTH_WIN anchos
  // Filtro 2 — último SL por dirección (precio y timestamp)
  const lastSL = { LONG: null, SHORT: null }; // { price, idx }

  for (let i = WARMUP; i < raw15m.length - 1; i++) {
    const ts = parseInt(raw15m[i][0]);

    // Avanzar índices 1h y 4h BTC/SOL hasta el momento ts
    while (h1Idx < sym1hAll.length - 1 && sym1hAll[h1Idx + 1].ts <= ts) h1Idx++;
    while (btc4hIdx < btc4hAll.length - 1 && btc4hAll[btc4hIdx + 1].ts <= ts) btc4hIdx++;
    while (sol4hIdx < sol4hAll.length - 1 && sol4hAll[sol4hIdx + 1].ts <= ts) sol4hIdx++;
    while (btc1hIdx < btc1hAll.length - 1 && btc1hAll[btc1hIdx + 1].ts <= ts) btc1hIdx++;

    // Ventanas rolling (mismo tamaño que el scanner en producción)
    const win15m = raw15m.slice(i - 119, i + 1); // 120 velas 15m
    const win1h  = sym1hAll.slice(Math.max(0, h1Idx - 149), h1Idx + 1); // 150 velas 1h
    const win4h  = btc4hAll.slice(Math.max(0, btc4hIdx - 59), btc4hIdx + 1); // 60 velas 4h

    // Vela actual
    const closes15 = win15m.map(k => parseFloat(k[4]));
    const opens15  = win15m.map(k => parseFloat(k[1]));
    const highs15  = win15m.map(k => parseFloat(k[2]));
    const lows15   = win15m.map(k => parseFloat(k[3]));
    const vols15   = win15m.map(k => parseFloat(k[5]));

    const cur = {
      c: closes15.at(-1), o: opens15.at(-1),
      h: highs15.at(-1),  l: lows15.at(-1),  v: vols15.at(-1),
    };
    const range   = cur.h - cur.l;
    const wickTop = cur.h - Math.max(cur.c, cur.o);
    const wickBot = Math.min(cur.c, cur.o) - cur.l;

    // Double BB
    const bbFast = calcBB(opens15.slice(0, -1), BB_FAST_PER, BB_FAST_STD);
    const bbSlow = calcBB(closes15.slice(0, -1), BB_SLOW_PER, BB_SLOW_STD);

    const bbShort = bbFast && bbSlow
      && cur.h >= bbFast.upper && cur.h >= bbSlow.upper
      && cur.c < cur.o && range > 0 && (wickTop / range) >= WICK_MIN_PCT;

    const bbLong = bbFast && bbSlow
      && cur.l <= bbFast.lower && cur.l <= bbSlow.lower
      && cur.c > cur.o && range > 0 && (wickBot / range) >= WICK_MIN_PCT;

    const wantShort = (DIRECTION === 'SHORT' || DIRECTION === 'BOTH') && bbShort;
    const wantLong  = (DIRECTION === 'LONG'  || DIRECTION === 'BOTH') && bbLong;

    if (!wantShort && !wantLong) { rejBB++; continue; }

    const direction = wantShort ? 'SHORT' : 'LONG';

    // ── BB width percentile — acumular siempre, filtrar si flag activo ──────
    // bb_width normalizado = (upper - lower) / mean → comparable entre períodos
    const bbWidth = bbSlow ? (bbSlow.upper - bbSlow.lower) / bbSlow.mean : null;
    if (bbWidth !== null) {
      bbWidthBuffer.push(bbWidth);
      if (bbWidthBuffer.length > BB_WIDTH_WIN) bbWidthBuffer.shift();
    }

    if ((BB_WIDTH_MAX !== null || BB_WIDTH_MIN !== null) && bbWidth !== null && bbWidthBuffer.length >= 10) {
      // Percentil del ancho actual dentro del buffer rolling
      const sorted = [...bbWidthBuffer].sort((a, b) => a - b);
      const below  = sorted.filter(v => v <= bbWidth).length;
      const pct    = below / sorted.length;

      if (BB_WIDTH_MAX !== null && pct > BB_WIDTH_MAX) { rejFilter++; continue; } // banda muy ancha
      if (BB_WIDTH_MIN !== null && pct < BB_WIDTH_MIN) { rejFilter++; continue; } // squeeze extremo
    }

    // SMC 1h bias
    const symPivots = smcDetectPivots(win1h);
    const symBias   = smcBias(symPivots);

    // BTC 4h bias
    const btcPivots = smcDetectPivots(win4h);
    const btcBias   = smcBias(btcPivots);

    // BTC RSI 1h — momentum intradía de BTC (más dinámico que el bias 4h estructural)
    const btcRsi1hWindow = btcCloses1h.slice(Math.max(0, btc1hIdx - 29), btc1hIdx + 1);
    const btcRsi1h       = calcRSI(btcRsi1hWindow);

    // RSI 1h (usando closes 1h hasta el índice actual)
    const rsi1hWindow = closes1h.slice(Math.max(0, h1Idx - 29), h1Idx + 1);
    const rsi1h       = calcRSI(rsi1hWindow);

    // Volumen ratio
    const avg20vol = vols15.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
    const volRatio = avg20vol > 0 ? cur.v / avg20vol : 0;

    // OB / CHoCH
    const hasConfluence = smcHasConfluence(symPivots, cur.c, direction);

    // Score
    const { score, reasons } = scoreSignal(direction, symBias, btcBias, rsi1h, volRatio, hasConfluence);

    if (score < 0) {
      // Veto SMC
      rejScore++;
      continue;
    }

    // ── RSI 1h dirección ─────────────────────────────────────────────────────
    // RSI actual vs RSI hace RSI_DIR_LB velas 1h — ¿ya giró el momentum?
    // Modo VETO (--rsi-dir): aborta si RSI va en contra
    // Modo SCORE (--rsi-dir-score): ajusta score +/- RSI_DIR_PTS
    let rsiDirAdj = 0; // ajuste de score por RSI dirección (modo score)
    if ((RSI_DIR_ENABLED || RSI_DIR_SCORE) && rsi1h !== null && h1Idx >= RSI_DIR_LB + 14) {
      const prevWindow = closes1h.slice(Math.max(0, h1Idx - RSI_DIR_LB - 29), h1Idx - RSI_DIR_LB + 1);
      const rsi1hPrev  = calcRSI(prevWindow);
      if (rsi1hPrev !== null) {
        const rsiConfirms =
          (direction === 'SHORT' && rsi1h < rsi1hPrev) ||  // RSI bajando = confirma SHORT
          (direction === 'LONG'  && rsi1h > rsi1hPrev);    // RSI subiendo = confirma LONG
        const rsiContra = !rsiConfirms;

        if (RSI_DIR_ENABLED) {
          // Modo veto — aborta directamente si RSI va en contra
          if (rsiContra) { rejFilter++; continue; }
        } else if (RSI_DIR_SCORE) {
          // Modo score — suma puntos si confirma, resta si contradice
          rsiDirAdj = rsiConfirms ? +RSI_DIR_PTS : -RSI_DIR_PTS;
        }
      }
    }

    // Score efectivo (base + ajuste RSI dirección si modo score activo)
    let effectiveScore = score + rsiDirAdj;

    // ── Raw signal: capturar ANTES del threshold (--raw-export) ─────────────
    // Nota: er4h, sol4hBias y bbPct se calculan más abajo en el loop.
    // Para raw-export necesitamos calcularlos aquí anticipadamente.
    if (RAW_EXPORT) {
      const bbRange_ = bbSlow ? bbSlow.upper - bbSlow.lower : 0;
      const bbPct_   = bbRange_ > 0 ? (cur.c - bbSlow.lower) / bbRange_ : 0.5;
      const closes4hWin_ = closes4h.slice(Math.max(0, sol4hIdx - 21), sol4hIdx + 1);
      const { er: er4h_, direction: erDir4h_ } = calcER(closes4hWin_, 20);
      const sol4hWin_    = sol4hAll.slice(Math.max(0, sol4hIdx - 59), sol4hIdx + 1);
      const sol4hBias_   = smcBias(smcDetectPivots(sol4hWin_));
      const rsi15raw_    = calcRSI(closes15);
      const mechaTop_    = range > 0 ? (wickTop / range) * 100 : 0;
      const mechaBot_    = range > 0 ? (wickBot / range) * 100 : 0;
      rawSignals.push({
        ts,
        entryTime:  Math.floor(ts / 1000),
        direction,
        hourUTC:    new Date(ts).getUTCHours(),
        monthUTC:   new Date(ts).getUTCMonth() + 1,
        btcBias:    btcBias    ?? 'NEUTRAL',
        symBias:    symBias    ?? 'NEUTRAL',
        smc4hBias:  sol4hBias_ ?? 'NEUTRAL',
        volRatio:   parseFloat(volRatio.toFixed(2)),
        mechaPct:   parseFloat((direction === 'SHORT' ? mechaTop_ : mechaBot_).toFixed(1)),
        rsi15m:     parseFloat((rsi15raw_ ?? 0).toFixed(1)),
        rsi1h:      parseFloat((rsi1h ?? 0).toFixed(1)),
        bbPct:      parseFloat(bbPct_.toFixed(3)),
        er4h:       parseFloat(er4h_.toFixed(3)),
        erDir4h:    erDir4h_,
        hasConfluence,
        detectorScore: score,
      });
    }

    if (score < THRESHOLD_PARTIAL) {
      rejBB++; // BB tocó pero score muy bajo
      continue;
    }

    // En modo --rsi-dir-score: aplicar ajuste al score antes de chequear threshold
    if (RSI_DIR_SCORE && effectiveScore < THRESHOLD) {
      rejFilter++;
      continue;
    }

    if (score < THRESHOLD) {
      rejPartial++;
      continue; // Solo registrar PARTIAL — no ejecutar en backtest
    }

    // ── Filtro 1: SHORT requiere btc_bear — solo con --btc-filter (daña 365d) ──
    if (args['btc-filter'] && direction === 'SHORT' && btcBias !== 'BEARISH') {
      rejFilter++;
      continue;
    }

    // ── BTC RSI 1h momentum — filtro intradía más dinámico que bias 4h ─────────
    // --btc-rsi1h-veto  : veto duro — SHORT bloqueado si btcRsi1h > threshold (def 57)
    //                                  LONG  bloqueado si btcRsi1h < 100-threshold (def 43)
    // --btc-rsi1h-score : penalización de score (-2) en vez de veto
    // --btc-rsi1h-thr   : umbral personalizado (default 57)
    const BTC_RSI1H_THR = parseFloat(args['btc-rsi1h-thr'] || '57');
    if (btcRsi1h !== null && (args['btc-rsi1h-veto'] || args['btc-rsi1h-score'])) {
      const btcAlcista = btcRsi1h > BTC_RSI1H_THR;
      const btcBajista = btcRsi1h < (100 - BTC_RSI1H_THR);
      if (args['btc-rsi1h-veto']) {
        if (direction === 'SHORT' && btcAlcista) { rejFilter++; continue; }
        if (direction === 'LONG'  && btcBajista) { rejFilter++; continue; }
      }
      if (args['btc-rsi1h-score']) {
        if (direction === 'SHORT' && btcAlcista) effectiveScore -= 2;
        if (direction === 'LONG'  && btcBajista) effectiveScore -= 2;
        if (effectiveScore < THRESHOLD) { rejFilter++; continue; }
      }
    }

    // ── Filtro: mecha CONTRA la dirección (spike veto) ──────────────────────
    // Para LONG: wickTop grande = "trampa alcista" (precio rechazado desde arriba)
    // Para SHORT: wickBot grande = "trampa bajista"
    const contraMecha = direction === 'LONG'
      ? (range > 0 ? (wickTop / range * 100) : 0)
      : (range > 0 ? (wickBot / range * 100) : 0);
    if (args['mecha-veto'] && contraMecha >= parseFloat(args['mecha-veto'])) {
      rejFilter++;
      continue;
    }

    // ── Filtro: BTC BEARISH bloquea LONG / BTC BULLISH bloquea SHORT ─────────
    if (args['btc-dir-veto']) {
      if (direction === 'LONG' && btcBias === 'BEARISH') { rejFilter++; continue; }
      if (direction === 'SHORT' && btcBias === 'BULLISH') { rejFilter++; continue; }
    }

    // ── Filtro 2: no re-entrar si último SL fue <0.8% del precio actual ─────
    const prevSL = lastSL[direction];
    if (args['sl-zone-filter'] && prevSL && Math.abs(cur.c - prevSL.price) / prevSL.price < 0.008) {
      rejFilter++;
      continue;
    }

    // ── Régimen 4h: ER sobre SOL 4h (20 períodos = ~3.3 días) ────────────────
    const closes4hWindow = closes4h.slice(Math.max(0, sol4hIdx - 21), sol4hIdx + 1);
    const { er: er4h, direction: erDir4h } = calcER(closes4hWindow, 20);

    // ── SMC 4h bias de SOL (estructura de más largo plazo) ───────────────────
    const sol4hWindow = sol4hAll.slice(Math.max(0, sol4hIdx - 59), sol4hIdx + 1);
    const sol4hPivots = smcDetectPivots(sol4hWindow);
    const sol4hBias   = smcBias(sol4hPivots);

    // ── Filtro ER 4h: si ER > 0.4 (tendencia real) bloquear señales contra-tendencia ──
    // Lógica: en tendencia fuerte, el modelo BB (counter-trend) pierde su edge
    // en contra de la tendencia; permitir solo señales con-tendencia o laterales
    if (args['er4h']) {
      const ER4H_THRESHOLD = parseFloat(args['er4h-threshold'] || 0.4);
      if (er4h > ER4H_THRESHOLD) {
        // Tendencia alcista fuerte → no shortear (BB upper puede romper)
        if (erDir4h === 'UP'   && direction === 'SHORT') { rejFilter++; continue; }
        // Tendencia bajista fuerte → no ir long (BB lower puede romper)
        if (erDir4h === 'DOWN' && direction === 'LONG')  { rejFilter++; continue; }
      }
    }

    // ── Filtro SMC 4h: solo operar con SMC 4h alineado (o neutral) ───────────
    if (args['smc4h']) {
      // Bloquear cuando el bias 4h contradice directamente la señal
      if (sol4hBias === 'BULLISH' && direction === 'SHORT') { rejFilter++; continue; }
      if (sol4hBias === 'BEARISH' && direction === 'LONG')  { rejFilter++; continue; }
    }

    // ── Filtro bb_pct: posición del precio dentro de la BB lenta ─────────────
    // bb_pct = 0 → precio en lower band, 1 → en upper band, 0.5 → medio
    // SHORT solo si precio está en el tercio superior (bb_pct >= threshold)
    // LONG  solo si precio está en el tercio inferior (bb_pct <= 1 - threshold)
    const bbRange = bbSlow.upper - bbSlow.lower;
    const bbPct   = bbRange > 0 ? (cur.c - bbSlow.lower) / bbRange : 0.5;
    if (args['bb-pct']) {
      const bbPctThreshold = parseFloat(args['bb-pct']);
      if (direction === 'SHORT' && bbPct < bbPctThreshold)  { rejFilter++; continue; }
      if (direction === 'LONG'  && bbPct > 1 - bbPctThreshold) { rejFilter++; continue; }
    }

    const regime = sol4hBias ?? 'NEUTRAL';
    const er = er4h;

    // TP por trade (fijo — asimétrico desactivado: no mejoró el modelo)
    const tradeTpPct = TP_PCT > 0 ? TP_PCT : 1.0;

    // ── Trade válido — detección por vela 15m virtual (1m loop) ──────────────
    // Las BB ya están calculadas sobre los cierres históricos 15m (sin la vela actual).
    // Ahora iteramos las velas 1m dentro del período 15m actual y construimos
    // la "vela digital" acumulada. El primer minuto donde se cumple la condición
    // BB + wick + cuerpo es el momento real de entrada.
    const entry15mTs  = parseInt(raw15m[i][0]);
    const entry15mEnd = entry15mTs + 15 * 60 * 1000;

    // Índice 1m del inicio del período (fallback a búsqueda lineal si no está en el mapa)
    let m1PeriodStart = m1TsToIdx.get(entry15mTs);
    if (m1PeriodStart === undefined) {
      for (let k = 0; k < raw1m.length; k++) {
        if (parseInt(raw1m[k][0]) >= entry15mTs) { m1PeriodStart = k; break; }
      }
    }
    m1PeriodStart = m1PeriodStart ?? 0;

    // Construir vela virtual minuto a minuto y detectar el primer disparo
    let vOpen = null, vHigh = -Infinity, vLow = Infinity, vClose = 0, vVol = 0;
    let virtualFiredAt = null; // índice 1m donde disparó la vela virtual
    let virtualEntryPrice = null;
    let virtualMinute = 0; // minuto dentro del período (0-14)

    for (let m = m1PeriodStart; m < raw1m.length; m++) {
      const ts1m = parseInt(raw1m[m][0]);
      if (ts1m >= entry15mEnd) break;

      // Acumular en la vela virtual
      if (vOpen === null) vOpen = parseFloat(raw1m[m][1]);
      const h1m = parseFloat(raw1m[m][2]);
      const l1m = parseFloat(raw1m[m][3]);
      const c1m = parseFloat(raw1m[m][4]);
      const v1m = parseFloat(raw1m[m][5]);
      if (h1m > vHigh) vHigh = h1m;
      if (l1m < vLow)  vLow  = l1m;
      vClose = c1m;
      vVol  += v1m;

      // Checkear condición BB sobre la vela virtual acumulada
      const vRange   = vHigh - vLow;
      const vWickTop = vHigh - Math.max(vClose, vOpen);
      const vWickBot = Math.min(vClose, vOpen) - vLow;

      const vBBShort = vRange > 0
        && vHigh >= bbFast.upper && vHigh >= bbSlow.upper
        && vClose < vOpen && (vWickTop / vRange) >= WICK_MIN_PCT;
      const vBBLong  = vRange > 0
        && vLow <= bbFast.lower && vLow <= bbSlow.lower
        && vClose > vOpen && (vWickBot / vRange) >= WICK_MIN_PCT;

      const vMatches = (direction === 'SHORT' && vBBShort) || (direction === 'LONG' && vBBLong);
      if (vMatches) {
        virtualFiredAt    = m;
        virtualEntryPrice = vClose; // precio real de entrada: cierre del 1m que confirmó
        virtualMinute     = Math.floor((ts1m - entry15mTs) / 60000);
        break;
      }
    }

    // Si la vela virtual nunca disparó (caso extremo: la vela 15m real sí cumplía
    // pero la virtual construida minuto a minuto no, por diferencias de build-up),
    // fallback al cierre del último 1m del período como antes.
    let m1SimStart = virtualFiredAt !== null ? virtualFiredAt + 1 : (() => {
      const fallbackTs = entry15mTs + 14 * 60 * 1000;
      return m1TsToIdx.get(fallbackTs) ?? m1PeriodStart + 14;
    })();
    let entryPriceOverride = virtualFiredAt !== null ? virtualEntryPrice : null;

    // ── Micro-momentum 1m (--micro-momentum) ─────────────────────────────────
    if (MM_ENABLED) {
      const refIdx   = virtualFiredAt ?? m1SimStart;
      const refPrice = entryPriceOverride ?? parseFloat(raw15m[i][4]);
      const mm = microMomentumSimulate(raw1m, refIdx, direction, refPrice);

      if (!mm.pass) {
        if (mm.reason.startsWith('drift')) mmAbortDrift++;
        else mmAbortTimeout++;
        rejFilter++;
        continue;
      }
      if (mm.delay === 0) {
        mmImmediate++;
      } else {
        mmDelayed++;
        mmTotalDelay += mm.delay;
        // Recalcular punto de entrada con precio y índice actualizados
        entryPriceOverride = mm.newPrice;
        m1SimStart = mm.newIdx + 1;
      }
    }

    const trade = simulateTrade(raw15m, i, direction, raw1m, m1SimStart, tradeTpPct, entryPriceOverride);

    // Precio de referencia: close real de la vela 15m (para comparar mejora)
    const price15mClose = parseFloat(raw15m[i][4]);

    // Detector snapshot (mismo formato que el scanner)
    const rsi15 = calcRSI(closes15);
    const dt    = new Date(ts).toISOString().slice(0, 16).replace('T', ' ');
    const entryDisplayPrice = trade.entry; // ya refleja el precio virtual
    const tpLine = trade.tpPrice
      ? `tp=${trade.tpPrice.toFixed(4)}`
      : `ts-activate=${TS_ACTIVATE}% ts-callback=${TS_CALLBACK}%`;
    const minuteTag = virtualFiredAt !== null ? ` (min${virtualMinute})` : ' (fallback)';
    const detectorSnapshot = [
      `ALERT:COLIBRI:ENTRY_SIGNAL`,
      `sym=${SYMBOL} dir=${direction} score=${score}/${THRESHOLD} ts=${dt}${minuteTag}`,
      `entry=${entryDisplayPrice.toFixed(4)} ${tpLine} sl=${trade.slPrice.toFixed(4)}`,
      `rsi15m=${rsi15?.toFixed(1) ?? 'N/A'} rsi1h=${rsi1h?.toFixed(1) ?? 'N/A'}`,
      `vol=${volRatio.toFixed(2)}x fund=N/A (backtest)`,
      `smcBias=${symBias ?? 'N/A'} btcBias=${btcBias ?? 'N/A'} smc4h=${sol4hBias ?? 'N/A'} er4h=${er4h.toFixed(2)}(${erDir4h}) confluence=${hasConfluence}`,
      `reasons=[${reasons.join(',')}]`,
    ].join('\n');

    const modeLine = TP_PCT > 0
      ? `TP: $${trade.tpPrice?.toFixed(4)} (+${TP_PCT}%) | SL: $${trade.slPrice.toFixed(4)} (−${SL_PCT}%) | R:R ${(TP_PCT/SL_PCT).toFixed(1)}:1`
      : `SL: $${trade.slPrice.toFixed(4)} (−${SL_PCT}%) | TS: activa en +${TS_ACTIVATE}% callback ${TS_CALLBACK}%`;
    const claudeResponse = [
      `✅ ENTRADA AUTOMÁTICA — Score ${score}/${THRESHOLD}`,
      `Dir: ${direction} | Capital: $${CAPITAL} × ${LEVERAGE}x`,
      `Entry: $${entryDisplayPrice.toFixed(4)}${virtualFiredAt !== null ? ` (vela virtual min${virtualMinute})` : ''}`,
      modeLine,
      `R:R ${TP_PCT > 0 ? (TP_PCT/SL_PCT).toFixed(1) : 'variable'}:1`,
      `Razones: ${reasons.join(', ')}`,
      `→ Operador activo: alerta cuando precio llega a +${(TP_PCT*0.6).toFixed(1)}%`,
    ].join('\n');

    // Campos de análisis estadístico
    const hourUTC  = new Date(ts).getUTCHours();
    const monthUTC = new Date(ts).getUTCMonth() + 1;
    const mechaTop = range > 0 ? (wickTop / range) * 100 : 0;
    const mechaBot = range > 0 ? (wickBot / range) * 100 : 0;
    const mechaPct = direction === 'SHORT' ? mechaTop : mechaBot;

    // Mejora de precio por detección anticipada
    const priceImprovement = virtualFiredAt !== null
      ? (direction === 'SHORT'
          ? (virtualEntryPrice - price15mClose) / price15mClose * 100  // negativo = mejor para SHORT (entramos más alto)
          : (price15mClose - virtualEntryPrice) / price15mClose * 100) // positivo = mejor para LONG (entramos más bajo)
      : 0;

    trades.push({
      _entryIdx: i,
      direction,
      bias:     symBias ?? 'NEUTRAL',
      btcBias:  btcBias ?? 'NEUTRAL',
      smcDetail: hasConfluence ? 'OB/CHoCH' : 'bias_only',
      score, reasons,
      capitalUsed: CAPITAL,
      // Campos para análisis de vetos y régimen
      hourUTC,
      monthUTC,
      volRatio:   parseFloat(volRatio.toFixed(2)),
      mechaPct:   parseFloat(mechaPct.toFixed(1)),
      bbPct:      parseFloat(bbPct.toFixed(3)),
      rsi15m:     parseFloat((calcRSI(closes15) ?? 0).toFixed(1)),
      rsi1h:      parseFloat((rsi1h ?? 0).toFixed(1)),
      regime,
      smc4hBias:  sol4hBias ?? 'NEUTRAL',
      er:         parseFloat(er4h.toFixed(3)),
      erDir:      erDir4h,
      tradeTpPct: parseFloat(tradeTpPct.toFixed(1)),
      // Vela virtual 1m
      virtualMinute:      virtualFiredAt !== null ? virtualMinute : 14,
      priceImprovement:   parseFloat(priceImprovement.toFixed(4)),
      price15mClose:      parseFloat(price15mClose.toFixed(4)),
      detectorSnapshot,
      claudeResponse,
      claudeDecision: 'ENTRAR',
      ...trade,
    });

    // Filtro 2 — actualizar lastSL
    if (trade.result === 'SL') {
      lastSL[direction] = { price: trade.entry };
    } else {
      lastSL[direction] = null; // reset después de un win
    }

    // Saltar velas del trade ya simulado
    i += trade.candles;
  }

  // ─── Reporte ────────────────────────────────────────────────────────────────
  const total  = trades.length;
  const wins   = trades.filter(t => t.pnl > 0).length;
  const losses = total - wins;
  const totalPnl = trades.reduce((a, t) => a + t.pnl, 0);
  const avgWin  = wins   ? trades.filter(t=>t.pnl>0).reduce((a,t)=>a+t.pnl,0)/wins   : 0;
  const avgLoss = losses ? Math.abs(trades.filter(t=>t.pnl<=0).reduce((a,t)=>a+t.pnl,0)/losses) : 0;
  const wr  = total ? (wins/total*100).toFixed(1) : 0;
  const rr  = avgLoss > 0 ? (avgWin/avgLoss).toFixed(2) : '∞';
  const exp = total  ? ((wins/total*avgWin)-(losses/total*avgLoss)).toFixed(3) : 0;

  const shorts = trades.filter(t => t.direction === 'SHORT');
  const longs  = trades.filter(t => t.direction === 'LONG');

  console.log(`
${'═'.repeat(65)}
 RESULTADOS — Colibrí SMC+BB | ${SYMBOL}
 $${CAPITAL}/trade × ${LEVERAGE}x | ${TP_PCT>0?`TP=${TP_PCT}%`:`TS activate=${TS_ACTIVATE}% cb=${TS_CALLBACK}%`} | SL=${SL_PCT}% | threshold=${THRESHOLD}
${'═'.repeat(65)}

 SEÑALES RECHAZADAS:
   Sin señal BB 15m:          ${rejBB}
   BB toca pero SMC veto:     ${rejScore}
   Score parcial (${THRESHOLD_PARTIAL}-${THRESHOLD-1}):       ${rejPartial}
   ER régimen + zona SL:      ${rejFilter}
   ──────────────────────────
   Trades ejecutados:         ${total}  (~${(total/DAYS*30).toFixed(1)}/mes)
   Shorts: ${shorts.length} | Longs: ${longs.length}
   SMC 4h: ${trades.filter(t=>t.smc4hBias==='BULLISH').length} bull | ${trades.filter(t=>t.smc4hBias==='BEARISH').length} bear | ${trades.filter(t=>t.smc4hBias==='NEUTRAL').length} neut
   ER 4h:  ${trades.filter(t=>t.er<0.2).length} lateral(<0.2) | ${trades.filter(t=>t.er>=0.2&&t.er<0.4).length} medio(0.2-0.4) | ${trades.filter(t=>t.er>=0.4).length} trend(≥0.4)

 COMBINADO:
   Win rate:   ${wr}%  (${wins}W / ${losses}L)
   PnL total:  ${totalPnl>=0?'+':''}$${totalPnl.toFixed(2)}
   PnL/trade:  ${total?(totalPnl/total>=0?'+':'')+'$'+(totalPnl/total).toFixed(2):'N/A'}
   Avg win:    $${avgWin.toFixed(2)}
   Avg loss:   $${avgLoss.toFixed(2)}
   R:R:        ${rr}x
   Expectancy: ${exp>=0?'+':''}$${exp}/trade

   Salidas:    ${trades.filter(t=>t.result==='TP').length} TP | ${trades.filter(t=>t.result==='TS').length} TS | ${trades.filter(t=>t.result==='SL').length} SL | ${trades.filter(t=>t.result==='MAX_TIME').length} MAX_TIME

${MM_ENABLED ? ` MICRO-MOMENTUM 1m (--micro-momentum):
   Parámetros:   drift_max=${(MM_DRIFT_MAX*100).toFixed(1)}% | max_wait=${MM_MAX_WAIT}m
   Inmediato PASS:  ${mmImmediate} trades
   Pending → PASS:  ${mmDelayed} trades  ${mmDelayed ? `(espera prom: ${(mmTotalDelay/mmDelayed).toFixed(1)}m)` : ''}
   Abort timeout:   ${mmAbortTimeout} trades descartados
   Abort drift:     ${mmAbortDrift} trades descartados
   Total filtrados: ${mmAbortTimeout + mmAbortDrift} / ${mmImmediate + mmDelayed + mmAbortTimeout + mmAbortDrift}
` : ''} VELA VIRTUAL 1m (detección anticipada):
   Minuto promedio de entrada: ${(trades.reduce((a,t)=>a+t.virtualMinute,0)/total).toFixed(1)} / 14
   Fallbacks (sin disparo virtual): ${trades.filter(t=>t.virtualMinute===14).length} / ${total}
   Distribución: ${[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14].map(m=>`min${m}:${trades.filter(t=>t.virtualMinute===m).length}`).filter(s=>!s.endsWith(':0')).join(' | ')}
   Mejora precio promedio (vs cierre 15m):
     Shorts: ${(()=>{const g=trades.filter(t=>t.direction==='SHORT');return g.length?(g.reduce((a,t)=>a+t.priceImprovement,0)/g.length).toFixed(4):'N/A';})()}%
     Longs:  ${(()=>{const g=trades.filter(t=>t.direction==='LONG');return g.length?(g.reduce((a,t)=>a+t.priceImprovement,0)/g.length).toFixed(4):'N/A';})()}%
${shorts.length > 0 ? `
 SHORTS (${shorts.length}):
   WR: ${(shorts.filter(t=>t.pnl>0).length/shorts.length*100).toFixed(1)}% | PnL: ${shorts.reduce((a,t)=>a+t.pnl,0)>=0?'+':''}$${shorts.reduce((a,t)=>a+t.pnl,0).toFixed(2)}` : ''}
${longs.length > 0 ? `
 LONGS (${longs.length}):
   WR: ${(longs.filter(t=>t.pnl>0).length/longs.length*100).toFixed(1)}% | PnL: ${longs.reduce((a,t)=>a+t.pnl,0)>=0?'+':''}$${longs.reduce((a,t)=>a+t.pnl,0).toFixed(2)}` : ''}

 TP asimétrico:
   LONG  TP 1.5%: ${trades.filter(t=>t.direction==='LONG'  && t.tradeTpPct===1.5).length} trades | WR: ${(()=>{const g=trades.filter(t=>t.direction==='LONG'&&t.tradeTpPct===1.5);return g.length?(g.filter(t=>t.pnl>0).length/g.length*100).toFixed(1):'N/A';})()}% | PnL: $${trades.filter(t=>t.direction==='LONG'&&t.tradeTpPct===1.5).reduce((a,t)=>a+t.pnl,0).toFixed(2)}
   LONG  TP 0.8%: ${trades.filter(t=>t.direction==='LONG'  && t.tradeTpPct===0.8).length} trades | WR: ${(()=>{const g=trades.filter(t=>t.direction==='LONG'&&t.tradeTpPct===0.8);return g.length?(g.filter(t=>t.pnl>0).length/g.length*100).toFixed(1):'N/A';})()}% | PnL: $${trades.filter(t=>t.direction==='LONG'&&t.tradeTpPct===0.8).reduce((a,t)=>a+t.pnl,0).toFixed(2)}
   SHORT TP 1.5%: ${trades.filter(t=>t.direction==='SHORT' && t.tradeTpPct===1.5).length} trades | WR: ${(()=>{const g=trades.filter(t=>t.direction==='SHORT'&&t.tradeTpPct===1.5);return g.length?(g.filter(t=>t.pnl>0).length/g.length*100).toFixed(1):'N/A';})()}% | PnL: $${trades.filter(t=>t.direction==='SHORT'&&t.tradeTpPct===1.5).reduce((a,t)=>a+t.pnl,0).toFixed(2)}
   SHORT TP 0.8%: ${trades.filter(t=>t.direction==='SHORT' && t.tradeTpPct===0.8).length} trades | WR: ${(()=>{const g=trades.filter(t=>t.direction==='SHORT'&&t.tradeTpPct===0.8);return g.length?(g.filter(t=>t.pnl>0).length/g.length*100).toFixed(1):'N/A';})()}% | PnL: $${trades.filter(t=>t.direction==='SHORT'&&t.tradeTpPct===0.8).reduce((a,t)=>a+t.pnl,0).toFixed(2)}

 ⚠️  Nota: funding rate no disponible en histórico — omitido del score.
    En producción suma +1 cuando funding es neutro (threshold efectivo puede bajar a 5).
${'═'.repeat(65)}
`);

  // ─── Detalle por trade (si --detail) ────────────────────────────────────────
  if ('detail' in args) {
    console.log('\n DETALLE POR TRADE:\n' + '─'.repeat(65));
    trades.forEach((t, idx) => {
      const dt = new Date(t.entry * 1000 ?? 0).toISOString().slice(0,16).replace('T',' ');
      const icon = t.pnl > 0 ? '✅' : '❌';
      console.log(
        `${icon} #${idx+1} ${t.direction.padEnd(5)} ${dt} | ` +
        `score=${t.score} | entry=$${t.entry?.toFixed(3)} | ` +
        `${t.result} (${t.candles}v) | pnl=${t.pnl>=0?'+':''}$${t.pnl.toFixed(2)}\n` +
        `   btc=${t.reasons.find(r=>r.startsWith('btc'))??'btc_neut'} | ` +
        `reasons=[${t.reasons.join(',')}]`
      );
    });
    console.log('─'.repeat(65));
  }

  // ─── Raw signals export (--raw-export) ─────────────────────────────────────
  if (RAW_EXPORT) {
    const rawDir = path.resolve(__dirname, '../colibri/raw-signals');
    fs.mkdirSync(rawDir, { recursive: true });
    const rawFile = path.join(rawDir, `${SYMBOL}-signals.json`);
    fs.writeFileSync(rawFile, JSON.stringify({
      symbol: SYMBOL, days: DAYS, generatedAt: Date.now(),
      total: rawSignals.length,
      signals: rawSignals,
    }, null, 2));
    console.log(`✅ Raw signals: ${rawSignals.length} señales BB → ${rawFile}`);
    const longs  = rawSignals.filter(s => s.direction === 'LONG').length;
    const shorts = rawSignals.filter(s => s.direction === 'SHORT').length;
    const bearLong  = rawSignals.filter(s => s.direction === 'LONG'  && s.btcBias === 'BEARISH').length;
    const bullShort = rawSignals.filter(s => s.direction === 'SHORT' && s.btcBias === 'BULLISH').length;
    console.log(`   LONG: ${longs} (${bearLong} con BTC BEARISH) | SHORT: ${shorts} (${bullShort} con BTC BULLISH)`);
  }

  if (!EXPORT) return;

  // ─── Export ────────────────────────────────────────────────────────────────
  const outDir = path.resolve(__dirname, '../../../../../..', 'binance bot', 'binance-front', 'public', 'pilar2');
  fs.mkdirSync(outDir, { recursive: true });

  // Candles 15m CSV con BB para visualización
  const m15Opens  = raw15m.map(k => parseFloat(k[1]));
  const m15Closes = raw15m.map(k => parseFloat(k[4]));
  const candlesCsv = [
    'timestamp,open,high,low,close,volume,bb4_upper,bb4_lower,bb20_upper,bb20_lower',
    ...raw15m.map((k, i) => {
      const bb4  = calcBB(m15Opens.slice(0, i+1),  BB_FAST_PER, BB_FAST_STD);
      const bb20 = calcBB(m15Closes.slice(0, i+1), BB_SLOW_PER, BB_SLOW_STD);
      return [
        parseInt(k[0]), k[1], k[2], k[3], k[4], k[5],
        bb4  ? bb4.upper.toFixed(4)  : '', bb4  ? bb4.lower.toFixed(4)  : '',
        bb20 ? bb20.upper.toFixed(4) : '', bb20 ? bb20.lower.toFixed(4) : '',
      ].join(',');
    }),
  ].join('\n');
  fs.writeFileSync(path.join(outDir, `colibri-smcbb-${SYMBOL}-15m-candles.csv`), candlesCsv);

  // SMC completo para visualización OBs + breaks
  const fullPivots = smcDetectPivots(sym1hAll);
  const fullOBs    = smcDetectOrderBlocks(sym1hAll, fullPivots);
  const fullBreaks = smcDetectStructureBreaks(fullPivots);

  // Trades JSON
  const exportTrades = trades.map((t, idx) => {
    const entryTs = parseInt(raw15m[t._entryIdx]?.[0] ?? 0);
    const exitTs  = parseInt(raw15m[Math.min(t._entryIdx + t.candles, raw15m.length-1)]?.[0] ?? 0);
    const MAINT = 0.004;
    const liqDistancePct = +((1 - MAINT) / LEVERAGE * 100).toFixed(2);
    const liqPrice = t.direction === 'SHORT'
      ? +(t.entry * (1 + (1 - MAINT) / LEVERAGE)).toFixed(4)
      : +(t.entry * (1 - (1 - MAINT) / LEVERAGE)).toFixed(4);
    return {
      id: idx + 1,
      direction: t.direction,
      bias: t.bias,
      smcDetail: t.smcDetail,
      score: t.score,
      entryTime:  Math.floor(entryTs / 1000),
      entryPrice: t.entry,
      exitTime:   Math.floor(exitTs / 1000),
      exitPrice:  t.exit,
      tpPrice:    t.tpPrice,
      slPrice:    t.slPrice,
      liqPrice, liqDistancePct,
      result: t.result,
      pnl: +t.pnl.toFixed(2),
      win: t.pnl > 0,
      capitalUsed: CAPITAL,
      // Campos para análisis de vetos
      hourUTC:  t.hourUTC,
      monthUTC: t.monthUTC,
      volRatio: t.volRatio,
      mechaPct: t.mechaPct,
      btcBias:   t.btcBias,
      smc4hBias:       t.smc4hBias,
      er4h:            t.er,
      erDir4h:         t.erDir,
      virtualMinute:   t.virtualMinute,
      priceImprovement: t.priceImprovement,
      price15mClose:   t.price15mClose,
      rsi15m:          t.rsi15m,
      rsi1h:     t.rsi1h,
      detectorSnapshot: t.detectorSnapshot,
      claudeResponse:   t.claudeResponse,
      claudeDecision:   t.claudeDecision,
    };
  });

  const exportJson = {
    symbol: SYMBOL,
    mode: 'colibri-smcbb',
    generatedAt: Date.now(),
    params: { tp: TP_PCT, sl: SL_PCT, leverage: LEVERAGE, capital: CAPITAL, maxCandles: MAX_CANDLES, threshold: THRESHOLD },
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

  const tradesFile = `colibri-smcbb-${SYMBOL}-trades.json`;
  fs.writeFileSync(path.join(outDir, tradesFile), JSON.stringify(exportJson, null, 2));
  console.log(`✅ Exportado: ${tradesFile}`);
  console.log(`✅ Exportado: colibri-smcbb-${SYMBOL}-15m-candles.csv`);
  console.log(`   → ${outDir}\n`);
}

main().catch(e => { console.error('[FATAL]', e.message); process.exit(1); });
