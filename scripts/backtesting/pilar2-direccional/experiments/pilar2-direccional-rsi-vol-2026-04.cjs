'use strict';
/**
 * pilar2-direccional-rsi-vol-2026-04.cjs
 * Backtest Pilar 2 SHORT direccional — baseline
 * Condiciones de entrada: RSI 15m sobrecomprado + pump 24h + vela bajista con volumen alto
 * Sin Double Bollinger — versión de referencia para comparar con rsi-vol-bb
 *
 * Uso: node pilar2-direccional-rsi-vol-2026-04.cjs [--symbol=SOLUSDT] [--capital=100] [--leverage=3]
 */

const https = require('https');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── Parámetros ───────────────────────────────────────────────────────────────
const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace('--','').split('=')));
const SYMBOL   = args.symbol   || 'SOLUSDT';
const CAPITAL  = parseFloat(args.capital  || 100);
const LEVERAGE = parseFloat(args.leverage || 3);

// Condiciones de entrada SHORT
const RSI_ENTRY      = parseFloat(args['rsi-entry']   || 75);   // RSI 15m mínimo para entrar
const PUMP_24H       = parseFloat(args['pump-24h']    || 15);   // % pump en últimas 24h
const VOL_MULT       = parseFloat(args['vol-mult']    || 1.8);  // volumen actual vs media 20 velas

// Salidas
const TP_PCT         = parseFloat(args['tp']          || 15);   // % caída para TP
const SL_PCT         = parseFloat(args['sl']          || 8);    // % suba para SL
const TS_ACTIVATION  = parseFloat(args['ts-act']      || 6);    // % ganancia para activar TS
const TS_CALLBACK    = parseFloat(args['ts-cb']       || 6);    // % callback del TS
const MAX_CANDLES    = parseInt(args['max-candles']   || 192);  // 192 × 15m = 48h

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
  const msPerCandle = { '15m': 15*60*1000, '1h': 60*60*1000 }[interval] || 15*60*1000;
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
    endTime = batch[0][0] - 1; // retroceder antes de la primera vela del lote
    process.stdout.write(`  Lote ${b+1}/${batches}: ${allCandles.length} velas acumuladas\n`);
    await new Promise(r => setTimeout(r, 200)); // rate limit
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

function avgVolume(vols, period = 20) {
  if (vols.length < period) return 0;
  return vols.slice(-period).reduce((a, b) => a + b, 0) / period;
}

