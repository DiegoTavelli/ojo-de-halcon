'use strict';
/**
 * backtest-link-v2.cjs — LINKUSDT 365d, filtro v2 mejorado
 *
 * Baseline (v1): 417 trades · WR 60.2% · PnL +$155.79
 *   TP 248 · SL 161 · MAX 8
 *
 * Cambios v2 (del análisis analyze-link.cjs):
 *   VETO  SHORT + BTC BULLISH (WR 29%, -$14)
 *   VETO  SHORT H21            (WR 20%, -$6  — era +1 punto)
 *   VETO  SHORT H08            (WR 37.5%, -$4 — era +2 puntos → ahora -1)
 *   FIX   SHORT RSI 45-55 → +2 pts (era +1, WR 80%)
 *   FIX   LONG H15 separado de H16-17: H15 +2, H16-17 veto
 */

const https = require('https');

const BASE    = 'https://fapi.binance.com';
const DAYS    = 365;
const END_TS  = Date.now();
const START_TS = END_TS - DAYS * 24 * 60 * 60 * 1000;

const CAPITAL  = 20;
const LEVERAGE = 10;
const TP_PCT   = 1.0;
const SL_PCT   = 1.0;
const PNL_WIN  = CAPITAL * LEVERAGE * TP_PCT / 100;   // $2.00
const PNL_LOSS = -CAPITAL * LEVERAGE * SL_PCT / 100;  // -$2.00

// ── Filtro LINK v2 ────────────────────────────────────────────────────────────

function filterLINK_v2(s) {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  // Vetos duros (heredados v1)
  if (direction === 'SHORT' && hourUTC === 6)  return { approved: false, reason: 'veto H06' };
  if (direction === 'SHORT' && hourUTC === 22) return { approved: false, reason: 'veto H22' };
  if (direction === 'SHORT' && monthUTC === 9) return { approved: false, reason: 'veto Sep' };
  if (direction === 'LONG'  && volRatio >= 2.0) return { approved: false, reason: 'veto vol≥2 LONG' };

  // Nuevos vetos v2
  if (direction === 'SHORT' && btcBias === 'BULLISH')
    return { approved: false, reason: 'veto SHORT+BTC_BULL (WR 29%, -$14)' };
  if (direction === 'SHORT' && hourUTC === 21)
    return { approved: false, reason: 'veto H21 SHORT (WR 20%, -$6)' };
  if (direction === 'LONG'  && hourUTC === 16)
    return { approved: false, reason: 'veto LONG H16 (WR<50%)' };
  if (direction === 'LONG'  && hourUTC === 17)
    return { approved: false, reason: 'veto LONG H17 (WR<50%)' };

  let score = 0;

  // ── Mecha ─────────────────────────────────────────────────────────────────────
  if (mechaPct < 20)       score += 3;
  else if (mechaPct < 30)  score += 1;
  else if (mechaPct >= 50) score -= 1;

  // ── Vol ───────────────────────────────────────────────────────────────────────
  if (volRatio < 0.5)                          score -= 3;
  else if (volRatio >= 0.75 && volRatio < 2.0) score += 2;
  else if (volRatio >= 0.5  && volRatio < 0.75) score += 1;
  else                                          score += 1; // >=2

  // ── Hora SHORT (v2) ───────────────────────────────────────────────────────────
  if (direction === 'SHORT') {
    if (hourUTC >= 1 && hourUTC <= 4)        score += 3;  // Asia media
    else if (hourUTC === 9 || hourUTC === 10) score += 2; // Europa (H08 vetado)
    else if (hourUTC >= 13 && hourUTC <= 17)  score += 2; // EEUU
    else if (hourUTC === 7)                   score -= 1;
    else if (hourUTC === 12)                  score -= 1;
    else if (hourUTC === 8)                   score -= 1; // v2: penalizar H08
    // H21 ya vetado arriba
  } else {
    // ── Hora LONG (v2) ────────────────────────────────────────────────────────
    if (hourUTC >= 2 && hourUTC <= 6)         score += 2; // Asia tarde / madrugada
    else if (hourUTC === 15)                  score += 2; // H15 separado ✅ WR 84%
    else if (hourUTC === 0 || hourUTC === 20 || hourUTC === 21) score += 1;
    else if (hourUTC === 9)                   score -= 2;
    // H16, H17 ya vetados arriba
  }

  // ── BTC bias ──────────────────────────────────────────────────────────────────
  // SHORT+BTC_BULL ya vetado. Solo quedan los otros casos:
  if (direction === 'SHORT' && btcBias === 'BEARISH')  score += 1;
  else if (direction === 'LONG' && btcBias === 'BULLISH') score += 2;
  else if (direction === 'LONG' && btcBias === 'BEARISH') score -= 2;

  // ── RSI (v2) ──────────────────────────────────────────────────────────────────
  if (direction === 'SHORT') {
    if (rsi15m >= 45 && rsi15m <= 55)      score += 2; // v2: WR 80% → +2
    else if (rsi15m >= 55 && rsi15m <= 80) score += 1; // zona alta
  } else {
    if (rsi15m >= 30 && rsi15m <= 55) score += 1;
  }

  // ── Meses buenos ─────────────────────────────────────────────────────────────
  if (direction === 'SHORT' && (monthUTC === 6 || monthUTC === 7)) score += 1;

  const approved = score >= 4;
  return { approved, score };
}

