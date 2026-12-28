/**
 * framework/data/fetcher.ts
 *
 * Fetcher de klines con cache en disco.
 * - Primera vez: descarga de Binance Futures y guarda en .cache/
 * - Subsiguientes: sirve desde disco, sin red.
 * - Cache key = symbol + interval + fromMs.
 *   El extremo "to" siempre es Date.now() — el cache guarda lo que había
 *   hasta el momento de la descarga. Para datos históricos (IS) esto es estable.
 *   Para OOS (hasta hoy) el cache se invalida automáticamente si tiene más de
 *   CACHE_MAX_AGE_HOURS horas de antigüedad.
 */

import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import type { Candle } from '../indicators/index';

const CACHE_DIR = path.resolve(__dirname, '../../.cache');
const CACHE_MAX_AGE_MS = 6 * 3600 * 1000; // 6h — OOS cache se renueva cada 6h

// ─── HTTP helper ──────────────────────────────────────────────────────────────

function fetchPage(
  symbol: string,
  interval: string,
  startTime: number,
  endTime: number,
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
            if (!Array.isArray(parsed)) {
              reject(new Error(`fetchPage ${interval}: not array — ${raw.slice(0, 200)}`));
            } else {
              resolve(parsed as number[][]);
            }
          } catch (e) {
            reject(new Error(`fetchPage JSON error: ${(e as Error).message}`));
          }
        });
      })
      .on('error', reject);
  });
}

async function fetchAllPages(
  symbol: string,
  interval: string,
  from: number,
  to: number,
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

// ─── Cache helpers ────────────────────────────────────────────────────────────

function cacheFile(symbol: string, interval: string, from: number, isOos: boolean): string {
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  const tag = isOos ? 'oos' : `from-${from}`;
  return path.join(CACHE_DIR, `${symbol}-${interval}-${tag}.json`);
}

function cacheValid(file: string, isOos: boolean): boolean {
  if (!fs.existsSync(file)) return false;
  if (!isOos) return true; // historical IS cache never expires
  const stat = fs.statSync(file);
  return Date.now() - stat.mtimeMs < CACHE_MAX_AGE_MS;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Devuelve velas parseadas como Candle[].
 * `from` y `to` son timestamps en ms.
 * `isOos`: true cuando el período incluye datos recientes (OOS) — invalida cache cada 6h.
 */
export async function fetchCandles(
  symbol: string,
  interval: string,
  from: number,
  to: number,
  isOos = false,
): Promise<Candle[]> {
  const file = cacheFile(symbol, interval, from, isOos);

  if (cacheValid(file, isOos)) {
    const raw: number[][] = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return raw.map((k) => ({ ts: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
  }

  const raw = await fetchAllPages(symbol, interval, from, to);
  fs.writeFileSync(file, JSON.stringify(raw), 'utf-8');
  return raw.map((k) => ({ ts: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
}
