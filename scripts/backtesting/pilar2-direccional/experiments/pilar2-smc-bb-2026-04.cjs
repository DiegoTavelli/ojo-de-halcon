'use strict';
/**
 * pilar2-smc-bb-2026-04.cjs
 * Backtest Pilar 2 SHORT/LONG — SMC (1h) + Double Bollinger Bands (15m)
 *
 * --export  Exporta JSON de velas 1h + trades a public/pilar2/ del frontend
 *
 * Lógica de entrada SHORT:
 *   1. SMC 1h → bias BEARISH + order block bajista cercano (o CHoCH BEARISH reciente)
 *   2. 15m → high toca BB(4,4 open) Y BB(20,2 close) + vela bajista con mecha superior
 *
 * Lógica de entrada LONG:
 *   1. SMC 1h → bias BULLISH + order block alcista cercano (o CHoCH BULLISH reciente)
 *   2. 15m → low toca BB(4,4 open) Y BB(20,2 close) LOWER + vela alcista con mecha inferior
 *
 * Uso:
 *   node pilar2-smc-bb-2026-04.cjs [--symbol=SOLUSDT] [--days=365]
 *   node pilar2-smc-bb-2026-04.cjs --symbol=SOLUSDT --days=365 --leverage=10 --direction=SHORT
 *   node pilar2-smc-bb-2026-04.cjs --symbol=SOLUSDT --days=365 --direction=BOTH
 */

const https = require('https');
const path  = require('path');
const fs    = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── Parámetros ───────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);
const SYMBOL      = args.symbol      || 'SOLUSDT';
const CAPITAL     = parseFloat(args.capital     || 100);
const LEVERAGE    = parseFloat(args.leverage    || 7);
const DAYS        = parseInt(args.days          || 365);
const DIRECTION   = (args.direction  || 'BOTH').toUpperCase(); // SHORT | LONG | BOTH
const EXPORT      = 'export' in args;
const POPULATE    = 'populate' in args;
const MODE        = args.mode || 'halcon'; // 'halcon' | 'colibri' — controla nombres de archivo y TF de export
// --to=YYYY-MM-DD  → fecha de fin del backtest (default: ahora)
const END_TS      = args.to ? new Date(args.to).getTime() : Date.now();

// SMC (1h)
const SMC_PIVOT_SIZE = parseInt(args['smc-pivot']    || 5);
const OB_TOLERANCE   = parseFloat(args['ob-tol']     || 0.01); // 1% — zona order block

// Double BB (15m)
const BB_FAST_PER  = parseInt(args['bb-fast-per']    || 4);
const BB_FAST_STD  = parseFloat(args['bb-fast-std']  || 4);
const BB_SLOW_PER  = parseInt(args['bb-slow-per']    || 20);
const BB_SLOW_STD  = parseFloat(args['bb-slow-std']  || 2);
const WICK_MIN_PCT = parseFloat(args['wick-min']     || 0.2); // mecha como % del rango

// Salidas
// En modo colibri: sin TP fijo por default, TS act=2% cb=0.5%, MAX=16 velas (4h)
// Pasar --tp=X para testear TP fijo en colibri (experimento)
const isColibri     = MODE === 'colibri';
const TP_PCT        = isColibri
  ? (args['tp'] ? parseFloat(args['tp']) : 999)   // colibri: 999 = sin TP, override con --tp=X
  : parseFloat(args['tp'] || 4);
const SL_PCT        = parseFloat(args['sl']          || (isColibri ? 1 : 2));
const TS_ACTIVATION = parseFloat(args['ts-act']      || (isColibri ? 2 : 50));
const TS_CALLBACK   = parseFloat(args['ts-cb']       || (isColibri ? 0.5 : 1.5));
const MAX_CANDLES   = parseInt(args['max-candles']   || (isColibri ? 16 : 96));
const NO_MAX_TIME   = 'no-max-time' in args; // --no-max-time → trades corren hasta TP/SL sin límite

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
  const msPerInterval = { '15m': 900000, '1h': 3600000, '4h': 14400000 };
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

// ─── Indicadores 15m ──────────────────────────────────────────────────────────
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
  return { upper: mean + stdMult*std, lower: mean - stdMult*std };
}

