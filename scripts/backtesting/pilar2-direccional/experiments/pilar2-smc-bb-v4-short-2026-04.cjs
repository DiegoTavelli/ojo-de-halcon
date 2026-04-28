'use strict';
/**
 * pilar2-smc-bb-v4-short-2026-04.cjs
 * Backtest Pilar 2 SHORT — SMC (1h) + Double BB (15m) + Regime Filter
 *
 * Hipótesis central:
 *   El modelo SMC+BB funciona en CORRECCIONES ORDENADAS (WR ~58%) pero falla
 *   en CRASHES DE PÁNICO (WR ~39-49%). La diferencia: en el pánico el ATR explota
 *   >2x el promedio histórico y los OBs se invalidan al instante.
 *
 * Mejoras v4 vs v3:
 *   1. ATR Regime Filter — si ATR 1h actual > ATR_PANIC_MULT × ATR 50-período avg → skip
 *      Distingue corrección ordenada (ATR elevado pero estable) de pánico (ATR disparado)
 *   2. RSI overbought 15m — RSI ≥ RSI_ENTRY en el momento de la señal (confirma sobrecompra)
 *   3. Pump 24h ≥ PUMP_24H% — confirma que estamos shorteando un pump real, no un dip
 *   4. OR lógico OB/CHoCH (vuelve a V1) — OB bajista OR CHoCH bearish reciente
 *      V3 usó OB obligatorio que redujo WR; OR da más señales a precio razonable
 *   5. Cooldown 4 velas (heredado de V3)
 *   6. Volumen mínimo (heredado de V3, umbral 1.0x)
 *   7. BTC 4h bias eliminado — en 2022/2023 correcciones BTC también cae; el filtro BTC
 *      descartaba operaciones válidas porque BTC y SOL caen juntos en corrección real
 *
 * Parámetros clave:
 *   --atr-mult=2.0     Multiplicador ATR para detectar pánico (default 2.0)
 *   --atr-period=50    Período de ATR promedio de referencia (default 50 velas 1h)
 *   --rsi-entry=72     RSI mínimo en 15m para considerar sobrecompra (default 72)
 *   --pump-24h=8       Pump mínimo 24h % (default 8%)
 *   --to=YYYY-MM-DD    Fecha límite del backtest (default: hoy)
 *
 * Uso:
 *   node pilar2-smc-bb-v4-short-2026-04.cjs [--symbol=SOLUSDT] [--days=365]
 *   node pilar2-smc-bb-v4-short-2026-04.cjs --symbol=SOLUSDT --days=730 --to=2023-12-31
 *   node pilar2-smc-bb-v4-short-2026-04.cjs --symbol=SOLUSDT --days=180 --atr-mult=1.8
 */

const https = require('https');
const path  = require('path');
const fs    = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── Parámetros ───────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);
const SYMBOL    = args.symbol    || 'SOLUSDT';
const CAPITAL   = parseFloat(args.capital   || 200);
const LEVERAGE  = parseFloat(args.leverage  || 7);
const DAYS      = parseInt(args.days        || 365);
const EXPORT    = 'export' in args;
const END_TS    = args.to ? new Date(args.to).getTime() : Date.now();

// SMC (1h)
const SMC_PIVOT_SIZE = parseInt(args['smc-pivot']    || 5);
const OB_TOLERANCE   = parseFloat(args['ob-tol']     || 0.01);

// Double BB (15m)
const BB_FAST_PER  = parseInt(args['bb-fast-per']    || 4);
const BB_FAST_STD  = parseFloat(args['bb-fast-std']  || 4);
const BB_SLOW_PER  = parseInt(args['bb-slow-per']    || 20);
const BB_SLOW_STD  = parseFloat(args['bb-slow-std']  || 2);
const WICK_MIN_PCT = parseFloat(args['wick-min']     || 0.2);

// Filtros v4
const ATR_PANIC_MULT  = parseFloat(args['atr-mult']  || 2.0);  // ATR > 2x avg → pánico, skip
const ATR_PERIOD      = parseInt(args['atr-period']  || 50);    // períodos para ATR avg (1h)
const RSI_ENTRY       = parseFloat(args['rsi-entry'] || 72);    // RSI 15m mínimo
const PUMP_24H        = parseFloat(args['pump-24h']  || 8);     // pump 24h mínimo %
const COOLDOWN_CANDLES = parseInt(args['cooldown']   || 4);     // velas 15m entre trades
const VOL_MULT        = parseFloat(args['vol-mult']  || 1.0);   // volumen vs avg 10 velas