// ── Descarga de datos ─────────────────────────────────────────────────────────

function fetchKlines(symbol, interval, startTime, endTime) {
  return new Promise((resolve, reject) => {
    const url = `${BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${startTime}&endTime=${endTime}&limit=1000`;
    https.get(url, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } });
    }).on('error', reject);
  });
}

async function fetchAll(symbol, interval, startTs, endTs) {
  const candles = [];
  let cur = startTs;
  while (cur < endTs) {
    const batch = await fetchKlines(symbol, interval, cur, endTs);
    if (!batch.length) break;
    candles.push(...batch);
    cur = batch[batch.length-1][0] + 1;
    if (batch.length < 1000) break;
  }
  return candles;
}

// ── Indicadores ───────────────────────────────────────────────────────────────

function rsi(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  let gains = 0, losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) gains += d; else losses -= d;
  }
  const rs = (gains / period) / ((losses / period) || 0.0001);
  return 100 - 100 / (1 + rs);
}

function btcBias4h(btc4h, idx) {
  if (idx < 3) return 'NEUTRAL';
  const c = parseFloat(btc4h[idx][4]);
  const o3 = parseFloat(btc4h[idx-3][1]);
  const pct = (c - o3) / o3 * 100;
  if (pct > 1)  return 'BULLISH';
  if (pct < -1) return 'BEARISH';
  return 'NEUTRAL';
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('Descargando LINKUSDT 15m + 1h + BTC 4h (365d)...');
  const [c15m, c1h, cBtc4h] = await Promise.all([
    fetchAll('LINKUSDT', '15m', START_TS, END_TS),
    fetchAll('LINKUSDT', '1h', START_TS, END_TS),
    fetchAll('BTCUSDT',  '4h', START_TS, END_TS),
  ]);
  console.log(`15m: ${c15m.length} | 1h: ${c1h.length} | BTC4h: ${cBtc4h.length}`);

  const idx1h  = new Map(c1h.map((c, i) => [c[0], i]));
  const idxBtc = new Map(cBtc4h.map((c, i) => [c[0], i]));
  const PERIOD_1H = 60 * 60 * 1000;
  const PERIOD_4H = 4 * 60 * 60 * 1000;

  let total = 0, wins = 0, totalPnl = 0;
  let tp = 0, sl = 0, maxTime = 0;
  let rejNoSetup = 0, rejSMC = 0, rejFilter = 0;
  let totalShorts = 0, winsShorts = 0, pnlShorts = 0;
  let totalLongs  = 0, winsLongs  = 0, pnlLongs  = 0;

  for (let i = 50; i < c15m.length - 1; i++) {
    const c = c15m[i];
    const open = parseFloat(c[1]), high = parseFloat(c[2]);
    const low  = parseFloat(c[3]), close = parseFloat(c[4]);
    const vol  = parseFloat(c[5]);
    const ts   = c[0];

    const range = high - low;
    if (range === 0) continue;

    const vols20 = c15m.slice(i-20, i).map(x => parseFloat(x[5]));
    const avgVol = vols20.reduce((a,b) => a+b, 0) / vols20.length;
    const volRatio = avgVol > 0 ? vol / avgVol : 1;

    const wickBot = Math.min(open, close) - low;
    const wickTop = high - Math.max(open, close);
    const body    = Math.abs(close - open);

    const isLongSetup  = wickBot > body * 0.5 && wickBot > range * 0.2;
    const isShortSetup = wickTop > body * 0.5 && wickTop > range * 0.2;
    if (!isLongSetup && !isShortSetup) { rejNoSetup++; continue; }

    const closes15 = c15m.slice(Math.max(0, i-30), i+1).map(x => parseFloat(x[4]));
    const rsi15m = rsi(closes15);

    const alignTs = Math.floor(ts / PERIOD_1H) * PERIOD_1H;
    const i1h = idx1h.get(alignTs) ?? -1;
    if (i1h < 4) continue;
    const smc1h = parseFloat(c1h[i1h][4]) > parseFloat(c1h[i1h-3][1]) ? 'BULL' : 'BEAR';

    const btcTs = Math.floor(ts / PERIOD_4H) * PERIOD_4H;
    const iBtc  = idxBtc.get(btcTs) ?? -1;
    if (iBtc < 3) continue;
    const btcBiasVal = btcBias4h(cBtc4h, iBtc);

    const directions = [];
    if (isLongSetup  && smc1h === 'BULL') directions.push('LONG');
    if (isShortSetup && smc1h === 'BEAR') directions.push('SHORT');
    if (!directions.length) { rejSMC++; continue; }

    const hourUTC  = new Date(ts).getUTCHours();
    const monthUTC = new Date(ts).getUTCMonth() + 1;
    const mechaPct = isShortSetup ? (wickTop / range * 100) : (wickBot / range * 100);

    for (const direction of directions) {
      const signal = { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias: btcBiasVal, rsi15m };
      const result = filterLINK_v2(signal);
      if (!result.approved) { rejFilter++; continue; }

      // Simular salida en siguiente vela
      const next  = c15m[i + 1];
      if (!next) continue;
      const nHigh = parseFloat(next[2]), nLow = parseFloat(next[3]);
      const entry = close;
      let won;
      if (direction === 'SHORT') {
        const tpP = entry * (1 - TP_PCT / 100);
        const slP = entry * (1 + SL_PCT / 100);
        won = nLow <= tpP ? true : nHigh >= slP ? false : null;
      } else {
        const tpP = entry * (1 + TP_PCT / 100);
        const slP = entry * (1 - SL_PCT / 100);
        won = nHigh >= tpP ? true : nLow <= slP ? false : null;
      }
      if (won === null) { maxTime++; continue; }

      const pnl = won ? PNL_WIN : PNL_LOSS;
      total++; totalPnl += pnl;
      if (won) wins++;
      if (won) tp++; else sl++;

      if (direction === 'SHORT') {
        totalShorts++; pnlShorts += pnl;
        if (won) winsShorts++;
      } else {
        totalLongs++; pnlLongs += pnl;
        if (won) winsLongs++;
      }
    }
  }

  const wr = total > 0 ? (wins / total * 100).toFixed(1) : '0.0';
  const wrS = totalShorts > 0 ? (winsShorts / totalShorts * 100).toFixed(1) : 'N/A';
  const wrL = totalLongs  > 0 ? (winsLongs  / totalLongs  * 100).toFixed(1) : 'N/A';

  console.log('');
  console.log('═'.repeat(60));
  console.log(` BACKTEST LINK v2 — 365d | $${CAPITAL}×${LEVERAGE}x | TP${TP_PCT}% SL${SL_PCT}%`);
  console.log('═'.repeat(60));
  console.log('');
  console.log(' SEÑALES RECHAZADAS:');
  console.log(`   Sin setup BB:          ${rejNoSetup}`);
  console.log(`   SMC veto:              ${rejSMC}`);
  console.log(`   Filtro v2:             ${rejFilter}`);
  console.log('');
  console.log(` COMBINADO: ${total} trades · WR ${wr}% · PnL $${totalPnl.toFixed(2)}`);
  console.log(`   TP ${tp} · SL ${sl} · MAX_TIME ${maxTime}`);
  console.log('');
  console.log(` SHORTS (${totalShorts}): WR ${wrS}% · PnL $${pnlShorts.toFixed(2)}`);
  console.log(` LONGS  (${totalLongs}):  WR ${wrL}% · PnL $${pnlLongs.toFixed(2)}`);
  console.log('');
  console.log(' BASELINE v1:  417 trades · WR 60.2% · PnL +$155.79');
  console.log('              TP 248 · SL 161 · MAX 8');
  console.log('═'.repeat(60));
}

main().catch(console.error);