// ─── SMC — portado desde TypeScript ───────────────────────────────────────────

function smcHighest(values) { return Math.max(...values); }
function smcLowest(values)  { return Math.min(...values); }

/** Determina si la vela i inicia una nueva pierna alcista (1) o bajista (0). -1 = sin cambio. */
function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const highs = candles.slice(i - size, i + 1).map(c => c.h);
  const lows  = candles.slice(i - size, i + 1).map(c => c.l);
  if (candles[i].h > smcHighest(highs.slice(0, -1))) return 0; // bearish leg (new high)
  if (candles[i].l < smcLowest(lows.slice(0, -1)))   return 1; // bullish leg (new low)
  return -1;
}

/** Contexto de tendencia basado en últimos 4 pivots. */
function smcTrendContext(pivots) {
  if (pivots.length < 4) return 'NEUTRAL';
  const recent = pivots.slice(-4);
  let bull = 0, bear = 0;
  for (const p of recent) {
    if (p.label === 'HH' || p.label === 'HL') bull++;
    if (p.label === 'LL' || p.label === 'LH') bear++;
  }
  if (bull > bear) return 'BULLISH';
  if (bear > bull) return 'BEARISH';
  return 'NEUTRAL';
}

/** Detecta pivots etiquetados HH/LH/HL/LL con contexto de tendencia. */
function smcDetectPivots(candles, size) {
  const pivots = [];
  if (candles.length < size * 2 + 1) return pivots;
  let prevLeg = -1;

  for (let i = size; i < candles.length - size; i++) {
    const curLeg = smcLeg(candles, i, size);
    if (curLeg === -1 || curLeg === prevLeg) continue;

    const type  = curLeg === 0 ? 'high' : 'low';
    const value = type === 'high' ? candles[i].h : candles[i].l;

    // Label vs last pivot of SAME type
    let label;
    const lastSame = [...pivots].reverse().find(p => p.type === type);
    if (lastSame) {
      if (type === 'high') label = value > lastSame.level ? 'HH' : 'LH';
      else                 label = value < lastSame.level ? 'LL' : 'HL';
    }

    const trendCtx = smcTrendContext(pivots);
    pivots.push({ level: value, type, label, trendCtx, idx: i, ts: candles[i].ts });
    prevLeg = curLeg;
  }
  return pivots;
}

/** Detecta order blocks: última vela opuesta antes de un quiebre de estructura.
 *  Un OB se invalida cuando el precio cierra más allá de su zona.
 */
function smcDetectOrderBlocks(candles, pivots) {
  const obs = [];
  for (let i = 1; i < pivots.length; i++) {
    const prev = pivots[i-1], curr = pivots[i];
    if (prev.type === 'low' && curr.type === 'high' && curr.label === 'HH') {
      for (let j = curr.idx - 1; j >= 0; j--) {
        if (candles[j].c < candles[j].o) {
          obs.push({ high: candles[j].h, low: candles[j].l, ts: candles[j].ts, bias: 'BULLISH', invalidatedAt: null });
          break;
        }
      }
    }
    if (prev.type === 'high' && curr.type === 'low' && curr.label === 'LL') {
      for (let j = curr.idx - 1; j >= 0; j--) {
        if (candles[j].c > candles[j].o) {
          obs.push({ high: candles[j].h, low: candles[j].l, ts: candles[j].ts, bias: 'BEARISH', invalidatedAt: null });
          break;
        }
      }
    }
  }
  // Marcar invalidación: un OB se invalida cuando el precio cierra más allá de él
  for (const ob of obs) {
    for (let j = 0; j < candles.length; j++) {
      if (candles[j].ts <= ob.ts) continue;
      if (ob.bias === 'BEARISH' && candles[j].c > ob.high) { ob.invalidatedAt = candles[j].ts; break; }
      if (ob.bias === 'BULLISH' && candles[j].c < ob.low)  { ob.invalidatedAt = candles[j].ts; break; }
    }
  }
  return obs;
}

/**
 * Detecta todos los quiebres de estructura y los clasifica correctamente:
 * BOS   = rompe en dirección de la tendencia vigente (continuación)
 * CHoCH = rompe CONTRA la tendencia vigente (cambio de carácter)
 */
