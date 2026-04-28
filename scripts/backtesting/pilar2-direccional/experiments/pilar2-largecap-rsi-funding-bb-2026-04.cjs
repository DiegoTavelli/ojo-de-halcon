'use strict';
/**
 * pilar2-largecap-rsi-funding-bb-2026-04.cjs
 * Backtest Pilar 2 SHORT — modelo large cap completo
 *
 * Condiciones de entrada (las 5 deben cumplirse):
 *   1. RSI 15m >= rsi-entry (default 72)
 *   2. Pump 24h >= pump-24h% (default 8%) — umbral realista para SOL/BNB
 *   3. Vela bajista con volumen >= vol-mult × media 20 velas
 *   4. Funding rate del período >= funding-min% (default 0.05%) — longs pagando
 *   5. High toca BB(4,4 open) Y BB(20,2 close) + mecha superior confirmada
 *
 * Uso:
 *   node pilar2-largecap-rsi-funding-bb-2026-04.cjs [--symbol=SOLUSDT] [--days=365]
 *   node pilar2-largecap-rsi-funding-bb-2026-04.cjs --symbol=BNBUSDT --days=180 --pump-24h=6
 */

const https = require('https');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── Parámetros ───────────────────────────────────────────────────────────────
const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace('--','').split('=')));
const SYMBOL      = args.symbol      || 'SOLUSDT';
const CAPITAL     = parseFloat(args.capital     || 100);
const LEVERAGE    = parseFloat(args.leverage    || 3);
const DAYS        = parseInt(args.days          || 365);

// Condiciones entrada
const RSI_ENTRY     = parseFloat(args['rsi-entry']    || 72);
const PUMP_24H      = parseFloat(args['pump-24h']     || 8);
const VOL_MULT      = parseFloat(args['vol-mult']     || 1.5);
const FUNDING_MIN   = parseFloat(args['funding-min']  || 0.05); // % mínimo de funding positivo
// Double BB
const BB_FAST_PER   = parseInt(args['bb-fast-per']    || 4);
const BB_FAST_STD   = parseFloat(args['bb-fast-std']  || 4);
const BB_SLOW_PER   = parseInt(args['bb-slow-per']    || 20);
const BB_SLOW_STD   = parseFloat(args['bb-slow-std']  || 2);
const WICK_MIN_PCT  = parseFloat(args['wick-min']     || 0.25); // mecha como % del rango

