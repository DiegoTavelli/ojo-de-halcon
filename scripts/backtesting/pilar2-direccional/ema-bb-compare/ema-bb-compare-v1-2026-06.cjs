#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// EMA+BB Sistema Comparativo — Backtest v1 2026-06
// Compara 3 sistemas de entrada en 15m, TP1%/SL1% simétrico
//
// Sistema A — EMA Pullback (actual):
//   EMA slope en dirección + precio en zona ±ATR del EMA + RSI en zona pullback
//
// Sistema B — BB Touch + Rechazo:
//   Precio toca/supera banda 2σ (high >= upper para SHORT)
//   Y cierra adentro (close < upper) = vela de rechazo
//   Y EMA ya tenía slope en dirección
//
// Sistema C — BBW Expansión + Slope:
//   BBW pasa de squeeze (percentil <= 15%) a expansión
//   EMA slope en dirección al momento de la expansión
//
// TP/SL: simétrico 1%/1%  →  revisa las N velas siguientes, registra cuál tocó primero
// ─────────────────────────────────────────────────────────────────────────────

'use strict';

const https = require('https');

// ─── CONFIG ──────────────────────────────────────────────────────────────────
const SYMBOLS   = ['AVAXUSDT', 'SOLUSDT', 'NEARUSDT', 'APTUSDT'];
const INTERVAL  = '15m';
const LIMIT     = 1500;   // ~15 días de velas 15m
const TP_PCT    = 0.010;  // 1.0%
const SL_PCT    = 0.010;  // 1.0%
const MAX_BARS  = 50;     // máximo de velas a esperar para que resuelva el trade

// Parámetros de indicadores
const BB_LEN    = 20;
const BB_MULT   = 2.0;
const EMA_LEN   = 20;
const ATR_LEN   = 14;
const RSI_LEN   = 14;
const SQZ_LB    = 20;    // lookback para BBW percentil
const SQZ_PCT   = 15;    // percentil squeeze
const MIN_BARS  = 5;     // velas mínimas en tendencia para sistema A
const RSI_SH_LO = 48;
const RSI_SH_HI = 65;

