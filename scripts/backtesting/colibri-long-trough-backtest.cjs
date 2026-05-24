/**
 * Backtest: ¿vale relajar el threshold de trough RSI para LONGs de Colibrí?
 *
 * Detecta señales BB lower band + evalúa patrón RSI 15m igual que el motor.
 * Simula TP=1%, SL=0.5%, max hold 45min (3 velas 15m).
 * Agrupa resultados por tier de troughRsi para ver si hay edge en el rango 37-46.
 */

'use strict';

const https = require('https');

// ─── Parámetros ───────────────────────────────────────────────────────────────
const SYMBOLS = ['NEARUSDT', 'SOLUSDT', 'AVAXUSDT', 'DOTUSDT'];
const LOOKBACK = 4;       // velas de historia para peak/trough (igual que el motor)
const RSI_PERIOD = 14;
const MIN_DECLINE = 5;    // pts mínimos de caída desde peak para confirmar decline
const MIN_PEAK_DECLINE = 20; // caída mínima desde peak para que la señal sea "real"
const TP_PCT = 0.010;     // 1%
const SL_PCT = 0.005;     // 0.5%
const MAX_CANDLES = 3;    // 45 min

// Tiers de análisis
const TIERS = [
  { label: '≤ 35', min: 0,  max: 35 },
  { label: '36-37', min: 36, max: 37 },
  { label: '38-40', min: 38, max: 40 },
  { label: '41-43', min: 41, max: 43 },
  { label: '44-46', min: 44, max: 46 },
];

