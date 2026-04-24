/**
 * Backtest Pilar 2 — Grid de Volatilidad V2
 *
 * Mejoras vs V1:
 *   1. Stop más ajustado: -$10 (era -$15)
 *   2. TP mínimo de tiempo: no salir por techo si < MIN_TP_HOURS (era 0)
 *   3. Filtro ATR más exigente: >3.5% (era >2.5%)
 *
 * Uso:
 *   node pilar2-grid-volatilidad-v2-2026-04.cjs
 *   node pilar2-grid-volatilidad-v2-2026-04.cjs --symbol=ADAUSDT --stop=8 --minTpHours=12
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const arg = k => { const a = process.argv.find(x => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : null; };

const SYMBOL        = (arg('symbol') || 'SOLUSDT').toUpperCase();
const CAPITAL       = parseFloat(arg('capital')     || '200');
const LEVERAGE      = parseFloat(arg('leverage')    || '3');
const GRIDS         = parseInt(arg('grids')         || '30');
const RANGE_PCT     = parseFloat(arg('range')       || '0.15');
const MAX_DAYS      = parseFloat(arg('days')        || '3');
const STOP_LOSS     = parseFloat(arg('stop')        || '10');   // V2: -$10
const MIN_TP_HOURS  = parseInt(arg('minTpHours')    || '8');    // V2: mín 8h antes de salir por techo
const FEE_RT        = 0.0008;

// Filtros de entrada
const RSI_MIN       = 35;
const RSI_MAX       = 65;
const ER_MAX        = 0.15;
const ATR_MIN_PCT   = 0.035;   // V2: 3.5% (era 2.5%)
const CHG24_MAX     = 0.05;
const MIN_NEUTRAL   = 6;

const GRID_SPACING       = RANGE_PCT / GRIDS;
const NOTIONAL_TOTAL     = CAPITAL * LEVERAGE;
const NOTIONAL_GRID      = NOTIONAL_TOTAL / GRIDS;
const PROFIT_CYCLE_GROSS = GRID_SPACING * NOTIONAL_GRID;
const PROFIT_CYCLE_NET   = PROFIT_CYCLE_GROSS - FEE_RT * NOTIONAL_GRID;

// ─── Fetch ────────────────────────────────────────────────────────────────────
const envRaw  = fs.readFileSync(path.join(__dirname, '../../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

function get(urlPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: 'fapi.binance.com', path: urlPath, method: 'GET',
        headers: { 'X-MBX-APIKEY': API_KEY } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d))); }
    );
    req.on('error', reject); req.end();
  });
}

async function fetchAll(symbol, interval, startTime) {
  const all = []; let from = startTime;
  while (from < Date.now()) {
    const p = new URLSearchParams({ symbol, interval, limit: '1000', startTime: String(from) });
    const batch = await get(`/fapi/v1/klines?${p}`);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length - 1][0]) + 1;
    await new Promise(r => setTimeout(r, 220));
  }
  return all;
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcRSI(closes, period = 14) {
  const rsi = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return rsi;
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) avgGain += d / period; else avgLoss -= d / period;
  }
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return rsi;
}

function calcER(closes, n = 20) {
  const er = new Array(closes.length).fill(null);
  for (let i = n; i < closes.length; i++) {
    const netMove = Math.abs(closes[i] - closes[i - n]);
    let pathLen = 0;
    for (let j = i - n + 1; j <= i; j++) pathLen += Math.abs(closes[j] - closes[j - 1]);
    er[i] = pathLen === 0 ? 0 : netMove / pathLen;
  }
  return er;
}

function calcATRpct(klines, period = 14) {
  const atr = new Array(klines.length).fill(null);
  let prevATR = null;
  for (let i = 1; i < klines.length; i++) {
    const h = parseFloat(klines[i][2]), l = parseFloat(klines[i][3]), p = parseFloat(klines[i-1][4]);
    const tr = Math.max(h - l, Math.abs(h - p), Math.abs(l - p));
    if (i < period) continue;
    if (i === period) {
      let sum = 0;
      for (let j = 1; j <= period; j++) {
        const hj = parseFloat(klines[j][2]), lj = parseFloat(klines[j][3]), pj = parseFloat(klines[j-1][4]);
        sum += Math.max(hj - lj, Math.abs(hj - pj), Math.abs(lj - pj));
      }
      prevATR = sum / period;
    } else {
      prevATR = (prevATR * (period - 1) + tr) / period;
    }
    atr[i] = prevATR / parseFloat(klines[i][4]);
  }
  return atr;
}

// ─── Simulación ───────────────────────────────────────────────────────────────
function simulateGrid(klines, entryIdx) {
  const entryPrice = parseFloat(klines[entryIdx][4]);
  const rMin = entryPrice * (1 - RANGE_PCT / 2);
  const rMax = entryPrice * (1 + RANGE_PCT / 2);
  const maxCandles = Math.ceil(MAX_DAYS * 24);

  let realizedPnL = 0;
  let candlesRun  = 0;
  let exitReason  = 'max_time';

  for (let i = entryIdx + 1; i < klines.length && candlesRun < maxCandles; i++) {
    candlesRun++;
    const high  = Math.min(parseFloat(klines[i][2]), rMax);
    const low   = Math.max(parseFloat(klines[i][3]), rMin);
    const close = parseFloat(klines[i][4]);

    if (high > low) {
      const cycles = Math.floor((high - low) / entryPrice / GRID_SPACING);
      realizedPnL += cycles * PROFIT_CYCLE_NET;
    }

    const pos = (close - rMin) / (rMax - rMin);
    const longFrac = pos < 0.5 ? (0.5 - pos) * 2 : 0;
    const unrealized = -(longFrac * NOTIONAL_TOTAL * 0.5 * Math.abs(close - entryPrice) / entryPrice);
    const totalPnL = realizedPnL + unrealized;

    // Stop por pérdida fija
    if (totalPnL <= -STOP_LOSS) {
      return { realizedPnL, unrealized, totalPnL: -STOP_LOSS, candlesRun, exitReason: 'stop', entryPrice, rMin, rMax };
    }

    // TP: precio llega al techo Y ya pasaron MIN_TP_HOURS horas (V2)
    if (close >= rMax * 0.98 && candlesRun >= MIN_TP_HOURS) {
      return { realizedPnL, unrealized, totalPnL: realizedPnL, candlesRun, exitReason: 'tp', entryPrice, rMin, rMax };
    }

    // Breakout hacia abajo
    if (close < rMin) {
      return { realizedPnL, unrealized, totalPnL: Math.max(totalPnL, -STOP_LOSS), candlesRun, exitReason: 'breakout_down', entryPrice, rMin, rMax };
    }
  }

  const lastClose = parseFloat(klines[Math.min(entryIdx + candlesRun, klines.length - 1)][4]);
  const pos = (lastClose - rMin) / (rMax - rMin);
  const longFrac = pos < 0.5 ? (0.5 - pos) * 2 : 0;
  const unrealized = -(longFrac * NOTIONAL_TOTAL * 0.5 * Math.abs(lastClose - entryPrice) / entryPrice);
  return { realizedPnL, unrealized, totalPnL: realizedPnL + unrealized, candlesRun, exitReason, entryPrice, rMin, rMax };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log(`\nDescargando ${SYMBOL} 1h...`);
  const klines = await fetchAll(SYMBOL, '1h', new Date('2022-08-01').getTime());
  console.log(`${klines.length} velas.`);

  const closes = klines.map(k => parseFloat(k[4]));
  const rsi    = calcRSI(closes, 14);
  const er     = calcER(closes, 20);
  const atr    = calcATRpct(klines, 14);

  const results = []; let lastExitIdx = 0;

  for (let i = 50; i < klines.length - MAX_DAYS * 24 - 1; i++) {
    if (i < lastExitIdx) continue;
    if (!rsi[i] || !er[i] || !atr[i]) continue;

    // RSI neutral streak
    let streak = 0;
    for (let j = i - MIN_NEUTRAL + 1; j <= i; j++)
      if (rsi[j] && rsi[j] >= RSI_MIN && rsi[j] <= RSI_MAX) streak++;
    if (streak < MIN_NEUTRAL) continue;

    if (er[i] > ER_MAX) continue;
    if (atr[i] < ATR_MIN_PCT) continue;  // V2: más exigente

    const chg24 = Math.abs((closes[i] - closes[i - 24]) / closes[i - 24]);
    if (chg24 > CHG24_MAX) continue;

    const sim = simulateGrid(klines, i);
    const ts  = new Date(parseInt(klines[i][0])).toISOString().slice(0, 10);
    results.push({
      date: ts, entryPrice: sim.entryPrice.toFixed(2),
      rMin: sim.rMin.toFixed(2), rMax: sim.rMax.toFixed(2),
      days: (sim.candlesRun / 24).toFixed(1),
      realized: sim.realizedPnL.toFixed(2),
      totalPnL: sim.totalPnL.toFixed(2),
      exit: sim.exitReason,
      rsi: rsi[i].toFixed(1), er: er[i].toFixed(3),
    });
    lastExitIdx = i + sim.candlesRun + 1;
  }

  const wins   = results.filter(r => parseFloat(r.totalPnL) > 0);
  const losses = results.filter(r => parseFloat(r.totalPnL) <= 0);
  const total  = results.reduce((s, r) => s + parseFloat(r.totalPnL), 0);
  const avgW   = wins.length   ? wins.reduce((s,r)   => s + parseFloat(r.totalPnL), 0) / wins.length   : 0;
  const avgL   = losses.length ? losses.reduce((s,r) => s + parseFloat(r.totalPnL), 0) / losses.length : 0;
  const byExit = results.reduce((a, r) => { a[r.exit] = (a[r.exit]||0)+1; return a; }, {});

  const V1 = { trades: 59, winRate: 69, total: 77.28, ratio: 0.58, avgW: 7.95, avgL: -13.81 };

  console.log(`\n${'═'.repeat(66)}`);
  console.log(` BACKTEST V2 — Grid de Volatilidad — ${SYMBOL}`);
  console.log(`${'═'.repeat(66)}`);
  console.log(` Cambios V2: stop -$${STOP_LOSS} | ATR >${(ATR_MIN_PCT*100).toFixed(1)}% | TP mín ${MIN_TP_HOURS}h`);
  console.log(`${'─'.repeat(66)}`);
  console.log(` Métrica              V1          V2          Δ`);
  console.log(`${'─'.repeat(66)}`);
  console.log(` Entradas         ${String(V1.trades).padEnd(12)}${String(results.length).padEnd(12)}${results.length - V1.trades}`);
  console.log(` Win rate         ${(V1.winRate+'%').padEnd(12)}${(wins.length/results.length*100).toFixed(0)+'%'.padEnd(11)} `);
  console.log(` PnL total        +$${String(V1.total.toFixed(2)).padEnd(10)}${(total>=0?'+':'')}$${String(Math.abs(total).toFixed(2)).padEnd(10)} ${(total-V1.total>=0?'+':'')}$${(total-V1.total).toFixed(2)}`);
  console.log(` Ganancia prom.   +$${String(V1.avgW.toFixed(2)).padEnd(10)}+$${String(avgW.toFixed(2)).padEnd(10)} `);
  console.log(` Pérdida prom.    $${String(V1.avgL.toFixed(2)).padEnd(10)}$${String(avgL.toFixed(2)).padEnd(10)} `);
  console.log(` Ratio            ${String(V1.ratio+'x').padEnd(12)}${Math.abs(avgL)>0?(Math.abs(avgW/avgL)).toFixed(2)+'x':'∞'}`);
  console.log(`${'─'.repeat(66)}`);
  console.log(` Salidas: ${Object.entries(byExit).map(([k,v])=>`${k}=${v}`).join(' | ')}`);
  console.log(`${'─'.repeat(66)}`);
  console.log(` Detalle:`);
  console.log(` ${'Fecha'.padEnd(12)} ${'Entrada'.padEnd(10)} ${'Días'.padEnd(6)} ${'PnL'.padEnd(10)} Salida`);
  results.forEach(r => {
    const p = parseFloat(r.totalPnL);
    console.log(` ${r.date.padEnd(12)} ${r.entryPrice.padEnd(10)} ${r.days.padEnd(6)} ${((p>=0?'+':'')+'$'+Math.abs(p).toFixed(2)).padEnd(10)} ${r.exit}`);
  });
  console.log(`${'═'.repeat(66)}\n`);
})();
