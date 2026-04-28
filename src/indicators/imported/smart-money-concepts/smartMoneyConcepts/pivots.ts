import type { Candle, Pivot } from './types';
import { TrendContext } from './types';
import { highest, lowest } from './utils';

// Returns 1 for bullish leg, 0 for bearish leg
export function leg(candles: Candle[], i: number, size: number): number {
  if (i < size) return -1;
  const highs = candles.slice(i - size, i + 1).map(c => c.high);
  const lows  = candles.slice(i - size, i + 1).map(c => c.low);
  const isNewHigh = candles[i].high > highest(highs.slice(0, -1), size);
  const isNewLow  = candles[i].low  < lowest(lows.slice(0, -1),  size);
  if (isNewHigh) return 0; // BEARISH_LEG — price made a new high, now watching for rejection
  if (isNewLow)  return 1; // BULLISH_LEG
  return -1;
}

/**
 * Determines trend context from a sequence of pivots.
 * BULLISH  = HH + HL pattern (higher highs and higher lows)
 * BEARISH  = LH + LL pattern (lower highs and lower lows)
 * NEUTRAL  = mixed or insufficient data
 */
export function determineTrendContext(pivots: Pivot[]): TrendContext {
  if (pivots.length < 4) return TrendContext.NEUTRAL;
  const recent = pivots.slice(-4);
  let bull = 0, bear = 0;
  for (const p of recent) {
    if (p.label === 'HH' || p.label === 'HL') bull++;
    if (p.label === 'LL' || p.label === 'LH') bear++;
  }
  if (bull > bear) return TrendContext.BULLISH;
  if (bear > bull) return TrendContext.BEARISH;
  return TrendContext.NEUTRAL;
}

/**
 * Detects pivots (swing highs/lows).
 * Each pivot is labeled HH/LH/HL/LL relative to the previous pivot of the same type.
 * The trend context is stored on each pivot to enable BOS vs CHoCH classification downstream.
 */
export function detectPivots(candles: Candle[], size = 5): Pivot[] {
  const pivots: Pivot[] = [];
  if (candles.length < size * 2 + 1) return pivots;

  let prevLeg = -1;

  for (let i = size; i < candles.length - size; i++) {
    const currentLeg = leg(candles, i, size);
    if (currentLeg === -1 || currentLeg === prevLeg) continue;

    // Leg changed → new pivot
    const type  = currentLeg === 0 ? 'high' : 'low';
    const value = type === 'high' ? candles[i].high : candles[i].low;

    let label: 'HH' | 'LH' | 'LL' | 'HL' | undefined;
    if (pivots.length > 0) {
      // Find the last pivot of the SAME type to compare
      const lastSameType = [...pivots].reverse().find(p => p.type === type);
      if (lastSameType) {
        if (type === 'high') {
          label = value > lastSameType.currentLevel ? 'HH' : 'LH';
        } else {
          label = value < lastSameType.currentLevel ? 'LL' : 'HL';
        }
      }
    }

    // Determine trend context up to this point (before adding current pivot)
    const trendContext = determineTrendContext(pivots);

    pivots.push({
      currentLevel: value,
      lastLevel: pivots.length > 0 ? pivots[pivots.length - 1].currentLevel : 0,
      crossed: false,
      barTime: candles[i].time,
      barIndex: i,
      type,
      label,
      trendContext,
    });

    prevLeg = currentLeg;
  }

  return pivots;
}
