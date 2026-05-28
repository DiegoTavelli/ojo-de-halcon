import type { SmcResponse } from '../../smc/smc.service';
import type { SmcBias, SmcContext } from '../signal-context.types';

// ─── Config ───────────────────────────────────────────────────────────────────

/** Max candles back to consider a CHoCH "recent" on 1h */
const CHOCH_RECENT_CANDLES = 8;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function toBias(swingBias: string | undefined): SmcBias {
  if (swingBias === 'BULLISH') return 'BULLISH';
  if (swingBias === 'BEARISH') return 'BEARISH';
  return 'NEUTRAL';
}

function recentChoch(smc1h: SmcResponse): 'BULLISH' | 'BEARISH' | null {
  if (!smc1h.recentStructure?.length) return null;

  const now = Date.now();
  // 1h candle = 3_600_000 ms
  const cutoff = now - CHOCH_RECENT_CANDLES * 3_600_000;

  const recent = smc1h.recentStructure
    .filter((e) => e.type === 'CHoCH' && e.time >= cutoff)
    .sort((a, b) => b.time - a.time);

  return recent[0]?.bias ?? null;
}

// ─── Main export ─────────────────────────────────────────────────────────────

/**
 * Builds the SmcContext from pre-fetched SMC responses.
 * Pure function — no I/O, no NestJS dependencies.
 */
export function analyzeSmc(
  smc1h: SmcResponse | undefined,
  smc4h: SmcResponse | undefined,
): SmcContext {
  const bias4h = toBias(smc4h?.swingBias);
  const bias1h = toBias(smc1h?.swingBias);

  return {
    bias4h,
    bias1h,
    aligned: bias4h !== 'NEUTRAL' && bias4h === bias1h,
    chochRecent1h: smc1h ? recentChoch(smc1h) : null,
    nearestBearishObDist: smc1h?.nearestBearishOB?.distPct ?? null,
    nearestBullishObDist: smc1h?.nearestBullishOB?.distPct ?? null,
  };
}
