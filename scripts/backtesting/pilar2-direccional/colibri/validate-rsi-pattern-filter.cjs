/**
 * validate-rsi-pattern-filter.cjs
 *
 * Backtest completo de RsiPatternFilter sobre los trades reales de live-ops.
 *
 * Por cada trade evalúa:
 *   A) ¿Habría pasado el filtro en el momento exacto de entrada? (confirms/contradicts/neutral/stale)
 *   B) Para los "contradicts": ¿el pending queue habría confirmado en las siguientes velas 15m?
 *      → simula hasta MAX_PENDING_CANDLES velas hacia adelante
 *   C) Compara win rate / PnL crudo vs filtrado
 *
 * Usa la misma lógica que RsiPatternFilter en producción.
 */

'use strict';

const https = require('https');
const fs    = require('fs');
const path  = require('path');

// ─── Parámetros (espejo exacto de rsi-pattern.filter.ts) ─────────────────────

const CLOSED_SIZE            = 20;   // velas cerradas para warm-up RSI
const LOOKBACK               = 4;    // ventana de historia para peak
const RSI_PERIOD             = 14;
const STALE_ADVERSE_PCT = 0.01; // 1% → SL comprometido (espejo de producción)
const SCORE_ADJ              = 2;

// Pendiente simulado: cuántas velas 15m avanzar buscando confirmación
const MAX_PENDING_CANDLES    = 6;    // 6 × 15m = 90 min de espera máxima

const BASE = 'https://fapi.binance.com';

// ─── Fetch klines 15m (N velas cerradas a partir de un timestamp) ─────────────

