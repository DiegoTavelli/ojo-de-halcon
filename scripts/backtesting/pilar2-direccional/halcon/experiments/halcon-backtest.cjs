'use strict';
/**
 * halcon-backtest.cjs — Backtest mecánico Ojo de Halcón (BB + SMC)
 *
 * Replica exactamente la lógica de detección de halcon.service.ts:
 *   BB 15m touch (fast 4,4 + slow 20,2) → SMC 1h (OB + CHoCH + bias) → BTC 1h bias
 *   TP y SL fijos — sin Trailing Stop (misma arquitectura que producción)
 *
 * Genera el JSON mecánico. Luego correr populate.ts para aplicar el filtro de producción.
 *
 * Uso:
 *   node halcon-backtest.cjs --symbol=SOLUSDT --days=365 --export
 *   node halcon-backtest.cjs --symbol=SOLUSDT --days=180 --direction=SHORT --export
 *
 * Exporta a binance-front/public/pilar2/:
 *   halcon-smcbb-SOLUSDT-trades.json
 *   halcon-smcbb-SOLUSDT-15m-candles.csv
 */

const https = require('https');
const path  = require('path');
const fs    = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../../build/.env') });

// ─── Args ─────────────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k, ...v] = a.replace('--', '').split('='); return [k, v.join('=')]; })
);

const SYMBOL    = args.symbol    || 'SOLUSDT';
const DAYS      = parseInt(args.days      || 365);
const CAPITAL   = parseFloat(args.capital || 100);
const LEVERAGE  = parseInt(args.leverage  || 7);
const TP_PCT    = parseFloat(args.tp      || 4.0);
const SL_PCT    = parseFloat(args.sl      || 2.0);
const DIRECTION = (args.direction || 'BOTH').toUpperCase();
const EXPORT    = 'export' in args;
const END_TS    = args.to ? new Date(args.to).getTime() : Date.now();

// Parámetros de señal (idénticos a halcon.service.ts)
const BB_FAST_PER  = 4;  const BB_FAST_STD  = 4;
const BB_SLOW_PER  = 20; const BB_SLOW_STD  = 2;
const WICK_MIN_PCT = 0.002;
const SMC_PIVOT    = 5;
const OB_TOLERANCE = 0.01;
const CANDLES_1H   = 150;
const BTC_1H       = 60;

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } }); }
    ).on('error', reject);
  });
}