// ─── FETCH ───────────────────────────────────────────────────────────────────
function fetchKlines(symbol) {
  return new Promise((resolve, reject) => {
    const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${INTERVAL}&limit=${LIMIT}`;
    https.get(url, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const rows = JSON.parse(data);
          resolve(rows.map(r => ({
            t:  Number(r[0]),
            o:  parseFloat(r[1]),
            h:  parseFloat(r[2]),
            l:  parseFloat(r[3]),
            c:  parseFloat(r[4]),
            v:  parseFloat(r[5]),
          })));
        } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

// ─── INDICATORS ──────────────────────────────────────────────────────────────
function ema(arr, period, end) {
  const k = 2 / (period + 1);
  let val = arr[end - period + 1];
  for (let i = end - period + 2; i <= end; i++) val = arr[i] * k + val * (1 - k);
  return val;
}

function sma(arr, period, end) {
  let s = 0;
  for (let i = end - period + 1; i <= end; i++) s += arr[i];
  return s / period;
}

function stdev(arr, period, end) {
  const m = sma(arr, period, end);
  let s = 0;
  for (let i = end - period + 1; i <= end; i++) s += (arr[i] - m) ** 2;
  return Math.sqrt(s / period);
}

function atr(bars, period, end) {
  let sum = 0;
  for (let i = end - period + 1; i <= end; i++) {
    const tr = Math.max(
      bars[i].h - bars[i].l,
      Math.abs(bars[i].h - bars[i - 1].c),
      Math.abs(bars[i].l - bars[i - 1].c)
    );
    sum += tr;
  }
  return sum / period;
}

function rsi(closes, period, end) {
  let gains = 0, losses = 0;
  for (let i = end - period + 1; i <= end; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff; else losses -= diff;
  }
  const avgG = gains / period;
  const avgL = losses / period;
  if (avgL === 0) return 100;
  return 100 - 100 / (1 + avgG / avgL);
}

function bbwRank(closes, period, mult, lookback, end) {
  const widths = [];
  for (let i = end - lookback + 1; i <= end; i++) {
    const m = sma(closes, period, i);
    const s = stdev(closes, period, i);
    widths.push((m + mult * s - (m - mult * s)) / m);
  }
  const lo = Math.min(...widths);
  const hi = Math.max(...widths);
  if (hi === lo) return 50;
  return (widths[widths.length - 1] - lo) / (hi - lo) * 100;
}

// ─── SIMULATE TRADE ──────────────────────────────────────────────────────────
function simulateTrade(bars, entryIdx, direction) {
  const entry = bars[entryIdx].c;
  const tp = direction === 'SHORT' ? entry * (1 - TP_PCT) : entry * (1 + TP_PCT);
  const sl = direction === 'SHORT' ? entry * (1 + SL_PCT) : entry * (1 - SL_PCT);

  for (let i = entryIdx + 1; i < bars.length && i <= entryIdx + MAX_BARS; i++) {
    const { h, l } = bars[i];
    if (direction === 'SHORT') {
      if (l <= tp) return { result: 'TP', bars: i - entryIdx, pnl: TP_PCT };
      if (h >= sl) return { result: 'SL', bars: i - entryIdx, pnl: -SL_PCT };
    } else {
      if (h >= tp) return { result: 'TP', bars: i - entryIdx, pnl: TP_PCT };
      if (l <= sl) return { result: 'SL', bars: i - entryIdx, pnl: -SL_PCT };
    }
  }
  return { result: 'TIMEOUT', bars: MAX_BARS, pnl: 0 };
}

// ─── SISTEMAS ────────────────────────────────────────────────────────────────
const WARMUP = Math.max(BB_LEN, EMA_LEN, ATR_LEN, RSI_LEN, SQZ_LB) + 5;

function detectA(bars, closes, i) {
  if (i < WARMUP + MIN_BARS) return null;
  const e20     = ema(closes, EMA_LEN, i);
  const e20_3   = ema(closes, EMA_LEN, i - 3);
  const slopeDn = (e20 - e20_3) / e20_3 < -0.0001;
  const slopeUp = (e20 - e20_3) / e20_3 >  0.0001;
  const atr14   = atr(bars, ATR_LEN, i);
  const rsi14   = rsi(closes, RSI_LEN, i);
  const volSma  = sma(closes.map((_, j) => bars[j]?.v ?? 0), 20, i);
  const volOk   = bars[i].v / volSma < 0.85;

  // Barras consecutivas bajo/sobre EMA
  let barsDn = 0, barsUp = 0;
  for (let j = i; j >= i - 20; j--) {
    if (closes[j] < e20) barsDn++; else break;
  }
  for (let j = i; j >= i - 20; j--) {
    if (closes[j] > e20) barsUp++; else break;
  }

  const nearUp = bars[i].c >= e20 - 0.5 * atr14 && bars[i].c <= e20 + 0.5 * atr14;

  // SHORT
  if (slopeDn && barsDn >= MIN_BARS && nearUp && rsi14 >= RSI_SH_LO && rsi14 <= RSI_SH_HI && volOk)
    return 'SHORT';
  // LONG
  const rsiLo = 100 - RSI_SH_HI, rsiHi = 100 - RSI_SH_LO;
  if (slopeUp && barsUp >= MIN_BARS && nearUp && rsi14 >= rsiLo && rsi14 <= rsiHi && volOk)
    return 'LONG';
  return null;
}

function detectB(bars, closes, i) {
  if (i < WARMUP) return null;
  const mid   = sma(closes, BB_LEN, i);
  const std   = stdev(closes, BB_LEN, i);
  const upper = mid + BB_MULT * std;
  const lower = mid - BB_MULT * std;
  const e20   = ema(closes, EMA_LEN, i);
  const e20_3 = ema(closes, EMA_LEN, i - 3);
  const slopeDn = (e20 - e20_3) / e20_3 < -0.0001;
  const slopeUp = (e20 - e20_3) / e20_3 >  0.0001;

  // SHORT: vela tocó/superó la banda superior Y cerró adentro (rechazo) + EMA ya bajando
  if (slopeDn && bars[i].h >= upper && bars[i].c < upper)
    return 'SHORT';
  // LONG: vela tocó/bajó de la banda inferior Y cerró adentro + EMA ya subiendo
  if (slopeUp && bars[i].l <= lower && bars[i].c > lower)
    return 'LONG';
  return null;
}

function detectC(bars, closes, i) {
  if (i < WARMUP + 1) return null;
  const rank    = bbwRank(closes, BB_LEN, BB_MULT, SQZ_LB, i);
  const rankPrv = bbwRank(closes, BB_LEN, BB_MULT, SQZ_LB, i - 1);
  const sqzEnd  = rankPrv <= SQZ_PCT && rank > SQZ_PCT;
  if (!sqzEnd) return null;

  const e20   = ema(closes, EMA_LEN, i);
  const e20_3 = ema(closes, EMA_LEN, i - 3);
  const slopeDn = (e20 - e20_3) / e20_3 < -0.0001;
  const slopeUp = (e20 - e20_3) / e20_3 >  0.0001;

  if (slopeDn) return 'SHORT';
  if (slopeUp) return 'LONG';
  return null;
}

// ─── MAIN ────────────────────────────────────────────────────────────────────
async function runSymbol(symbol) {
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`  ${symbol}`);
  console.log(`${'─'.repeat(60)}`);

  const bars   = await fetchKlines(symbol);
  const closes = bars.map(b => b.c);
  const n      = bars.length;

  const results = { A: [], B: [], C: [] };

  for (let i = WARMUP + MIN_BARS; i < n - MAX_BARS - 1; i++) {
    // Evitar señales consecutivas en la misma dirección (primera del bloque)
    const sigA = detectA(bars, closes, i);
    const sigB = detectB(bars, closes, i);
    const sigC = detectC(bars, closes, i);

    if (sigA) results.A.push({ i, dir: sigA, ...simulateTrade(bars, i, sigA) });
    if (sigB) results.B.push({ i, dir: sigB, ...simulateTrade(bars, i, sigB) });
    if (sigC) results.C.push({ i, dir: sigC, ...simulateTrade(bars, i, sigC) });
  }

  ['A', 'B', 'C'].forEach(sys => {
    const trades = results[sys];
    if (trades.length === 0) {
      console.log(`  Sistema ${sys}: 0 señales`);
      return;
    }
    const tp  = trades.filter(t => t.result === 'TP').length;
    const sl  = trades.filter(t => t.result === 'SL').length;
    const to  = trades.filter(t => t.result === 'TIMEOUT').length;
    const wr  = (tp / (tp + sl) * 100).toFixed(1);
    const pnl = trades.reduce((s, t) => s + t.pnl, 0);
    const avgBars = (trades.filter(t => t.result !== 'TIMEOUT').reduce((s,t) => s+t.bars, 0) / (tp+sl) || 0).toFixed(1);
    const shorts = trades.filter(t => t.dir === 'SHORT').length;
    const longs  = trades.filter(t => t.dir === 'LONG').length;

    console.log(`  Sistema ${sys}:`);
    console.log(`    Total: ${trades.length}  (SHORT ${shorts} / LONG ${longs})`);
    console.log(`    TP: ${tp}  SL: ${sl}  Timeout: ${to}`);
    console.log(`    WR: ${wr}%  PnL: ${(pnl*100).toFixed(2)}%  AvgBars: ${avgBars}`);
  });
}

async function main() {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(' EMA+BB Sistema Comparativo — Backtest v1 2026-06');
  console.log(' TP/SL: 1%/1%  |  Interval: 15m  |  Velas: ~15 días');
  console.log(' Sin CI, sin filtros del motor — señal pura');
  console.log('═══════════════════════════════════════════════════════════');

  for (const sym of SYMBOLS) {
    try {
      await runSymbol(sym);
    } catch (e) {
      console.error(`  ERROR ${sym}: ${e.message}`);
    }
  }
  console.log('\nFin.\n');
}

main();