function smcDetectStructureBreaks(pivots) {
  const breaks = [];
  for (let i = 2; i < pivots.length; i++) {
    const curr = pivots[i];
    const trend = curr.trendCtx;
    if (trend === 'NEUTRAL' || !curr.label) continue;

    let type = null, dir = null;

    if (curr.type === 'high' && curr.label === 'HH') {
      type = trend === 'BULLISH' ? 'BOS' : 'CHoCH';
      dir  = 'BULLISH';
    }
    if (curr.type === 'low' && curr.label === 'LL') {
      type = trend === 'BEARISH' ? 'BOS' : 'CHoCH';
      dir  = 'BEARISH';
    }
    if (type) breaks.push({ type, dir, price: curr.level, ts: curr.ts });
  }
  return breaks;
}

/**
 * Bias actual: el último CHoCH resetea el bias de forma definitiva.
 * Interpretación SMC correcta: un CHoCH es un cambio de carácter — la tendencia
 * se invierte hasta el próximo CHoCH. Los BOS solo confirman la tendencia vigente.
 * Si no hay CHoCH previo, se usa votación de BOS recientes.
 */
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
  // El CHoCH más reciente hard-resetea el bias — es la señal de cambio de tendencia
  for (let i = structureBreaks.length - 1; i >= 0; i--) {
    if (structureBreaks[i].type === 'CHoCH') return structureBreaks[i].dir;
  }
  // Sin CHoCH — votar con BOS recientes
  const recent = structureBreaks.slice(-4);
  let bull = 0, bear = 0;
  for (const sb of recent) {
    if (sb.dir === 'BULLISH') bull++;
    else bear++;
  }
  return bull > bear ? 'BULLISH' : bear > bull ? 'BEARISH' : null;
}

/** Precio dentro del order block o a tolerancia% del midpoint. Ignora OBs invalidados. */
function smcNearOB(price, obs, tolerance, currentTs) {
  for (const ob of obs) {
    if (ob.invalidatedAt && currentTs && ob.invalidatedAt <= currentTs) continue;
    if (price >= ob.low && price <= ob.high) return ob;
    const mid = (ob.high + ob.low) / 2;
    if (Math.abs(price - mid) / price <= tolerance) return ob;
  }
  return null;
}

/**
 * Calcula el estado SMC para un punto concreto en el tiempo.
 * Usa SOLO las velas 1h ANTERIORES a ts (sin lookahead).
 */
function calcSMCAtTime(h1Candles, ts, pivotSize, obTolerance, price) {
  // Velas 1h hasta el momento actual (exclusive)
  const relevant = h1Candles.filter(c => c.ts < ts);
  if (relevant.length < pivotSize * 2 + 1) return null;

  const pivots   = smcDetectPivots(relevant, pivotSize);
  const obs      = smcDetectOrderBlocks(relevant, pivots);
  const breaks   = smcDetectStructureBreaks(pivots);
  const bias     = smcCurrentBias(pivots, breaks);

  // CHoCH reciente (últimas 3 estructuras)
  const recentCHoCH = breaks.slice(-3).filter(b => b.type === 'CHoCH');

  const nearOB   = smcNearOB(price, obs, obTolerance, ts);
  return { bias, obs, breaks, recentCHoCH, nearOB };
}

