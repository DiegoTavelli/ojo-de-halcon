/**
 * Backtest Pilar 2 — Grid de Volatilidad
 *
 * Detecta períodos históricos donde se cumplen las condiciones de entrada
 * (RSI 1h neutral, ER bajo, ATR alto, precio lateral) y simula un grid
 * de corta duración (3 días máx) con stop por pérdida fija y TP en techo.
 *
 * Uso:
 *   node pilar2-grid-volatilidad-v1-2026-04.cjs
 *   node pilar2-grid-volatilidad-v1-2026-04.cjs --symbol=ADAUSDT
 *   node pilar2-grid-volatilidad-v1-2026-04.cjs --stop=20 --tp=40 --days=2
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

// ─── Parámetros configurables por CLI ────────────────────────────────────────
const arg = k => { const a = process.argv.find(x => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : null; };

const SYMBOL       = (arg('symbol') || 'SOLUSDT').toUpperCase();
const CAPITAL      = parseFloat(arg('capital') || '200');
const LEVERAGE     = parseFloat(arg('leverage') || '3');
const GRIDS        = parseInt(arg('grids')   || '30');
const RANGE_PCT    = parseFloat(arg('range')  || '0.15');   // 15% default
const MAX_DAYS     = parseFloat(arg('days')   || '3');       // duración máxima
const STOP_LOSS    = parseFloat(arg('stop')   || '15');      // pérdida fija USDT
const TAKE_PROFIT  = parseFloat(arg('tp')     || '30');      // ganancia fija USDT
const FEE_RT       = 0.0008;  // 0.04% × 2 round trip taker fee

// ─── Filtros de entrada ───────────────────────────────────────────────────────
const RSI_MIN      = 35;
const RSI_MAX      = 65;
const ER_MAX       = 0.15;    // Kaufman Efficiency Ratio máximo
const ATR_MIN_PCT  = 0.025;   // ATR mínimo como % del precio (2.5%)
const CHG24_MAX    = 0.05;    // cambio 24h máximo (±5%)
const MIN_CANDLES_NEUTRAL = 6; // RSI debe estar neutral al menos 6 velas seguidas antes de entrar

// ─── Ganancia por ciclo ───────────────────────────────────────────────────────
// Profit por ciclo completo (BUY→SELL): spacing × capital × leverage / grids
// Menos fees: FEE_RT × notional_por_grid
const GRID_SPACING    = RANGE_PCT / GRIDS;
const NOTIONAL_TOTAL  = CAPITAL * LEVERAGE;
const NOTIONAL_GRID   = NOTIONAL_TOTAL / GRIDS;
const PROFIT_PER_CYCLE_GROSS = GRID_SPACING * NOTIONAL_GRID;
const PROFIT_PER_CYCLE_NET   = PROFIT_PER_CYCLE_GROSS - FEE_RT * NOTIONAL_GRID;

// ─── Fetch klines ─────────────────────────────────────────────────────────────
const envRaw  = fs.readFileSync(path.join(__dirname, '../../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

function get(urlPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: 'fapi.binance.com', path: urlPath, method: 'GET',
        headers: { 'X-MBX-APIKEY': API_KEY } },
      res => {
        let data = '';
        res.on('data', c => (data += c));
        res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function fetchAll(symbol, interval, startTime) {
  const all = [];
  let from = startTime;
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

// RSI Wilder de 14 períodos sobre cierres
function calcRSI(closes, period = 14) {
  const rsi = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return rsi;

  let gainSum = 0, lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gainSum += d; else lossSum -= d;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return rsi;
}

// Kaufman Efficiency Ratio en ventana N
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

// ATR de 14 períodos como % del precio
function calcATRpct(klines, period = 14) {
  const atr = new Array(klines.length).fill(null);
  for (let i = 1; i < klines.length; i++) {
    const high = parseFloat(klines[i][2]);
    const low  = parseFloat(klines[i][3]);
    const prev = parseFloat(klines[i - 1][4]);
    const tr   = Math.max(high - low, Math.abs(high - prev), Math.abs(low - prev));
    if (i < period) { atr[i] = null; continue; }
    if (i === period) {
      let sum = 0;
      for (let j = 1; j <= period; j++) {
        const h = parseFloat(klines[j][2]), l = parseFloat(klines[j][3]), p = parseFloat(klines[j-1][4]);
        sum += Math.max(h - l, Math.abs(h - p), Math.abs(l - p));
      }
      atr[i] = sum / period / parseFloat(klines[i][4]);
    } else {
      const prevATR = atr[i - 1] * parseFloat(klines[i-1][4]);
      atr[i] = (prevATR * (period - 1) + tr) / period / parseFloat(klines[i][4]);
    }
  }
  return atr;
}

// ─── Simulación de grid ───────────────────────────────────────────────────────
function simulateGrid(klines, entryIdx) {
  const entryPrice = parseFloat(klines[entryIdx][4]);
  const rMin = entryPrice * (1 - RANGE_PCT / 2);
  const rMax = entryPrice * (1 + RANGE_PCT / 2);
  const maxCandles = Math.ceil(MAX_DAYS * 24); // 1h candles

  let realizedPnL   = 0;
  let candlesRun    = 0;
  let exitReason    = 'max_time';
  let exitIdx       = entryIdx;

  for (let i = entryIdx + 1; i < klines.length && candlesRun < maxCandles; i++) {
    candlesRun++;
    const high  = Math.min(parseFloat(klines[i][2]), rMax);
    const low   = Math.max(parseFloat(klines[i][3]), rMin);
    const close = parseFloat(klines[i][4]);

    if (high > low) {
      // ciclos completos en esta vela: movimiento / spacing dentro del rango
      const move   = (high - low) / entryPrice;
      const cycles = Math.floor(move / GRID_SPACING);
      realizedPnL += cycles * PROFIT_PER_CYCLE_NET;
    }

    // Pérdida no realizada: posición larga acumulada cuando precio < centro
    const pos = (close - rMin) / (rMax - rMin);
    const longFraction = pos < 0.5 ? (0.5 - pos) * 2 : 0;
    const unrealizedPnL = -(longFraction * NOTIONAL_TOTAL * 0.5 * Math.abs(close - entryPrice) / entryPrice);

    const totalPnL = realizedPnL + unrealizedPnL;

    // Salida por stop (pérdida fija)
    if (totalPnL <= -STOP_LOSS) {
      exitReason = 'stop';
      exitIdx = i;
      return { realizedPnL, unrealizedPnL, totalPnL: -STOP_LOSS, candlesRun, exitReason, entryPrice, rMin, rMax };
    }

    // Salida por TP (precio llega al techo)
    if (close >= rMax * 0.98) {
      exitReason = 'tp';
      exitIdx = i;
      return { realizedPnL, unrealizedPnL, totalPnL: realizedPnL, candlesRun, exitReason, entryPrice, rMin, rMax };
    }

    // Precio rompe por debajo del piso → stop de precio
    if (close < rMin) {
      exitReason = 'breakout_down';
      exitIdx = i;
      const loss = Math.max(totalPnL, -STOP_LOSS);
      return { realizedPnL, unrealizedPnL, totalPnL: loss, candlesRun, exitReason, entryPrice, rMin, rMax };
    }
  }

  // Salida por tiempo máximo
  const lastClose = parseFloat(klines[Math.min(entryIdx + candlesRun, klines.length - 1)][4]);
  const pos = (lastClose - rMin) / (rMax - rMin);
  const longFraction = pos < 0.5 ? (0.5 - pos) * 2 : 0;
  const unrealizedPnL = -(longFraction * NOTIONAL_TOTAL * 0.5 * Math.abs(lastClose - entryPrice) / entryPrice);
  return { realizedPnL, unrealizedPnL, totalPnL: realizedPnL + unrealizedPnL, candlesRun, exitReason, entryPrice, rMin, rMax };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  const START = new Date('2022-08-01').getTime();
  console.log(`\nDescargando ${SYMBOL} 1h desde ago 2022...`);
  const klines = await fetchAll(SYMBOL, '1h', START);
  console.log(`${klines.length} velas descargadas.`);

  const closes = klines.map(k => parseFloat(k[4]));
  const rsi    = calcRSI(closes, 14);
  const er     = calcER(closes, 20);
  const atrPct = calcATRpct(klines, 14);

  const results = [];
  let lastExitIdx = 0;

  for (let i = 50; i < klines.length - MAX_DAYS * 24 - 1; i++) {
    // no solapar con operación anterior
    if (i < lastExitIdx) continue;

    if (rsi[i] === null || er[i] === null || atrPct[i] === null) continue;

    // Filtro 1: RSI neutral en las últimas MIN_CANDLES_NEUTRAL velas
    let neutralStreak = 0;
    for (let j = i - MIN_CANDLES_NEUTRAL + 1; j <= i; j++) {
      if (rsi[j] !== null && rsi[j] >= RSI_MIN && rsi[j] <= RSI_MAX) neutralStreak++;
    }
    if (neutralStreak < MIN_CANDLES_NEUTRAL) continue;

    // Filtro 2: Kaufman ER bajo (lateral)
    if (er[i] > ER_MAX) continue;

    // Filtro 3: ATR suficiente (volatilidad)
    if (atrPct[i] < ATR_MIN_PCT) continue;

    // Filtro 4: cambio 24h entre ±5%
    const price24hAgo = parseFloat(klines[i - 24][4]);
    const chg24 = Math.abs((closes[i] - price24hAgo) / price24hAgo);
    if (chg24 > CHG24_MAX) continue;

    // ✅ Entrada detectada — simular grid
    const sim = simulateGrid(klines, i);
    const ts  = new Date(parseInt(klines[i][0])).toISOString().slice(0, 10);

    results.push({
      date:       ts,
      entryPrice: sim.entryPrice.toFixed(4),
      rMin:       sim.rMin.toFixed(4),
      rMax:       sim.rMax.toFixed(4),
      days:       (sim.candlesRun / 24).toFixed(1),
      realized:   sim.realizedPnL.toFixed(2),
      unrealized: sim.unrealizedPnL.toFixed(2),
      totalPnL:   sim.totalPnL.toFixed(2),
      exit:       sim.exitReason,
      rsiAtEntry: rsi[i].toFixed(1),
      erAtEntry:  er[i].toFixed(3),
    });

    lastExitIdx = i + sim.candlesRun + 1;
  }

  // ─── Reporte ─────────────────────────────────────────────────────────────
  const wins   = results.filter(r => parseFloat(r.totalPnL) > 0);
  const losses = results.filter(r => parseFloat(r.totalPnL) <= 0);
  const totalPnL = results.reduce((s, r) => s + parseFloat(r.totalPnL), 0);
  const avgWin  = wins.length   ? wins.reduce((s,r)   => s + parseFloat(r.totalPnL), 0) / wins.length   : 0;
  const avgLoss = losses.length ? losses.reduce((s,r) => s + parseFloat(r.totalPnL), 0) / losses.length : 0;
  const byExit  = results.reduce((acc, r) => { acc[r.exit] = (acc[r.exit] || 0) + 1; return acc; }, {});

  console.log(`\n${'═'.repeat(64)}`);
  console.log(` BACKTEST — Pilar 2 Grid de Volatilidad — ${SYMBOL}`);
  console.log(` Período: ago 2022 → abr 2026 | Velas: 1h`);
  console.log(`${'═'.repeat(64)}`);
  console.log(` Config: $${CAPITAL} capital | ${LEVERAGE}x lev | ${RANGE_PCT*100}% rango | ${GRIDS} grids`);
  console.log(` Stop: -$${STOP_LOSS} fijo | TP: +$${TAKE_PROFIT} fijo | Max: ${MAX_DAYS} días`);
  console.log(` Profit/ciclo neto: $${PROFIT_PER_CYCLE_NET.toFixed(4)}`);
  console.log(`${'─'.repeat(64)}`);
  console.log(` Entradas detectadas: ${results.length}`);
  console.log(` Ganadoras: ${wins.length} (${(wins.length/results.length*100).toFixed(0)}%) | Perdedoras: ${losses.length}`);
  console.log(` PnL total: ${totalPnL >= 0 ? '+' : ''}$${totalPnL.toFixed(2)}`);
  console.log(` Ganancia promedio: +$${avgWin.toFixed(2)} | Pérdida promedio: $${avgLoss.toFixed(2)}`);
  console.log(` Ratio real: ${avgLoss !== 0 ? Math.abs(avgWin/avgLoss).toFixed(2) : '∞'}:1`);
  console.log(` Salidas: ${Object.entries(byExit).map(([k,v]) => `${k}=${v}`).join(' | ')}`);
  console.log(`${'─'.repeat(64)}`);
  console.log(` Detalle por operación:`);
  console.log(` ${'Fecha'.padEnd(12)} ${'Entrada'.padEnd(10)} ${'Rango'.padEnd(20)} ${'Días'.padEnd(6)} ${'PnL'.padEnd(10)} Salida`);
  results.forEach(r => {
    const pnl = parseFloat(r.totalPnL);
    const sign = pnl >= 0 ? '+' : '';
    console.log(` ${r.date.padEnd(12)} ${r.entryPrice.padEnd(10)} ${(r.rMin+' – '+r.rMax).padEnd(20)} ${r.days.padEnd(6)} ${(sign+'$'+Math.abs(pnl).toFixed(2)).padEnd(10)} ${r.exit}`);
  });
  console.log(`${'═'.repeat(64)}\n`);
})();
