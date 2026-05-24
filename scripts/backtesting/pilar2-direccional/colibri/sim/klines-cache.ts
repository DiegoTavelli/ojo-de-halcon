/**
 * klines-cache.ts — Pre-fetch y caché de klines históricos para backtest.
 *
 * Estrategia: fetcha el año completo en bloques de 1500 velas (máximo Binance),
 * almacena en memoria. Sin llamadas API por señal — todo se procesa local.
 *
 * Límites: ~24 requests por símbolo en 15m, ~71 en 5m. Gestión de rate-limit
 * con delay entre requests.
 */

import * as https from 'https';
import * as fs    from 'fs';
import * as path  from 'path';
import { fileURLToPath } from 'url';

const __dirname  = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR  = path.resolve(__dirname, 'data');

export interface Kline {
  openTime:  number;  // ms
  closeTime: number;  // ms
  open:  number;
  high:  number;
  low:   number;
  close: number;
  volume: number;
  isClosed: boolean;  // siempre true en datos históricos
}

const BASE_FAPI = 'https://fapi.binance.com';
const MAX_LIMIT = 1500;
const RATE_DELAY_MS = 120; // ~8 req/s — conservador para no tocar rate limit

// ─── Fetch de un bloque de klines ─────────────────────────────────────────────

function fetchBlock(
  symbol: string,
  interval: string,
  startTime: number,
  endTime: number,
  limit = MAX_LIMIT,
): Promise<Kline[]> {
  return new Promise((resolve, reject) => {
    const url =
      `${BASE_FAPI}/fapi/v1/klines` +
      `?symbol=${symbol}&interval=${interval}` +
      `&startTime=${startTime}&endTime=${endTime}&limit=${limit}`;

    https.get(url, (res) => {
      let raw = '';
      res.on('data', (d: Buffer) => (raw += d.toString()));
      res.on('end', () => {
        try {
          const rows = JSON.parse(raw) as (string | number)[][];
          resolve(rows.map((r) => ({
            openTime:  Number(r[0]),
            closeTime: Number(r[6]),
            open:   parseFloat(r[1] as string),
            high:   parseFloat(r[2] as string),
            low:    parseFloat(r[3] as string),
            close:  parseFloat(r[4] as string),
            volume: parseFloat(r[5] as string),
            isClosed: true,
          })));
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    }).on('error', reject);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ─── Persistencia en disco ────────────────────────────────────────────────────

function cachePath(symbol: string, interval: string): string {
  return path.join(CACHE_DIR, `${symbol}-${interval}.json`);
}

function loadFromDisk(symbol: string, interval: string): Kline[] | null {
  const p = cachePath(symbol, interval);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as Kline[];
  } catch { return null; }
}

function saveToDisk(symbol: string, interval: string, klines: Kline[]): void {
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(cachePath(symbol, interval), JSON.stringify(klines));
}

// ─── Fetch completo del período ────────────────────────────────────────────────

export async function fetchKlineRange(
  symbol: string,
  interval: '15m' | '5m' | '1m',
  fromMs: number,
  toMs: number,
  onProgress?: (fetched: number) => void,
): Promise<Kline[]> {
  const cached = loadFromDisk(symbol, interval);
  if (cached) return cached;

  const intervalMs =
    interval === '15m' ? 15 * 60_000 :
    interval === '5m'  ?  5 * 60_000 : 60_000;

  const all: Kline[] = [];
  let cursor = fromMs;

  while (cursor < toMs) {
    const blockEnd = Math.min(cursor + MAX_LIMIT * intervalMs, toMs);
    const block = await fetchBlock(symbol, interval, cursor, blockEnd);
    if (block.length === 0) break;

    all.push(...block);
    cursor = block[block.length - 1].closeTime + 1;
    onProgress?.(all.length);

    if (cursor < toMs) await sleep(RATE_DELAY_MS);
  }

  // Deduplicar y ordenar por openTime
  const seen = new Set<number>();
  const result = all
    .filter((k) => { if (seen.has(k.openTime)) return false; seen.add(k.openTime); return true; })
    .sort((a, b) => a.openTime - b.openTime);

  saveToDisk(symbol, interval, result);
  return result;
}

// ─── Caché en memoria ──────────────────────────────────────────────────────────

export interface KlinesCache {
  klines15m: Map<string, Kline[]>;  // symbol → klines 15m
  klines5m:  Map<string, Kline[]>;  // symbol → klines 5m
  klines5mBtc: Kline[];             // BTCUSDT 5m para btcRsi5m
}

/**
 * Carga todos los klines necesarios para el backtest.
 * symbols: lista de símbolos a cargar (ej. ['SOLUSDT', 'NEARUSDT'])
 * fromMs / toMs: rango del backtest en milisegundos
 */
export async function buildKlinesCache(
  symbols: string[],
  fromMs: number,
  toMs: number,
): Promise<KlinesCache> {
  // Padding: necesitamos velas previas para warm-up RSI (14 velas × intervalo)
  const warmup15m = 25 * 15 * 60_000;  // 25 velas 15m de warm-up
  const warmup5m  = 25 *  5 * 60_000;  // 25 velas 5m de warm-up

  const cache: KlinesCache = {
    klines15m:  new Map(),
    klines5m:   new Map(),
    klines5mBtc: [],
  };

  const allSymbols = [...new Set([...symbols, 'BTCUSDT'])];

  for (const symbol of allSymbols) {
    process.stdout.write(`  [cache] ${symbol} 15m... `);
    const k15 = await fetchKlineRange(symbol, '15m', fromMs - warmup15m, toMs);
    process.stdout.write(`${k15.length} velas\n`);
    cache.klines15m.set(symbol, k15);

    process.stdout.write(`  [cache] ${symbol} 5m...  `);
    const k5 = await fetchKlineRange(symbol, '5m', fromMs - warmup5m, toMs);
    process.stdout.write(`${k5.length} velas\n`);

    if (symbol === 'BTCUSDT') {
      cache.klines5mBtc = k5;
    } else {
      cache.klines5m.set(symbol, k5);
    }
  }

  return cache;
}

// ─── Helpers de slice ──────────────────────────────────────────────────────────

/**
 * Retorna las últimas N velas CERRADAS antes o en el timestamp dado.
 * Una vela está "cerrada" si su closeTime <= nowMs.
 */
export function getClosedKlinesBefore(
  klines: Kline[],
  nowMs: number,
  count: number,
): Kline[] {
  // Binary search aproximado: filtrar velas cerradas hasta nowMs
  const closed = klines.filter((k) => k.closeTime <= nowMs);
  return closed.slice(-count);
}