// Salidas
const TP_PCT        = parseFloat(args['tp']           || 12);
const SL_PCT        = parseFloat(args['sl']           || 6);
const TS_ACTIVATION = parseFloat(args['ts-act']       || 5);
const TS_CALLBACK   = parseFloat(args['ts-cb']        || 5);
const MAX_CANDLES   = parseInt(args['max-candles']    || 192); // 48h

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(path) {
  return new Promise((resolve, reject) => {
    https.get({ hostname: 'fapi.binance.com', path, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

async function fetchAllKlines(symbol, days) {
  const MS = 15 * 60 * 1000;
  const total = Math.ceil(days * 24 * 60 * 60 * 1000 / MS);
  const batches = Math.ceil(total / 1000);
  let all = [], endTime = null;
  process.stdout.write(`  Klines: ${total} velas en ${batches} lotes...\n`);
  for (let b = 0; b < batches; b++) {
    let url = `/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=1000`;
    if (endTime) url += `&endTime=${endTime}`;
    const batch = await fetchJSON(url);
    if (!batch.length) break;
    all = [...batch, ...all];
    endTime = batch[0][0] - 1;
    process.stdout.write(`  Lote ${b+1}/${batches}: ${all.length} velas\n`);
    await new Promise(r => setTimeout(r, 200));
  }
  return all;
}

async function fetchAllFunding(symbol, days) {
  // Funding cada 8h → ~3/día → days*3 registros
  const total = Math.ceil(days * 3);
  const batches = Math.ceil(total / 1000);
  let all = [], endTime = null;
  process.stdout.write(`  Funding: ~${total} registros en ${batches} lotes...\n`);
  for (let b = 0; b < batches; b++) {
    let url = `/fapi/v1/fundingRate?symbol=${symbol}&limit=1000`;
    if (endTime) url += `&endTime=${endTime}`;
    const batch = await fetchJSON(url);
    if (!batch.length) break;
    all = [...batch, ...all];
    endTime = batch[0].fundingTime - 1;
    process.stdout.write(`  Funding lote ${b+1}/${batches}: ${all.length} registros\n`);
    await new Promise(r => setTimeout(r, 200));
  }
  return all;
}

// Dado un timestamp de vela, devuelve el funding rate vigente (último settlement anterior)
function getFundingAtTime(fundingHistory, ts) {
  let applicable = null;
  for (const f of fundingHistory) {
    if (f.fundingTime <= ts) applicable = f;
    else break;
  }
  return applicable ? parseFloat(applicable.fundingRate) * 100 : 0;
}

// ─── Indicadores ─────────────────────────────────────────────────────────────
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

function calcBB(values, period, stdMult) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean = slice.reduce((a,b) => a+b, 0) / period;
  const std  = Math.sqrt(slice.reduce((a,b) => a + (b-mean)**2, 0) / period);
  return { upper: mean + stdMult*std, lower: mean - stdMult*std };
}

function avgVol(vols, period = 20) {
  if (vols.length < period) return 0;
  return vols.slice(-period).reduce((a,b) => a+b, 0) / period;
}

// ─── Simulación SHORT ─────────────────────────────────────────────────────────
function simulateTrade(candles, entryIdx) {
  const entry    = parseFloat(candles[entryIdx][4]);
  const notional = CAPITAL * LEVERAGE;
  let tsActive = false, tsPeak = entry;

  for (let i = entryIdx + 1; i < candles.length && i <= entryIdx + MAX_CANDLES; i++) {
    const low   = parseFloat(candles[i][3]);
    const high  = parseFloat(candles[i][2]);
    const close = parseFloat(candles[i][4]);

    const slPrice = entry * (1 + SL_PCT/100);
    if (high >= slPrice)
      return { result:'SL', pnl: -Math.abs((slPrice-entry)/entry*notional), candles: i-entryIdx, entry, exit: slPrice };

    const tpPrice = entry * (1 - TP_PCT/100);
    if (low <= tpPrice)
      return { result:'TP', pnl: (entry-tpPrice)/entry*notional, candles: i-entryIdx, entry, exit: tpPrice };

    const profit = (entry - close) / entry * 100;
    if (profit >= TS_ACTIVATION) tsActive = true;
    if (tsActive) {
      if (close < tsPeak) tsPeak = close;
      const tsStop = tsPeak * (1 + TS_CALLBACK/100);
      if (high >= tsStop)
        return { result:'TS', pnl: (entry-tsStop)/entry*notional, candles: i-entryIdx, entry, exit: tsStop };
    }
  }
  const exitClose = parseFloat(candles[Math.min(entryIdx+MAX_CANDLES, candles.length-1)][4]);
  return { result:'MAX_TIME', pnl: (entry-exitClose)/entry*notional, candles: MAX_CANDLES, entry, exit: exitClose };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\nDescargando ${SYMBOL} — ${DAYS} días...\n`);
  const [candles, fundingHistory] = await Promise.all([
    fetchAllKlines(SYMBOL, DAYS),
    fetchAllFunding(SYMBOL, DAYS),
  ]);
  console.log(`\n  Total klines: ${candles.length} | Funding records: ${fundingHistory.length}\n`);

  const WARMUP = 100;
  let trades = [], inTrade = false;
  let rejRSI=0, rejPump=0, rejVol=0, rejFunding=0, rejBB=0;

  for (let i = WARMUP; i < candles.length - 1; i++) {
    if (inTrade) continue;

    const ts      = parseInt(candles[i][0]);
    const closes  = candles.slice(i-30, i+1).map(k => parseFloat(k[4]));
    const opens   = candles.slice(i-30, i+1).map(k => parseFloat(k[1]));
    const highs   = candles.slice(i-30, i+1).map(k => parseFloat(k[2]));
    const lows    = candles.slice(i-30, i+1).map(k => parseFloat(k[3]));
    const vols    = candles.slice(i-25, i+1).map(k => parseFloat(k[5]));

    const curClose = closes.at(-1);
    const curOpen  = opens.at(-1);
    const curHigh  = highs.at(-1);
    const curLow   = lows.at(-1);
    const curVol   = vols.at(-1);

    const rsi      = calcRSI(closes);
    const av       = avgVol(vols.slice(0,-1));
    const p24      = parseFloat(candles[i-96]?.[4] || candles[0][4]);
    const pump24h  = (curClose - p24) / p24 * 100;
    const funding  = getFundingAtTime(fundingHistory, ts); // % (ya multiplicado ×100)

    // Filtros secuenciales — contar rechazos para diagnóstico
    if (!rsi || rsi < RSI_ENTRY)          { rejRSI++;     continue; }
    if (pump24h < PUMP_24H)               { rejPump++;    continue; }
    if (curClose >= curOpen)              { rejVol++;     continue; } // no bajista
    if (av === 0 || curVol < av*VOL_MULT) { rejVol++;     continue; }
    if (funding < FUNDING_MIN)            { rejFunding++; continue; }

    // Double BB
    const bbFast = calcBB(opens.slice(0,-1), BB_FAST_PER, BB_FAST_STD);  // source=open
    const bbSlow = calcBB(closes.slice(0,-1), BB_SLOW_PER, BB_SLOW_STD); // source=close
    const range  = curHigh - curLow;
    const wick   = curHigh - Math.max(curClose, curOpen);
    const condBB = bbFast && bbSlow
      && curHigh >= bbFast.upper
      && curHigh >= bbSlow.upper
      && range > 0 && (wick/range) >= WICK_MIN_PCT/100;

    if (!condBB) { rejBB++; continue; }

    const trade = simulateTrade(candles, i);
    trades.push({
      date: new Date(ts).toISOString().slice(0,10),
      rsi: rsi.toFixed(1), pump: pump24h.toFixed(1),
      funding: funding.toFixed(4),
      ...trade
    });
    i += trade.candles;
  }

  // ─── Reporte ────────────────────────────────────────────────────────────────
  const total = trades.length;
  const wins  = trades.filter(t => t.pnl > 0).length;
  const losses = total - wins;
  const totalPnl  = trades.reduce((a,t) => a+t.pnl, 0);
  const avgWin    = wins  ? trades.filter(t=>t.pnl>0).reduce((a,t)=>a+t.pnl,0)/wins   : 0;
  const avgLoss   = losses? Math.abs(trades.filter(t=>t.pnl<=0).reduce((a,t)=>a+t.pnl,0)/losses) : 0;
  const wr        = total ? (wins/total*100).toFixed(1) : 0;
  const rr        = avgLoss > 0 ? (avgWin/avgLoss).toFixed(2) : '∞';

  console.log(`
══════════════════════════════════════════════════════════════════════
 BACKTEST — Pilar 2 SHORT | LARGE CAP | RSI+FUNDING+BB completo
 ${SYMBOL} | 15m | $${CAPITAL} × ${LEVERAGE}x | ${DAYS} días (${candles.length} velas)
 Entrada: RSI≥${RSI_ENTRY} + pump24h≥${PUMP_24H}% + vela bajista + vol≥${VOL_MULT}x
         + funding≥${FUNDING_MIN}% + BB(${BB_FAST_PER},${BB_FAST_STD} open) & BB(${BB_SLOW_PER},${BB_SLOW_STD} close) + mecha≥${WICK_MIN_PCT}%
 Salida:  TP -${TP_PCT}% | SL +${SL_PCT}% | TS act${TS_ACTIVATION}% cb${TS_CALLBACK}% | max 48h
══════════════════════════════════════════════════════════════════════

 SEÑALES RECHAZADAS (diagnóstico de filtros):
   RSI < ${RSI_ENTRY}:         ${rejRSI}
   Pump < ${PUMP_24H}%:        ${rejPump}
   Vol/dir bajista:    ${rejVol}
   Funding < ${FUNDING_MIN}%:  ${rejFunding}
   BB / mecha:         ${rejBB}
   ─────────────────────────────
   Trades ejecutados:  ${total}

 RESULTADOS:
   Win rate:    ${wr}%  (${wins}W / ${losses}L)
   PnL total:   ${totalPnl>=0?'+':''}$${totalPnl.toFixed(2)}
   PnL/trade:   ${total?(totalPnl/total>=0?'+':'')+'$'+(totalPnl/total).toFixed(2):'N/A'}
   Avg win:     $${avgWin.toFixed(2)}
   Avg loss:    $${avgLoss.toFixed(2)}
   R:R:         ${rr}x
   Salidas:     ${trades.filter(t=>t.result==='TP').length} TP | ${trades.filter(t=>t.result==='SL').length} SL | ${trades.filter(t=>t.result==='TS').length} TS | ${trades.filter(t=>t.result==='MAX_TIME').length} MAX_TIME

 DETALLE DE TRADES:
 ${'─'.repeat(75)}
 Fecha       RSI    Pump    Funding   Entry      PnL        Salida
 ${'─'.repeat(75)}
${trades.map(t =>
  ` ${t.date}  ${t.rsi.padStart(5)}  ${(t.pump+'%').padStart(6)}  ${(t.funding+'%').padStart(8)}` +
  `  $${t.entry.toFixed(4).padStart(9)}  ${(t.pnl>=0?'+$':'-$')+Math.abs(t.pnl).toFixed(2)}`.padEnd(16) +
  `  ${t.result}`
).join('\n')}
══════════════════════════════════════════════════════════════════════
`);
}

main().catch(e => { console.error('[ERROR]', e.message); process.exit(1); });