function fetchKlines15m(symbol, endTime, limit) {
  return new Promise((resolve, reject) => {
    const url = `${BASE}/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${limit}&endTime=${endTime}`;
    https.get(url, res => {
      let raw = '';
      res.on('data', d => raw += d.toString());
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); }
        catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─── RSI Wilder rolling ───────────────────────────────────────────────────────

function computeRsiSeries(closes) {
  const result = new Array(closes.length).fill(50);
  if (closes.length < RSI_PERIOD + 1) return result;

  let ag = 0, al = 0;
  for (let i = 1; i <= RSI_PERIOD; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= RSI_PERIOD;
  al /= RSI_PERIOD;
  result[RSI_PERIOD] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);

  for (let i = RSI_PERIOD + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (RSI_PERIOD - 1) + Math.max(d, 0)) / RSI_PERIOD;
    al = (al * (RSI_PERIOD - 1) + Math.max(-d, 0)) / RSI_PERIOD;
    result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return result;
}

// ─── Detectar patrón (espejo de detectPattern en rsi-pattern.filter.ts) ───────
// series: array de { close, rsi } — las últimas LOOKBACK+2 velas (todas cerradas en backtest)
// La última vela actúa como "fresh" (representa el momento de la señal)

function detectPattern(direction, series) {
  const closed    = series.slice(0, -1);   // LOOKBACK+1 cerradas
  const current   = series[series.length - 1]; // vela "current" (fresh en producción)
  const window    = closed.slice(-(LOOKBACK + 1), -1); // LOOKBACK velas históricas
  const prevClosed = closed[closed.length - 1];

  const currentRsi   = current.rsi;
  const currentClose = current.close;

  let peakRsi = -Infinity, peakClose = currentClose;
  let troughRsi = Infinity, troughClose = currentClose;

  for (const c of window) {
    if (c.rsi > peakRsi)   { peakRsi = c.rsi;   peakClose = c.close; }
    if (c.rsi < troughRsi) { troughRsi = c.rsi; troughClose = c.close; }
  }
  if (prevClosed.rsi > peakRsi)   { peakRsi = prevClosed.rsi;   peakClose = prevClosed.close; }
  if (prevClosed.rsi < troughRsi) { troughRsi = prevClosed.rsi; troughClose = prevClosed.close; }

  const priceMoveFromPeak =
    direction === 'SHORT'
      ? (peakClose - currentClose) / peakClose
      : (currentClose - troughClose) / troughClose;

  let signal = 'neutral';

  if (direction === 'SHORT') {
    const peaked    = peakRsi >= 60;
    const declining = currentRsi < prevClosed.rsi && currentRsi < peakRsi;
    if (peaked && declining) signal = 'confirms';
    else if (currentRsi > peakRsi || (currentRsi >= prevClosed.rsi && currentRsi > 65)) signal = 'contradicts';
  }

  if (direction === 'LONG') {
    const troughed = troughRsi <= 40;
    const rising   = currentRsi > prevClosed.rsi && currentRsi > troughRsi;
    if (troughed && rising) signal = 'confirms';
    else if (currentRsi < troughRsi || (currentRsi <= prevClosed.rsi && currentRsi < 35)) signal = 'contradicts';
  }

  return { signal, peakRsi, peakClose, troughRsi, troughClose, currentRsi, currentClose, priceMoveFromPeak };
}

// ─── Evaluar un trade ─────────────────────────────────────────────────────────

async function evalTrade(trade) {
  const { symbol, direction, ts_open, entry } = trade;
  const entryTs = new Date(ts_open).getTime();

  // Pedimos CLOSED_SIZE+2 velas cerradas antes de la entrada
  // La última cerrada antes de ts_open actúa como "fresh" en el backtest
  // endTime = ts_open para obtener solo velas que cerraron ANTES de la entrada
  const limit = CLOSED_SIZE + 2;
  let rows;
  try {
    rows = await fetchKlines15m(symbol, entryTs, limit);
    await sleep(120); // rate limit suave
  } catch (e) {
    return { ...trade, filterSignal: 'error', error: e.message };
  }

  // Excluir vela en curso (puede estar formando) — tomar solo cerradas antes de ts_open
  // rows ya vienen con endTime=ts_open, así que la última vela cerrada es rows[rows.length-1]
  const closes = rows.map(r => parseFloat(r[4]));
  const rsiValues = computeRsiSeries(closes);

  const series = [];
  const keepFrom = Math.max(0, rows.length - (LOOKBACK + 2));
  for (let i = keepFrom; i < rows.length; i++) {
    series.push({ close: closes[i], rsi: rsiValues[i] ?? 50 });
  }

  if (series.length < LOOKBACK + 2) {
    return { ...trade, filterSignal: 'insufficient_data' };
  }

  const result0 = detectPattern(direction, series);

  // ─── Stale adverso: precio se movió >1% en contra desde signalPrice ──────
  const signalPrice = entry; // entry = precio de fill ≈ signalPrice
  const adverseMove =
    direction === 'SHORT'
      ? (result0.currentClose - signalPrice) / signalPrice
      : (signalPrice - result0.currentClose) / signalPrice;
  const staleAdverse = adverseMove > STALE_ADVERSE_PCT;

  if (staleAdverse) {
    return {
      ...trade,
      filterSignal: 'stale_adverso',
      peakRsi: result0.peakRsi,
      peakClose: result0.peakClose,
      currentRsi: result0.currentRsi,
      priceMoveFromPeak: result0.priceMoveFromPeak,
      adverseMove,
      pendingCandles: 0,
      pendingConfirmed: null,
    };
  }

  // ─── Confirms/neutral: resultado directo ─────────────────────────────────
  if (result0.signal !== 'contradicts') {
    return {
      ...trade,
      filterSignal: result0.signal,
      peakRsi: result0.peakRsi,
      peakClose: result0.peakClose,
      currentRsi: result0.currentRsi,
      priceMoveFromPeak: result0.priceMoveFromPeak,
      pendingCandles: 0,
      pendingConfirmed: null,
    };
  }

  // ─── Caso CONTRADICTS: simular pending queue ──────────────────────────────
  // Avanzamos vela a vela hasta MAX_PENDING_CANDLES
  let pendingConfirmed = null;
  let pendingCandles   = 0;
  let pendingSignal    = 'contradicts';

  for (let step = 1; step <= MAX_PENDING_CANDLES; step++) {
    // Avanzamos step × 15m hacia adelante
    const pendingTs = entryTs + step * 15 * 60 * 1000;
    let pendingRows;
    try {
      pendingRows = await fetchKlines15m(symbol, pendingTs, limit);
      await sleep(120);
    } catch {
      break;
    }

    const pendingCloses = pendingRows.map(r => parseFloat(r[4]));
    const pendingRsi    = computeRsiSeries(pendingCloses);
    const pendingSeries = [];
    const pKeepFrom = Math.max(0, pendingRows.length - (LOOKBACK + 2));
    for (let i = pKeepFrom; i < pendingRows.length; i++) {
      pendingSeries.push({ close: pendingCloses[i], rsi: pendingRsi[i] ?? 50 });
    }
    if (pendingSeries.length < LOOKBACK + 2) break;

    const stepResult = detectPattern(direction, pendingSeries);
    pendingCandles = step;

    if (stepResult.stale) {
      pendingSignal = 'stale';
      break;
    }
    if (stepResult.signal === 'confirms') {
      pendingSignal    = 'confirms';
      pendingConfirmed = step;
      break;
    }
    if (stepResult.signal === 'neutral') {
      pendingSignal = 'neutral';
      // neutral = pasa igual — simular como si hubiera entrado aquí
      pendingConfirmed = step;
      break;
    }
    // sigue contradicts → continúa el loop
  }

  return {
    ...trade,
    filterSignal: result0.signal, // 'contradicts' en t=0
    peakRsi: result0.peakRsi,
    peakClose: result0.peakClose,
    currentRsi: result0.currentRsi,
    priceMoveFromPeak: result0.priceMoveFromPeak,
    pendingCandles,
    pendingSignal,   // qué pasó en el pending: confirms/stale/neutral/contradicts(expiró)
    pendingConfirmed, // en qué vela confirmó (null si no confirmó)
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const files = ['2026-05-18', '2026-05-19', '2026-05-20', '2026-05-21'];
  const dataDir = path.resolve(__dirname, '../../../motor/data/live-operations/colibri');

  let trades = [];
  for (const f of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dataDir, f + '.json'), 'utf-8'));
      trades = trades.concat(raw);
    } catch { /* archivo no existe */ }
  }

  console.log(`\n${'─'.repeat(70)}`);
  console.log(` RSI PATTERN FILTER — Backtest sobre ${trades.length} trades reales`);
  console.log(`${'─'.repeat(70)}\n`);

  const results = [];
  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    process.stdout.write(`[${i+1}/${trades.length}] ${t.symbol} ${t.direction} ${t.ts_open?.slice(0,16)} ... `);
    const r = await evalTrade(t);
    results.push(r);

    const tag =
      r.filterSignal === 'confirms'      ? '✅ confirms'    :
      r.filterSignal === 'stale_adverso' ? `⏱ stale_adv(${(r.adverseMove*100).toFixed(2)}%)` :
      r.filterSignal === 'contradicts'   ? `⚡ contradicts → pending:${r.pendingSignal}(${r.pendingCandles}v)` :
      r.filterSignal === 'neutral'       ? '○ neutral'      :
                                           r.filterSignal;
    console.log(`${tag}  pnl=${t.pnl_usd?.toFixed(2)}  outcome=${t.outcome}`);
  }

  // ─── Estadísticas ─────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(70)}`);
  console.log(' RESULTADOS');
  console.log(`${'═'.repeat(70)}`);

  // Baseline — todos los trades sin filtro
  const totalPnl = trades.reduce((s, t) => s + (t.pnl_usd || 0), 0);
  const totalWins = trades.filter(t => (t.pnl_usd || 0) > 0).length;
  console.log(`\nBASELINE (sin filtro): ${trades.length} trades | WR=${(totalWins/trades.length*100).toFixed(0)}% | PnL total=$${totalPnl.toFixed(2)}`);

  // Agrupar por señal
  const bySignal = {};
  for (const r of results) {
    const key = r.filterSignal;
    if (!bySignal[key]) bySignal[key] = [];
    bySignal[key].push(r);
  }

  console.log('\n── Por señal en t=0 ──────────────────────────────────────────────────');
  for (const [sig, group] of Object.entries(bySignal)) {
    const pnl  = group.reduce((s, r) => s + (r.pnl_usd || 0), 0);
    const wins = group.filter(r => (r.pnl_usd || 0) > 0).length;
    const wr   = group.length > 0 ? (wins / group.length * 100).toFixed(0) : '-';
    console.log(`  ${sig.padEnd(12)} ${group.length} trades | WR=${wr}% | PnL=$${pnl.toFixed(2)}`);
  }

  // Escenario A: solo entrar con confirms o neutral (descartar contradicts y stale)
  const scenarioA = results.filter(r => r.filterSignal === 'confirms' || r.filterSignal === 'neutral');
  const scenarioA_pnl  = scenarioA.reduce((s, r) => s + (r.pnl_usd || 0), 0);
  const scenarioA_wins = scenarioA.filter(r => (r.pnl_usd || 0) > 0).length;
  console.log(`\n── Escenario A: solo confirms+neutral ────────────────────────────────`);
  console.log(`  ${scenarioA.length} trades | WR=${scenarioA.length > 0 ? (scenarioA_wins/scenarioA.length*100).toFixed(0) : '-'}% | PnL=$${scenarioA_pnl.toFixed(2)}`);
  console.log(`  Trades excluidos: ${trades.length - scenarioA.length} (${((1-scenarioA.length/trades.length)*100).toFixed(0)}% del total)`);

  // Escenario B: confirms + neutral + contradicts que luego confirman en pending
  const pendingConfirmed = results.filter(r => r.filterSignal === 'contradicts' && r.pendingConfirmed !== null);
  const scenarioB = [...scenarioA, ...pendingConfirmed];
  const scenarioB_pnl  = scenarioB.reduce((s, r) => s + (r.pnl_usd || 0), 0);
  const scenarioB_wins = scenarioB.filter(r => (r.pnl_usd || 0) > 0).length;
  console.log(`\n── Escenario B: A + contradicts que confirman en pending ─────────────`);
  console.log(`  ${scenarioB.length} trades | WR=${scenarioB.length > 0 ? (scenarioB_wins/scenarioB.length*100).toFixed(0) : '-'}% | PnL=$${scenarioB_pnl.toFixed(2)}`);
  if (pendingConfirmed.length > 0) {
    const avgWait = pendingConfirmed.reduce((s, r) => s + r.pendingConfirmed, 0) / pendingConfirmed.length;
    console.log(`  Pending confirmados: ${pendingConfirmed.length} | espera promedio: ${(avgWait * 15).toFixed(0)} min`);
  }

  // Trades descartados definitivamente (stale adverso o contradicts sin confirmación)
  const discarded = results.filter(r =>
    r.filterSignal === 'stale_adverso' ||
    (r.filterSignal === 'contradicts' && r.pendingConfirmed === null)
  );
  const discarded_pnl = discarded.reduce((s, r) => s + (r.pnl_usd || 0), 0);
  const discarded_wins = discarded.filter(r => (r.pnl_usd || 0) > 0).length;
  console.log(`\n── Trades descartados por filtro ────────────────────────────────────`);
  console.log(`  ${discarded.length} trades | WR=${discarded.length > 0 ? (discarded_wins/discarded.length*100).toFixed(0) : '-'}% | PnL=$${discarded_pnl.toFixed(2)}`);
  console.log(`  (estos son los trades que el filtro habría evitado)`);

  // Detalle de contradicts
  const contradicts = results.filter(r => r.filterSignal === 'contradicts');
  if (contradicts.length > 0) {
    console.log(`\n── Detalle contradicts (${contradicts.length} trades) ────────────────────────`);
    for (const r of contradicts) {
      const pendTag = r.pendingConfirmed !== null
        ? `confirma en ${r.pendingCandles}v (${r.pendingCandles*15}min)`
        : `no confirma (${r.pendingSignal} tras ${r.pendingCandles}v)`;
      console.log(`  ${r.symbol} ${r.direction} | rsiNow=${r.currentRsi?.toFixed(1)} peak=${r.peakRsi?.toFixed(1)} | ${pendTag} | outcome=${r.outcome} pnl=$${r.pnl_usd?.toFixed(2)}`);
    }
  }

  // Detalle de stale adverso
  const stales = results.filter(r => r.filterSignal === 'stale_adverso');
  if (stales.length > 0) {
    console.log(`\n── Detalle stale adverso (precio movió >1% en contra — SL inviable) ─`);
    for (const r of stales) {
      console.log(`  ${r.symbol} ${r.direction} | adverse=${(r.adverseMove*100).toFixed(2)}% | outcome=${r.outcome} pnl=$${r.pnl_usd?.toFixed(2)}`);
    }
  }

  console.log(`\n${'─'.repeat(70)}\n`);
}

main().catch(console.error);
