import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as path from 'path';
import * as fs from 'fs';
import {
  calcWilderRsi,
  detectFailureSwing,
  FailureSwingResult,
  RsiEngineConfig,
} from './rsi-engine';

// Load .env (same pattern as SmcService)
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

// ─── Types ────────────────────────────────────────────────────────────────────

export type RsiInterval =
  | '1m'
  | '3m'
  | '5m'
  | '15m'
  | '30m'
  | '1h'
  | '2h'
  | '4h';

export interface RsiQuery {
  symbol: string;
  interval?: RsiInterval;
  /** RSI period (default 14 — Wilder standard) */
  period?: number;
  /** Candles to fetch for the series. Must be > period. Default 100. */
  limit?: number;
  /**
   * Include the currently forming (open) candle in the series.
   * Default false — closed candles only (correct for pattern detection).
   * Use true only for gate/context checks where freshness > precision.
   */
  liveCandle?: boolean;
}

export interface RsiSeriesResult {
  symbol: string;
  interval: RsiInterval;
  period: number;
  /** Full RSI series oldest→newest. Length = limit - warmup bars. */
  series: number[];
  /** Current RSI value (series tail) */
  current: number;
  /**
   * Pre-computed failure swing check against both directions.
   * Consumers can also call detectFailureSwing() directly with the series.
   */
  failureSwingShort: FailureSwingResult;
  failureSwingLong: FailureSwingResult;
  calculatedAt: number;
}

// ─── Cache ────────────────────────────────────────────────────────────────────

interface CacheEntry {
  result: RsiSeriesResult;
  expiresAt: number;
}

/** TTL matches half the interval duration — series doesn't change until the candle closes */
const CACHE_TTL_MS: Record<RsiInterval, number> = {
  '1m': 30_000,
  '3m': 60_000,
  '5m': 90_000,
  '15m': 60_000,
  '30m': 300_000,
  '1h': 600_000,
  '2h': 900_000,
  '4h': 1_800_000,
};

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class RsiService {
  private readonly logger = new Logger(RsiService.name);
  private readonly cache = new Map<string, CacheEntry>();

  /**
   * Returns the Wilder RSI series for a symbol/interval.
   * Pre-computes failure swing for both SHORT and LONG directions.
   */
  async getRsiSeries(query: RsiQuery): Promise<RsiSeriesResult> {
    const interval = query.interval ?? '15m';
    const period = query.period ?? 14;
    const limit = Math.min(query.limit ?? 100, 1000);
    const symbol = query.symbol.toUpperCase();

    const liveCandle = query.liveCandle ?? false;
    const cacheKey = `${symbol}:${interval}:${period}:${liveCandle ? 'live' : 'closed'}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.result;
    }

    const closes = await this.fetchCloses(symbol, interval, limit, liveCandle);
    const rsiArray = calcWilderRsi(closes, period);

    // Strip leading NaN warmup bars
    const series = rsiArray.filter((v) => !isNaN(v));
    const current = series.at(-1) ?? NaN;

    const failureSwingShort = detectFailureSwing(series, 'SHORT', 12);
    const failureSwingLong = detectFailureSwing(series, 'LONG', 12);

    const result: RsiSeriesResult = {
      symbol,
      interval,
      period,
      series,
      current,
      failureSwingShort,
      failureSwingLong,
      calculatedAt: Date.now(),
    };

    this.cache.set(cacheKey, {
      result,
      expiresAt: Date.now() + (CACHE_TTL_MS[interval] ?? 60_000),
    });

    this.logger.debug(
      `${symbol} ${interval} RSI${period}=${current.toFixed(1)} ` +
        `fsShort=${failureSwingShort.phase} fsLong=${failureSwingLong.phase}`,
    );

    return result;
  }

  /**
   * Convenience: detect failure swing with custom config.
   * Fetches series then runs detection — useful when you need different thresholds.
   */
  async detectFailureSwing(
    query: RsiQuery,
    direction: 'SHORT' | 'LONG',
    config?: RsiEngineConfig,
  ): Promise<FailureSwingResult> {
    const result = await this.getRsiSeries(query);
    return detectFailureSwing(result.series, direction, 20, config);
  }

  /** Invalidate cache for a specific symbol (all intervals) */
  invalidate(symbol: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(symbol.toUpperCase() + ':')) {
        this.cache.delete(key);
      }
    }
  }

  /** Fetch close prices from Binance Futures REST API */
  private fetchCloses(
    symbol: string,
    interval: RsiInterval,
    limit: number,
    liveCandle = false,
  ): Promise<number[]> {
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
                  new Error(`Binance klines unexpected: ${data.slice(0, 200)}`),
                );
                return;
              }
              // liveCandle=true: include forming candle (for gate freshness checks)
              // liveCandle=false: exclude forming candle (for pattern detection precision)
              const candles = liveCandle ? raw : raw.slice(0, -1);
              resolve(candles.map((k) => parseFloat(k[4] as string)));
            } catch (e) {
              reject(new Error(`klines parse error: ${(e as Error).message}`));
            }
          });
        })
        .on('error', reject);
    });
  }
}
