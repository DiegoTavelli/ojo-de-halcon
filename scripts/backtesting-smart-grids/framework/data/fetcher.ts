/**
 * smart-grids/framework/data/fetcher.ts
 *
 * Fetcher autónomo de velas desde Binance Futures.
 * Cache en disco compartido con backtesting-matrix (.cache/).
 * Soporta cualquier intervalo — el timeframe base del sistema es 1D (daily).
 */

import * as https from 'https';
import * as fs    from 'fs';
import * as path  from 'path';
import type { Candle } from '../indicators/index';

const CACHE_DIR       = path.resolve(__dirname, '../../.cache');
const CACHE_MAX_AGE   = 6 * 3600 * 1000; // 6h — datos OOS se renuevan cada 6h

// ─── HTTP ─────────────────────────────────────────────────────────────────────

function fetchPage(
  symbol:    string,
  interval:  string,
  startTime: number,
  endTime:   number,
  limit = 1500,
): Promise<number[][]> {
  return new Promise((resolve, reject) => {
    const urlPath =
      `/fapi/v1/klines?symbol=${symbol}&interval=${interval}` +
      `&startTime=${startTime}&endTime=${endTime}&limit=${limit}`;
    https
      .get({ hostname: 'fapi.binance.com', path: urlPath }, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) reject(new Error(`Not array: ${raw.slice(0, 200)}`));
            else resolve(parsed as number[][]);
          } catch (e) { reject(e); }
        });
      })
      .on('error', reject);
  });
}

async function fetchAllPages(
  symbol:   string,
  interval: string,
  from:     number,
  to:       number,
): Promise<number[][]> {
  const all: number[][] = [];
  let cur = from;
  while (true) {
    const batch = await fetchPage(symbol, interval, cur, to);
    if (!batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    cur = +batch[batch.length - 1][0] + 1;
    if (cur >= to) break;
  }
  return all;
}

// ─── Cache ────────────────────────────────────────────────────────────────────

function cacheFile(symbol: string, interval: string, from: number, isOos: boolean): string {
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  const tag = isOos ? 'oos' : `from-${from}`;
  return path.join(CACHE_DIR, `${symbol}_${interval}_${tag}.json`);
}

function loadCache(file: string, isOos: boolean): number[][] | null {
  if (!fs.existsSync(file)) return null;
  if (isOos) {
    const age = Date.now() - fs.statSync(file).mtimeMs;
    if (age > CACHE_MAX_AGE) return null;
  }
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

// ─── Exportado ────────────────────────────────────────────────────────────────

export async function fetchCandles(
  symbol:   string,
  interval: string,
  from:     number,
  to:       number,
): Promise<Candle[]> {
  const isOos = to >= Date.now() - 7 * 86_400_000;
  const file  = cacheFile(symbol, interval, from, isOos);
  let raw = loadCache(file, isOos);

  if (!raw) {
    raw = await fetchAllPages(symbol, interval, from, to);
    fs.writeFileSync(file, JSON.stringify(raw));
  }

  return raw
    .filter((r) => +r[0] >= from && +r[0] < to)
    .map((r) => ({
      ts: +r[0],
      o:  parseFloat(r[1] as unknown as string),
      h:  parseFloat(r[2] as unknown as string),
      l:  parseFloat(r[3] as unknown as string),
      c:  parseFloat(r[4] as unknown as string),
      v:  parseFloat(r[5] as unknown as string),
    }));
}
