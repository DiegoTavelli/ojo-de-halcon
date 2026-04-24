/**
 * Backtest Pilar 2 — Grid de Volatilidad V4
 *
 * Híbrido: detección en 1h + simulación en 15m
 *   1. Descarga 1h (una vez) → detecta entradas con filtros RSI/ER/ATR
 *   2. Por cada entrada: descarga 15m solo para esa ventana (24h = 96 velas, 1 llamada)
 *   3. Simula el grid en 15m → mucho más preciso en ciclos y salidas
 *
 * Ventaja: ~16 llamadas API en vez de 140 para full 15m history
 *
 * Uso:
 *   node pilar2-grid-volatilidad-v4-2026-04.cjs
 *   node pilar2-grid-volatilidad-v4-2026-04.cjs --symbol=ADAUSDT --stop=8 --tp=20
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const arg = k => { const a = process.argv.find(x => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : null; };

const SYMBOL      = (arg('symbol')  || 'SOLUSDT').toUpperCase();
const CAPITAL     = parseFloat(arg('capital')  || '200');
const LEVERAGE    = parseFloat(arg('leverage') || '3');
const GRIDS       = parseInt(arg('grids')      || '30');
const RANGE_PCT   = parseFloat(arg('range')    || '0.15');
const MAX_HOURS   = parseFloat(arg('hours')    || '24');    // duración máxima en horas
const STOP_LOSS   = parseFloat(arg('stop')     || '10');
const TAKE_PROFIT = parseFloat(arg('tp')       || '15');
const FEE_RT      = 0.0008;

// Filtros detección en 1h
const RSI_MIN     = 35;
const RSI_MAX     = 65;
const ER_MAX      = 0.15;
const ATR_MIN_PCT = 0.035;
const CHG24_MAX   = 0.05;
const MIN_NEUTRAL = 6;

const GRID_SPACING     = RANGE_PCT / GRIDS;
const NOTIONAL_TOTAL   = CAPITAL * LEVERAGE;
const NOTIONAL_GRID    = NOTIONAL_TOTAL / GRIDS;
const PROFIT_CYCLE_NET = GRID_SPACING * NOTIONAL_GRID - FEE_RT * NOTIONAL_GRID;

// ─── API ──────────────────────────────────────────────────────────────────────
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

// Descarga ventana específica de 15m (1 llamada)
async function fetch15mWindow(symbol, startMs, hours) {
  const limit = Math.ceil(hours * 4) + 10; // 4 velas 15m por hora + margen
  const p = new URLSearchParams({ symbol, interval: '15m', limit: String(limit), startTime: String(startMs) });
  const batch = await get(`/fapi/v1/klines?${p}`);
  await new Promise(r => setTimeout(r, 120));
  return Array.isArray(batch) ? batch : [];
}

// ─── Indicadores sobre array de closes ───────────────────────────────────────
function calcRSI(closes, period = 14) {
  const rsi = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return rsi;
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) avgGain += d/period; else avgLoss -= d/period;
  }
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100/(1 + avgGain/avgLoss);
  for (let i = period+1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    avgGain = (avgGain*(period-1) + Math.max(d,0)) / period;
    avgLoss = (avgLoss*(period-1) + Math.max(-d,0)) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100/(1 + avgGain/avgLoss);
  }
  return rsi;
}

function calcER(closes, n = 20) {
  const er = new Array(closes.length).fill(null);
  for (let i = n; i < closes.length; i++) {
    const net = Math.abs(closes[i] - closes[i-n]);
    let path = 0;
    for (let j = i-n+1; j <= i; j++) path += Math.abs(closes[j] - closes[j-1]);
    er[i] = path === 0 ? 0 : net/path;
  }
  return er;
}

function calcATRpct(klines, period = 14) {
  const atr = new Array(klines.length).fill(null);
  let prev = null;
  for (let i = 1; i < klines.length; i++) {
    const h=parseFloat(klines[i][2]), l=parseFloat(klines[i][3]), p=parseFloat(klines[i-1][4]);
    const tr = Math.max(h-l, Math.abs(h-p), Math.abs(l-p));
    if (i < period) continue;
    if (i === period) {
      let s = 0;
      for (let j=1; j<=period; j++) {
        const hj=parseFloat(klines[j][2]),lj=parseFloat(klines[j][3]),pj=parseFloat(klines[j-1][4]);
        s += Math.max(hj-lj, Math.abs(hj-pj), Math.abs(lj-pj));
      }
      prev = s/period;
    } else {
      prev = (prev*(period-1) + tr)/period;
    }
    atr[i] = prev/parseFloat(klines[i][4]);
  }
  return atr;
}

// ─── Simulación en 15m ────────────────────────────────────────────────────────
function simulateGrid15m(klines15m, entryPrice) {
  const rMin = entryPrice * (1 - RANGE_PCT/2);
  const rMax = entryPrice * (1 + RANGE_PCT/2);
  const maxC = Math.ceil(MAX_HOURS * 4); // 4 velas 15m por hora

  let realized = 0;
  let candlesRun = 0;

  for (let i = 1; i < klines15m.length && candlesRun < maxC; i++) {
    candlesRun++;
    const high  = Math.min(parseFloat(klines15m[i][2]), rMax);
    const low   = Math.max(parseFloat(klines15m[i][3]), rMin);
    const close = parseFloat(klines15m[i][4]);

    if (high > low) {
      const cycles = Math.floor((high - low) / entryPrice / GRID_SPACING);
      realized += cycles * PROFIT_CYCLE_NET;
    }

    const pos     = Math.max(0, Math.min(1, (close - rMin)/(rMax - rMin)));
    const longFrac = pos < 0.5 ? (0.5 - pos)*2 : 0;
    const unreal  = -(longFrac * NOTIONAL_TOTAL * 0.5 * Math.abs(close - entryPrice)/entryPrice);
    const total   = realized + unreal;

    if (total <= -STOP_LOSS)   return { realized, total: -STOP_LOSS,   candlesRun, exit: 'sl',       rMin, rMax };
    if (total >= TAKE_PROFIT)  return { realized, total: TAKE_PROFIT,  candlesRun, exit: 'tp',       rMin, rMax };
  }

  const lc = parseFloat(klines15m[Math.min(candlesRun, klines15m.length-1)][4]);
  const pos = Math.max(0, Math.min(1, (lc - rMin)/(rMax - rMin)));
  const lf  = pos < 0.5 ? (0.5-pos)*2 : 0;
  const un  = -(lf * NOTIONAL_TOTAL * 0.5 * Math.abs(lc - entryPrice)/entryPrice);
  return { realized, total: realized + un, candlesRun, exit: 'max_time', rMin, rMax };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log(`\nPaso 1 — Descargando ${SYMBOL} 1h para detección...`);
  const klines1h = await fetchAll(SYMBOL, '1h', new Date('2022-08-01').getTime());
  console.log(`${klines1h.length} velas 1h.`);

  const closes = klines1h.map(k => parseFloat(k[4]));
  const rsi    = calcRSI(closes, 14);
  const er     = calcER(closes, 20);
  const atr    = calcATRpct(klines1h, 14);

  // Detectar entradas en 1h
  const entries = []; let lastExit1h = 0;
  for (let i = 50; i < klines1h.length - MAX_HOURS - 1; i++) {
    if (i < lastExit1h || !rsi[i] || !er[i] || !atr[i]) continue;
    let streak = 0;
    for (let j = i-MIN_NEUTRAL+1; j <= i; j++)
      if (rsi[j] && rsi[j] >= RSI_MIN && rsi[j] <= RSI_MAX) streak++;
    if (streak < MIN_NEUTRAL) continue;
    if (er[i] > ER_MAX) continue;
    if (atr[i] < ATR_MIN_PCT) continue;
    if (Math.abs((closes[i] - closes[i-24])/closes[i-24]) > CHG24_MAX) continue;

    entries.push({ idx: i, ts: parseInt(klines1h[i][0]), price: closes[i] });
    lastExit1h = i + Math.ceil(MAX_HOURS) + 1;
  }

  console.log(`\nPaso 2 — ${entries.length} entradas detectadas. Descargando 15m por ventana...`);

  const results = [];
  for (let e = 0; e < entries.length; e++) {
    const { ts, price, idx } = entries[e];
    const date = new Date(ts).toISOString().slice(0, 13).replace('T', ' ');
    process.stdout.write(`  [${e+1}/${entries.length}] ${date}h @ $${price.toFixed(2)}... `);

    const klines15m = await fetch15mWindow(SYMBOL, ts, MAX_HOURS + 1);
    if (klines15m.length < 10) { console.log('sin datos'); continue; }

    const sim = simulateGrid15m(klines15m, price);
    const hours = (sim.candlesRun / 4).toFixed(1);
    console.log(`${sim.exit} ${sim.total >= 0 ? '+' : ''}$${sim.total.toFixed(2)} en ${hours}h`);

    results.push({
      date: new Date(ts).toISOString().slice(0,10),
      entry: price.toFixed(2),
      hours,
      realized: sim.realized.toFixed(2),
      total: sim.total.toFixed(2),
      exit: sim.exit,
      rsi: rsi[idx].toFixed(1),
      er: er[idx].toFixed(3),
    });
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────
  const wins   = results.filter(r => parseFloat(r.total) > 0);
  const losses = results.filter(r => parseFloat(r.total) <= 0);
  const pnlTotal = results.reduce((s,r) => s + parseFloat(r.total), 0);
  const avgW = wins.length   ? wins.reduce((s,r)   => s + parseFloat(r.total), 0)/wins.length   : 0;
  const avgL = losses.length ? losses.reduce((s,r) => s + parseFloat(r.total), 0)/losses.length : 0;
  const byExit = results.reduce((a,r) => { a[r.exit]=(a[r.exit]||0)+1; return a; }, {});

  console.log(`\n${'═'.repeat(68)}`);
  console.log(` BACKTEST V4 — Grid Volatilidad — ${SYMBOL}`);
  console.log(` Detección: 1h | Simulación: 15m | Duración máx: ${MAX_HOURS}h`);
  console.log(`${'═'.repeat(68)}`);
  console.log(` SL: -$${STOP_LOSS} | TP: +$${TAKE_PROFIT} | Ratio obj: ${(TAKE_PROFIT/STOP_LOSS).toFixed(1)}:1`);
  console.log(`${'─'.repeat(68)}`);
  console.log(` Entradas:       ${results.length}`);
  console.log(` Win rate:       ${results.length ? (wins.length/results.length*100).toFixed(0) : 0}%  (${wins.length} ganadoras / ${losses.length} perdedoras)`);
  console.log(` PnL total:      ${pnlTotal>=0?'+':''}$${pnlTotal.toFixed(2)}`);
  console.log(` PnL / trade:    ${pnlTotal>=0?'+':''}$${results.length?(pnlTotal/results.length).toFixed(2):'0'}`);
  console.log(` Ganancia prom:  +$${avgW.toFixed(2)}`);
  console.log(` Pérdida prom:   $${avgL.toFixed(2)}`);
  console.log(` Ratio real:     ${avgL!==0?Math.abs(avgW/avgL).toFixed(2):'∞'}x`);
  console.log(` Salidas:        ${Object.entries(byExit).map(([k,v])=>`${k}=${v}`).join(' | ')}`);
  console.log(`${'─'.repeat(68)}`);
  console.log(` ${'Fecha'.padEnd(12)} ${'Entrada'.padEnd(10)} ${'Horas'.padEnd(7)} ${'Realizado'.padEnd(11)} ${'PnL final'.padEnd(11)} Salida`);
  results.forEach(r => {
    const p = parseFloat(r.total);
    console.log(` ${r.date.padEnd(12)} ${r.entry.padEnd(10)} ${r.hours.padEnd(7)} $${parseFloat(r.realized).toFixed(2).padEnd(10)} ${((p>=0?'+':'')+'$'+Math.abs(p).toFixed(2)).padEnd(11)} ${r.exit}`);
  });
  console.log(`${'═'.repeat(68)}\n`);
})();
