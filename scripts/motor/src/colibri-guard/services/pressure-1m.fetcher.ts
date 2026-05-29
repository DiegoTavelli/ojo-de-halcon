// ─── pressure-1m.fetcher.ts ───────────────────────────────────────────────────
// Fetch helpers para pressure-1m: velas 1m y 5m desde Binance Futures REST.
// ─────────────────────────────────────────────────────────────────────────────

import * as https from 'https';
import type { Kline1m, Kline5m } from './pressure-1m.types';

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

export function fetchKlines1m(
  symbol: string,
  limit: number,
): Promise<Kline1m[]> {
  return new Promise((resolve, reject) => {
    const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=1m&limit=${limit}`;
    https
      .get(url, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const raw = JSON.parse(data) as (string | number)[][];
            resolve(
              raw.map((k) => ({
                openTime: k[0] as number,
                open: parseFloat(k[1] as string),
                high: parseFloat(k[2] as string),
                low: parseFloat(k[3] as string),
                close: parseFloat(k[4] as string),
                volume: parseFloat(k[5] as string),
                takerBuyVol: parseFloat(k[9] as string),
              })),
            );
          } catch {
            reject(new Error(`klines1m parse error: ${data.slice(0, 100)}`));
          }
        });
      })
      .on('error', reject);
  });
}

export function fetchKlines5m(
  symbol: string,
  limit: number,
): Promise<Kline5m[]> {
  return new Promise((resolve, reject) => {
    const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=5m&limit=${limit}`;
    https
      .get(url, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const raw = JSON.parse(data) as (string | number)[][];
            resolve(
              raw.map((k) => ({
                openTime: k[0] as number,
                open: parseFloat(k[1] as string),
                high: parseFloat(k[2] as string),
                low: parseFloat(k[3] as string),
                close: parseFloat(k[4] as string),
                volume: parseFloat(k[5] as string),
              })),
            );
          } catch {
            reject(new Error(`klines5m parse error: ${data.slice(0, 100)}`));
          }
        });
      })
      .on('error', reject);
  });
}
