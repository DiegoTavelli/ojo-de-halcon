'use strict';
/**
 * pilar2-direccional-rsi-vol-bb-2026-04.cjs
 * Backtest Pilar 2 SHORT direccional — con Double Bollinger
 * Condiciones de entrada: RSI 15m + pump 24h + vela bajista + volumen alto
 *                       + precio tocando banda superior de BB(4,4) Y BB(20,2) simultáneamente
 *                       + vela cierra con mecha (rechazo confirmado)
 *
 * Comparar resultados con: pilar2-direccional-rsi-vol-2026-04.cjs (baseline sin BB)
 *
 * Uso: node pilar2-direccional-rsi-vol-bb-2026-04.cjs [--symbol=SOLUSDT] [--capital=100] [--leverage=3]
 */

const https = require('https');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── Parámetros ───────────────────────────────────────────────────────────────
const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace('--','').split('=')));
const SYMBOL   = args.symbol   || 'SOLUSDT';
const CAPITAL  = parseFloat(args.capital  || 100);
const LEVERAGE = parseFloat(args.leverage || 3);

// Condiciones de entrada
const RSI_ENTRY     = parseFloat(args['rsi-entry']  || 75);
const PUMP_24H      = parseFloat(args['pump-24h']   || 15);
const VOL_MULT      = parseFloat(args['vol-mult']   || 1.8);
// Double BB
const BB_FAST_PER   = parseInt(args['bb-fast-per']  || 4);    // período BB rápida
const BB_FAST_STD   = parseFloat(args['bb-fast-std']|| 4);    // desviación BB rápida
const BB_SLOW_PER   = parseInt(args['bb-slow-per']  || 20);   // período BB lenta
const BB_SLOW_STD   = parseFloat(args['bb-slow-std']|| 2);    // desviación BB lenta
const WICK_MIN_PCT  = parseFloat(args['wick-min']   || 0.3);  // mecha mínima como % del rango de vela

// Salidas (idénticas al baseline para comparación limpia)
const TP_PCT        = parseFloat(args['tp']         || 15);
const SL_PCT        = parseFloat(args['sl']         || 8);
const TS_ACTIVATION = parseFloat(args['ts-act']     || 6);
const TS_CALLBACK   = parseFloat(args['ts-cb']      || 6);
const MAX_CANDLES   = parseInt(args['max-candles']  || 192);

