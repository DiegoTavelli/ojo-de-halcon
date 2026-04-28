'use strict';
/**
 * pilar2-midcap-scoring-bb-2026-04.cjs
 * Backtest Pilar 2 SHORT — modelo mid-cap con scoring ponderado
 *
 * Scoring (máx 9 pts — entrar si score >= min-score, default 7):
 *   BB doble toca ambas bandas superiores  → 3 pts  (señal técnica principal)
 *   RSI 15m >= rsi-entry (default 72)      → 2 pts
 *   Vela bajista + mecha superior >= wick% → 2 pts
 *   Funding >= funding-min% (default 0.01) → 1 pt
 *   Pump 24h >= pump-24h% (default 5%)     → 1 pt
 *
 * Target: mid-caps ($1B-$10B market cap) — LINKUSDT, INJUSDT, AVAXUSDT, AAVEUSDT
 * Leverage recomendado: 5-7x (validar con backtest antes de ir a 10x)
 *
 * Uso:
 *   node pilar2-midcap-scoring-bb-2026-04.cjs [--symbol=LINKUSDT] [--days=365]
 *   node pilar2-midcap-scoring-bb-2026-04.cjs --symbol=INJUSDT --days=365 --leverage=7
 *   node pilar2-midcap-scoring-bb-2026-04.cjs --symbol=AVAXUSDT --pump-24h=4 --min-score=6
 */

const https = require('https');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── Parámetros ───────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);
const SYMBOL      = args.symbol      || 'LINKUSDT';
const CAPITAL     = parseFloat(args.capital     || 100);
const LEVERAGE    = parseFloat(args.leverage    || 5);
const DAYS        = parseInt(args.days          || 365);

// Scoring
const MIN_SCORE     = parseInt(args['min-score']    || 7);  // umbral de entrada (sobre 9)
const RSI_ENTRY     = parseFloat(args['rsi-entry']  || 72);
const PUMP_24H      = parseFloat(args['pump-24h']   || 5);
const VOL_MULT      = parseFloat(args['vol-mult']   || 1.3); // más permisivo que large-cap
const FUNDING_MIN   = parseFloat(args['funding-min']|| 0.01);
// Double BB
const BB_FAST_PER   = parseInt(args['bb-fast-per']  || 4);
const BB_FAST_STD   = parseFloat(args['bb-fast-std']|| 4);
const BB_SLOW_PER   = parseInt(args['bb-slow-per']  || 20);
const BB_SLOW_STD   = parseFloat(args['bb-slow-std']|| 2);
const WICK_MIN_PCT  = parseFloat(args['wick-min']   || 0.2); // mecha como % del rango

// Salidas
const TP_PCT        = parseFloat(args['tp']          || 5);
const SL_PCT        = parseFloat(args['sl']          || 2.5);
const TS_ACTIVATION = parseFloat(args['ts-act']      || 2.5);
const TS_CALLBACK   = parseFloat(args['ts-cb']       || 2);
const MAX_CANDLES   = parseInt(args['max-candles']   || 192); // 48h
const CONFIRM_CANDLES = parseInt(args['confirm']     || 0);  // velas bajistas de confirmación post-señal (0=sin confirmar)
const BTC_7D_MAX    = parseFloat(args['btc-7d-max']  || 999); // solo SHORT si BTC 7d < este % (999=desactivado)

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath, headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d))); }
    ).on('error', reject);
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