// ─── Fetch klines paginado ────────────────────────────────────────────────────
function fetchKlines(symbol, startTime, endTime) {
  return new Promise((resolve, reject) => {
    const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=15m&startTime=${startTime}&endTime=${endTime}&limit=1000`;
    https.get(url, (res) => {
      let raw = '';
      res.on('data', (d) => (raw += d.toString()));
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); }
        catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

async function fetchAll(symbol, startTime, endTime) {
  const all = [];
  let cursor = startTime;
  while (cursor < endTime) {
    const batch = await fetchKlines(symbol, cursor, endTime);
    if (!batch.length) break;
    all.push(...batch);
    const last = batch[batch.length - 1][0];
    if (last <= cursor) break;
    cursor = last + 1;
    if (batch.length < 1000) break;
    await new Promise(r => setTimeout(r, 120)); // respetar rate limit
  }
  return all;
}

// ─── RSI Wilder ──────────────────────────────────────────────────────────────
function computeRsi(closes) {
  const result = new Array(closes.length).fill(50);
  if (closes.length < RSI_PERIOD + 1) return result;
  let ag = 0, al = 0;
  for (let i = 1; i <= RSI_PERIOD; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= RSI_PERIOD; al /= RSI_PERIOD;
  result[RSI_PERIOD] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = RSI_PERIOD + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (RSI_PERIOD - 1) + Math.max(d, 0)) / RSI_PERIOD;
    al = (al * (RSI_PERIOD - 1) + Math.max(-d, 0)) / RSI_PERIOD;
    result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return result;
}

// ─── BB slow (20 períodos, 2σ sobre cierres) ─────────────────────────────────
function computeBbLower(closes, i) {
  if (i < 19) return null;
  const window = closes.slice(i - 19, i + 1);
  const mean = window.reduce((a, b) => a + b, 0) / 20;
  const variance = window.reduce((s, v) => s + (v - mean) ** 2, 0) / 20;
  return mean - 2 * Math.sqrt(variance);
}

// ─── Backtest por símbolo ─────────────────────────────────────────────────────
async function backtestSymbol(symbol, rawCandles) {
  const closes = rawCandles.map(r => parseFloat(r[4]));
  const highs  = rawCandles.map(r => parseFloat(r[2]));
  const lows   = rawCandles.map(r => parseFloat(r[3]));
  const opens  = rawCandles.map(r => parseFloat(r[1]));
  const rsiArr = computeRsi(closes);

  // Resultados por tier
  const results = TIERS.map(t => ({ ...t, trades: 0, wins: 0, losses: 0, expired: 0, totalPnl: 0 }));

  // Necesitamos warm-up: RSI_PERIOD + LOOKBACK + 2 velas mínimo
  const minIdx = RSI_PERIOD + LOOKBACK + 2;
  const usedSignalStarts = new Set(); // evitar señales solapadas del mismo break

  for (let i = minIdx; i < rawCandles.length - MAX_CANDLES - 4; i++) {
    // ─── Señal BB: el precio rompió la banda inferior en algún punto reciente ──
    // Buscamos el primer break en una ventana de hasta 3 velas atrás
    // (simula que la señal entró en PENDING y ahora evaluamos el RSI)
    let bbBreakIdx = -1;
    for (let b = i; b >= Math.max(minIdx, i - 3); b--) {
      const bbL = computeBbLower(closes, b);
      if (bbL !== null && closes[b] < bbL) { bbBreakIdx = b; break; }
    }
    if (bbBreakIdx === -1) continue;
    if (usedSignalStarts.has(bbBreakIdx)) continue; // ya procesamos este break

    // ─── Patrón RSI en el momento i (evaluación durante el pending) ──────
    // window = LOOKBACK velas cerradas antes de i
    const windowStart = i - LOOKBACK - 1;
    const windowEnd   = i - 1;
    const currentRsi  = rsiArr[i - 1]; // última vela cerrada
    const prevInWindow = rsiArr[i - 2];

    let peakRsi   = -Infinity;
    let troughRsi = Infinity;
    for (let w = windowStart; w < windowEnd; w++) {
      if (rsiArr[w] > peakRsi)   peakRsi   = rsiArr[w];
      if (rsiArr[w] < troughRsi) troughRsi = rsiArr[w];
    }

    // Filtro: caída desde peak debe ser significativa
    if (peakRsi - troughRsi < MIN_PEAK_DECLINE) continue;

    // Rising: RSI subiendo desde el trough (igual que el motor)
    const rising = currentRsi > prevInWindow && (currentRsi - troughRsi) >= MIN_DECLINE;
    if (!rising) continue;

    // ─── Tier del trough ──────────────────────────────────────────────────
    const tier = results.find(t => troughRsi >= t.min && troughRsi <= t.max);
    if (!tier) continue;

    usedSignalStarts.add(bbBreakIdx); // marcar para no duplicar

    // ─── Simulación: entry en close[i-1], TP/SL en velas i..i+MAX_CANDLES ─
    const entry = closes[i - 1];
    const tp    = entry * (1 + TP_PCT);
    const sl    = entry * (1 - SL_PCT);

    let outcome = 'expired';
    for (let j = i; j <= i + MAX_CANDLES; j++) {
      // SL primero (conservador): si baja al SL en la misma vela que el TP, pierde
      if (lows[j]  <= sl) { outcome = 'loss'; break; }
      if (highs[j] >= tp) { outcome = 'win';  break; }
    }

    tier.trades++;
    if (outcome === 'win')     { tier.wins++;    tier.totalPnl += TP_PCT; }
    if (outcome === 'loss')    { tier.losses++;  tier.totalPnl -= SL_PCT; }
    if (outcome === 'expired') { tier.expired++; }
  }

  return results;
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const endTime   = Date.now();
  const startTime = endTime - 90 * 24 * 60 * 60 * 1000; // 3 meses

  console.log('═'.repeat(70));
  console.log('  BACKTEST — LONG Colibrí: trough RSI threshold  |  90 días  |  15m');
  console.log(`  TP=${(TP_PCT*100).toFixed(1)}%  SL=${(SL_PCT*100).toFixed(1)}%  max=${MAX_CANDLES*15}min  symbols=${SYMBOLS.join(', ')}`);
  console.log('═'.repeat(70));

  // Acumulador global
  const global = TIERS.map(t => ({ ...t, trades: 0, wins: 0, losses: 0, expired: 0, totalPnl: 0 }));

  for (const symbol of SYMBOLS) {
    process.stdout.write(`\nFetcheando ${symbol}...`);
    const raw = await fetchAll(symbol, startTime, endTime);
    process.stdout.write(` ${raw.length} velas\n`);

    const res = await backtestSymbol(symbol, raw);

    console.log(`\n── ${symbol} ─────────────────────────────────────────────────`);
    console.log(`  ${'Tier'.padEnd(8)} | ${'Trades'.padStart(6)} | ${'Wins'.padStart(5)} | ${'Loss'.padStart(5)} | ${'Exp'.padStart(5)} | ${'WR%'.padStart(5)} | ${'PnL%'.padStart(7)}`);
    console.log(`  ${'-'.repeat(60)}`);

    for (let i = 0; i < res.length; i++) {
      const r = res[i];
      const wr = r.trades > 0 ? (r.wins / r.trades * 100).toFixed(1) : '-';
      const pnl = r.trades > 0 ? (r.totalPnl * 100).toFixed(2) : '-';
      const flag = r.trades > 0 && (r.wins / r.trades) >= 0.55 ? ' ✓' : '';
      console.log(`  ${r.label.padEnd(8)} | ${String(r.trades).padStart(6)} | ${String(r.wins).padStart(5)} | ${String(r.losses).padStart(5)} | ${String(r.expired).padStart(5)} | ${String(wr).padStart(5)} | ${String(pnl).padStart(6)}%${flag}`);

      global[i].trades   += r.trades;
      global[i].wins     += r.wins;
      global[i].losses   += r.losses;
      global[i].expired  += r.expired;
      global[i].totalPnl += r.totalPnl;
    }
  }

  console.log('\n\n══ GLOBAL (todos los símbolos combinados) ═════════════════════════');
  console.log(`  ${'Tier'.padEnd(8)} | ${'Trades'.padStart(6)} | ${'Wins'.padStart(5)} | ${'Loss'.padStart(5)} | ${'Exp'.padStart(5)} | ${'WR%'.padStart(5)} | ${'PnL%'.padStart(7)} | Veredicto`);
  console.log(`  ${'-'.repeat(75)}`);

  for (const r of global) {
    const wr  = r.trades > 0 ? (r.wins / r.trades * 100).toFixed(1) : '-';
    const pnl = r.trades > 0 ? (r.totalPnl * 100).toFixed(2) : '-';
    let verdict = '';
    if (r.trades >= 10) {
      const wrNum = r.wins / r.trades;
      if (wrNum >= 0.60) verdict = '✅ edge claro — considerar activar';
      else if (wrNum >= 0.52) verdict = '🟡 edge marginal — necesita más datos';
      else verdict = '❌ sin edge — no relajar threshold';
    } else {
      verdict = '⚠ muestra chica';
    }
    console.log(`  ${r.label.padEnd(8)} | ${String(r.trades).padStart(6)} | ${String(r.wins).padStart(5)} | ${String(r.losses).padStart(5)} | ${String(r.expired).padStart(5)} | ${String(wr).padStart(5)} | ${String(pnl).padStart(6)}% | ${verdict}`);
  }

  console.log('\n  Nota: expired = no llegó a TP ni SL en 45min (PnL ~0 c/ trailing stop)');
  console.log('  Tier actual del motor: ≤37 (score≥5), ≤40 (score≥8)');
  console.log('═'.repeat(70));
}

main().catch(err => { console.error('ERROR:', err); process.exit(1); });
