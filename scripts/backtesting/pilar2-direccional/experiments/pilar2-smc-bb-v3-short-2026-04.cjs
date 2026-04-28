'use strict';
/**
 * pilar2-smc-bb-v3-short-2026-04.cjs
 * Backtest Pilar 2 SHORT mejorado — SMC (1h) + Double BB (15m)
 *
 * Mejoras v3 vs v1:
 *   1. Filtro BTC 4h bias — solo shortear si BTC estructura bajista en 4h
 *   2. Cooldown — mínimo 4 velas 15m (1h) entre trades del mismo lado
 *   3. Volumen — vela de señal debe superar promedio últimas 10 velas
 *   4. OB obligatorio — se elimina OR con CHoCH solo; se requiere OB BEARISH confirmado
 *   5. TP dinámico — target en próximo soporte SMC bajo el entry (OB alcista o pivot HL/LL)
 *                    fallback al TP_PCT fijo si no hay nivel dentro del rango
 *
 * Uso:
 *   node pilar2-smc-bb-v3-short-2026-04.cjs [--symbol=SOLUSDT] [--days=365]
 *   node pilar2-smc-bb-v3-short-2026-04.cjs --symbol=SOLUSDT --tp=4 --sl=2 --capital=200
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
const DIRECTION   = 'SHORT'; // v3 enfocado en SHORT
const EXPORT      = 'export' in args;

// SMC (1h)
const SMC_PIVOT_SIZE = parseInt(args['smc-pivot']    || 5);
const OB_TOLERANCE   = parseFloat(args['ob-tol']     || 0.01);

// Double BB (15m)
const BB_FAST_PER  = parseInt(args['bb-fast-per']    || 4);
const BB_FAST_STD  = parseFloat(args['bb-fast-std']  || 4);
const BB_SLOW_PER  = parseInt(args['bb-slow-per']    || 20);
const BB_SLOW_STD  = parseFloat(args['bb-slow-std']  || 2);
const WICK_MIN_PCT = parseFloat(args['wick-min']     || 0.2);

// Salidas
const TP_PCT        = parseFloat(args['tp']          || 4);   // fallback si no hay nivel SMC
const SL_PCT        = parseFloat(args['sl']          || 2);
const TS_ACTIVATION = parseFloat(args['ts-act']      || 2);
const TS_CALLBACK   = parseFloat(args['ts-cb']       || 1.5);
const MAX_CANDLES   = parseInt(args['max-candles']   || 96);  // 24h en 15m

// Filtros v3
const COOLDOWN_CANDLES = parseInt(args['cooldown']   || 4);   // velas 15m entre trades
const VOL_MULT         = parseFloat(args['vol-mult'] || 1.0); // volumen mín vs promedio 10v
const TP_MIN_PCT       = parseFloat(args['tp-min']   || 1.5); // TP dinámico mínimo
const TP_MAX_PCT       = parseFloat(args['tp-max']   || 8.0); // TP dinámico máximo
const MIN_RR           = parseFloat(args['min-rr']   || 1.5); // R:R mínimo para entrar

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
  const msPerCandle = interval === '1h' ? 3600000 : 900000;
  const total   = Math.ceil(days * 86400000 / msPerCandle);
  const batches = Math.ceil(total / 1000);
  let all = [], endTime = null;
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

// ─── Mejora 1: Bias BTC 4h ────────────────────────────────────────────────────
// Devuelve 'BULLISH' | 'BEARISH' | null para BTC en 4h en el momento ts.
function calcBtcBiasAtTime(btc4hCandles, ts) {
  const relevant = btc4hCandles.filter(c => c.ts < ts);
  if (relevant.length < SMC_PIVOT_SIZE * 2 + 1) return null;
  const pivots = smcDetectPivots(relevant, SMC_PIVOT_SIZE);
  const breaks = smcDetectStructureBreaks(pivots);
  return smcCurrentBias(pivots, breaks);
}

// ─── Mejora 5: TP dinámico por nivel SMC ─────────────────────────────────────
// Para SHORT: busca el soporte más cercano bajo el entry dentro del rango [min, max]%.
// Candidatos: OBs alcistas activos + pivots HL/LL recientes.
// Si no hay nivel válido, devuelve el TP fijo (fallbackPct).
function calcDynamicTP(entryPrice, smc) {
  const minTP = entryPrice * (1 - TP_MAX_PCT / 100); // no más de TP_MAX_PCT abajo
  const maxTP = entryPrice * (1 - TP_MIN_PCT / 100); // al menos TP_MIN_PCT abajo

  const candidates = [];

  // OBs alcistas activos (son soportes debajo del entry)
  for (const ob of smc.obs) {
    if (ob.bias !== 'BULLISH') continue;
    if (ob.invalidatedAt) continue;
    const mid = (ob.high + ob.low) / 2;
    if (mid >= minTP && mid <= maxTP) candidates.push(mid);
  }

  // Pivots recientes tipo 'low' (HL/LL son soportes)
  const recentPivots = smc.pivots || [];
  for (const p of recentPivots) {
    if (p.type !== 'low') continue;
    if (p.level >= minTP && p.level <= maxTP) candidates.push(p.level);
  }

  if (candidates.length === 0) return entryPrice * (1 - TP_PCT / 100); // fallback fijo

  // El soporte más cercano al entry (más alto de los candidatos)
  candidates.sort((a, b) => b - a);
  return candidates[0];
}

// ─── Simulación ───────────────────────────────────────────────────────────────
function simulateTrade(candles15m, entryIdx, side, capital, tpPrice, slPrice) {
  const entry    = parseFloat(candles15m[entryIdx][4]);
  const notional = capital * LEVERAGE;
  // slPrice puede ser dinámico (techo del OB) o fijo porcentual como fallback
  if (!slPrice) slPrice = entry * (1 + SL_PCT / 100);
  let tsActive = false, tsPeak = entry;

  for (let i = entryIdx + 1; i < candles15m.length && i <= entryIdx + MAX_CANDLES; i++) {
    const low   = parseFloat(candles15m[i][3]);
    const high  = parseFloat(candles15m[i][2]);
    const close = parseFloat(candles15m[i][4]);

    if (side === 'SHORT') {
      if (high >= slPrice) {
        const slPnl = (entry - slPrice) / entry * notional;
        return { result:'SL', pnl:slPnl, candles:i-entryIdx, entry, exit:slPrice };
      }

      if (low <= tpPrice) {
        const tpPnl = (entry - tpPrice) / entry * notional;
        return { result:'TP', pnl:tpPnl, candles:i-entryIdx, entry, exit:tpPrice };
      }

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
  const exitClose = parseFloat(candles15m[Math.min(entryIdx+MAX_CANDLES, candles15m.length-1)][4]);
  const pnl = side === 'SHORT'
    ? (entry - exitClose) / entry * notional
    : (exitClose - entry) / entry * notional;
  return { result:'MAX_TIME', pnl, candles:MAX_CANDLES, entry, exit:exitClose };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\nDescargando ${SYMBOL} — ${DAYS} días + BTC 4h para filtro de bias...\n`);
  const [raw15m, raw1h, rawBtc4h] = await Promise.all([
    fetchAllKlines(SYMBOL, '15m', DAYS),
    fetchAllKlines(SYMBOL, '1h',  DAYS),
    fetchAllKlines('BTCUSDT', '4h', DAYS),
  ]);
  console.log(`  15m: ${raw15m.length} velas | 1h: ${raw1h.length} velas | BTC 4h: ${rawBtc4h.length} velas\n`);

  const h1Candles = raw1h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]),
    l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));

  const btc4hCandles = rawBtc4h.map(k => ({
    o: parseFloat(k[1]), h: parseFloat(k[2]),
    l: parseFloat(k[3]), c: parseFloat(k[4]),
    ts: parseInt(k[0]),
  }));

  const WARMUP = 100;
  const trades = [];
  let rejBB = 0, rejSMC = 0, rejBias = 0, rejBTC = 0, rejVol = 0;
  let runningCapital = CAPITAL;
  let lastTradeEndIdx = -1; // para cooldown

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

    const bbFastU = calcBB(opens.slice(0,-1),  BB_FAST_PER, BB_FAST_STD);
    const bbSlowU = calcBB(closes.slice(0,-1), BB_SLOW_PER, BB_SLOW_STD);
    const range   = curHigh - curLow;

    // ── Filtro BB 15m ────────────────────────────────────────────────────────
    const wickTop    = curHigh - Math.max(curClose, curOpen);
    const condBBShort = bbFastU && bbSlowU
      && curHigh >= bbFastU.upper && curHigh >= bbSlowU.upper
      && curClose < curOpen
      && range > 0 && (wickTop / range) >= WICK_MIN_PCT / 100;

    if (!condBBShort) { rejBB++; continue; }

    // ── Mejora 2: Cooldown ───────────────────────────────────────────────────
    if (i - lastTradeEndIdx < COOLDOWN_CANDLES) continue;

    // ── Mejora 3: Volumen ────────────────────────────────────────────────────
    const avgVol = vols.slice(0, -1).reduce((a, b) => a + b, 0) / (vols.length - 1);
    if (curVol < avgVol * VOL_MULT) { rejVol++; continue; }

    // ── SMC 1h en el momento ts ──────────────────────────────────────────────
    const smc = calcSMCAtTime(h1Candles, ts, SMC_PIVOT_SIZE, OB_TOLERANCE, curClose);
    if (!smc) { rejSMC++; continue; }

    const { bias, nearOB } = smc;

    // ── Mejora 4: OB bajista obligatorio (elimina OR con CHoCH solo) ─────────
    const smcSupportsShort = bias === 'BEARISH' && nearOB && nearOB.bias === 'BEARISH';
    if (!smcSupportsShort) { rejBias++; continue; }

    // ── Mejora 1: Filtro BTC 4h ──────────────────────────────────────────────
    const btcBias = calcBtcBiasAtTime(btc4hCandles, ts);
    if (btcBias !== 'BEARISH') { rejBTC++; continue; }

    // ── Mejora 5: TP dinámico ────────────────────────────────────────────────
    // Pasar pivots en smc para buscar soportes SMC activos
    const smcWithPivots = { ...smc, pivots: smcDetectPivots(
      h1Candles.filter(c => c.ts < ts), SMC_PIVOT_SIZE
    )};
    const tpPrice = calcDynamicTP(curClose, smcWithPivots);
    const tpPct   = (curClose - tpPrice) / curClose * 100;
    const rr      = tpPct / SL_PCT;

    // Filtro R:R mínimo — TP dinámico debe justificar el SL fijo
    if (rr < MIN_RR) { rejBias++; continue; }

    const side  = 'SHORT';
    const trade = simulateTrade(raw15m, i, side, runningCapital, tpPrice, null);
    const obInfo = `OB@${((nearOB.high+nearOB.low)/2).toFixed(2)} TP→${tpPct}%`;
    trades.push({
      date: new Date(ts).toISOString().slice(0,10),
      side, bias,
      smcDetail: obInfo,
      _entryIdx: i,
      capitalUsed: runningCapital,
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
 BACKTEST v3 SHORT — SMC (1h) + Double BB (15m) + BTC 4h filter
 ${SYMBOL} | $${CAPITAL} × ${LEVERAGE}x | ${DAYS} días
 SMC: pivot=${SMC_PIVOT_SIZE} | OB tolerancia=${(OB_TOLERANCE*100).toFixed(1)}% | OB obligatorio
 BB: (${BB_FAST_PER},${BB_FAST_STD} open) & (${BB_SLOW_PER},${BB_SLOW_STD} close) | mecha≥${WICK_MIN_PCT}%
 Filtros: BTC 4h BEARISH | cooldown=${COOLDOWN_CANDLES}v | vol≥${VOL_MULT}x avg | TP dinámico SMC [${TP_MIN_PCT}%–${TP_MAX_PCT}%]
 Salida: TP ±${TP_PCT}% | SL ±${SL_PCT}% | TS act${TS_ACTIVATION}% cb${TS_CALLBACK}% | max 24h
══════════════════════════════════════════════════════════════════════

 SEÑALES RECHAZADAS:
   Sin señal BB 15m:       ${rejBB}
   Volumen insuficiente:   ${rejVol}
   Sin datos SMC 1h:       ${rejSMC}
   SMC sin OB bajista:     ${rejBias}
   BTC 4h no bajista:      ${rejBTC}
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
   Salidas:     ${trades.filter(t=>t.result==='TP').length} TP | ${trades.filter(t=>t.result==='SL').length} SL | ${trades.filter(t=>t.result==='TS').length} TS | ${trades.filter(t=>t.result==='MAX_TIME').length} MAX_TIME
   Capital:     $${CAPITAL.toFixed(2)} → $${runningCapital.toFixed(2)} (${runningCapital >= CAPITAL ? '+' : ''}${((runningCapital/CAPITAL - 1)*100).toFixed(1)}%)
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
  ` ${t.date}  ${t.side.padEnd(5)}  ${t.bias.padEnd(8)}  ${t.smcDetail.padEnd(18)}` +
  `  $${t.entry.toFixed(3).padStart(8)}  $${t.capitalUsed.toFixed(2).padStart(8)}  ${((t.pnl>=0?'+$':'-$')+Math.abs(t.pnl).toFixed(2)).padEnd(10)}  ${t.result}`
).join('\n')}
══════════════════════════════════════════════════════════════════════
`);

  // ─── Export para frontend ────────────────────────────────────────────────────
  if (EXPORT) {
    const outDir = path.resolve(__dirname, '../../../../../..', 'binance bot', 'binance-front', 'public', 'pilar2');
    fs.mkdirSync(outDir, { recursive: true });

    // Calcular BB en 1h para visualización
    const h1Opens  = raw1h.map(k => parseFloat(k[1]));
    const h1Closes = raw1h.map(k => parseFloat(k[4]));

    // Candles 1h CSV con BB(4,4 opens) y BB(20,2 closes)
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
    fs.writeFileSync(path.join(outDir, `smcbb-${SYMBOL}-1h-candles.csv`), candlesCsv);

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
      return {
        id: idx + 1,
        direction: t.side,
        bias: t.bias,
        smcDetail: t.smcDetail,
        entryTime:  Math.floor(entryTs / 1000),
        entryPrice: t.entry,
        exitTime:   Math.floor(exitTs / 1000),
        exitPrice:  t.exit,
        tpPrice, slPrice,
        result: t.result,
        pnl: parseFloat(t.pnl.toFixed(2)),
        win: t.pnl > 0,
      };
    });

    const exportJson = {
      symbol: SYMBOL,
      generatedAt: Date.now(),
      params: { tp: TP_PCT, sl: SL_PCT, leverage: LEVERAGE, capital: CAPITAL },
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
    fs.writeFileSync(path.join(outDir, `smcbb-${SYMBOL}-trades.json`), JSON.stringify(exportJson, null, 2));
    console.log(`\n✅ Exportado a ${outDir}`);
  }
}

main().catch(e => { console.error('[ERROR]', e.message); process.exit(1); });
