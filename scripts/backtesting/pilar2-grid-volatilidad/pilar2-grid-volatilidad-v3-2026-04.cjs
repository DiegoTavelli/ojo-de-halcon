/**
 * Backtest Pilar 2 — Grid de Volatilidad V3
 *
 * Cambio principal vs V2:
 *   - Un solo mecanismo de salida: PnL total (realizado + no realizado)
 *   - TP: cuando PnL total >= +TAKE_PROFIT  (default +$15)
 *   - SL: cuando PnL total <= -STOP_LOSS    (default -$10)
 *   - Sin salida por precio en techo ni breakout_down
 *   Esto replica exactamente cómo funciona en Binance (stop por PnL + TP por PnL)
 *
 * Uso:
 *   node pilar2-grid-volatilidad-v3-2026-04.cjs
 *   node pilar2-grid-volatilidad-v3-2026-04.cjs --symbol=ADAUSDT --stop=8 --tp=20
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const arg = k => { const a = process.argv.find(x => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : null; };

const SYMBOL       = (arg('symbol') || 'SOLUSDT').toUpperCase();
const CAPITAL      = parseFloat(arg('capital')  || '200');
const LEVERAGE     = parseFloat(arg('leverage') || '3');
const GRIDS        = parseInt(arg('grids')      || '30');
const RANGE_PCT    = parseFloat(arg('range')    || '0.15');
const MAX_DAYS     = parseFloat(arg('days')     || '3');
const STOP_LOSS    = parseFloat(arg('stop')     || '10');   // PnL total <= -$10 → salir
const TAKE_PROFIT  = parseFloat(arg('tp')       || '15');   // PnL total >= +$15 → salir
const FEE_RT       = 0.0008;

// Filtros entrada (iguales a V2)
const RSI_MIN     = 35;
const RSI_MAX     = 65;
const ER_MAX      = 0.15;
const ATR_MIN_PCT = 0.035;
const CHG24_MAX   = 0.05;
const MIN_NEUTRAL = 6;

const GRID_SPACING    = RANGE_PCT / GRIDS;
const NOTIONAL_TOTAL  = CAPITAL * LEVERAGE;
const NOTIONAL_GRID   = NOTIONAL_TOTAL / GRIDS;
const PROFIT_CYCLE_NET = GRID_SPACING * NOTIONAL_GRID - FEE_RT * NOTIONAL_GRID;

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
    const net = Math.abs(closes[i] - closes[i - n]);
    let path = 0;
    for (let j = i - n + 1; j <= i; j++) path += Math.abs(closes[j] - closes[j - 1]);
    er[i] = path === 0 ? 0 : net / path;
  }
  return er;
}

function calcATRpct(klines, period = 14) {
  const atr = new Array(klines.length).fill(null);
  let prev = null;
  for (let i = 1; i < klines.length; i++) {
    const h = parseFloat(klines[i][2]), l = parseFloat(klines[i][3]), p = parseFloat(klines[i-1][4]);
    const tr = Math.max(h - l, Math.abs(h - p), Math.abs(l - p));
    if (i < period) continue;
    if (i === period) {
      let s = 0;
      for (let j = 1; j <= period; j++) {
        const hj=parseFloat(klines[j][2]),lj=parseFloat(klines[j][3]),pj=parseFloat(klines[j-1][4]);
        s += Math.max(hj-lj, Math.abs(hj-pj), Math.abs(lj-pj));
      }
      prev = s / period;
    } else {
      prev = (prev * (period - 1) + tr) / period;
    }
    atr[i] = prev / parseFloat(klines[i][4]);
  }
  return atr;
}

// ─── Simulación V3: salida por PnL total ─────────────────────────────────────
function simulateGrid(klines, entryIdx) {
  const entry = parseFloat(klines[entryIdx][4]);
  const rMin  = entry * (1 - RANGE_PCT / 2);
  const rMax  = entry * (1 + RANGE_PCT / 2);
  const maxC  = Math.ceil(MAX_DAYS * 24);

  let realized = 0;
  let candlesRun = 0;

  for (let i = entryIdx + 1; i < klines.length && candlesRun < maxC; i++) {
    candlesRun++;
    const high  = Math.min(parseFloat(klines[i][2]), rMax);
    const low   = Math.max(parseFloat(klines[i][3]), rMin);
    const close = parseFloat(klines[i][4]);

    // ciclos completados en esta vela
    if (high > low) {
      const cycles = Math.floor((high - low) / entry / GRID_SPACING);
      realized += cycles * PROFIT_CYCLE_NET;
    }

    // PnL no realizado: posición larga acumulada cuando precio < centro
    const pos     = Math.max(0, Math.min(1, (close - rMin) / (rMax - rMin)));
    const longFrac = pos < 0.5 ? (0.5 - pos) * 2 : 0;
    const unreal  = -(longFrac * NOTIONAL_TOTAL * 0.5 * Math.abs(close - entry) / entry);
    const total   = realized + unreal;

    // SL
    if (total <= -STOP_LOSS) {
      return { realized, unreal, total: -STOP_LOSS, candlesRun, exit: 'sl', entry, rMin, rMax };
    }
    // TP
    if (total >= TAKE_PROFIT) {
      return { realized, unreal, total: TAKE_PROFIT, candlesRun, exit: 'tp', entry, rMin, rMax };
    }
  }

  // Tiempo máximo
  const lc = parseFloat(klines[Math.min(entryIdx + candlesRun, klines.length-1)][4]);
  const pos = Math.max(0, Math.min(1, (lc - rMin) / (rMax - rMin)));
  const lf  = pos < 0.5 ? (0.5 - pos) * 2 : 0;
  const un  = -(lf * NOTIONAL_TOTAL * 0.5 * Math.abs(lc - entry) / entry);
  return { realized, unreal: un, total: realized + un, candlesRun, exit: 'max_time', entry, rMin, rMax };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log(`\nDescargando ${SYMBOL} 1h...`);
  const klines = await fetchAll(SYMBOL, '1h', new Date('2022-08-01').getTime());
  console.log(`${klines.length} velas.`);

  const closes = klines.map(k => parseFloat(k[4]));
  const rsi = calcRSI(closes, 14);
  const er  = calcER(closes, 20);
  const atr = calcATRpct(klines, 14);

  const results = []; let lastExit = 0;

  for (let i = 50; i < klines.length - MAX_DAYS * 24 - 1; i++) {
    if (i < lastExit || !rsi[i] || !er[i] || !atr[i]) continue;

    let streak = 0;
    for (let j = i - MIN_NEUTRAL + 1; j <= i; j++)
      if (rsi[j] && rsi[j] >= RSI_MIN && rsi[j] <= RSI_MAX) streak++;
    if (streak < MIN_NEUTRAL) continue;
    if (er[i] > ER_MAX) continue;
    if (atr[i] < ATR_MIN_PCT) continue;
    if (Math.abs((closes[i] - closes[i-24]) / closes[i-24]) > CHG24_MAX) continue;

    const sim = simulateGrid(klines, i);
    const ts  = new Date(parseInt(klines[i][0])).toISOString().slice(0, 10);
    results.push({
      date: ts,
      entry: sim.entry.toFixed(2),
      days: (sim.candlesRun / 24).toFixed(1),
      realized: sim.realized.toFixed(2),
      total: sim.total.toFixed(2),
      exit: sim.exit,
    });
    lastExit = i + sim.candlesRun + 1;
  }

  const wins   = results.filter(r => parseFloat(r.total) > 0);
  const losses = results.filter(r => parseFloat(r.total) <= 0);
  const pnlTotal = results.reduce((s,r) => s + parseFloat(r.total), 0);
  const avgW = wins.length   ? wins.reduce((s,r)   => s + parseFloat(r.total), 0) / wins.length   : 0;
  const avgL = losses.length ? losses.reduce((s,r) => s + parseFloat(r.total), 0) / losses.length : 0;
  const byExit = results.reduce((a,r) => { a[r.exit]=(a[r.exit]||0)+1; return a; }, {});

  // comparativa vs versiones anteriores
  const V1 = { trades:59, wr:69, pnl:77.28, ratio:0.58 };
  const V2 = { trades:17, wr:71, pnl:31.82, ratio:0.68 };
  const wr3 = results.length ? (wins.length/results.length*100).toFixed(0) : 0;
  const ratio3 = avgL !== 0 ? Math.abs(avgW/avgL).toFixed(2) : '∞';

  console.log(`\n${'═'.repeat(66)}`);
  console.log(` BACKTEST V3 — Grid Volatilidad — ${SYMBOL} | SL/TP por PnL`);
  console.log(`${'═'.repeat(66)}`);
  console.log(` SL: -$${STOP_LOSS} | TP: +$${TAKE_PROFIT} | Ratio objetivo: ${(TAKE_PROFIT/STOP_LOSS).toFixed(1)}:1 | Max: ${MAX_DAYS}d`);
  console.log(`${'─'.repeat(66)}`);
  console.log(` Métrica          V1           V2           V3`);
  console.log(`${'─'.replace('-','─').repeat(66)}`);
  console.log(` Entradas         ${String(V1.trades).padEnd(13)}${String(V2.trades).padEnd(13)}${results.length}`);
  console.log(` Win rate         ${(V1.wr+'%').padEnd(13)}${(V2.wr+'%').padEnd(13)}${wr3}%`);
  console.log(` PnL total        +$${String(V1.pnl.toFixed(0)).padEnd(11)}+$${String(V2.pnl.toFixed(0)).padEnd(11)}${pnlTotal>=0?'+':''}$${pnlTotal.toFixed(2)}`);
  console.log(` PnL/trade        +$${String((V1.pnl/V1.trades).toFixed(2)).padEnd(11)}+$${String((V2.pnl/V2.trades).toFixed(2)).padEnd(11)}${pnlTotal>=0?'+':''}$${results.length?(pnlTotal/results.length).toFixed(2):'0'}`);
  console.log(` Ratio            ${String(V1.ratio+'x').padEnd(13)}${String(V2.ratio+'x').padEnd(13)}${ratio3}x`);
  console.log(`${'─'.repeat(66)}`);
  console.log(` Salidas: ${Object.entries(byExit).map(([k,v])=>`${k}=${v}`).join(' | ')}`);
  console.log(`${'─'.repeat(66)}`);
  console.log(` ${'Fecha'.padEnd(12)} ${'Entrada'.padEnd(10)} ${'Días'.padEnd(6)} ${'Realizado'.padEnd(11)} ${'PnL final'.padEnd(11)} Salida`);
  results.forEach(r => {
    const p = parseFloat(r.total);
    const sign = p >= 0 ? '+' : '';
    console.log(` ${r.date.padEnd(12)} ${r.entry.padEnd(10)} ${r.days.padEnd(6)} $${parseFloat(r.realized).toFixed(2).padEnd(10)} ${(sign+'$'+Math.abs(p).toFixed(2)).padEnd(11)} ${r.exit}`);
  });
  console.log(`${'═'.repeat(66)}\n`);
})();