// ─── Simulación de trade SHORT ────────────────────────────────────────────────
function simulateTrade(candles, entryIdx) {
  const entry = parseFloat(candles[entryIdx][4]); // close de la vela de entrada
  const notional = CAPITAL * LEVERAGE;
  let peakProfit = 0;
  let tsActive = false;
  let tsPeak = entry;

  for (let i = entryIdx + 1; i < candles.length && i <= entryIdx + MAX_CANDLES; i++) {
    const low  = parseFloat(candles[i][3]);
    const high = parseFloat(candles[i][2]);
    const close = parseFloat(candles[i][4]);

    // SL: precio sube por encima de entry * (1 + SL%)
    const slPrice = entry * (1 + SL_PCT / 100);
    if (high >= slPrice) {
      const loss = (slPrice - entry) / entry * notional;
      return { result: 'SL', pnl: -Math.abs(loss), candles: i - entryIdx, exitPrice: slPrice };
    }

    // TP: precio baja por debajo de entry * (1 - TP%)
    const tpPrice = entry * (1 - TP_PCT / 100);
    if (low <= tpPrice) {
      const gain = (entry - tpPrice) / entry * notional;
      return { result: 'TP', pnl: gain, candles: i - entryIdx, exitPrice: tpPrice };
    }

    // Trailing Stop
    const profit = (entry - close) / entry * 100;
    if (profit >= TS_ACTIVATION) {
      tsActive = true;
    }
    if (tsActive) {
      if (close < tsPeak) tsPeak = close;
      const tsStop = tsPeak * (1 + TS_CALLBACK / 100);
      if (high >= tsStop) {
        const gain = (entry - tsStop) / entry * notional;
        return { result: 'TS', pnl: gain, candles: i - entryIdx, exitPrice: tsStop };
      }
    }
  }

  // Max time — cerrar al precio actual
  const exitClose = parseFloat(candles[Math.min(entryIdx + MAX_CANDLES, candles.length - 1)][4]);
  const pnl = (entry - exitClose) / entry * notional;
  return { result: 'MAX_TIME', pnl, candles: MAX_CANDLES, exitPrice: exitClose };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const DAYS = parseInt(args['days'] || 90);
  process.stdout.write(`\nDescargando ${SYMBOL} 15m — ${DAYS} días...\n`);
  const raw = await fetchAllKlines(SYMBOL, '15m', DAYS);
  process.stdout.write(`  Total: ${raw.length} velas.\n`);

  const WARMUP = 100; // velas de calentamiento para RSI + pump
  let trades = [], inTrade = false;
  let totalPnl = 0, wins = 0, losses = 0;

  for (let i = WARMUP; i < raw.length - 1; i++) {
    if (inTrade) continue;

    const closes = raw.slice(i - 30, i + 1).map(k => parseFloat(k[4]));
    const vols   = raw.slice(i - 25, i + 1).map(k => parseFloat(k[5]));
    const rsi    = calcRSI(closes);
    const avgVol = avgVolume(vols.slice(0, -1)); // media excluyendo vela actual
    const curVol = vols[vols.length - 1];
    const price24hAgo = parseFloat(raw[i - 96][4]);
    const curClose    = parseFloat(raw[i][4]);
    const curOpen     = parseFloat(raw[i][1]);
    const pump24h     = (curClose - price24hAgo) / price24hAgo * 100;

    const condRSI    = rsi !== null && rsi >= RSI_ENTRY;
    const condPump   = pump24h >= PUMP_24H;
    const condBear   = curClose < curOpen;                    // vela bajista
    const condVol    = avgVol > 0 && curVol >= avgVol * VOL_MULT;

    if (condRSI && condPump && condBear && condVol) {
      const trade = simulateTrade(raw, i);
      trades.push({ i, rsi: rsi.toFixed(1), pump: pump24h.toFixed(1), ...trade });
      totalPnl += trade.pnl;
      if (trade.pnl > 0) wins++; else losses++;
      inTrade = true;
      // cooldown: no entrar de nuevo hasta que termine el trade
      i += trade.candles;
      inTrade = false;
    }
  }

  const total = wins + losses;
  const wr = total > 0 ? (wins / total * 100).toFixed(1) : 0;
  const avgWin  = total > 0 ? trades.filter(t => t.pnl > 0).reduce((a, t) => a + t.pnl, 0) / (wins || 1) : 0;
  const avgLoss = total > 0 ? Math.abs(trades.filter(t => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0)) / (losses || 1) : 0;
  const rr = avgLoss > 0 ? (avgWin / avgLoss).toFixed(2) : '∞';

  console.log(`
══════════════════════════════════════════════════════════════════════
 BACKTEST — Pilar 2 SHORT | RSI+VOL (baseline, sin BB)
 ${SYMBOL} | 15m | capital $${CAPITAL} × ${LEVERAGE}x | últimas ${raw.length} velas
 Entrada: RSI≥${RSI_ENTRY} + pump24h≥${PUMP_24H}% + vela bajista + vol≥${VOL_MULT}x media
 Salida:  TP -${TP_PCT}% | SL +${SL_PCT}% | TS act${TS_ACTIVATION}% cb${TS_CALLBACK}% | max 48h
══════════════════════════════════════════════════════════════════════

 Trades totales: ${total}
 Win rate:       ${wr}%  (${wins}W / ${losses}L)
 PnL total:      ${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}
 PnL/trade:      ${total > 0 ? (totalPnl/total >= 0 ? '+' : '') + '$' + (totalPnl/total).toFixed(2) : 'N/A'}
 Avg win:        $${avgWin.toFixed(2)}
 Avg loss:       $${avgLoss.toFixed(2)}
 R:R promedio:   ${rr}x

 Salidas:        ${trades.filter(t=>t.result==='TP').length} TP | ${trades.filter(t=>t.result==='SL').length} SL | ${trades.filter(t=>t.result==='TS').length} TS | ${trades.filter(t=>t.result==='MAX_TIME').length} MAX_TIME

 Últimas 10 entradas:
 ${'─'.repeat(70)}
 RSI    Pump24h  PnL        Salida    Velas
 ${'─'.repeat(70)}
${trades.slice(-10).map(t =>
  ` ${t.rsi.padStart(5)}  ${(t.pump+'%').padStart(7)}  ${(t.pnl >= 0 ? '+$' : '-$') + Math.abs(t.pnl).toFixed(2)}`.padEnd(23) +
  `  ${t.result.padEnd(9)}  ${t.candles}`
).join('\n')}
══════════════════════════════════════════════════════════════════════
`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
