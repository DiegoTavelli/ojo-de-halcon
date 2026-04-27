/**
 * Backtest Pilar 2 — Grid de Volatilidad V5
 *
 * Full 15m: detección + simulación sobre velas 15m completas (ago 2022 → hoy)
 * Descarga ~140k velas una sola vez, luego todo en memoria.
 *
 * Compara dos variantes en un solo run:
 *   A — Con ATR   (ATR 15m > 2.0%)
 *   B — Sin ATR   (ATR desactivado — solo RSI + ER + CHG)
 *
 * En 15m los indicadores cubren:
 *   RSI 14p = 3.5h  |  ER 20p = 5h  |  CHG "24h" = 96 velas atrás
 *
 * Uso:
 *   node pilar2-grid-volatilidad-v5-2026-04.cjs
 *   node pilar2-grid-volatilidad-v5-2026-04.cjs --symbol=ADAUSDT --stop=8 --tp=20 --hours=12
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
const MAX_HOURS   = parseFloat(arg('hours')    || '12');
const STOP_LOSS   = parseFloat(arg('stop')     || '10');
const TAKE_PROFIT = parseFloat(arg('tp')       || '15');
const FEE_RT      = 0.0008;

// Filtros detección 15m
const RSI_MIN      = 35;
const RSI_MAX      = 65;
const ER_MAX       = 0.15;
const ATR_MIN_PCT  = 0.020;   // 2.0% en 15m (equivale a ~4% en 1h)
const CHG_LOOKBACK = 96;      // 96 velas × 15m = 24h atrás
const CHG_MAX      = 0.05;
const MIN_NEUTRAL  = 8;       // 8 velas × 15m = 2h de RSI neutral seguidas
const MIN_CANDLES_BETWEEN = Math.ceil(MAX_HOURS * 4); // no solapar operaciones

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
  const all = []; let from = startTime; let calls = 0;
  while (from < Date.now()) {
    const p = new URLSearchParams({ symbol, interval, limit: '1000', startTime: String(from) });
    const batch = await get(`/fapi/v1/klines?${p}`);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    calls++;
    if (calls % 20 === 0) process.stdout.write(`  ${all.length} velas...\r`);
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
    const d = closes[i] - closes[i-1];
    if (d > 0) avgGain += d/period; else avgLoss -= d/period;
  }
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100/(1 + avgGain/avgLoss);
  for (let i = period+1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    avgGain = (avgGain*(period-1) + Math.max(d,0))/period;
    avgLoss = (avgLoss*(period-1) + Math.max(-d,0))/period;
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
        s += Math.max(hj-lj,Math.abs(hj-pj),Math.abs(lj-pj));
      }
      prev = s/period;
    } else {
      prev = (prev*(period-1)+tr)/period;
    }
    atr[i] = prev/parseFloat(klines[i][4]);
  }
  return atr;
}

// ─── Simulación 15m ───────────────────────────────────────────────────────────
function simulateGrid(klines, entryIdx) {
  const entry = parseFloat(klines[entryIdx][4]);
  const rMin  = entry * (1 - RANGE_PCT/2);
  const rMax  = entry * (1 + RANGE_PCT/2);
  const maxC  = Math.ceil(MAX_HOURS * 4);

  let realized = 0, candlesRun = 0;

  for (let i = entryIdx+1; i < klines.length && candlesRun < maxC; i++) {
    candlesRun++;
    const high  = Math.min(parseFloat(klines[i][2]), rMax);
    const low   = Math.max(parseFloat(klines[i][3]), rMin);
    const close = parseFloat(klines[i][4]);

    if (high > low) {
      const cycles = Math.floor((high - low) / entry / GRID_SPACING);
      realized += cycles * PROFIT_CYCLE_NET;
    }

    const pos      = Math.max(0, Math.min(1, (close-rMin)/(rMax-rMin)));
    const longFrac = pos < 0.5 ? (0.5-pos)*2 : 0;
    const unreal   = -(longFrac * NOTIONAL_TOTAL * 0.5 * Math.abs(close-entry)/entry);
    const total    = realized + unreal;

    if (total <= -STOP_LOSS)  return { realized, total: -STOP_LOSS,  candlesRun, exit:'sl',       entry, rMin, rMax };
    if (total >= TAKE_PROFIT) return { realized, total: TAKE_PROFIT, candlesRun, exit:'tp',       entry, rMin, rMax };
  }

  const lc  = parseFloat(klines[Math.min(entryIdx+candlesRun, klines.length-1)][4]);
  const pos = Math.max(0, Math.min(1, (lc-rMin)/(rMax-rMin)));
  const lf  = pos < 0.5 ? (0.5-pos)*2 : 0;
  const un  = -(lf * NOTIONAL_TOTAL * 0.5 * Math.abs(lc-entry)/entry);
  return { realized, total: realized+un, candlesRun, exit:'max_time', entry, rMin, rMax };
}

// ─── Detectar + simular con/sin ATR ──────────────────────────────────────────
function runVariant(klines, rsi, er, atr, closes, useATR) {
  const results = []; let lastExit = 0;
  for (let i = 100; i < klines.length - MIN_CANDLES_BETWEEN - 1; i++) {
    if (i < lastExit || !rsi[i] || !er[i]) continue;
    if (useATR && (!atr[i] || atr[i] < ATR_MIN_PCT)) continue;

    // RSI neutral streak
    let streak = 0;
    for (let j = i-MIN_NEUTRAL+1; j <= i; j++)
      if (rsi[j] && rsi[j] >= RSI_MIN && rsi[j] <= RSI_MAX) streak++;
    if (streak < MIN_NEUTRAL) continue;

    if (er[i] > ER_MAX) continue;

    // CHG últimas 24h en 15m
    if (i >= CHG_LOOKBACK) {
      const chg = Math.abs((closes[i] - closes[i-CHG_LOOKBACK]) / closes[i-CHG_LOOKBACK]);
      if (chg > CHG_MAX) continue;
    }

    const sim = simulateGrid(klines, i);
    results.push({
      date:     new Date(parseInt(klines[i][0])).toISOString().slice(0,10),
      entry:    sim.entry.toFixed(2),
      hours:    (sim.candlesRun/4).toFixed(1),
      realized: sim.realized.toFixed(2),
      total:    sim.total.toFixed(2),
      exit:     sim.exit,
    });
    lastExit = i + sim.candlesRun + 1;
  }
  return results;
}

// ─── Reporte de variante ──────────────────────────────────────────────────────
function report(results, label) {
  const wins   = results.filter(r => parseFloat(r.total) > 0);
  const losses = results.filter(r => parseFloat(r.total) <= 0);
  const pnl    = results.reduce((s,r) => s + parseFloat(r.total), 0);
  const avgW   = wins.length   ? wins.reduce((s,r)   => s+parseFloat(r.total),0)/wins.length   : 0;
  const avgL   = losses.length ? losses.reduce((s,r) => s+parseFloat(r.total),0)/losses.length : 0;
  const byExit = results.reduce((a,r) => { a[r.exit]=(a[r.exit]||0)+1; return a; }, {});
  const wr     = results.length ? (wins.length/results.length*100).toFixed(0) : 0;
  const ratio  = avgL !== 0 ? Math.abs(avgW/avgL).toFixed(2) : '∞';

  console.log(`\n${'═'.repeat(68)}`);
  console.log(` VARIANTE ${label} — ${SYMBOL} | 15m detección + simulación`);
  console.log(`${'═'.repeat(68)}`);
  console.log(` SL -$${STOP_LOSS} | TP +$${TAKE_PROFIT} | Max ${MAX_HOURS}h | ${label.includes('Sin')?'Sin ATR':'ATR >'+ATR_MIN_PCT*100+'%'}`);
  console.log(`${'─'.repeat(68)}`);
  console.log(` Entradas:      ${results.length}   (${(results.length/3.75).toFixed(0)}/año estimado)`);
  console.log(` Win rate:      ${wr}%  (${wins.length} gan / ${losses.length} perd)`);
  console.log(` PnL total:     ${pnl>=0?'+':''}$${pnl.toFixed(2)}`);
  console.log(` PnL/trade:     ${pnl>=0?'+':''}$${results.length?(pnl/results.length).toFixed(2):'0'}`);
  console.log(` Gan. prom:     +$${avgW.toFixed(2)}  |  Pérd. prom: $${avgL.toFixed(2)}`);
  console.log(` Ratio real:    ${ratio}x`);
  console.log(` Salidas:       ${Object.entries(byExit).map(([k,v])=>`${k}=${v}`).join(' | ')}`);
  console.log(`${'─'.repeat(68)}`);
  console.log(` ${'Fecha'.padEnd(12)} ${'Entrada'.padEnd(10)} ${'Horas'.padEnd(7)} ${'Realizado'.padEnd(11)} ${'PnL'.padEnd(11)} Salida`);
  results.forEach(r => {
    const p = parseFloat(r.total);
    console.log(` ${r.date.padEnd(12)} ${r.entry.padEnd(10)} ${r.hours.padEnd(7)} $${parseFloat(r.realized).toFixed(2).padEnd(10)} ${((p>=0?'+':'')+'$'+Math.abs(p).toFixed(2)).padEnd(11)} ${r.exit}`);
  });
  console.log(`${'═'.repeat(68)}`);

  return { trades: results.length, wr, pnl: pnl.toFixed(2), ratio, ppt: results.length?(pnl/results.length).toFixed(2):'0' };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log(`\nDescargando ${SYMBOL} 15m completo desde ago 2022 (~140 llamadas API)...`);
  const klines = await fetchAll(SYMBOL, '15m', new Date('2022-08-01').getTime());
  console.log(`\n${klines.length} velas 15m descargadas.`);

  const closes = klines.map(k => parseFloat(k[4]));
  console.log('Calculando indicadores...');
  const rsi = calcRSI(closes, 14);
  const er  = calcER(closes, 20);
  const atr = calcATRpct(klines, 14);

  console.log('Corriendo variante A (con ATR)...');
  const resA = runVariant(klines, rsi, er, atr, closes, true);
  console.log('Corriendo variante B (sin ATR)...');
  const resB = runVariant(klines, rsi, er, atr, closes, false);

  const sA = report(resA, 'A — Con ATR (>2.0%)');
  const sB = report(resB, 'B — Sin ATR');

  console.log(`\n${'═'.repeat(68)}`);
  console.log(' RESUMEN COMPARATIVO');
  console.log(`${'─'.repeat(68)}`);
  console.log(` ${'Métrica'.padEnd(18)} ${'V4 (1h+15m)'.padEnd(16)} ${'A (ATR)'.padEnd(16)} B (sin ATR)`);
  console.log(`${'─'.repeat(68)}`);
  console.log(` ${'Entradas'.padEnd(18)} ${'15'.padEnd(16)} ${String(sA.trades).padEnd(16)} ${sB.trades}`);
  console.log(` ${'Win rate'.padEnd(18)} ${'80%'.padEnd(16)} ${String(sA.wr+'%').padEnd(16)} ${sB.wr}%`);
  console.log(` ${'PnL total'.padEnd(18)} ${'+$132.87'.padEnd(16)} ${(parseFloat(sA.pnl)>=0?'+':'')+'$'+sA.pnl.padEnd(14)} ${(parseFloat(sB.pnl)>=0?'+':'')+'$'+sB.pnl}`);
  console.log(` ${'PnL/trade'.padEnd(18)} ${'+$8.86'.padEnd(16)} ${(parseFloat(sA.ppt)>=0?'+':'')+'$'+sA.ppt.padEnd(14)} ${(parseFloat(sB.ppt)>=0?'+':'')+'$'+sB.ppt}`);
  console.log(` ${'Ratio'.padEnd(18)} ${'1.36x'.padEnd(16)} ${String(sA.ratio+'x').padEnd(16)} ${sB.ratio}x`);
  console.log(`${'═'.repeat(68)}\n`);
})();