async function fetchAllKlines(symbol, interval, days, endTs) {
  const limit = 1500;
  const msPerCandle = interval === '15m' ? 15 * 60000 : 60 * 60000;
  const startMs = endTs - days * 86400000;
  let all = [];
  let currentEnd = endTs;

  while (true) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}&endTime=${currentEnd}`;
    const batch = await fetchJSON(url);
    if (!batch.length) break;
    all = [...batch, ...all];
    const firstTs = batch[0][0];
    if (firstTs <= startMs) break;
    currentEnd = firstTs - 1;
    await new Promise(r => setTimeout(r, 200));
  }

  return all
    .filter(k => k[0] >= startMs && k[0] <= endTs)
    .map(k => ({
      ts:  Math.floor(k[0] / 1000),
      o:   parseFloat(k[1]),
      h:   parseFloat(k[2]),
      l:   parseFloat(k[3]),
      c:   parseFloat(k[4]),
      vol: parseFloat(k[5]),
    }));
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

function avgVol(vols, n = 20) {
  const slice = vols.slice(-n);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

// ─── SMC ──────────────────────────────────────────────────────────────────────
function smcLeg(candles, i, size) {
  if (i < size) return -1;
  const hs = candles.slice(i - size, i + 1).map(c => c.h);
  const ls = candles.slice(i - size, i + 1).map(c => c.l);
  if (candles[i].h > Math.max(...hs.slice(0, -1))) return 0;
  if (candles[i].l < Math.min(...ls.slice(0, -1))) return 1;
  return -1;
}

function smcPivots(candles, size) {
  const pivots = []; let prevLeg = -1;
  for (let i = size; i < candles.length - size; i++) {
    const leg = smcLeg(candles, i, size);
    if (leg === -1 || leg === prevLeg) continue;
    const type  = leg === 0 ? 'high' : 'low';
    const level = type === 'high' ? candles[i].h : candles[i].l;
    const last  = [...pivots].reverse().find(p => p.type === type);
    let label;
    if (last) label = type === 'high'
      ? (level > last.level ? 'HH' : 'LH')
      : (level < last.level ? 'LL' : 'HL');
    pivots.push({ level, type, label, idx: i, ts: candles[i].ts });
    prevLeg = leg;
  }
  return pivots;
}

function smcBias(pivots) {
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

function smcActiveOB(candles, pivots, price, side) {
  for (let i = pivots.length - 1; i >= 1; i--) {
    const prev = pivots[i - 1], curr = pivots[i];
    if (side === 'SHORT' && prev.type === 'high' && curr.type === 'low' && curr.label === 'LL') {
      for (let j = curr.idx - 1; j >= Math.max(0, curr.idx - 10); j--) {
        const c = candles[j];
        if (c && c.c > c.o) {
          const ob  = { high: c.h, low: c.l };
          const mid = (ob.high + ob.low) / 2;
          if (Math.abs(price - mid) / price <= OB_TOLERANCE || (price >= ob.low && price <= ob.high))
            return ob;
        }
      }
    }
    if (side === 'LONG' && prev.type === 'low' && curr.type === 'high' && curr.label === 'HH') {
      for (let j = curr.idx - 1; j >= Math.max(0, curr.idx - 10); j--) {
        const c = candles[j];
        if (c && c.c < c.o) {
          const ob  = { high: c.h, low: c.l };
          const mid = (ob.high + ob.low) / 2;
          if (Math.abs(price - mid) / price <= OB_TOLERANCE || (price >= ob.low && price <= ob.high))
            return ob;
        }
      }
    }
  }
  return null;
}

function smcLastCHoCH(pivots, side) {
  for (let i = pivots.length - 1; i >= 2; i--) {
    const curr = pivots[i];
    if (!curr.label) continue;
    if (side === 'SHORT' && curr.type === 'low'  && curr.label === 'LL') return curr.level;
    if (side === 'LONG'  && curr.type === 'high' && curr.label === 'HH') return curr.level;
  }
  return null;
}

// ─── Simulación de trade ──────────────────────────────────────────────────────
function simulateTrade(candles15m, entryIdx, direction, entry) {
  const tpPrice = direction === 'SHORT'
    ? entry * (1 - TP_PCT / 100)
    : entry * (1 + TP_PCT / 100);
  const slPrice = direction === 'SHORT'
    ? entry * (1 + SL_PCT / 100)
    : entry * (1 - SL_PCT / 100);

  for (let i = entryIdx + 1; i < candles15m.length; i++) {
    const { h, l } = candles15m[i];
    if (direction === 'SHORT') {
      if (l <= tpPrice) return { outcome: 'TP', exit: tpPrice, bars: i - entryIdx };
      if (h >= slPrice) return { outcome: 'SL', exit: slPrice, bars: i - entryIdx };
    } else {
      if (h >= tpPrice) return { outcome: 'TP', exit: tpPrice, bars: i - entryIdx };
      if (l <= slPrice) return { outcome: 'SL', exit: slPrice, bars: i - entryIdx };
    }
  }
  // Sin resolución — marcar como timeout con precio de cierre
  const lastClose = candles15m[candles15m.length - 1].c;
  return { outcome: 'TIMEOUT', exit: lastClose, bars: candles15m.length - entryIdx };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\nHalcón Backtest — ${SYMBOL} | ${DAYS}d | TP ${TP_PCT}% SL ${SL_PCT}% | ${DIRECTION}`);
  console.log('Descargando velas...');

  const [candles15m, candlesBtc1h, candles1h] = await Promise.all([
    fetchAllKlines(SYMBOL, '15m', DAYS, END_TS),
    fetchAllKlines('BTCUSDT', '1h', DAYS, END_TS),
    fetchAllKlines(SYMBOL, '1h', DAYS, END_TS),
  ]);

  console.log(`  15m: ${candles15m.length} velas | 1h sym: ${candles1h.length} | 1h BTC: ${candlesBtc1h.length}`);

  const trades = [];
  let tradeOpen = false;

  const minIdx = Math.max(BB_SLOW_PER + 2, SMC_PIVOT * 2 + 1);

  for (let i = minIdx; i < candles15m.length - 1; i++) {
    if (tradeOpen) continue;

    const cur   = candles15m[i];
    const opens = candles15m.slice(0, i).map(k => k.o);
    const closes = candles15m.slice(0, i).map(k => k.c);

    const bbFast = calcBB(opens.slice(-BB_FAST_PER - 1), BB_FAST_PER, BB_FAST_STD);
    const bbSlow = calcBB(closes.slice(-BB_SLOW_PER - 1), BB_SLOW_PER, BB_SLOW_STD);
    if (!bbFast || !bbSlow) continue;

    const range   = cur.h - cur.l;
    const wickTop = cur.h - Math.max(cur.c, cur.o);
    const wickBot = Math.min(cur.c, cur.o) - cur.l;
    const isBear  = cur.c < cur.o;
    const isBull  = cur.c > cur.o;

    const bbShort = cur.h >= bbFast.upper && cur.h >= bbSlow.upper && isBear && range > 0 && wickTop / range >= WICK_MIN_PCT;
    const bbLong  = cur.l <= bbFast.lower && cur.l <= bbSlow.lower && isBull && range > 0 && wickBot / range >= WICK_MIN_PCT;

    const direction = bbShort && (DIRECTION === 'SHORT' || DIRECTION === 'BOTH') ? 'SHORT'
                    : bbLong  && (DIRECTION === 'LONG'  || DIRECTION === 'BOTH') ? 'LONG'
                    : null;
    if (!direction) continue;

    // SMC 1h al momento de la vela
    const curTs   = cur.ts;
    const h1slice = candles1h.filter(k => k.ts <= curTs).slice(-CANDLES_1H);
    const pivots1h = smcPivots(h1slice, SMC_PIVOT);
    const smcBias1h = smcBias(pivots1h);
    const obActive  = smcActiveOB(h1slice, pivots1h, cur.c, direction);
    const choch     = smcLastCHoCH(pivots1h, direction);

    // BTC 1h bias
    const btcSlice = candlesBtc1h.filter(k => k.ts <= curTs).slice(-BTC_1H);
    const btcPivots = smcPivots(btcSlice, SMC_PIVOT);
    const btcBias1h = smcBias(btcPivots);

    // Indicadores
    const rsi15m   = calcRSI(closes.slice(-20));
    const vol20avg  = avgVol(candles15m.slice(Math.max(0, i - 20), i).map(k => k.vol));
    const volRatio  = vol20avg > 0 ? cur.vol / vol20avg : 0;
    const mechaPct  = range > 0 ? (direction === 'SHORT' ? wickTop / range : wickBot / range) * 100 : 0;
    const p24       = closes[Math.max(0, closes.length - 97)] ?? closes[0];
    const pump24h   = p24 > 0 ? ((cur.c - p24) / p24) * 100 : 0;
    const hourUTC   = new Date(cur.ts * 1000).getUTCHours();
    const monthUTC  = new Date(cur.ts * 1000).getUTCMonth() + 1;

    // Simular trade
    const sim = simulateTrade(candles15m, i, direction, cur.c);
    const notional = CAPITAL * LEVERAGE;
    const priceDelta = direction === 'SHORT'
      ? (cur.c - sim.exit) / cur.c * 100
      : (sim.exit - cur.c) / cur.c * 100;
    const pnl = parseFloat(((priceDelta / 100) * notional).toFixed(2));

    trades.push({
      ts:        new Date(cur.ts * 1000).toISOString(),
      tsUnix:    cur.ts,
      hourUTC,
      monthUTC,
      symbol:    SYMBOL,
      direction,
      entry:     cur.c,
      exit:      sim.exit,
      tp:        direction === 'SHORT' ? +(cur.c * (1 - TP_PCT / 100)).toFixed(4) : +(cur.c * (1 + TP_PCT / 100)).toFixed(4),
      sl:        direction === 'SHORT' ? +(cur.c * (1 + SL_PCT / 100)).toFixed(4) : +(cur.c * (1 - SL_PCT / 100)).toFixed(4),
      outcome:   sim.outcome,
      bars:      sim.bars,
      pnl,
      rsi15m:    parseFloat(rsi15m.toFixed(1)),
      volRatio:  parseFloat(volRatio.toFixed(2)),
      mechaPct:  parseFloat(mechaPct.toFixed(1)),
      pump24h:   parseFloat(pump24h.toFixed(2)),
      btcBias:   btcBias1h,
      smcBias1h,
      obPresent: !!obActive,
      obHigh:    obActive?.high ?? null,
      obLow:     obActive?.low  ?? null,
      choch:     choch ?? null,
    });

    if (sim.outcome !== 'TIMEOUT') {
      tradeOpen = true;
      // Avanzar hasta el cierre del trade
      const closeTs = cur.ts + sim.bars * 15 * 60;
      while (i + 1 < candles15m.length && candles15m[i + 1].ts <= closeTs) i++;
      tradeOpen = false;
    }
  }

  // ─── Estadísticas ──────────────────────────────────────────────────────────
  const wins  = trades.filter(t => t.pnl > 0).length;
  const total = trades.length;
  const pnlTotal = trades.reduce((a, t) => a + t.pnl, 0);
  const wr    = total ? (wins / total * 100).toFixed(1) : '0';

  console.log(`\n${'═'.repeat(55)}`);
  console.log(` MECÁNICO — ${SYMBOL} ${DAYS}d | TP ${TP_PCT}% SL ${SL_PCT}% ${LEVERAGE}x`);
  console.log(`${'═'.repeat(55)}`);
  console.log(` Trades: ${total} | WR: ${wr}% | PnL: ${pnlTotal >= 0 ? '+' : ''}$${pnlTotal.toFixed(2)}`);

  const shorts = trades.filter(t => t.direction === 'SHORT');
  const longs  = trades.filter(t => t.direction === 'LONG');
  if (shorts.length) {
    const sp = shorts.reduce((a, t) => a + t.pnl, 0);
    console.log(` SHORT: ${shorts.length} | WR: ${(shorts.filter(t=>t.pnl>0).length/shorts.length*100).toFixed(1)}% | PnL: ${sp>=0?'+':''}$${sp.toFixed(2)}`);
  }
  if (longs.length) {
    const lp = longs.reduce((a, t) => a + t.pnl, 0);
    console.log(` LONG:  ${longs.length} | WR: ${(longs.filter(t=>t.pnl>0).length/longs.length*100).toFixed(1)}% | PnL: ${lp>=0?'+':''}$${lp.toFixed(2)}`);
  }
  console.log(`${'═'.repeat(55)}\n`);

  if (!EXPORT) {
    console.log('(sin --export: no se escriben archivos)\n');
    return;
  }

  // ─── Exportar ──────────────────────────────────────────────────────────────
  const outDir = path.resolve(__dirname, '../../../../../../../binance bot/binance-front/public/pilar2');
  fs.mkdirSync(outDir, { recursive: true });

  const tradesOut = path.join(outDir, `halcon-smcbb-${SYMBOL}-trades.json`);
  fs.writeFileSync(tradesOut, JSON.stringify(trades, null, 2));
  console.log(`✅ Trades → ${tradesOut}`);

  // CSV de velas para la UI
  const csvOut = path.join(outDir, `halcon-smcbb-${SYMBOL}-15m-candles.csv`);
  const csvLines = ['ts,open,high,low,close,vol'];
  for (const k of candles15m) csvLines.push(`${k.ts},${k.o},${k.h},${k.l},${k.c},${k.vol}`);
  fs.writeFileSync(csvOut, csvLines.join('\n'));
  console.log(`✅ Candles → ${csvOut}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
