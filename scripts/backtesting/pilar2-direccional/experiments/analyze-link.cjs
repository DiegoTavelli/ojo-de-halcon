/**
 * Análisis profundo LINK — breakdown por hora, dirección, vol, RSI, BTC bias
 * Reutiliza la misma lógica del backtest principal pero reporta desglose detallado.
 */

const https = require('https');

const BASE = 'https://fapi.binance.com';
const DAYS = 365;
const END_TS = Date.now();
const START_TS = END_TS - DAYS * 24 * 60 * 60 * 1000;

// ── Filtro LINK (copia del filter actual) ─────────────────────────────────────

function filterLINK(s) {
  const { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias, rsi15m } = s;

  if (direction === 'SHORT' && hourUTC === 6)  return { approved: false, reason: 'veto H06' };
  if (direction === 'SHORT' && hourUTC === 22) return { approved: false, reason: 'veto H22' };
  if (direction === 'SHORT' && monthUTC === 9) return { approved: false, reason: 'veto Sep' };
  if (direction === 'LONG'  && volRatio >= 2.0) return { approved: false, reason: 'veto vol≥2 LONG' };

  let score = 0;

  // Mecha
  if (mechaPct < 20)       score += 3;
  else if (mechaPct < 30)  score += 1;
  else if (mechaPct >= 50) score -= 1;

  // Vol
  if (volRatio < 0.5)                        score -= 3;
  else if (volRatio >= 0.75 && volRatio < 2) score += 2;
  else if (volRatio >= 0.5 && volRatio < 0.75) score += 1;
  else score += 1; // >=2

  // Hora SHORT
  if (direction === 'SHORT') {
    if (hourUTC >= 1 && hourUTC <= 4)          score += 3;
    else if ([8,9,10].includes(hourUTC))        score += 2;
    else if (hourUTC >= 13 && hourUTC <= 17)    score += 2;
    else if (hourUTC === 21)                    score += 1;
    else if (hourUTC === 7)                     score -= 1;
    else if (hourUTC === 12)                    score -= 1;
  } else {
    if ((hourUTC >= 2 && hourUTC <= 6) || (hourUTC >= 15 && hourUTC <= 18)) score += 2;
    else if ([0,20,21].includes(hourUTC))       score += 1;
    else if (hourUTC === 9)                     score -= 2;
  }

  // BTC
  if (direction === 'SHORT' && btcBias === 'BEARISH') score += 1;
  else if (direction === 'LONG' && btcBias === 'BULLISH') score += 2;
  else if (direction === 'LONG' && btcBias === 'BEARISH') score -= 2;

  // RSI
  if (direction === 'SHORT' && rsi15m >= 60 && rsi15m <= 80) score += 1;
  else if (direction === 'LONG' && rsi15m >= 30 && rsi15m <= 55) score += 1;

  // Mes
  if (direction === 'SHORT' && [6,7].includes(monthUTC)) score += 1;

  const approved = score >= 4;
  return { approved, score };
}

// ── Descarga de klines ────────────────────────────────────────────────────────