// Salidas
const TP_PCT        = parseFloat(args['tp']          || 4);
const SL_PCT        = parseFloat(args['sl']          || 2);
const TS_ACTIVATION = parseFloat(args['ts-act']      || 2);
const TS_CALLBACK   = parseFloat(args['ts-cb']       || 1.5);
const MAX_CANDLES   = parseInt(args['max-candles']   || 96);   // 24h en 15m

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
  const msPerCandle = interval === '4h' ? 14400000 : interval === '1h' ? 3600000 : 900000;
  const total   = Math.ceil(days * 86400000 / msPerCandle);
  const batches = Math.ceil(total / 1000);
  let all = [], endTime = END_TS;
  process.stdout.write(`  [${interval}] ${total} velas en ${batches} lotes...\n`);
  for (let b = 0; b < batches; b++) {
    let url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1000&endTime=${endTime}`;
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

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcBB(values, period, stdMult) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean  = slice.reduce((a,b) => a+b, 0) / period;
  const std   = Math.sqrt(slice.reduce((a,b) => a+(b-mean)**2, 0) / period);
  return { upper: mean + stdMult*std, lower: mean - stdMult*std };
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
    ag = (ag*(period-1) + Math.max(d,0)) / period;
    al = (al*(period-1) + Math.max(-d,0)) / period;
  }
  return al === 0 ? 100 : 100 - 100/(1 + ag/al);
}

/** Calcula ATR Wilder 14 sobre velas 1h. Devuelve array de ATR, último = ATR actual. */
function calcATRSeries(h1Candles, period = 14) {
  if (h1Candles.length < period + 1) return [];
  const trs = [];
  for (let i = 1; i < h1Candles.length; i++) {
    const high = h1Candles[i].h, low = h1Candles[i].l, prevClose = h1Candles[i-1].c;
    trs.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  // Wilder smoothing
  let atr = trs.slice(0, period).reduce((a,b) => a+b, 0) / period;
  const series = [atr];
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    series.push(atr);
  }
  return series; // length = h1Candles.length - period
}

/**
 * Dado un timestamp (15m), devuelve el ATR actual (última vela 1h) y
 * el ATR promedio de las últimas ATR_PERIOD velas 1h como referencia.
 * Si ATR_current > ATR_avg × ATR_PANIC_MULT → mercado en pánico.
 */
function calcATRRegime(h1Candles, ts, atrSeries) {
  // Cuántas velas 1h hay antes de ts
  const nBefore = h1Candles.filter(c => c.ts < ts).length;
  // atrSeries tiene length = h1Candles.length - 14; índice = nBefore - 14 - 1
  const atrIdx = nBefore - 14 - 1;
  if (atrIdx < ATR_PERIOD) return { atrCurrent: null, atrAvg: null, isPanic: false };

  const atrCurrent = atrSeries[atrIdx];
  const atrAvg = atrSeries.slice(atrIdx - ATR_PERIOD, atrIdx).reduce((a,b) => a+b, 0) / ATR_PERIOD;
  const isPanic = atrCurrent > atrAvg * ATR_PANIC_MULT;
  return { atrCurrent, atrAvg, isPanic };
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
    const trendCtx = smcTrendContext(pivots);
    pivots.push({ level: value, type, label, trendCtx, idx: i, ts: candles[i].ts });
    prevLeg = curLeg;
  }
  return pivots;
}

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
  for (let i = structureBreaks.length - 1; i >= 0; i--) {
    if (structureBreaks[i].type === 'CHoCH') return structureBreaks[i].dir;
  }
  const recent = structureBreaks.slice(-4);
  let bull = 0, bear = 0;
  for (const sb of recent) {
    if (sb.dir === 'BULLISH') bull++;
    else bear++;
  }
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
  const pivots       = smcDetectPivots(relevant, pivotSize);
  const obs          = smcDetectOrderBlocks(relevant, pivots);
  const breaks       = smcDetectStructureBreaks(pivots);
  const bias         = smcCurrentBias(pivots, breaks);
  const recentCHoCH  = breaks.slice(-3).filter(b => b.type === 'CHoCH');
  const nearOB       = smcNearOB(price, obs, obTolerance, ts);
  return { bias, obs, breaks, recentCHoCH, nearOB, pivots };
}

// ─── Simulación SHORT ─────────────────────────────────────────────────────────
function simulateTrade(candles15m, entryIdx, capital) {
  const entry    = parseFloat(candles15m[entryIdx][4]);
  const notional = capital * LEVERAGE;
  const slPrice  = entry * (1 + SL_PCT / 100);
  const tpPrice  = entry * (1 - TP_PCT / 100);
  let tsActive = false, tsPeak = entry;

  for (let i = entryIdx + 1; i < candles15m.length && i <= entryIdx + MAX_CANDLES; i++) {
    const low   = parseFloat(candles15m[i][3]);
    const high  = parseFloat(candles15m[i][2]);
    const close = parseFloat(candles15m[i][4]);

    if (high >= slPrice) {
      return { result:'SL', pnl:(entry-slPrice)/entry*notional, candles:i-entryIdx, entry, exitPrice:slPrice };
    }
    if (low <= tpPrice) {
      return { result:'TP', pnl:(entry-tpPrice)/entry*notional, candles:i-entryIdx, entry, exitPrice:tpPrice };
    }
    const profit = (entry - close) / entry * 100;
    if (profit >= TS_ACTIVATION) tsActive = true;
    if (tsActive) {
      if (close < tsPeak) tsPeak = close;
      const tsStop = tsPeak * (1 + TS_CALLBACK / 100);
      if (high >= tsStop) {
        return { result:'TS', pnl:(entry-tsStop)/entry*notional, candles:i-entryIdx, entry, exitPrice:tsStop };
      }
    }
  }
  const exitClose = parseFloat(candles15m[Math.min(entryIdx+MAX_CANDLES, candles15m.length-1)][4]);
  return { result:'MAX_TIME', pnl:(entry-exitClose)/entry*notional, candles:MAX_CANDLES, entry, exitPrice:exitClose };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const dateStr = new Date(END_TS).toISOString().slice(0, 10);
  console.log(`\nDescargando ${SYMBOL} — ${DAYS} días hasta ${dateStr}...\n`);

  const [raw15m, raw1h] = await Promise.all([
    fetchAllKlines(SYMBOL, '15m', DAYS),
    fetchAllKlines(SYMBOL, '1h',  DAYS),
  ]);
  console.log(`  15m: ${raw15m.length} velas | 1h: ${raw1h.length} velas\n`);

  const h1Candles = raw1h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]),
    l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));

  // Pre-calcular serie ATR 1h completa (Wilder 14)
  const atrSeries = calcATRSeries(h1Candles, 14);

  const WARMUP = 100;
  const trades = [];
  let rejBB = 0, rejRSI = 0, rejPump = 0, rejVol = 0, rejSMC = 0, rejBias = 0, rejATR = 0;
  let runningCapital = CAPITAL;
  let lastTradeEndIdx = -1;

  for (let i = WARMUP; i < raw15m.length - 1; i++) {
    const ts      = parseInt(raw15m[i][0]);
    const closes  = raw15m.slice(i-30, i+1).map(k => parseFloat(k[4]));
    const opens   = raw15m.slice(i-30, i+1).map(k => parseFloat(k[1]));
    const highs   = raw15m.slice(i-30, i+1).map(k => parseFloat(k[2]));
    const lows    = raw15m.slice(i-30, i+1).map(k => parseFloat(k[3]));
    const vols    = raw15m.slice(i-10, i+1).map(k => parseFloat(k[5]));

    const curClose = closes.at(-1);
    const curOpen  = opens.at(-1);
    const curHigh  = highs.at(-1);
    const curLow   = lows.at(-1);
    const curVol   = vols.at(-1);

    // ── 1. Filtro Double BB 15m ───────────────────────────────────────────────
    const bbFastU = calcBB(opens.slice(0,-1),  BB_FAST_PER, BB_FAST_STD);
    const bbSlowU = calcBB(closes.slice(0,-1), BB_SLOW_PER, BB_SLOW_STD);
    const range   = curHigh - curLow;
    const wickTop = curHigh - Math.max(curClose, curOpen);
    const condBB  = bbFastU && bbSlowU
      && curHigh >= bbFastU.upper && curHigh >= bbSlowU.upper
      && curClose < curOpen
      && range > 0 && (wickTop / range) >= WICK_MIN_PCT / 100;
    if (!condBB) { rejBB++; continue; }

    // ── 2. Filtro RSI 15m ─────────────────────────────────────────────────────
    const rsi = calcRSI(closes);
    if (!rsi || rsi < RSI_ENTRY) { rejRSI++; continue; }

    // ── 3. Filtro Pump 24h ────────────────────────────────────────────────────
    const p24Candle = raw15m[i - 96];
    const p24 = p24Candle ? parseFloat(p24Candle[4]) : parseFloat(raw15m[0][4]);
    const pump24h = (curClose - p24) / p24 * 100;
    if (pump24h < PUMP_24H) { rejPump++; continue; }

    // ── 4. Cooldown ───────────────────────────────────────────────────────────
    if (i - lastTradeEndIdx < COOLDOWN_CANDLES) continue;

    // ── 5. Volumen ────────────────────────────────────────────────────────────
    const avgVol = vols.slice(0, -1).reduce((a, b) => a + b, 0) / (vols.length - 1);
    if (curVol < avgVol * VOL_MULT) { rejVol++; continue; }

    // ── 6. ATR Regime Filter ──────────────────────────────────────────────────
    // Si ATR actual > ATR_PANIC_MULT × ATR promedio 50h → mercado en pánico → skip
    const { atrCurrent, atrAvg, isPanic } = calcATRRegime(h1Candles, ts, atrSeries);
    if (isPanic) { rejATR++; continue; }

    // ── 7. SMC 1h (OR: OB bajista activo OR CHoCH bearish reciente) ───────────
    const smc = calcSMCAtTime(h1Candles, ts, SMC_PIVOT_SIZE, OB_TOLERANCE, curClose);
    if (!smc) { rejSMC++; continue; }
    const { bias, nearOB, recentCHoCH } = smc;

    const hasBearOB    = nearOB && nearOB.bias === 'BEARISH';
    const hasBearCHoCH = recentCHoCH.some(b => b.dir === 'BEARISH');
    const smcOK        = bias === 'BEARISH' && (hasBearOB || hasBearCHoCH);
    if (!smcOK) { rejBias++; continue; }

    // ── ENTRADA ───────────────────────────────────────────────────────────────
    const smcDetail = hasBearOB
      ? `OB@${((nearOB.high+nearOB.low)/2).toFixed(2)}`
      : `CHoCH@${recentCHoCH.at(-1).price.toFixed(2)}`;

    const trade = simulateTrade(raw15m, i, runningCapital);
    trades.push({
      id: trades.length + 1,
      date: new Date(ts).toISOString().slice(0, 16).replace('T', ' '),
      rsi: rsi.toFixed(1),
      pump: pump24h.toFixed(1),
      atrRatio: atrCurrent && atrAvg ? (atrCurrent/atrAvg).toFixed(2) : 'N/A',
      smcDetail,
      capitalUsed: runningCapital,
      _entryIdx: i,
      ...trade,
    });
    runningCapital  = Math.max(runningCapital + trade.pnl, 1);
    lastTradeEndIdx = i + trade.candles;
    i += trade.candles;
  }

  // ─── Reporte ────────────────────────────────────────────────────────────────
  const total  = trades.length;
  const wins   = trades.filter(t => t.pnl > 0).length;
  const losses = total - wins;
  const totalPnl = trades.reduce((a,t) => a+t.pnl, 0);
  const avgWin   = wins   ? trades.filter(t=>t.pnl>0).reduce((a,t)=>a+t.pnl,0)/wins   : 0;
  const avgLoss  = losses ? Math.abs(trades.filter(t=>t.pnl<=0).reduce((a,t)=>a+t.pnl,0)/losses) : 0;
  const wr       = total  ? (wins/total*100).toFixed(1) : '0';
  const rrRatio  = avgLoss > 0 ? (avgWin/avgLoss).toFixed(2) : '∞';
  const exp      = total  ? ((wins/total*avgWin)-(losses/total*avgLoss)).toFixed(2) : '0';

  console.log(`
══════════════════════════════════════════════════════════════════════
 BACKTEST v4 SHORT — SMC+BB + ATR Regime Filter
 ${SYMBOL} | $${CAPITAL} × ${LEVERAGE}x | ${DAYS} días hasta ${dateStr}
 ─────────────────────────────────────────────────────────────────────
 Entrada: BB(${BB_FAST_PER},${BB_FAST_STD} open) & BB(${BB_SLOW_PER},${BB_SLOW_STD} close) + mecha≥${WICK_MIN_PCT}%
          + RSI≥${RSI_ENTRY} + pump24h≥${PUMP_24H}% + vol≥${VOL_MULT}x avg
          + ATR régimen: skip si ATR>${ATR_PANIC_MULT}x avg-${ATR_PERIOD}h
          + SMC 1h: bias BEARISH + (OB bajista OR CHoCH bearish)
 Salida:  TP -${TP_PCT}% | SL +${SL_PCT}% | TS act${TS_ACTIVATION}% cb${TS_CALLBACK}% | max 24h
══════════════════════════════════════════════════════════════════════

 SEÑALES RECHAZADAS (embudo de filtros):
   Sin señal BB 15m:         ${rejBB}
   RSI < ${RSI_ENTRY}:              ${rejRSI}
   Pump < ${PUMP_24H}%:             ${rejPump}
   Volumen insuficiente:     ${rejVol}
   ATR pánico (>${ATR_PANIC_MULT}x avg):    ${rejATR}
   Sin datos SMC:            ${rejSMC}
   SMC sin señal bajista:    ${rejBias}
   ──────────────────────────
   Trades ejecutados:        ${total}  (${total > 0 ? (total/DAYS*30).toFixed(1) : '0'}/mes estimado)

 RESULTADOS:
   Win rate:    ${wr}%  (${wins}W / ${losses}L)
   PnL total:   ${totalPnl>=0?'+':''}$${totalPnl.toFixed(2)}
   PnL/trade:   ${total?(totalPnl/total>=0?'+':'')+'$'+(totalPnl/total).toFixed(2):'N/A'}
   Avg win:     $${avgWin.toFixed(2)}
   Avg loss:    $${avgLoss.toFixed(2)}
   R:R:         ${rrRatio}x
   Expectancy:  ${exp>=0?'+':''}$${exp}/trade
   Salidas:     ${trades.filter(t=>t.result==='TP').length} TP | ${trades.filter(t=>t.result==='SL').length} SL | ${trades.filter(t=>t.result==='TS').length} TS | ${trades.filter(t=>t.result==='MAX_TIME').length} MAX_TIME
   Capital:     $${CAPITAL.toFixed(2)} → $${runningCapital.toFixed(2)} (${runningCapital>=CAPITAL?'+':''}${((runningCapital/CAPITAL-1)*100).toFixed(1)}%)

 DETALLE DE TRADES:
 ${'─'.repeat(100)}
 #    Fecha              RSI    Pump     ATR-R  SMC-Detail          Entry       Capital    PnL        Salida
 ${'─'.repeat(100)}
${trades.map(t =>
  ` #${String(t.id).padStart(2)}  ${t.date}  ${t.rsi.padStart(5)}  ${(t.pump+'%').padStart(6)}  ` +
  `${t.atrRatio.padStart(5)}x  ${t.smcDetail.padEnd(18)}  $${t.entry.toFixed(3).padStart(9)}` +
  `  $${t.capitalUsed.toFixed(2).padStart(8)}  ${((t.pnl>=0?'+$':'-$')+Math.abs(t.pnl).toFixed(2)).padEnd(10)}  ${t.result}`
).join('\n')}
══════════════════════════════════════════════════════════════════════
`);

  // ─── Export ───────────────────────────────────────────────────────────────────
  if (EXPORT) {
    const outDir = path.resolve(__dirname, '../../../../../..', 'binance bot', 'binance-front', 'public', 'pilar2');
    fs.mkdirSync(outDir, { recursive: true });

    const h1Opens  = raw1h.map(k => parseFloat(k[1]));
    const h1Closes = raw1h.map(k => parseFloat(k[4]));

    const candlesCsv = ['timestamp,open,high,low,close,volume,bb4_upper,bb4_lower,bb20_upper,bb20_lower',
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
    fs.writeFileSync(path.join(outDir, `${SYMBOL.toLowerCase()}-candles.csv`), candlesCsv);

    // Trades JSON para frontend
    const tradesJson = JSON.stringify(trades.map(t => ({
      id: t.id,
      date: t.date,
      side: 'SHORT',
      entry: t.entry,
      exitPrice: t.exitPrice,
      result: t.result,
      pnl: parseFloat(t.pnl.toFixed(2)),
      capitalUsed: parseFloat(t.capitalUsed.toFixed(2)),
      rsi: parseFloat(t.rsi),
      pump: parseFloat(t.pump),
      smcDetail: t.smcDetail,
    })), null, 2);
    fs.writeFileSync(path.join(outDir, `${SYMBOL.toLowerCase()}-trades-v4.json`), tradesJson);
    console.log(`\n  Exportado → ${outDir}`);
  }
}

main().catch(e => { console.error('[ERROR]', e.message); process.exit(1); });