// ─── Simulación SHORT ─────────────────────────────────────────────────────────
function simulateTrade(candles15m, entryIdx, side, capital) {
  const entry    = parseFloat(candles15m[entryIdx][4]);
  const notional = capital * LEVERAGE;
  let tsActive = false, tsPeak = entry;

  const limitIdx = NO_MAX_TIME ? candles15m.length : entryIdx + MAX_CANDLES;
  for (let i = entryIdx + 1; i < candles15m.length && i <= limitIdx; i++) {
    const low   = parseFloat(candles15m[i][3]);
    const high  = parseFloat(candles15m[i][2]);
    const close = parseFloat(candles15m[i][4]);

    if (side === 'SHORT') {
      const slPrice = entry * (1 + SL_PCT/100);
      if (high >= slPrice)
        return { result:'SL', pnl:-(SL_PCT/100)*notional, candles:i-entryIdx, entry, exit:slPrice };

      const tpPrice = entry * (1 - TP_PCT/100);
      if (low <= tpPrice)
        return { result:'TP', pnl:(TP_PCT/100)*notional, candles:i-entryIdx, entry, exit:tpPrice };

      const profit = (entry - close) / entry * 100;
      if (profit >= TS_ACTIVATION) tsActive = true;
      if (tsActive) {
        if (close < tsPeak) tsPeak = close;
        const tsStop = tsPeak * (1 + TS_CALLBACK/100);
        if (high >= tsStop)
          return { result:'TS', pnl:(entry-tsStop)/entry*notional, candles:i-entryIdx, entry, exit:tsStop };
      }
    } else { // LONG
      const slPrice = entry * (1 - SL_PCT/100);
      if (low <= slPrice)
        return { result:'SL', pnl:-(SL_PCT/100)*notional, candles:i-entryIdx, entry, exit:slPrice };

      const tpPrice = entry * (1 + TP_PCT/100);
      if (high >= tpPrice)
        return { result:'TP', pnl:(TP_PCT/100)*notional, candles:i-entryIdx, entry, exit:tpPrice };

      const profit = (close - entry) / entry * 100;
      if (profit >= TS_ACTIVATION) tsActive = true;
      if (tsActive) {
        if (close > tsPeak) tsPeak = close;
        const tsStop = tsPeak * (1 - TS_CALLBACK/100);
        if (low <= tsStop)
          return { result:'TS', pnl:(tsStop-entry)/entry*notional, candles:i-entryIdx, entry, exit:tsStop };
      }
    }
  }
  const exitIdx   = Math.min(limitIdx, candles15m.length - 1);
  const exitClose = parseFloat(candles15m[exitIdx][4]);
  const pnl = side === 'SHORT'
    ? (entry - exitClose) / entry * notional
    : (exitClose - entry) / entry * notional;
  return { result: NO_MAX_TIME ? 'OPEN' : 'MAX_TIME', pnl, candles: exitIdx - entryIdx, entry, exit: exitClose };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\nDescargando ${SYMBOL} — ${DAYS} días (15m + 1h para SMC + BTC 4h macro)...\n`);
  const [raw15m, raw1h, rawBtc4h] = await Promise.all([
    fetchAllKlines(SYMBOL, '15m', DAYS),
    fetchAllKlines(SYMBOL, '1h',  DAYS),
    fetchAllKlines('BTCUSDT', '4h', DAYS),
  ]);
  console.log(`  15m: ${raw15m.length} velas | 1h: ${raw1h.length} velas | BTC 4h: ${rawBtc4h.length} velas\n`);

  // BTC 4h en formato SMC
  const btc4hCandles = rawBtc4h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]),
    l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));

  // Helper: bias BTC 4h en el momento de la señal
  function btcBias4h(ts) {
    const relevant = btc4hCandles.filter(c => c.ts <= ts).slice(-60);
    if (relevant.length < SMC_PIVOT_SIZE * 2 + 1) return 'NEUTRAL';
    const pivots = smcDetectPivots(relevant, SMC_PIVOT_SIZE);
    const breaks = smcDetectStructureBreaks(pivots);
    return smcCurrentBias(pivots, breaks);
  }

  // Convertir 1h a formato SMC interno
  const h1Candles = raw1h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]),
    l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));

  const WARMUP = 100;
  const trades = [];
  let rejBB = 0, rejSMC = 0, rejBias = 0;
  let cumulativePnl = 0;

  // ── Ventana de actividad (solo Colibrí) ──────────────────────────────────────
  // Una ventana agrupa señales BB consecutivas que representan el mismo movimiento.
  // Se abre con la primera señal. Se mantiene si la próxima señal llega en ≤8 velas (2h).
  // Se cierra: SL en cualquier trade de la ventana | silencio > 8 velas.
  const WIN_GAP   = 8;  // velas 15m de silencio para cerrar ventana
  let windowId    = 0;
  let winOpen     = false;
  let winLastCandle = -WIN_GAP - 1; // índice de la última señal en la ventana actual
  let winLastResult = null;         // resultado del último trade de la ventana

  for (let i = WARMUP; i < raw15m.length - 1; i++) {
    const ts      = parseInt(raw15m[i][0]);
    const closes  = raw15m.slice(i-30, i+1).map(k => parseFloat(k[4]));
    const opens   = raw15m.slice(i-30, i+1).map(k => parseFloat(k[1]));
    const highs   = raw15m.slice(i-30, i+1).map(k => parseFloat(k[2]));
    const lows    = raw15m.slice(i-30, i+1).map(k => parseFloat(k[3]));

    const curClose = closes.at(-1);
    const curOpen  = opens.at(-1);
    const curHigh  = highs.at(-1);
    const curLow   = lows.at(-1);

    const bbFastU  = calcBB(opens.slice(0,-1),  BB_FAST_PER, BB_FAST_STD);
    const bbSlowU  = calcBB(closes.slice(0,-1), BB_SLOW_PER, BB_SLOW_STD);
    const bbFastL  = bbFastU; // mismos params, banda inferior
    const bbSlowL  = bbSlowU;
    const range    = curHigh - curLow;

    // ── Double BB SHORT (high toca ambas bandas superiores + mecha + bajista) ──
    const wickTop     = curHigh - Math.max(curClose, curOpen);
    const condBBShort = bbFastU && bbSlowU
      && curHigh >= bbFastU.upper && curHigh >= bbSlowU.upper
      && curClose < curOpen
      && range > 0 && (wickTop/range) >= WICK_MIN_PCT/100;

    // ── Double BB LONG (low toca ambas bandas inferiores + mecha inferior + alcista) ──
    const wickBot    = Math.min(curClose, curOpen) - curLow;
    const condBBLong = bbFastL && bbSlowL
      && curLow <= bbFastL.lower && curLow <= bbSlowL.lower
      && curClose > curOpen
      && range > 0 && (wickBot/range) >= WICK_MIN_PCT/100;

    const wantShort = (DIRECTION === 'SHORT' || DIRECTION === 'BOTH') && condBBShort;
    const wantLong  = (DIRECTION === 'LONG'  || DIRECTION === 'BOTH') && condBBLong;

    if (!wantShort && !wantLong) { rejBB++; continue; }

    // ── SMC 1h en el momento ts ──────────────────────────────────────────────
    const smc = calcSMCAtTime(h1Candles, ts, SMC_PIVOT_SIZE, OB_TOLERANCE, curClose);
    if (!smc) { rejSMC++; continue; }

    const { bias, nearOB, recentCHoCH } = smc;

    // Condición SMC: bias alineado + (near OB alineado O CHoCH reciente alineado)
    const smcSupportsShort = bias === 'BEARISH'
      && ((nearOB && nearOB.bias === 'BEARISH') || recentCHoCH.some(b => b.dir === 'BEARISH'));

    const smcSupportsLong  = bias === 'BULLISH'
      && ((nearOB && nearOB.bias === 'BULLISH') || recentCHoCH.some(b => b.dir === 'BULLISH'));

    let side;
    if (isColibri) {
      // Colibrí: BB touch es el único gatillo. SMC es contexto para Claude, no veto.
      side = wantShort ? 'SHORT' : wantLong ? 'LONG' : null;
    } else {
      side = wantShort && smcSupportsShort ? 'SHORT'
           : wantLong  && smcSupportsLong  ? 'LONG'
           : null;
    }

    if (!side) { rejBias++; continue; }

    // ── Ventana de actividad ─────────────────────────────────────────────────
    if (isColibri) {
      const gap = i - winLastCandle;
      if (!winOpen || gap > WIN_GAP || winLastResult === 'SL') {
        // Abrir nueva ventana
        windowId++;
        winOpen = true;
      }
      winLastCandle = i;
    }

    const trade = simulateTrade(raw15m, i, side, CAPITAL);
    if (isColibri) winLastResult = trade.result;
    const obInfo = nearOB ? `OB@${((nearOB.high+nearOB.low)/2).toFixed(2)}` : `CHoCH`;

    // Calcular indicadores extra para el detector snapshot
    const vols15m   = raw15m.slice(i-20, i+1).map(k => parseFloat(k[5]));
    const avgVol15m = vols15m.slice(0,-1).reduce((a,b)=>a+b,0) / (vols15m.length-1);
    const volRatio  = avgVol15m > 0 ? (vols15m.at(-1) / avgVol15m).toFixed(2) : 'N/A';

    const closesRsi = raw15m.slice(Math.max(0, i-20), i+1).map(k => parseFloat(k[4]));
    const rsiVal    = calcRSI(closesRsi);

    const p24Close  = raw15m[i-96] ? parseFloat(raw15m[i-96][4]) : parseFloat(raw15m[0][4]);
    const pump24h   = ((curClose - p24Close) / p24Close * 100).toFixed(1);

    const obZone    = nearOB ? `${nearOB.low.toFixed(3)}-${nearOB.high.toFixed(3)}` : null;
    const chochDir  = recentCHoCH.length ? recentCHoCH.at(-1).dir : null;
    const btcBias   = btcBias4h(ts);

    const dt = new Date(ts).toISOString().slice(0,16).replace('T',' ');
    const detectorSnapshot =
`[ALERT:${side}:BB_SIGNAL]
sym=${SYMBOL} ts=${dt} price=${curClose.toFixed(3)}
rsi15m=${rsiVal?.toFixed(1) ?? 'N/A'} pump24h=${pump24h}% vol=${volRatio}x
bb_${side.toLowerCase()}=TOUCH mecha=${side==='SHORT'?(wickTop/range*100).toFixed(1):(wickBot/range*100).toFixed(1)}%
sym_bias=${bias}${obZone ? `\nob_zone=${obZone}` : ''}${chochDir ? ` choch=${chochDir}` : ''}
btc_4h=${btcBias}`;

    trades.push({
      date: new Date(ts).toISOString().slice(0,10),
      side, bias,
      smcDetail: obInfo,
      _entryIdx: i,
      windowId: isColibri ? windowId : null,
      capitalUsed: CAPITAL,
      detectorSnapshot,
      claudeResponse: '',
      ...trade,
    });
    cumulativePnl += trade.pnl;
    i += trade.candles;
  }

  // ─── Reporte ────────────────────────────────────────────────────────────────
  const total  = trades.length;
  const wins   = trades.filter(t => t.pnl > 0).length;
  const losses = total - wins;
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
 BACKTEST — Pilar 2 | SMC (1h) + Double BB (15m)
 ${SYMBOL} | $${CAPITAL} × ${LEVERAGE}x | ${DAYS} días | dirección: ${DIRECTION}
 SMC: pivot=${SMC_PIVOT_SIZE} | OB tolerancia=${(OB_TOLERANCE*100).toFixed(1)}%
 BB: (${BB_FAST_PER},${BB_FAST_STD} open) & (${BB_SLOW_PER},${BB_SLOW_STD} close) | mecha≥${WICK_MIN_PCT}%
 Salida: TP ±${TP_PCT}% | SL ±${SL_PCT}% | TS act${TS_ACTIVATION}% cb${TS_CALLBACK}% | max 24h
══════════════════════════════════════════════════════════════════════

 SEÑALES RECHAZADAS:
   Sin señal BB 15m:       ${rejBB}
   Sin datos SMC 1h:       ${rejSMC}
   SMC no alineado:        ${rejBias}
   ─────────────────────────
   Trades ejecutados:      ${total}  (${(total/DAYS*30).toFixed(1)}/mes estimado)
   Shorts: ${shorts.length} | Longs: ${longs.length}

 RESULTADOS COMBINADOS:
   Win rate:    ${wr}%  (${wins}W / ${losses}L)
   PnL total:   ${totalPnl>=0?'+':''}$${totalPnl.toFixed(2)}
   PnL/trade:   ${total?(totalPnl/total>=0?'+':'')+'$'+(totalPnl/total).toFixed(2):'N/A'}
   Avg win:     $${avgWin.toFixed(2)}
   Avg loss:    $${avgLoss.toFixed(2)}
   R:R:         ${rr}x
   Expectancy:  ${exp>=0?'+':''}$${exp}/trade
   Salidas:     ${trades.filter(t=>t.result==='TP').length} TP | ${trades.filter(t=>t.result==='SL').length} SL | ${trades.filter(t=>t.result==='TS').length} TS | ${trades.filter(t=>t.result==='MAX_TIME').length} MAX_TIME | ${trades.filter(t=>t.result==='OPEN').length} OPEN${NO_MAX_TIME?' (sin límite)':''}
   Capital fijo: $${CAPITAL.toFixed(2)}/trade × ${LEVERAGE}x
   P&L neto:    ${cumulativePnl >= 0 ? '+' : ''}$${cumulativePnl.toFixed(2)} acumulado
${shorts.length > 0 ? `
 SHORTS (${shorts.length} trades):
   Win rate: ${(shorts.filter(t=>t.pnl>0).length/shorts.length*100).toFixed(1)}% | PnL: ${shorts.reduce((a,t)=>a+t.pnl,0)>=0?'+':''}$${shorts.reduce((a,t)=>a+t.pnl,0).toFixed(2)}` : ''}
${longs.length > 0 ? `
 LONGS (${longs.length} trades):
   Win rate: ${(longs.filter(t=>t.pnl>0).length/longs.length*100).toFixed(1)}% | PnL: ${longs.reduce((a,t)=>a+t.pnl,0)>=0?'+':''}$${longs.reduce((a,t)=>a+t.pnl,0).toFixed(2)}` : ''}

 DETALLE DE TRADES:
 ${'─'.repeat(90)}
 Fecha       Lado   Bias      SMC-Detail         Entry       Capital    PnL        Salida
 ${'─'.repeat(90)}
${trades.map(t =>
  ` ${t.date}  ${(t.side??'').padEnd(5)}  ${(t.bias??'NEUTRAL').padEnd(8)}  ${(t.smcDetail??'').padEnd(18)}` +
  `  $${t.entry.toFixed(3).padStart(8)}  $${t.capitalUsed.toFixed(2).padStart(8)}  ${((t.pnl>=0?'+$':'-$')+Math.abs(t.pnl).toFixed(2)).padEnd(10)}  ${t.result}`
).join('\n')}
══════════════════════════════════════════════════════════════════════
`);

  // ─── Export para frontend ────────────────────────────────────────────────────
  if (EXPORT) {
    const outDir = path.resolve(__dirname, '../../../../../..', 'binance bot', 'binance-front', 'public', 'pilar2');
    fs.mkdirSync(outDir, { recursive: true });

    const isColibri = MODE === 'colibri';

    // Colibrí → export 15m candles | Ojo de Halcón → export 1h candles
    let candlesCsv;
    if (isColibri) {
      const m15Opens  = raw15m.map(k => parseFloat(k[1]));
      const m15Closes = raw15m.map(k => parseFloat(k[4]));
      candlesCsv = ['timestamp,open,high,low,close,volume,bb4_upper,bb4_lower,bb20_upper,bb20_lower',
        ...raw15m.map((k, i) => {
          const bb4  = calcBB(m15Opens.slice(0, i+1),  BB_FAST_PER, BB_FAST_STD);
          const bb20 = calcBB(m15Closes.slice(0, i+1), BB_SLOW_PER, BB_SLOW_STD);
          return [
            parseInt(k[0]), k[1], k[2], k[3], k[4], k[5],
            bb4  ? bb4.upper.toFixed(4)  : '', bb4  ? bb4.lower.toFixed(4)  : '',
            bb20 ? bb20.upper.toFixed(4) : '', bb20 ? bb20.lower.toFixed(4) : '',
          ].join(',');
        })
      ].join('\n');
      fs.writeFileSync(path.join(outDir, `smcbb-${SYMBOL}-15m-candles.csv`), candlesCsv);
    } else {
      const h1Opens  = raw1h.map(k => parseFloat(k[1]));
      const h1Closes = raw1h.map(k => parseFloat(k[4]));
      candlesCsv = ['timestamp,open,high,low,close,volume,bb4_upper,bb4_lower,bb20_upper,bb20_lower',
        ...raw1h.map((k, i) => {
          const bb4  = calcBB(h1Opens.slice(0, i+1),  BB_FAST_PER, BB_FAST_STD);
          const bb20 = calcBB(h1Closes.slice(0, i+1), BB_SLOW_PER, BB_SLOW_STD);
          return [
            parseInt(k[0]), k[1], k[2], k[3], k[4], k[5],
            bb4  ? bb4.upper.toFixed(4)  : '', bb4  ? bb4.lower.toFixed(4)  : '',
            bb20 ? bb20.upper.toFixed(4) : '', bb20 ? bb20.lower.toFixed(4) : '',
          ].join(',');
        })
      ].join('\n');
      fs.writeFileSync(path.join(outDir, `smcbb-${SYMBOL}-1h-candles.csv`), candlesCsv);
    }

    // SMC completo sobre todo el dataset para visualización de OBs y breaks
    const fullPivots = smcDetectPivots(h1Candles, SMC_PIVOT_SIZE);
    const fullOBs    = smcDetectOrderBlocks(h1Candles, fullPivots);
    const fullBreaks = smcDetectStructureBreaks(fullPivots);

    // Trades JSON con timestamps
    const exportTrades = trades.map((t, idx) => {
      const entryTs = parseInt(raw15m[t._entryIdx]?.[0] ?? 0);
      const exitTs  = parseInt(raw15m[Math.min(t._entryIdx + t.candles, raw15m.length-1)]?.[0] ?? 0);
      const tpPrice = t.side === 'SHORT' ? t.entry*(1-TP_PCT/100) : t.entry*(1+TP_PCT/100);
      const slPrice = t.side === 'SHORT' ? t.entry*(1+SL_PCT/100) : t.entry*(1-SL_PCT/100);
      const MAINT = 0.004;
      const liqDistancePct = parseFloat(((1 - MAINT) / LEVERAGE * 100).toFixed(2));
      const liqPrice = t.side === 'SHORT'
        ? parseFloat((t.entry * (1 + (1 - MAINT) / LEVERAGE)).toFixed(3))
        : parseFloat((t.entry * (1 - (1 - MAINT) / LEVERAGE)).toFixed(3));
      return {
        id: idx + 1,
        direction: t.side,
        bias: t.bias,
        smcDetail: t.smcDetail,
        entryTime:  Math.floor(entryTs / 1000),
        entryPrice: t.entry,
        exitTime:   Math.floor(exitTs / 1000),
        exitPrice:  t.exit,
        tpPrice, slPrice, liqPrice, liqDistancePct,
        result: t.result,
        pnl: parseFloat(t.pnl.toFixed(2)),
        win: t.pnl > 0,
        capitalUsed: parseFloat(t.capitalUsed.toFixed(2)),
        detectorSnapshot: t.detectorSnapshot || '',
        claudeResponse:   t.claudeResponse   || '',
      };
    });

    const tradesFile = isColibri ? `smcbb-${SYMBOL}-colibri-simple-trades.json` : `smcbb-${SYMBOL}-trades.json`;
    const exportJson = {
      symbol: SYMBOL, mode: MODE,
      generatedAt: Date.now(),
      params: { tp: TP_PCT, sl: SL_PCT, leverage: LEVERAGE, capital: CAPITAL, maxCandles: MAX_CANDLES },
      trades: exportTrades,
      orderBlocks: fullOBs.map(ob => ({
        high: ob.high, low: ob.low, bias: ob.bias,
        ts:            Math.floor(ob.ts / 1000),
        invalidatedAt: ob.invalidatedAt ? Math.floor(ob.invalidatedAt / 1000) : null,
      })),
      structureBreaks: fullBreaks.map(sb => ({
        type: sb.type, direction: sb.dir, price: sb.price,
        ts: Math.floor(sb.ts / 1000),
      })),
    };
    fs.writeFileSync(path.join(outDir, tradesFile), JSON.stringify(exportJson, null, 2));
    console.log(`\n✅ Exportado: ${tradesFile} + ${isColibri ? '15m' : '1h'}-candles.csv → ${outDir}`);

    if (POPULATE) {
      console.log('\n⚙️  Corriendo populate-claude-responses...\n');
      const { execSync } = require('child_process');
      const populateScript = path.join(__dirname, 'populate-claude-responses.cjs');
      const modeFlag = isColibri ? ' --mode=colibri' : '';
      execSync(`node "${populateScript}" --symbol=${SYMBOL}${modeFlag}`, { stdio: 'inherit' });
    }
  }
}

main().catch(e => { console.error('[ERROR]', e.message); process.exit(1); });
