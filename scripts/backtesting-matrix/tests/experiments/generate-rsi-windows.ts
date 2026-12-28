/**
 * tests/generate-rsi-windows.ts
 *
 * Genera fixtures de ventanas RSI para tests unitarios del motor.
 * Consume el cache local del framework de backtesting — sin llamadas a Binance.
 *
 * Uso:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/generate-rsi-windows.ts
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/generate-rsi-windows.ts SOLUSDT 2026-06-09
 *
 * Output: ../motor/tests/fixtures/rsi-windows/{SYMBOL}-{DATE}.json
 */

import { writeFileSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import { fetchCandles } from '../framework/data/fetcher';
import { calcWilderRsi } from '../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'BTCUSDT', 'XRPUSDT', 'ADAUSDT',
  'AVAXUSDT', 'LINKUSDT', 'NEARUSDT', 'INJUSDT', 'BNBUSDT',
];

const WINDOW_SIZE = 20;
const MIN_DROP    = 5;
const OUT_DIR     = resolve(__dirname, '../../motor/tests/fixtures/rsi-windows');

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface RsiWindow {
  symbol:      string;
  ts:          string;
  mechanism:   'A' | 'B';
  direction:   'SHORT' | 'LONG';
  prevPrevRsi: number;
  prevRsi:     number;
  currentRsi:  number;
  drop:        number;
  window:      number[];
}

// ─── Detección M1 ────────────────────────────────────────────────────────────

function detectM1Windows(
  rsi: number[],
  tss: number[],
  direction: 'SHORT' | 'LONG',
  symbol: string,
): RsiWindow[] {
  const windows: RsiWindow[] = [];

  for (let i = 2; i < rsi.length; i++) {
    const pp = rsi[i - 2];
    const p  = rsi[i - 1];
    const c  = rsi[i];
    if (isNaN(pp) || isNaN(p) || isNaN(c)) continue;

    const isA = direction === 'SHORT'
      ? p >= 60 && p > pp && c < p && p - c >= MIN_DROP
      : p <= 40 && p < pp && c > p && c - p >= MIN_DROP;

    const isB = !isA && (direction === 'SHORT'
      ? p >= 55 && p < 60 && p > pp && c < p && p - c >= MIN_DROP
      : p >  40 && p <= 45 && p < pp && c > p && c - p >= MIN_DROP);

    if (!isA && !isB) continue;

    const start  = Math.max(0, i - WINDOW_SIZE + 1);
    const window = rsi.slice(start, i + 1).map(v => Math.round(v * 100) / 100);

    windows.push({
      symbol,
      ts:          new Date(tss[i]).toISOString(),
      mechanism:   isA ? 'A' : 'B',
      direction,
      prevPrevRsi: Math.round(pp * 100) / 100,
      prevRsi:     Math.round(p  * 100) / 100,
      currentRsi:  Math.round(c  * 100) / 100,
      drop:        Math.round((direction === 'SHORT' ? p - c : c - p) * 100) / 100,
      window,
    });
  }

  return windows;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function generate(symbol: string, dateStr?: string): Promise<void> {
  const to   = dateStr ? new Date(dateStr + 'T23:59:59Z').getTime() : Date.now();
  const from = to - 90 * 86_400_000;

  process.stdout.write(`  ${symbol}... `);

  const bars = await fetchCandles(symbol, '15m', from - 8 * 3600_000, to, false);
  if (bars.length < 50) { console.log('insuficiente'); return; }

  const closes = bars.map(b => b.c);
  const tss    = bars.map(b => b.ts);
  const rsi    = calcWilderRsi(closes);

  const shorts = detectM1Windows(rsi, tss, 'SHORT', symbol);
  const longs  = detectM1Windows(rsi, tss, 'LONG',  symbol);

  // Últimos 15 de cada dirección — suficiente para tests sin archivos gigantes
  const sample = [...shorts.slice(-15), ...longs.slice(-15)]
    .sort((a, b) => a.ts.localeCompare(b.ts));

  const label   = dateStr ?? 'latest';
  const outPath = resolve(OUT_DIR, `${symbol}-${label}.json`);

  writeFileSync(outPath, JSON.stringify({
    _generated: new Date().toISOString(),
    _note:      'Ring buffer RSI 15m — últimos 20 valores al momento de cada M1 detectado',
    _total_m1s: shorts.length + longs.length,
    _shorts:    shorts.length,
    _longs:     longs.length,
    windows:    sample,
  }, null, 2));

  console.log(`${shorts.length + longs.length} M1s → ${sample.length} en fixture`);
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const [,, symArg, dateArg] = process.argv;
  const symbols = symArg ? [symArg.toUpperCase()] : SYMBOLS;
  console.log(`\nGenerando fixtures → ${OUT_DIR}\n`);
  for (const sym of symbols) await generate(sym, dateArg);
  console.log('\nListo.\n');
}

main().catch(console.error);
