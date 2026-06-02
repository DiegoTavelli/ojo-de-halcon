import * as https from 'https';
import { PARAMS } from '../scanner.config';
import { log } from '../logger/scanner-logger';

// ─── Types ────────────────────────────────────────────────────────────────────

export type SmcBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface SignalEnrichment {
  btcBias:  SmcBias;
  funding:  number;  // % funding rate
  obRatio:  number;  // bid vol / ask vol
  mechaPct: number;  // wick % of candle range (dir-aware)
}

// ─── Binance fetch helper ─────────────────────────────────────────────────────

function fetchBinance<T>(path: string): Promise<T> {
  return new Promise((resolve, reject) => {
    https
      .get(
        {
          hostname: 'fapi.binance.com',
          path,
          headers: { 'X-MBX-APIKEY': process.env['BINANCE_API_KEY'] ?? '' },
          timeout: PARAMS.POST_TIMEOUT_MS,
        },
        (res) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(data) as T);
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          });
        },
      )
      .on('error', reject)
      .on('timeout', function (this: ReturnType<typeof https.get>) {
        this.destroy();
        reject(new Error('timeout'));
      });
  });
}

// ─── SMC bias from BTC 4h klines ─────────────────────────────────────────────

interface RawKline extends Array<unknown> {
  0: number; 1: string; 2: string; 3: string; 4: string;
}

interface OhlcCandle {
  o: number; h: number; l: number; c: number;
}

function smcBias(candles: OhlcCandle[], size = 5): SmcBias {
  type PivotType = 'high' | 'low';
  interface Pivot { level: number; type: PivotType; label: string }

  const pivots: Pivot[] = [];
  let prevLeg = -1;

  for (let i = size; i < candles.length - size; i++) {
    const highs = candles.slice(i - size, i + 1).map((c) => c.h);
    const lows  = candles.slice(i - size, i + 1).map((c) => c.l);

    let leg = -1;
    if (candles[i].h > Math.max(...highs.slice(0, -1))) leg = 0;
    else if (candles[i].l < Math.min(...lows.slice(0, -1))) leg = 1;

    if (leg === -1 || leg === prevLeg) continue;

    const type: PivotType = leg === 0 ? 'high' : 'low';
    const val  = type === 'high' ? candles[i].h : candles[i].l;
    const last = [...pivots].reverse().find((p) => p.type === type);

    let label = '';
    if (last) {
      label = type === 'high'
        ? val > last.level ? 'HH' : 'LH'
        : val < last.level ? 'LL' : 'HL';
    }
    pivots.push({ level: val, type, label });
    prevLeg = leg;
  }

  if (pivots.length < 4) return 'NEUTRAL';

  const recent = pivots.slice(-6);
  let bull = 0, bear = 0;
  for (const p of recent) {
    if (p.label === 'HH' || p.label === 'HL') bull++;
    if (p.label === 'LL' || p.label === 'LH') bear++;
  }

  if (bull > bear) return 'BULLISH';
  if (bear > bull) return 'BEARISH';
  const last = [...pivots].reverse().find((p) => p.label);
  if (!last) return 'NEUTRAL';
  return last.label === 'HH' || last.label === 'HL' ? 'BULLISH' : 'BEARISH';
}

// ─── BTC bias (shared across all symbols in a tick) ──────────────────────────

export async function fetchBtcBias(): Promise<SmcBias> {
  try {
    const raw = await fetchBinance<RawKline[]>(
      '/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=60',
    );
    const candles: OhlcCandle[] = raw.map((k) => ({
      o: parseFloat(k[1] as string),
      h: parseFloat(k[2] as string),
      l: parseFloat(k[3] as string),
      c: parseFloat(k[4] as string),
    }));
    return smcBias(candles);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.err('fetchBtcBias', msg);
    return 'NEUTRAL';
  }
}

// ─── Per-symbol enrichment ────────────────────────────────────────────────────

interface PremiumIndex { lastFundingRate: string }
interface DepthResponse { bids: [string, string][]; asks: [string, string][] }

async function fetchFunding(symbol: string): Promise<number> {
  try {
    const data = await fetchBinance<PremiumIndex>(
      `/fapi/v1/premiumIndex?symbol=${symbol}`,
    );
    return parseFloat(data.lastFundingRate) * 100;
  } catch {
    return 0;
  }
}

async function fetchObRatio(symbol: string): Promise<number> {
  try {
    const data = await fetchBinance<DepthResponse>(
      `/fapi/v1/depth?symbol=${symbol}&limit=20`,
    );
    const bidVol = data.bids.reduce((s, [, q]) => s + parseFloat(q), 0);
    const askVol = data.asks.reduce((s, [, q]) => s + parseFloat(q), 0);
    return askVol > 0 ? parseFloat((bidVol / askVol).toFixed(3)) : 1;
  } catch {
    return 1;
  }
}

/**
 * Computes mechaPct from forming candle data.
 * SHORT → top wick % of range. LONG → bottom wick % of range.
 */
export function calcMechaPct(
  direction: 'LONG' | 'SHORT',
  curHigh: number,
  curLow: number,
  curOpen: number,
  curClose: number,
): number {
  const range = curHigh - curLow;
  if (range <= 0) return 0;
  if (direction === 'SHORT') {
    return ((curHigh - Math.max(curClose, curOpen)) / range) * 100;
  }
  return ((Math.min(curClose, curOpen) - curLow) / range) * 100;
}

/**
 * Fetches per-symbol enrichment data in parallel.
 * btcBias should be pre-fetched once per tick and passed in.
 */
export async function enrichSymbol(
  symbol: string,
  btcBias: SmcBias,
  direction: 'LONG' | 'SHORT',
  curHigh: number,
  curLow: number,
  curOpen: number,
  curClose: number,
): Promise<SignalEnrichment> {
  const [funding, obRatio] = await Promise.all([
    fetchFunding(symbol),
    fetchObRatio(symbol),
  ]);

  return {
    btcBias,
    funding,
    obRatio,
    mechaPct: calcMechaPct(direction, curHigh, curLow, curOpen, curClose),
  };
}