function fetchKlines(symbol, interval, startTime, endTime, limit = 1000) {
  return new Promise((resolve, reject) => {
    const url = `${BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${startTime}&endTime=${endTime}&limit=${limit}`;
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

// ── Helpers ───────────────────────────────────────────────────────────────────

function rsi(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  let gains = 0, losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) gains += d; else losses -= d;
  }
  const rs = gains / period / (losses / period || 0.0001);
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

// ── Análisis por dimensión ────────────────────────────────────────────────────

function addTrade(map, key, won, pnl) {
  if (!map[key]) map[key] = { w: 0, l: 0, pnl: 0 };
  map[key].pnl += pnl;
  if (won) map[key].w++; else map[key].l++;
}

function printMap(map, label, sort = 'pnl') {
  const entries = Object.entries(map).map(([k, v]) => ({
    k, w: v.w, l: v.l, total: v.w + v.l,
    wr: (v.w / (v.w + v.l) * 100).toFixed(1),
    pnl: v.pnl.toFixed(2),
  }));
  entries.sort((a, b) => parseFloat(b.pnl) - parseFloat(a.pnl));
  console.log(`\n── ${label} ─────────────────────────────`);
  console.log(`${'Key'.padEnd(18)} ${'N'.padStart(4)} ${'WR%'.padStart(6)} ${'PnL'.padStart(8)}`);
  for (const e of entries) {
    const flag = parseFloat(e.pnl) < -5 ? ' ⚠️' : parseFloat(e.wr) >= 70 ? ' ✅' : '';
    console.log(`${String(e.k).padEnd(18)} ${String(e.total).padStart(4)} ${e.wr.padStart(6)} ${e.pnl.padStart(8)}${flag}`);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('Descargando LINK 15m, 1h, BTC 4h...');
  const [c15m, c1h, cBtc4h] = await Promise.all([
    fetchAll('LINKUSDT', '15m', START_TS, END_TS),
    fetchAll('LINKUSDT', '1h', START_TS, END_TS),
    fetchAll('BTCUSDT',  '4h', START_TS, END_TS),
  ]);
  console.log(`15m: ${c15m.length} | 1h: ${c1h.length} | BTC4h: ${cBtc4h.length}`);

  const TP_PCT = 1.0, SL_PCT = 1.0;
  const PNL_WIN = 20 * 10 * TP_PCT / 100;
  const PNL_LOSS = -20 * 10 * SL_PCT / 100;

  // Índices para lookup rápido
  const idx1h = new Map(c1h.map((c, i) => [c[0], i]));
  const idxBtc = new Map(cBtc4h.map((c, i) => [c[0], i]));

  const PERIOD_15 = 15 * 60 * 1000;
  const PERIOD_1H = 60 * 60 * 1000;
  const PERIOD_4H = 4 * 60 * 60 * 1000;

  // Dimensiones de análisis
  const byHourShort = {}, byHourLong = {};
  const byVolBucket = {}, byRsiBucket = {}, byBtcBias = {};
  const byMechaBucket = {}, byScore = {}, byHourDir = {};
  const byBtcXdir = {};

  let total = 0, wins = 0, totalPnl = 0;

  for (let i = 50; i < c15m.length - 1; i++) {
    const c = c15m[i];
    const open = parseFloat(c[1]), high = parseFloat(c[2]);
    const low = parseFloat(c[3]),  close = parseFloat(c[4]);
    const vol = parseFloat(c[5]);
    const ts = c[0];

    // BB touch detectado por variación de precio
    const range = high - low;
    if (range === 0) continue;

    // Volumen ratio (vs promedio 20 velas)
    const vols20 = c15m.slice(i-20, i).map(x => parseFloat(x[5]));
    const avgVol = vols20.reduce((a, b) => a + b, 0) / vols20.length;
    const volRatio = avgVol > 0 ? vol / avgVol : 1;

    const wickBot = Math.min(open, close) - low;
    const wickTop = high - Math.max(open, close);
    const body = Math.abs(close - open);

    // Solo velas con mecha significativa (BB touch simulado)
    const isLongSetup  = wickBot > body * 0.5 && wickBot > range * 0.2;
    const isShortSetup = wickTop > body * 0.5 && wickTop > range * 0.2;
    if (!isLongSetup && !isShortSetup) continue;

    // RSI 15m
    const closes15 = c15m.slice(Math.max(0, i-30), i+1).map(x => parseFloat(x[4]));
    const rsi15m = rsi(closes15);

    // 1h alineación SMC (simplificado: trend de las últimas 4 velas 1h)
    const alignTs = Math.floor(ts / PERIOD_1H) * PERIOD_1H;
    const i1h = idx1h.get(alignTs) ?? -1;
    if (i1h < 4) continue;
    const smc1h = parseFloat(c1h[i1h][4]) > parseFloat(c1h[i1h-3][1]) ? 'BULL' : 'BEAR';

    // BTC 4h bias
    const btcTs = Math.floor(ts / PERIOD_4H) * PERIOD_4H;
    const iBtc = idxBtc.get(btcTs) ?? -1;
    if (iBtc < 3) continue;
    const btcBiasVal = btcBias4h(cBtc4h, iBtc);

    // Dirección del setup
    const directions = [];
    if (isLongSetup  && smc1h === 'BULL') directions.push('LONG');
    if (isShortSetup && smc1h === 'BEAR') directions.push('SHORT');
    if (!directions.length) continue;

    const hourUTC  = new Date(ts).getUTCHours();
    const monthUTC = new Date(ts).getUTCMonth() + 1;
    const mechaPct = isShortSetup ? (range > 0 ? wickTop / range * 100 : 0)
                                  : (range > 0 ? wickBot / range * 100 : 0);

    for (const direction of directions) {
      const signal = { direction, hourUTC, monthUTC, volRatio, mechaPct, btcBias: btcBiasVal, rsi15m };
      const result = filterLINK(signal);
      if (!result.approved) continue;

      // Simular resultado en siguiente vela
      const next = c15m[i + 1];
      if (!next) continue;
      const nHigh = parseFloat(next[2]), nLow = parseFloat(next[3]);
      const entry = close;
      let won;
      if (direction === 'SHORT') {
        const tp = entry * (1 - TP_PCT / 100);
        const sl = entry * (1 + SL_PCT / 100);
        won = nLow <= tp ? true : nHigh >= sl ? false : null;
      } else {
        const tp = entry * (1 + TP_PCT / 100);
        const sl = entry * (1 - SL_PCT / 100);
        won = nHigh >= tp ? true : nLow <= sl ? false : null;
      }
      if (won === null) continue;

      const pnl = won ? PNL_WIN : PNL_LOSS;
      total++; totalPnl += pnl;
      if (won) wins++;

      // Dimensiones
      const hKey = `H${String(hourUTC).padStart(2,'0')}`;
      if (direction === 'SHORT') addTrade(byHourShort, hKey, won, pnl);
      else addTrade(byHourLong, hKey, won, pnl);

      const vBucket = volRatio < 0.5 ? '<0.5' : volRatio < 0.75 ? '0.5-0.75' : volRatio < 1.0 ? '0.75-1.0' : volRatio < 1.5 ? '1.0-1.5' : volRatio < 2.0 ? '1.5-2.0' : '≥2.0';
      addTrade(byVolBucket, vBucket, won, pnl);

      const rBucket = rsi15m < 30 ? '<30' : rsi15m < 45 ? '30-45' : rsi15m < 55 ? '45-55' : rsi15m < 65 ? '55-65' : rsi15m < 75 ? '65-75' : '≥75';
      addTrade(byRsiBucket, `${direction}:RSI${rBucket}`, won, pnl);

      const mBucket = mechaPct < 20 ? '<20' : mechaPct < 30 ? '20-30' : mechaPct < 40 ? '30-40' : mechaPct < 50 ? '40-50' : '≥50';
      addTrade(byMechaBucket, `${direction}:mecha${mBucket}%`, won, pnl);

      addTrade(byBtcBias, `${direction}:BTC${btcBiasVal}`, won, pnl);
      addTrade(byScore, `score${result.score}`, won, pnl);
      addTrade(byHourDir, `${direction}:H${String(hourUTC).padStart(2,'0')}`, won, pnl);
    }
  }

  console.log(`\n${'='.repeat(60)}`);
  console.log(` ANÁLISIS LINK 365d | ${total} trades | WR ${(wins/total*100).toFixed(1)}% | PnL $${totalPnl.toFixed(2)}`);
  console.log(`${'='.repeat(60)}`);

  printMap(byHourShort,   'SHORTS por hora UTC');
  printMap(byHourLong,    'LONGS por hora UTC');
  printMap(byVolBucket,   'Por vol ratio');
  printMap(byRsiBucket,   'Por RSI 15m × dirección');
  printMap(byMechaBucket, 'Por mecha % × dirección');
  printMap(byBtcBias,     'Por BTC bias × dirección');
  printMap(byScore,       'Por score');
}

main().catch(console.error);
