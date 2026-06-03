import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as path from 'path';
import * as fs from 'fs';
import { calcMACD } from './macd-engine';
import type {
  MacdDirectionState,
  MacdInterval,
  MacdQuery,
  MacdSeriesResult,
} from './macd.types';

// ─── Env — same pattern as RsiService / SmcService ───────────────────────────
for (const file of [
  '../../../../build/.env',
  `../../../../build/.env.${process.env.BINANCE_ENV ?? 'production'}`,
]) {
  const p = path.resolve(__dirname, file);
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, 'utf-8').split('\n')) {
      const [k, ...v] = line.split('=');
      if (k?.trim() && v.length) process.env[k.trim()] = v.join('=').trim();
    }
  }
}

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

// ─── Defaults ────────────────────────────────────────────────────────────────
const DEFAULT_INTERVAL: MacdInterval = '1h';
const DEFAULT_FAST = 12;
const DEFAULT_SLOW = 26;
const DEFAULT_SIGNAL = 9;
const DEFAULT_LIMIT = 60;

@Injectable()
export class MacdService {
  private readonly logger = new Logger(MacdService.name);

  // ── Fetch klines from Binance Futures ──────────────────────────────────────
  private fetchKlines(
    symbol: string,
    interval: MacdInterval,
    limit: number,
  ): Promise<number[]> {
    return new Promise((resolve, reject) => {
      const urlPath = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit + 1}`;
      const url = new URL(urlPath, BASE_FAPI);

      https
        .get(
          {
            hostname: url.hostname,
            path: url.pathname + url.search,
            headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY ?? '' },
          },
          (res) => {
            let data = '';
            res.on('data', (chunk: string) => (data += chunk));
            res.on('end', () => {
              try {
                const raw = JSON.parse(data) as unknown[][];
                if (!Array.isArray(raw)) {
                  reject(
                    new Error(`Unexpected response: ${data.slice(0, 80)}`),
                  );
                  return;
                }
                // Exclude the last (forming) candle — closed candles only
                const closes = raw
                  .slice(0, -1)
                  .map((k) => parseFloat(k[4] as string));
                resolve(closes);
              } catch (e) {
                reject(e instanceof Error ? e : new Error(String(e)));
              }
            });
          },
        )
        .on('error', reject);
    });
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /**
   * Returns the MACD series result for a given symbol and interval.
   * Uses closed candles only — no lookahead.
   */
  async getSeries(query: MacdQuery): Promise<MacdSeriesResult> {
    const interval = query.interval ?? DEFAULT_INTERVAL;
    const fast = query.fast ?? DEFAULT_FAST;
    const slow = query.slow ?? DEFAULT_SLOW;
    const signal = query.signal ?? DEFAULT_SIGNAL;
    const limit = query.limit ?? DEFAULT_LIMIT;

    const closes = await this.fetchKlines(query.symbol, interval, limit);
    const result = calcMACD(closes, fast, slow, signal);

    if (!result) {
      throw new Error(
        `MacdService: insufficient data for ${query.symbol} ${interval} ` +
          `(got ${closes.length}, need ${slow + signal + 2})`,
      );
    }

    return {
      symbol: query.symbol,
      interval,
      histogram: result.histogram,
      histogramPrev: result.histogramPrev,
      macdLine: result.macdLine,
      signalLine: result.signalLine,
    };
  }

  /**
   * Convenience method — returns the directional state of MACD 1h.
   * isBull: histogram > 0 && growing.
   * isBear: histogram < 0 && falling.
   */
  async getDirection(
    symbol: string,
    interval: MacdInterval = '1h',
  ): Promise<MacdDirectionState> {
    const series = await this.getSeries({ symbol, interval });
    return {
      isBull: series.histogram > 0 && series.histogram > series.histogramPrev,
      isBear: series.histogram < 0 && series.histogram < series.histogramPrev,
      histogram: series.histogram,
      histogramPrev: series.histogramPrev,
    };
  }
}