// ─── Scoring ─────────────────────────────────────────────────────────────────
function calcScore(params) {
  const { rsi, pump24h, isBearish, wick, range, volOk, fundingPct, bbFast, bbSlow, curHigh } = params;
  let score = 0;
  const breakdown = [];

  // BB doble: 3 pts — señal técnica principal
  const bbHit = bbFast && bbSlow && curHigh >= bbFast.upper && curHigh >= bbSlow.upper;
  if (bbHit) { score += 3; breakdown.push('BB+3'); }

  // RSI sobrecomprado: 2 pts
  if (rsi !== null && rsi >= RSI_ENTRY) { score += 2; breakdown.push(`RSI+2`); }

  // Vela bajista + mecha superior: 2 pts (ambas juntas)
  const wickOk = range > 0 && (wick/range) >= WICK_MIN_PCT/100;
  if (isBearish && wickOk) { score += 2; breakdown.push('Bear+Wick+2'); }
  else if (isBearish)      { score += 1; breakdown.push('Bear+1'); }  // bajista sin mecha suficiente

  // Funding positivo: 1 pt
  if (fundingPct >= FUNDING_MIN) { score += 1; breakdown.push('Fund+1'); }

  // Pump 24h: 1 pt
  if (pump24h >= PUMP_24H) { score += 1; breakdown.push('Pump+1'); }

  return { score, breakdown: breakdown.join(' ') };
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
      return { result:'SL', pnl: -(SL_PCT/100)*notional, candles: i-entryIdx, entry, exit: slPrice };

    const tpPrice = entry * (1 - TP_PCT/100);
    if (low <= tpPrice)
      return { result:'TP', pnl: (TP_PCT/100)*notional, candles: i-entryIdx, entry, exit: tpPrice };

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
  const needBTC = BTC_7D_MAX < 999;
  console.log(`\nDescargando ${SYMBOL} — ${DAYS} días${needBTC ? ' + BTCUSDT contexto' : ''}...\n`);
  const downloads = [fetchAllKlines(SYMBOL, DAYS), fetchAllFunding(SYMBOL, DAYS)];
  if (needBTC) downloads.push(fetchAllKlines('BTCUSDT', DAYS));
  const [candles, fundingHistory, btcCandles] = await Promise.all(downloads);
  console.log(`\n  Total klines: ${candles.length} | Funding records: ${fundingHistory.length}${needBTC ? ` | BTC klines: ${btcCandles.length}` : ''}\n`);

  // Índice BTC por timestamp para lookup O(1) — timestamps alineados en 15m
  const btcByTs = needBTC ? new Map(btcCandles.map(k => [parseInt(k[0]), parseFloat(k[4])])) : null;
  const MS_15M  = 15 * 60 * 1000;
  const MS_7D   = 7 * 24 * 60 * 60 * 1000;

  function getBTC7d(ts) {
    if (!btcByTs) return 0;
    // Los timestamps están alineados en grilla de 15m → lookup directo
    const closeNow = btcByTs.get(ts);
    const close7d  = btcByTs.get(ts - MS_7D);
    if (!closeNow || !close7d) return 0;
    return (closeNow - close7d) / close7d * 100;
  }

  const WARMUP = 100;
  let trades = [];
  // Contadores de señales y motivos de rechazo
  let totalCandidates = 0;
  const rejByScore = {};   // distribución de scores rechazados
  const accByScore = {};   // distribución de scores aceptados

  for (let i = WARMUP; i < candles.length - 1; i++) {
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
    const funding  = getFundingAtTime(fundingHistory, ts);
    const bbFast   = calcBB(opens.slice(0,-1), BB_FAST_PER, BB_FAST_STD);
    const bbSlow   = calcBB(closes.slice(0,-1), BB_SLOW_PER, BB_SLOW_STD);
    const range    = curHigh - curLow;
    const wick     = curHigh - Math.max(curClose, curOpen);
    const isBearish = curClose < curOpen;
    const volOk    = av > 0 && curVol >= av * VOL_MULT;

    // Calcular score para esta vela (sin filtro previo — el scoring decide todo)
    const { score, breakdown } = calcScore({
      rsi, pump24h, isBearish, wick, range, volOk,
      fundingPct: funding, bbFast, bbSlow, curHigh
    });

    totalCandidates++;

    if (score < MIN_SCORE) {
      rejByScore[score] = (rejByScore[score] || 0) + 1;
      continue;
    }

    // Filtro macro: BTC 7d debe estar por debajo del umbral
    if (needBTC) {
      const btc7d = getBTC7d(ts);
      if (btc7d >= BTC_7D_MAX) continue;
    }

    // Confirmación: las próximas N velas deben cerrar bajistas antes de entrar
    if (CONFIRM_CANDLES > 0) {
      let confirmed = true;
      for (let c = 1; c <= CONFIRM_CANDLES; c++) {
        if (i + c >= candles.length) { confirmed = false; break; }
        const cClose = parseFloat(candles[i+c][4]);
        const cOpen  = parseFloat(candles[i+c][1]);
        if (cClose >= cOpen) { confirmed = false; break; }
      }
      if (!confirmed) continue;
    }

    // Entrada al cierre de la última vela de confirmación
    const entryIdx = i + CONFIRM_CANDLES;
    accByScore[score] = (accByScore[score] || 0) + 1;
    const trade = simulateTrade(candles, entryIdx);
    trades.push({
      date: new Date(ts).toISOString().slice(0,10),
      score,
      breakdown,
      rsi: rsi ? rsi.toFixed(1) : 'N/A',
      pump: pump24h.toFixed(1),
      funding: funding.toFixed(4),
      volRatio: av > 0 ? (curVol/av).toFixed(1) : '?',
      ...trade
    });
    i = entryIdx + trade.candles; // no re-entrar durante el trade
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
  const expectancy = total ? ((wins/total * avgWin) - (losses/total * avgLoss)).toFixed(2) : 0;

  // Distribución de scores rechazados
  const rejDist = Object.entries(rejByScore)
    .sort(([a],[b]) => +b - +a)
    .map(([s,c]) => `${s}pts: ${c}`)
    .join('  |  ');
  const accDist = Object.entries(accByScore)
    .sort(([a],[b]) => +b - +a)
    .map(([s,c]) => `${s}pts: ${c}`)
    .join('  |  ');

  console.log(`
══════════════════════════════════════════════════════════════════════
 BACKTEST — Pilar 2 SHORT | MID-CAP | Scoring ponderado + BB dual
 ${SYMBOL} | 15m | $${CAPITAL} × ${LEVERAGE}x | ${DAYS} días (${candles.length} velas)
 Scoring (máx 9): BB×3 + RSI×2 + Bear+Wick×2 + Funding×1 + Pump×1
 Umbral entrada: ≥${MIN_SCORE}/9 | RSI≥${RSI_ENTRY} | pump≥${PUMP_24H}% | funding≥${FUNDING_MIN}%${needBTC ? ` | BTC7d<${BTC_7D_MAX}%` : ''}
 BB: (${BB_FAST_PER},${BB_FAST_STD} open) & (${BB_SLOW_PER},${BB_SLOW_STD} close) | mecha≥${WICK_MIN_PCT}%
 Salida: TP -${TP_PCT}% | SL +${SL_PCT}% | TS act${TS_ACTIVATION}% cb${TS_CALLBACK}% | max 48h
══════════════════════════════════════════════════════════════════════

 DISTRIBUCIÓN DE SCORES:
   Rechazados — ${rejDist || 'ninguno'}
   Aceptados  — ${accDist || 'ninguno'}

 RESULTADOS:
   Trades totales: ${total}  (${(total/DAYS*30).toFixed(1)}/mes estimado)
   Win rate:       ${wr}%  (${wins}W / ${losses}L)
   PnL total:      ${totalPnl>=0?'+':''}$${totalPnl.toFixed(2)}
   PnL/trade:      ${total?(totalPnl/total>=0?'+':'')+'$'+(totalPnl/total).toFixed(2):'N/A'}
   Avg win:        $${avgWin.toFixed(2)}
   Avg loss:       $${avgLoss.toFixed(2)}
   R:R:            ${rr}x
   Expectancy:     ${expectancy>=0?'+':''}$${expectancy}/trade
   Salidas:        ${trades.filter(t=>t.result==='TP').length} TP | ${trades.filter(t=>t.result==='SL').length} SL | ${trades.filter(t=>t.result==='TS').length} TS | ${trades.filter(t=>t.result==='MAX_TIME').length} MAX_TIME

 DETALLE DE TRADES:
 ${'─'.repeat(95)}
 Fecha       Sc  RSI    Pump  Fund%    Vol×  Entry         PnL        Salida   Breakdown
 ${'─'.repeat(95)}
${trades.map(t =>
  ` ${t.date}  ${String(t.score).padStart(2)}  ${t.rsi.padStart(5)}  ${(t.pump+'%').padStart(5)}  ${(t.funding+'%').padStart(7)}  ${t.volRatio.padStart(4)}  $${t.entry.toFixed(2).padStart(9)}` +
  `  ${((t.pnl>=0?'+$':'-$')+Math.abs(t.pnl).toFixed(2)).padEnd(10)}  ${t.result.padEnd(9)}  ${t.breakdown}`
).join('\n')}
══════════════════════════════════════════════════════════════════════
`);
}

main().catch(e => { console.error('[ERROR]', e.message); process.exit(1); });
