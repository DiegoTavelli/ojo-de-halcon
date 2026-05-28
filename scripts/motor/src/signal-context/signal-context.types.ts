// ─── RSI ─────────────────────────────────────────────────────────────────────

export type RsiZone = 'OVERSOLD' | 'NEUTRAL' | 'OVERBOUGHT';

export interface RsiSnapshot {
  value: number;
  zone: RsiZone;
}

export interface OversoldPlateau {
  detected: boolean;
  /** Number of consecutive candles where RSI stayed in [lowerBound, upperBound] */
  candles: number;
  avgRsi: number;
}

export interface RsiContext {
  rsi1h: RsiSnapshot;
  rsi4h: RsiSnapshot;
  /** RSI spending ≥3 candles in oversold range without making a new trough — exhaustion of sell-off */
  oversoldPlateau: OversoldPlateau;
  /** Overbought mirror — RSI spending ≥3 candles in overbought range without making a new peak */
  overboughtPlateau: OversoldPlateau;
}

// ─── SMC ─────────────────────────────────────────────────────────────────────

export type SmcBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface SmcContext {
  bias4h: SmcBias;
  bias1h: SmcBias;
  /** Both timeframes agree on the same direction */
  aligned: boolean;
  /** Most recent CHoCH direction on the 1h — null if none in recent window */
  chochRecent1h: 'BULLISH' | 'BEARISH' | null;
  /** Nearest bearish OB distance % from current price (negative = above price = resistance) */
  nearestBearishObDist: number | null;
  /** Nearest bullish OB distance % from current price (positive = below price = support) */
  nearestBullishObDist: number | null;
}

// ─── Combined ────────────────────────────────────────────────────────────────

/**
 * Pre-evaluated market context for a symbol at a given moment.
 * Consumed by entry filters — no raw SMC/RSI data exposed.
 */
export interface SignalContext {
  symbol: string;
  calculatedAt: number;

  rsi: RsiContext;
  smc: SmcContext;

  /**
   * Combined structural score for a given trade direction.
   * Range: -4 to +4.
   * Positive = context supports the direction.
   * Negative = context opposes the direction.
   */
  scoreFor(direction: 'LONG' | 'SHORT'): number;

  /**
   * Human-readable label derived from scoreFor().
   * STRONG_WITH (+3/+4) | WITH (+1/+2) | NEUTRAL (0) | AGAINST (-1/-2) | STRONG_AGAINST (-3/-4)
   */
  labelFor(direction: 'LONG' | 'SHORT'): ContextLabel;
}

export type ContextLabel =
  | 'STRONG_WITH'
  | 'WITH'
  | 'NEUTRAL'
  | 'AGAINST'
  | 'STRONG_AGAINST';