// ─── Binance API ──────────────────────────────────────────────────────────────
function fetchKlines(symbol, interval, limit, endTime) {
  return new Promise((resolve, reject) => {
    let url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    if (endTime) url += `&endTime=${endTime}`;
    https.get({ hostname: 'fapi.binance.com', path: url, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

async function fetchAllKlines(symbol, interval, days) {
  const msPerCandle = 15*60*1000;
  const totalCandles = Math.ceil(days * 24 * 60 * 60 * 1000 / msPerCandle);
  const batchSize = 1000;
  const batches = Math.ceil(totalCandles / batchSize);
  let allCandles = [];
  let endTime = null;

  process.stdout.write(`  Descargando ${totalCandles} velas (~${days} días) en ${batches} lotes...\n`);
  for (let b = 0; b < batches; b++) {
    const batch = await fetchKlines(symbol, interval, batchSize, endTime);
    if (!batch.length) break;
    allCandles = [...batch, ...allCandles];
    endTime = batch[0][0] - 1;
    process.stdout.write(`  Lote ${b+1}/${batches}: ${allCandles.length} velas acumuladas\n`);
    await new Promise(r => setTimeout(r, 200));
  }
  return allCandles;
}

// ─── Indicadores ─────────────────────────────────────────────────────────────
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

function calcBB(closes, period, stdMult) {
  if (closes.length < period) return null;
  const slice = closes.slice(-period);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period;
  const std = Math.sqrt(variance);
  return { upper: mean + stdMult * std, middle: mean, lower: mean - stdMult * std };
}

function avgVolume(vols, period = 20) {
  if (vols.length < period) return 0;
  return vols.slice(-period).reduce((a, b) => a + b, 0) / period;
}

// ─── Simulación de trade SHORT (idéntica al baseline) ─────────────────────────
function simulateTrade(candles, entryIdx) {
  const entry = parseFloat(candles[entryIdx][4]);
  const notional = CAPITAL * LEVERAGE;
  let tsActive = false;
  let tsPeak = entry;

  for (let i = entryIdx + 1; i < candles.length && i <= entryIdx + MAX_CANDLES; i++) {
    const low   = parseFloat(candles[i][3]);
    const high  = parseFloat(candles[i][2]);
    const close = parseFloat(candles[i][4]);

    const slPrice = entry * (1 + SL_PCT / 100);
    if (high >= slPrice) {
      return { result: 'SL', pnl: -Math.abs((slPrice - entry) / entry * notional), candles: i - entryIdx };
    }

    const tpPrice = entry * (1 - TP_PCT / 100);
    if (low <= tpPrice) {
      return { result: 'TP', pnl: (entry - tpPrice) / entry * notional, candles: i - entryIdx };
    }

    const profit = (entry - close) / entry * 100;
    if (profit >= TS_ACTIVATION) tsActive = true;
    if (tsActive) {
      if (close < tsPeak) tsPeak = close;
      const tsStop = tsPeak * (1 + TS_CALLBACK / 100);
      if (high >= tsStop) {
        return { result: 'TS', pnl: (entry - tsStop) / entry * notional, candles: i - entryIdx };
      }
    }
  }

  const exitClose = parseFloat(candles[Math.min(entryIdx + MAX_CANDLES, candles.length - 1)][4]);
  return { result: 'MAX_TIME', pnl: (entry - exitClose) / entry * notional, candles: MAX_CANDLES };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const DAYS = parseInt(args['days'] || 90);
  process.stdout.write(`\nDescargando ${SYMBOL} 15m — ${DAYS} días...\n`);
  const raw = await fetchAllKlines(SYMBOL, '15m', DAYS);
  process.stdout.write(`  Total: ${raw.length} velas.\n`);

  const WARMUP = 100;
  let trades = [], inTrade = false;
  let totalPnl = 0, wins = 0, losses = 0;
  let filteredByBB = 0; // cuántas señales RSI+VOL fueron filtradas por BB

  for (let i = WARMUP; i < raw.length - 1; i++) {
    if (inTrade) continue;

    const closes = raw.slice(i - 30, i + 1).map(k => parseFloat(k[4]));
    const opens  = raw.slice(i - 30, i + 1).map(k => parseFloat(k[1]));
    const highs  = raw.slice(i - 30, i + 1).map(k => parseFloat(k[2]));
    const vols   = raw.slice(i - 25, i + 1).map(k => parseFloat(k[5]));

    const rsi     = calcRSI(closes);
    // BB(4,4): source=Open (fiel al video) — usa los opens de las últimas 4 velas previas
    const bbFast  = calcBB(opens.slice(0, -1), BB_FAST_PER, BB_FAST_STD);
    // BB(20,2): source=Close — estándar
    const bbSlow  = calcBB(closes.slice(0, -1), BB_SLOW_PER, BB_SLOW_STD);
    const avgVol  = avgVolume(vols.slice(0, -1));
    const curVol  = vols[vols.length - 1];

    const curClose = closes[closes.length - 1];
    const curOpen  = opens[opens.length - 1];
    const curHigh  = highs[highs.length - 1];
    const price24hAgo = parseFloat(raw[i - 96][4]);
    const pump24h  = (curClose - price24hAgo) / price24hAgo * 100;

    // Condiciones base (igual que baseline)
    const condRSI  = rsi !== null && rsi >= RSI_ENTRY;
    const condPump = pump24h >= PUMP_24H;
    const condBear = curClose < curOpen;
    const condVol  = avgVol > 0 && curVol >= avgVol * VOL_MULT;

    if (condRSI && condPump && condBear && condVol) {
      // Condición Double BB — high tocó ambas bandas superiores
      const bbFastTouched = bbFast && curHigh >= bbFast.upper;
      const bbSlowTouched = bbSlow && curHigh >= bbSlow.upper;

      // Mecha superior: (high - max(open,close)) / (high - low) > WICK_MIN_PCT
      const body    = Math.abs(curClose - curOpen);
      const range   = curHigh - parseFloat(raw[i][3]); // high - low
      const wickTop = curHigh - Math.max(curClose, curOpen);
      const condWick = range > 0 && (wickTop / range) >= WICK_MIN_PCT / 100;

      const condBB = bbFastTouched && bbSlowTouched && condWick;

      if (!condBB) {
        filteredByBB++;
        continue; // señal RSI+VOL pero BB rechazó
      }

      const trade = simulateTrade(raw, i);
      trades.push({ i, rsi: rsi.toFixed(1), pump: pump24h.toFixed(1), bbFast: bbFast.upper.toFixed(2), bbSlow: bbSlow.upper.toFixed(2), ...trade });
      totalPnl += trade.pnl;
      if (trade.pnl > 0) wins++; else losses++;
      i += trade.candles;
    }
  }

  const total = wins + losses;
  const wr = total > 0 ? (wins / total * 100).toFixed(1) : 0;
  const avgWin  = wins > 0 ? trades.filter(t => t.pnl > 0).reduce((a, t) => a + t.pnl, 0) / wins : 0;
  const avgLoss = losses > 0 ? Math.abs(trades.filter(t => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0)) / losses : 0;
  const rr = avgLoss > 0 ? (avgWin / avgLoss).toFixed(2) : '∞';

  console.log(`
══════════════════════════════════════════════════════════════════════
 BACKTEST — Pilar 2 SHORT | RSI+VOL+BB (Double Bollinger)
 ${SYMBOL} | 15m | capital $${CAPITAL} × ${LEVERAGE}x | últimas ${raw.length} velas
 Entrada: RSI≥${RSI_ENTRY} + pump24h≥${PUMP_24H}% + vela bajista + vol≥${VOL_MULT}x media
         + high toca BB(${BB_FAST_PER},${BB_FAST_STD}) Y BB(${BB_SLOW_PER},${BB_SLOW_STD}) + mecha superior ≥${WICK_MIN_PCT}% rango
 Salida:  TP -${TP_PCT}% | SL +${SL_PCT}% | TS act${TS_ACTIVATION}% cb${TS_CALLBACK}% | max 48h
══════════════════════════════════════════════════════════════════════

 Trades totales:     ${total}
 Filtrados por BB:   ${filteredByBB}  (señales RSI+VOL que BB rechazó)
 Win rate:           ${wr}%  (${wins}W / ${losses}L)
 PnL total:          ${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}
 PnL/trade:          ${total > 0 ? (totalPnl/total >= 0 ? '+' : '') + '$' + (totalPnl/total).toFixed(2) : 'N/A'}
 Avg win:            $${avgWin.toFixed(2)}
 Avg loss:           $${avgLoss.toFixed(2)}
 R:R promedio:       ${rr}x

 Salidas:            ${trades.filter(t=>t.result==='TP').length} TP | ${trades.filter(t=>t.result==='SL').length} SL | ${trades.filter(t=>t.result==='TS').length} TS | ${trades.filter(t=>t.result==='MAX_TIME').length} MAX_TIME

 Últimas 10 entradas:
 ${'─'.repeat(70)}
 RSI    Pump24h  BB-Fast  BB-Slow  PnL        Salida
 ${'─'.repeat(70)}
${trades.slice(-10).map(t =>
  ` ${t.rsi.padStart(5)}  ${(t.pump+'%').padStart(7)}  ${t.bbFast.padStart(7)}  ${t.bbSlow.padStart(7)}  ` +
  `${(t.pnl >= 0 ? '+$' : '-$') + Math.abs(t.pnl).toFixed(2)}`.padEnd(10) +
  `  ${t.result}`
).join('\n')}
══════════════════════════════════════════════════════════════════════
`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
