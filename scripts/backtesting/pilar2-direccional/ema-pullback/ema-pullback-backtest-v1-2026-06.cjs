'use strict';
/**
 * ema-pullback-backtest-v1-2026-06.cjs
 * Backtest del EMA Pullback Scanner — mismo detector que el productivo.
 *
 * Pregunta simple: cuando el scanner detecta señal, ¿llega TP o SL primero?
 *
 * Uso:
 *   node ema-pullback-backtest-v1-2026-06.cjs
 *   node ema-pullback-backtest-v1-2026-06.cjs --symbol=NEARUSDT --days=90
 *   node ema-pullback-backtest-v1-2026-06.cjs --symbol=SOLUSDT --direction=SHORT --days=180
 *   node ema-pullback-backtest-v1-2026-06.cjs --all --days=90
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

// ─── Args ─────────────────────────────────────────────────────────────────────
const args = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);
const SYMBOL    = args.symbol    || 'SOLUSDT';
const DAYS      = parseInt(args.days || 90);
const DIRECTION = (args.direction || 'BOTH').toUpperCase();
const ALL       = 'all' in args;
const SWEEP_CI  = 'sweep-ci' in args;   // --sweep-ci prueba CI 38/40/42/45/48/50

const SYMBOLS_ALL = ['SOLUSDT','NEARUSDT','AVAXUSDT','DOTUSDT','LINKUSDT','SUIUSDT','APTUSDT'];
const CI_SWEEP_VALUES = [38, 40, 42, 45, 48, 50];

// ─── Parámetros del scanner (idénticos al productivo) ─────────────────────────
const EMA_PERIOD          = 20;
const CI_PERIOD           = 14;
const CI_TRENDING_MAX     = 50;      // CI < 50 → trending (40 muy estricto en backtest)
const MIN_CANDLES_TREND   = 5;       // mínimo de velas consecutivas bajo/sobre EMA
const SLOPE_LOOKBACK      = 3;       // velas atrás para medir slope del EMA
const EMA_TOLERANCE_PCT   = 0.008;   // 0.8% — zona de acercamiento al EMA
const RSI_MIN_SHORT       = 48;
const RSI_MAX_SHORT       = 65;
const RSI_MIN_LONG        = 35;
const RSI_MAX_LONG        = 52;
const VOL_RATIO_MAX       = 0.85;    // vol pullback < 85% baseline
const BB_PCT_TRIGGER      = 0.75;    // |bb_pct| ≥ 0.75 → disparo
const SIGNAL_COOLDOWN     = 15;      // mínimo candles entre señales del mismo símbolo (15 × 15m = 3.75h)

// ─── Salidas (TP/SL) ─────────────────────────────────────────────────────────
const TP_PCT      = 0.01;   // 1%
const SL_PCT      = 0.01;   // 1%
const MAX_CANDLES = 48;     // máximo 48 × 15m = 12h para que cierre por timeout

// ─── API Binance ──────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } }); }
    ).on('error', reject);
  });
}

async function fetchAllKlines(symbol, days) {
  const endTime   = Date.now();
  const startTime = endTime - days * 24 * 60 * 60 * 1000;
  const limit     = 1000;
  let   allKlines = [];
  let   fromTs    = startTime;

  process.stdout.write(`  Descargando klines ${symbol} (${days}d)...`);
  while (true) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${limit}&startTime=${fromTs}&endTime=${endTime}`;
    const batch = await fetchJSON(url);
    if (!batch.length) break;
    allKlines = allKlines.concat(batch);
    const last = batch[batch.length - 1];
    if (batch.length < limit || last[0] >= endTime) break;
    fromTs = last[0] + 1;
    await new Promise(r => setTimeout(r, 200));
  }
  process.stdout.write(` ${allKlines.length} velas\n`);
  return allKlines.map(k => ({
    ts:     k[0],
    open:   parseFloat(k[1]),
    high:   parseFloat(k[2]),
    low:    parseFloat(k[3]),
    close:  parseFloat(k[4]),
    volume: parseFloat(k[5]),
  }));
}

// ─── Engines (réplica exacta del productivo) ──────────────────────────────────

function calcEma(closes, period) {
  if (closes.length < period) return [];
  const k = 2 / (period + 1);
  const seed = closes.slice(0, period).reduce((s, v) => s + v, 0) / period;
  const result = [seed];
  for (let i = period; i < closes.length; i++) {
    result.push(closes[i] * k + result[result.length - 1] * (1 - k));
  }
  return result;
}

function calcRsi(closes, period = 14) {
  if (closes.length < period + 1) return [];
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) avgGain += d; else avgLoss -= d;
  }
  avgGain /= period;
  avgLoss /= period;
  const result = [];
  for (let i = period; i < closes.length; i++) {
    if (i > period) {
      const d = closes[i] - closes[i - 1];
      const gain = d > 0 ? d : 0;
      const loss = d < 0 ? -d : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    const rs  = avgLoss === 0 ? 100 : avgGain / avgLoss;
    result.push(parseFloat((100 - 100 / (1 + rs)).toFixed(2)));
  }
  return result;
}

function calcCI(bars, period = 14) {
  if (bars.length < period + 1) return 50;
  const window = bars.slice(-(period + 1));
  let atrSum = 0;
  for (let i = 1; i < window.length; i++) {
    const c = window[i], prevClose = window[i - 1].close;
    atrSum += Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
  }
  const pw = window.slice(1);
  const highMax = Math.max(...pw.map(b => b.high));
  const lowMin  = Math.min(...pw.map(b => b.low));
  const range = highMax - lowMin;
  if (range === 0 || atrSum === 0) return 50;
  return parseFloat(((100 * Math.log10(atrSum / range)) / Math.log10(period)).toFixed(2));
}

function calcBbPct(closes, period = 20, mult = 2) {
  if (closes.length < period) return 0;
  const slice = closes.slice(-period);
  const mean  = slice.reduce((s, v) => s + v, 0) / period;
  const std   = Math.sqrt(slice.reduce((s, v) => s + (v - mean) ** 2, 0) / period);
  const upper = mean + mult * std;
  if (upper === mean) return 0;
  return (closes[closes.length - 1] - mean) / (upper - mean);
}

function evalTrend(bars) {
  const closes = bars.map(b => b.close);
  const emaVals = calcEma(closes, EMA_PERIOD);
  if (emaVals.length < SLOPE_LOOKBACK + 1) return { direction: 'NONE', ema20: 0 };

  const ema20Now  = emaVals[emaVals.length - 1];
  const ema20Prev = emaVals[emaVals.length - 1 - SLOPE_LOOKBACK];
  const slopePct  = (ema20Now - ema20Prev) / ema20Prev;
  const FLAT      = 0.0001;

  // Contar velas consecutivas bajo/sobre EMA
  let down = 0, up = 0;
  for (let i = bars.length - 1; i >= 0; i--) {
    const emaIdx = emaVals.length - (bars.length - i);
    if (emaIdx < 0) break;
    const ema = emaVals[emaIdx];
    if (bars[i].close < ema) { if (up > 0) break; down++; }
    else if (bars[i].close > ema) { if (down > 0) break; up++; }
    else break;
  }

  if (slopePct < -FLAT && down >= MIN_CANDLES_TREND) return { direction: 'DOWN', ema20: ema20Now, candles: down };
  if (slopePct >  FLAT && up   >= MIN_CANDLES_TREND) return { direction: 'UP',   ema20: ema20Now, candles: up   };
  return { direction: 'NONE', ema20: ema20Now };
}

function detectSignal(bars, i, direction) {
  // Necesitamos buffer suficiente
  if (i < 40) return null;

  const window = bars.slice(0, i + 1); // velas hasta i inclusive (cerradas)
  const closes = window.map(b => b.close);

  // CI
  const ci = calcCI(window.slice(-15), CI_PERIOD);
  if (ci >= CI_TRENDING_MAX) return null;

  // Trend
  const trend = evalTrend(window.slice(-30));
  if (trend.direction === 'NONE') return null;

  const dir = trend.direction === 'DOWN' ? 'SHORT' : 'LONG';
  if (direction !== 'BOTH' && dir !== direction) return null;

  // Precio en zona EMA
  const price    = closes[closes.length - 1];
  const distPct  = Math.abs(price - trend.ema20) / trend.ema20;
  if (distPct > EMA_TOLERANCE_PCT) return null;

  // No cruzó EMA en las últimas 2 velas
  const last2 = window.slice(-2);
  for (const b of last2) {
    if (dir === 'SHORT' && b.close > trend.ema20) return null;
    if (dir === 'LONG'  && b.close < trend.ema20) return null;
  }

  // RSI 15m en zona de pullback
  const rsiSeries = calcRsi(closes, 14);
  const rsi = rsiSeries[rsiSeries.length - 1];
  if (dir === 'SHORT' && (rsi < RSI_MIN_SHORT || rsi > RSI_MAX_SHORT)) return null;
  if (dir === 'LONG'  && (rsi < RSI_MIN_LONG  || rsi > RSI_MAX_LONG))  return null;

  // Volumen declinante
  const vols    = window.slice(-3).map(b => b.volume);
  const vol20   = window.slice(-20).reduce((s, b) => s + b.volume, 0) / 20;
  const volAvg3 = vols.reduce((s, v) => s + v, 0) / vols.length;
  const volOk   = vol20 > 0 && volAvg3 < vol20 * VOL_RATIO_MAX;

  // bb_pct — solo para analytics, no es gate (cerca del EMA ≈ bb_pct cercano a 0)
  const bbPct = calcBbPct(closes);

  // Score: 4 condiciones base (priceInZone, notCrossed, rsiInZone, volDeclining)
  let score = 3; // priceInZone + notCrossed + rsiInZone siempre true si llegamos acá
  if (volOk) score++;

  return { direction: dir, entry: price, ema20: trend.ema20, rsi, bbPct: parseFloat(bbPct.toFixed(3)), ci, score, candles: trend.candles };
}

// ─── Simulación TP/SL ─────────────────────────────────────────────────────────
function simulate(bars, entryIdx, direction, entryPrice) {
  const tp = direction === 'SHORT' ? entryPrice * (1 - TP_PCT) : entryPrice * (1 + TP_PCT);
  const sl = direction === 'SHORT' ? entryPrice * (1 + SL_PCT) : entryPrice * (1 - SL_PCT);

  for (let j = entryIdx + 1; j < bars.length && j <= entryIdx + MAX_CANDLES; j++) {
    const b = bars[j];
    if (direction === 'SHORT') {
      if (b.low  <= tp) return { result: 'TP', exitPrice: tp,          candles: j - entryIdx };
      if (b.high >= sl) return { result: 'SL', exitPrice: sl,          candles: j - entryIdx };
    } else {
      if (b.high >= tp) return { result: 'TP', exitPrice: tp,          candles: j - entryIdx };
      if (b.low  <= sl) return { result: 'SL', exitPrice: sl,          candles: j - entryIdx };
    }
  }
  return { result: 'TIMEOUT', exitPrice: bars[Math.min(entryIdx + MAX_CANDLES, bars.length - 1)].close, candles: MAX_CANDLES };
}

// ─── Backtest principal ───────────────────────────────────────────────────────
async function runBacktest(symbol) {
  const bars  = await fetchAllKlines(symbol, DAYS);
  const trades = [];
  let   lastSignalIdx = -SIGNAL_COOLDOWN;

  for (let i = 40; i < bars.length - 1; i++) {
    // Cooldown anti-spam
    if (i - lastSignalIdx < SIGNAL_COOLDOWN) continue;

    const signal = detectSignal(bars, i, DIRECTION);
    if (!signal) continue;

    const sim = simulate(bars, i, signal.direction, signal.entry);
    trades.push({
      ts:        new Date(bars[i].ts).toISOString(),
      symbol,
      direction: signal.direction,
      entry:     parseFloat(signal.entry.toFixed(6)),
      ema20:     parseFloat(signal.ema20.toFixed(6)),
      rsi:       parseFloat(signal.rsi.toFixed(2)),
      bbPct:     parseFloat(signal.bbPct.toFixed(3)),
      ci:        signal.ci,
      score:     signal.score,
      candles_trend: signal.candles,
      result:    sim.result,
      exit:      parseFloat(sim.exitPrice.toFixed(6)),
      pnl_pct:   parseFloat(((sim.result === 'TP' ? TP_PCT : sim.result === 'SL' ? -SL_PCT : (sim.exitPrice - signal.entry) / signal.entry * (signal.direction === 'SHORT' ? -1 : 1)) * 100).toFixed(3)),
      candles_held: sim.candles,
    });
    lastSignalIdx = i;
  }

  return trades;
}

// ─── Summary ──────────────────────────────────────────────────────────────────
function printSummary(symbol, trades) {
  const tp  = trades.filter(t => t.result === 'TP').length;
  const sl  = trades.filter(t => t.result === 'SL').length;
  const to  = trades.filter(t => t.result === 'TIMEOUT').length;
  const n   = trades.length;
  const wr  = n > 0 ? ((tp / n) * 100).toFixed(1) : '0.0';
  const pnl = trades.reduce((s, t) => s + t.pnl_pct, 0).toFixed(2);
  const avgCandles = n > 0 ? (trades.reduce((s, t) => s + t.candles_held, 0) / n).toFixed(1) : '0';

  const C = { G: '\x1b[32m', R: '\x1b[31m', Y: '\x1b[33m', B: '\x1b[1m', D: '\x1b[2m', X: '\x1b[0m' };
  const wr_color = parseFloat(wr) >= 55 ? C.G : parseFloat(wr) >= 50 ? C.Y : C.R;
  const pnl_color = parseFloat(pnl) >= 0 ? C.G : C.R;

  console.log(`\n${C.B}─── ${symbol} ───────────────────────────────────${C.X}`);
  console.log(`  Señales:  ${C.B}${n}${C.X}  (${DAYS}d)`);
  console.log(`  WR:       ${wr_color}${C.B}${wr}%${C.X}  (TP=${tp} SL=${sl} TIMEOUT=${to})`);
  console.log(`  PnL neto: ${pnl_color}${C.B}${pnl}%${C.X}  (sin fees)`);
  console.log(`  Duración: ${avgCandles} velas promedio (×15m)`);

  if (n > 0) {
    // Por dirección
    const dirs = ['SHORT', 'LONG'];
    for (const d of dirs) {
      const dt = trades.filter(t => t.direction === d);
      if (!dt.length) continue;
      const dtp = dt.filter(t => t.result === 'TP').length;
      const dwr = ((dtp / dt.length) * 100).toFixed(1);
      const dpnl = dt.reduce((s, t) => s + t.pnl_pct, 0).toFixed(2);
      console.log(`  ${d}:  n=${dt.length}  WR=${dwr}%  PnL=${dpnl}%`);
    }
  }
}

// ─── Sweep CI ─────────────────────────────────────────────────────────────────
async function runSweep() {
  const symbols = ALL ? SYMBOLS_ALL : [SYMBOL];
  console.log(`\nEMA Pullback — SWEEP CI [${CI_SWEEP_VALUES.join(', ')}] — ${DAYS}d — símbolos: ${symbols.join(', ')}\n`);

  // Pre-descargar todas las klines (una sola vez por símbolo)
  const klinesMap = {};
  for (const sym of symbols) {
    klinesMap[sym] = await fetchAllKlines(sym, DAYS);
  }

  const C = { G: '\x1b[32m', R: '\x1b[31m', Y: '\x1b[33m', B: '\x1b[1m', D: '\x1b[2m', X: '\x1b[0m' };

  // Tabla header
  const col = (s, w) => String(s).padStart(w);
  console.log(`\n${C.B}${'CI'.padEnd(6)} ${'Señales'.padStart(8)} ${'WR%'.padStart(7)} ${'PnL%'.padStart(8)} ${'TP'.padStart(6)} ${'SL'.padStart(6)} ${'TMOUT'.padStart(7)}${C.X}`);
  console.log('─'.repeat(52));

  const sweepResults = [];

  for (const ciMax of CI_SWEEP_VALUES) {
    // Override global CI threshold para esta iteración
    let totalTrades = [];

    for (const sym of symbols) {
      const bars = klinesMap[sym];
      const trades = [];
      let lastSignalIdx = -SIGNAL_COOLDOWN;

      for (let i = 40; i < bars.length - 1; i++) {
        if (i - lastSignalIdx < SIGNAL_COOLDOWN) continue;

        // Detección con CI override
        const signal = detectSignalWithCI(bars, i, DIRECTION, ciMax);
        if (!signal) continue;

        const sim = simulate(bars, i, signal.direction, signal.entry);
        trades.push({
          symbol: sym,
          direction: signal.direction,
          result: sim.result,
          pnl_pct: sim.result === 'TP' ? TP_PCT * 100 : sim.result === 'SL' ? -SL_PCT * 100 :
            parseFloat(((sim.exitPrice - signal.entry) / signal.entry * (signal.direction === 'SHORT' ? -1 : 1) * 100).toFixed(3)),
          candles_held: sim.candles,
        });
        lastSignalIdx = i;
      }
      totalTrades = totalTrades.concat(trades);
    }

    const n   = totalTrades.length;
    const tp  = totalTrades.filter(t => t.result === 'TP').length;
    const sl  = totalTrades.filter(t => t.result === 'SL').length;
    const to  = totalTrades.filter(t => t.result === 'TIMEOUT').length;
    const wr  = n > 0 ? (tp / n * 100).toFixed(1) : '0.0';
    const pnl = totalTrades.reduce((s, t) => s + t.pnl_pct, 0).toFixed(2);

    const wrNum = parseFloat(wr);
    const wrColor = wrNum >= 55 ? C.G : wrNum >= 50 ? C.Y : C.R;
    const pnlColor = parseFloat(pnl) >= 0 ? C.G : C.R;

    console.log(
      `${C.B}CI<${String(ciMax).padEnd(2)}${C.X}  ` +
      `${col(n, 8)}  ` +
      `${wrColor}${col(wr+'%', 7)}${C.X}  ` +
      `${pnlColor}${col(pnl+'%', 8)}${C.X}  ` +
      `${col(tp, 6)}  ${col(sl, 6)}  ${col(to, 7)}`
    );

    sweepResults.push({ ciMax, n, wr: parseFloat(wr), pnl: parseFloat(pnl), tp, sl, to });
  }

  // Mejor CI por WR y por PnL
  const bestWR  = sweepResults.reduce((a, b) => b.wr > a.wr ? b : a);
  const bestPnl = sweepResults.reduce((a, b) => b.pnl > a.pnl ? b : a);
  console.log(`\n${C.D}  Mejor WR:  CI<${bestWR.ciMax} → ${bestWR.wr}% (${bestWR.n} señales)${C.X}`);
  console.log(`${C.D}  Mejor PnL: CI<${bestPnl.ciMax} → ${bestPnl.pnl}% (${bestPnl.n} señales)${C.X}\n`);

  // Ahora tabla por símbolo para el CI óptimo (mejor WR)
  const ciOpt = bestWR.ciMax;
  console.log(`\n${C.B}Detalle por símbolo con CI<${ciOpt} (mejor WR):${C.X}`);
  console.log(`${'Símbolo'.padEnd(12)} ${'N'.padStart(5)} ${'WR%'.padStart(7)} ${'PnL%'.padStart(8)} ${'SHORT WR'.padStart(10)} ${'LONG WR'.padStart(9)}`);
  console.log('─'.repeat(58));

  for (const sym of symbols) {
    const bars = klinesMap[sym];
    const trades = [];
    let lastSignalIdx = -SIGNAL_COOLDOWN;
    for (let i = 40; i < bars.length - 1; i++) {
      if (i - lastSignalIdx < SIGNAL_COOLDOWN) continue;
      const signal = detectSignalWithCI(bars, i, DIRECTION, ciOpt);
      if (!signal) continue;
      const sim = simulate(bars, i, signal.direction, signal.entry);
      trades.push({
        direction: signal.direction,
        result: sim.result,
        pnl_pct: sim.result === 'TP' ? TP_PCT * 100 : sim.result === 'SL' ? -SL_PCT * 100 :
          parseFloat(((sim.exitPrice - signal.entry) / signal.entry * (signal.direction === 'SHORT' ? -1 : 1) * 100).toFixed(3)),
      });
      lastSignalIdx = i;
    }
    const n  = trades.length;
    const tp = trades.filter(t => t.result === 'TP').length;
    const wr = n > 0 ? (tp / n * 100).toFixed(1) : '0.0';
    const pnl = trades.reduce((s, t) => s + t.pnl_pct, 0).toFixed(2);

    const short = trades.filter(t => t.direction === 'SHORT');
    const long  = trades.filter(t => t.direction === 'LONG');
    const swr = short.length ? (short.filter(t => t.result === 'TP').length / short.length * 100).toFixed(1) : '-';
    const lwr = long.length  ? (long.filter(t => t.result === 'TP').length  / long.length  * 100).toFixed(1) : '-';

    const wrColor = parseFloat(wr) >= 55 ? C.G : parseFloat(wr) >= 50 ? C.Y : C.R;
    console.log(
      `${sym.padEnd(12)} ${col(n,5)}  ${wrColor}${col(wr+'%',7)}${C.X}  ${col(pnl+'%',8)}  ${col(swr+'%',10)}  ${col(lwr+'%',9)}`
    );
  }
  console.log();
}

// Versión de detectSignal con CI parametrizable
function detectSignalWithCI(bars, i, direction, ciMax) {
  if (i < 40) return null;
  const window = bars.slice(0, i + 1);
  const closes = window.map(b => b.close);
  const ci = calcCI(window.slice(-15), CI_PERIOD);
  if (ci >= ciMax) return null;
  const trend = evalTrend(window.slice(-30));
  if (trend.direction === 'NONE') return null;
  const dir = trend.direction === 'DOWN' ? 'SHORT' : 'LONG';
  if (direction !== 'BOTH' && dir !== direction) return null;
  const price   = closes[closes.length - 1];
  const distPct = Math.abs(price - trend.ema20) / trend.ema20;
  if (distPct > EMA_TOLERANCE_PCT) return null;
  const last2 = window.slice(-2);
  for (const b of last2) {
    if (dir === 'SHORT' && b.close > trend.ema20) return null;
    if (dir === 'LONG'  && b.close < trend.ema20) return null;
  }
  const rsiSeries = calcRsi(closes, 14);
  const rsi = rsiSeries[rsiSeries.length - 1];
  if (dir === 'SHORT' && (rsi < RSI_MIN_SHORT || rsi > RSI_MAX_SHORT)) return null;
  if (dir === 'LONG'  && (rsi < RSI_MIN_LONG  || rsi > RSI_MAX_LONG))  return null;
  const vols  = window.slice(-3).map(b => b.volume);
  const vol20 = window.slice(-20).reduce((s, b) => s + b.volume, 0) / 20;
  const volOk = vol20 > 0 && (vols.reduce((s,v)=>s+v,0)/vols.length) < vol20 * VOL_RATIO_MAX;
  let score = 3;
  if (volOk) score++;
  return { direction: dir, entry: price, ema20: trend.ema20, rsi, ci, score, candles: trend.candles };
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  if (SWEEP_CI) return runSweep();

  const symbols = ALL ? SYMBOLS_ALL : [SYMBOL];
  console.log(`\nEMA Pullback Backtest v1 — ${DAYS}d — TP=${TP_PCT*100}% SL=${SL_PCT*100}% CI<${CI_TRENDING_MAX}`);
  console.log(`Símbolos: ${symbols.join(', ')}\n`);

  const allTrades = [];

  for (const sym of symbols) {
    const trades = await runBacktest(sym);
    printSummary(sym, trades);
    allTrades.push(...trades);

    const outDir  = path.join(__dirname, 'results');
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, `${sym}-ema-pullback-v1.json`);
    fs.writeFileSync(outFile, JSON.stringify(trades, null, 2));
    console.log(`  ${'\x1b[2m'}→ ${outFile}${'\x1b[0m'}`);
  }

  if (ALL && symbols.length > 1) {
    const tp  = allTrades.filter(t => t.result === 'TP').length;
    const n   = allTrades.length;
    const wr  = n > 0 ? ((tp / n) * 100).toFixed(1) : '0.0';
    const pnl = allTrades.reduce((s, t) => s + t.pnl_pct, 0).toFixed(2);
    console.log(`\n\x1b[1m═══ TOTAL (${symbols.length} símbolos) ══════════════════════════\x1b[0m`);
    console.log(`  Señales totales: ${n}  WR: ${wr}%  PnL acum: ${pnl}%`);
  }

  console.log();
}

main().catch(console.error);
