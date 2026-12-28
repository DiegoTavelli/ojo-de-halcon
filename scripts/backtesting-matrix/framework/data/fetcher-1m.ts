/**
 * framework/data/fetcher-1m.ts
 *
 * Fetcher de velas 1m con caché mensual en disco — ver
 * docs/backtesting-matrix/ARQUITECTURA-FRAMEWORK-1M.md, sección
 * "Diseño de la capa de datos".
 *
 * Convención de timestamps: milisegundos, igual que fetcher.ts y
 * context-builder.ts (SLOT_4H/SLOT_1H están en ms). No mezclar con segundos.
 *
 * Estrategia de caché:
 *   - Un archivo JSON por símbolo+mes: data/cache/1m/{SYMBOL}_{YYYYMM}.json
 *   - Meses pasados completos: nunca se vuelven a descargar.
 *   - Mes en curso (o el más reciente solicitado): siempre se re-descarga,
 *     porque puede estar incompleto.
 */

import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import type { Candle } from '../indicators/index';

const CACHE_DIR = path.resolve(__dirname, '../../data/cache/1m');
const MONTH_MS = 30 * 86_400_000; // aproximado, solo para iterar meses

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function fetchPageRaw(
  symbol: string,
  startTime: number,
  endTime: number,
): Promise<number[][] | { code: number; msg: string }> {
  return new Promise((resolve, reject) => {
    const urlPath =
      `/fapi/v1/klines?symbol=${symbol}&interval=1m` +
      `&startTime=${startTime}&endTime=${endTime}&limit=1000`;
    https
      .get({ hostname: 'fapi.binance.com', path: urlPath }, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(new Error(`fetchPage 1m JSON error: ${(e as Error).message}`));
          }
        });
      })
      .on('error', reject);
  });
}

async function fetchPage(
  symbol: string,
  startTime: number,
  endTime: number,
): Promise<number[][]> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const parsed = await fetchPageRaw(symbol, startTime, endTime);
    if (Array.isArray(parsed)) return parsed;
    if (parsed.code === -1003) {
      const backoff = 5000 * (attempt + 1);
      await sleep(backoff);
      continue;
    }
    throw new Error(`fetchPage 1m: ${JSON.stringify(parsed)}`);
  }
  throw new Error('fetchPage 1m: rate limit persistente tras 6 reintentos');
}

async function fetchAllPages(
  symbol: string,
  from: number,
  to: number,
): Promise<number[][]> {
  const all: number[][] = [];
  let cur = from;
  while (true) {
    const batch = await fetchPage(symbol, cur, to);
    if (!batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    cur = +batch[batch.length - 1][0] + 1;
    if (cur >= to) break;
    await sleep(400); // throttle — evitar -1003 "too many requests"
  }
  return all;
}

// ─── Helpers de mes ───────────────────────────────────────────────────────────

/** "2024-06" → { from: ts inicio de mes (ms), to: ts inicio del mes siguiente (ms) } */
function monthBounds(monthKey: string): { from: number; to: number } {
  const [y, m] = monthKey.split('-').map(Number);
  const from = Date.UTC(y, m - 1, 1);
  const to = Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1);
  return { from, to };
}

function monthKeyOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function listMonthsBetween(from: number, to: number): string[] {
  const months: string[] = [];
  let cur = monthKeyOf(from);
  const last = monthKeyOf(to);
  while (true) {
    months.push(cur);
    if (cur === last) break;
    const { to: nextMonthStart } = monthBounds(cur);
    cur = monthKeyOf(nextMonthStart);
  }
  return months;
}

function cacheFile(symbol: string, monthKey: string): string {
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  return path.join(CACHE_DIR, `${symbol}_${monthKey.replace('-', '')}.json`);
}

/** El mes es "cerrado" (no se re-descarga) si ya terminó hace más de 2 días — margen por datos que aún se asientan en Binance. */
function isMonthClosed(monthKey: string): boolean {
  const { to } = monthBounds(monthKey);
  return Date.now() - to > 2 * 86_400_000;
}

async function ensureMonthCached(symbol: string, monthKey: string): Promise<Candle[]> {
  const file = cacheFile(symbol, monthKey);
  const closed = isMonthClosed(monthKey);

  if (closed && fs.existsSync(file)) {
    const raw: number[][] = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return raw.map((k) => ({ ts: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
  }

  const { from, to } = monthBounds(monthKey);
  const effectiveTo = Math.min(to, Date.now());
  const raw = await fetchAllPages(symbol, from, effectiveTo);
  if (closed) fs.writeFileSync(file, JSON.stringify(raw), 'utf-8');
  return raw.map((k) => ({ ts: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
}

// ─── API pública ────────────────────────────────────────────────────────────

/**
 * Devuelve velas 1m en el rango [fromMs, toMs], cargando/descargando los
 * meses necesarios desde el caché mensual. Filtra al rango exacto pedido.
 */
export async function fetch1mWindow(
  symbol: string,
  fromMs: number,
  toMs: number,
): Promise<Candle[]> {
  const months = listMonthsBetween(fromMs, toMs);
  const perMonth: Candle[][] = [];
  for (const mk of months) {
    perMonth.push(await ensureMonthCached(symbol, mk));
  }
  const all = perMonth.flat();
  return all.filter((c) => c.ts >= fromMs && c.ts <= toMs).sort((a, b) => a.ts - b.ts);
}
