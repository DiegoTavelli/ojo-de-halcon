import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as path from 'path';
import * as fs from 'fs';
import { calcSmc, Candle, SmcResult } from './smc-engine';

// Load .env (same pattern as other services in motor)
for (const file of [
  '../../../../build/.env',
  `../../../../build/.env.${process.env.BINANCE_ENV || 'production'}`,
]) {
  const p = path.resolve(__dirname, file);
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, 'utf-8').split('\n')) {
      const [k, ...v] = line.split('=');
      if (k && v.length) process.env[k.trim()] = v.join('=').trim();
    }
  }
}

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

export type SmcInterval =
  | '1m'
  | '3m'
  | '5m'
  | '15m'
  | '30m'
  | '1h'
  | '2h'
  | '4h'
  | '6h'
  | '8h'
  | '12h'
  | '1d'
  | '3d'
  | '1w';

export interface SmcQuery {
  symbol: string;
  interval?: SmcInterval;
  /** Number of candles to fetch (max 1000, default 500) */
  limit?: number;
  /** Swing pivot size (default 50, LuxAlgo default) */
  swingSize?: number;
  /** Internal pivot size (default 5, LuxAlgo default) */
  internalSize?: number;
}

export interface SmcResponse extends SmcResult {
  symbol: string;
  interval: SmcInterval;
  candlesUsed: number;
  calculatedAt: number;
}

// Simple TTL cache keyed by "symbol:interval"
interface CacheEntry {
  result: SmcResponse;
  expiresAt: number;
}

const CACHE_TTL_MS: Record<SmcInterval, number> = {
  '1m': 30_000,
  '3m': 60_000,
  '5m': 90_000,
  '15m': 180_000,
  '30m': 300_000,
  '1h': 600_000,
  '2h': 900_000,
  '4h': 1_800_000,
  '6h': 2_400_000,
  '8h': 3_000_000,
  '12h': 3_600_000,
  '1d': 7_200_000,
  '3d': 14_400_000,
  '1w': 86_400_000,
};

@Injectable()
export class SmcService {
  private readonly logger = new Logger(SmcService.name);
  private readonly cache = new Map<string, CacheEntry>();

  async getSmc(query: SmcQuery): Promise<SmcResponse> {
    const interval = query.interval ?? '15m';
    const limit = Math.min(query.limit ?? 500, 1000);
    const swingSize = query.swingSize ?? 50;
    const internalSize = query.internalSize ?? 5;
    const symbol = query.symbol.toUpperCase();

    const cacheKey = `${symbol}:${interval}:${swingSize}:${internalSize}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.result;
    }

    const candles = await this.fetchKlines(symbol, interval, limit);
    const smcResult = calcSmc(candles, swingSize, internalSize);

    const response: SmcResponse = {
      ...smcResult,
      symbol,
      interval,
      candlesUsed: candles.length,
      calculatedAt: Date.now(),
    };

    this.cache.set(cacheKey, {
      result: response,
      expiresAt: Date.now() + (CACHE_TTL_MS[interval] ?? 60_000),
    });

    this.logger.debug(
      `${symbol} ${interval}: swingBias=${smcResult.swingBias} internalBias=${smcResult.internalBias} ` +
        `trailingHigh=${smcResult.trailingHigh.price} trailingLow=${smcResult.trailingLow.price}`,
    );

    return response;
  }

  /** Fetch raw OHLCV from Binance Futures REST API */
  private fetchKlines(
    symbol: string,
    interval: SmcInterval,
    limit: number,
  ): Promise<Candle[]> {
    const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;

    return new Promise((resolve, reject) => {
      https
        .get(url, (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            try {
              const raw = JSON.parse(data) as unknown[][];
              if (!Array.isArray(raw)) {
                reject(
                  new Error(
                    `Binance klines unexpected response: ${data.slice(0, 200)}`,
                  ),
                );
                return;
              }
              const candles: Candle[] = raw.map((k) => ({
                time: k[0] as number,
                open: parseFloat(k[1] as string),
                high: parseFloat(k[2] as string),
                low: parseFloat(k[3] as string),
                close: parseFloat(k[4] as string),
              }));
              resolve(candles);
            } catch (e) {
              reject(new Error(`klines parse error: ${(e as Error).message}`));
            }
          });
        })
        .on('error', reject);
    });
  }

  /** Invalidate cache for a specific symbol (all intervals) */
  invalidate(symbol: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(symbol.toUpperCase() + ':')) {
        this.cache.delete(key);
      }
    }
  }
}
