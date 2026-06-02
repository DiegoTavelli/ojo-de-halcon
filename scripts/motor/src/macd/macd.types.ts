// ─── MACD types ───────────────────────────────────────────────────────────────

export type MacdInterval = '1h' | '4h' | '1d';

export interface MacdQuery {
  symbol: string;
  interval?: MacdInterval;
  /** MACD fast EMA period. Default 12. */
  fast?: number;
  /** MACD slow EMA period. Default 26. */
  slow?: number;
  /** Signal EMA period. Default 9. */
  signal?: number;
  /** Candles to fetch. Must be > slow + signal. Default 60. */
  limit?: number;
}

export interface MacdSeriesResult {
  symbol: string;
  interval: MacdInterval;
  /** Most recent histogram value (closed candles only) */
  histogram: number;
  /** Previous histogram value */
  histogramPrev: number;
  /** MACD line (fast EMA − slow EMA) */
  macdLine: number;
  /** Signal line (EMA of macd line) */
  signalLine: number;
}

export interface MacdDirectionState {
  /** histogram > 0 && growing (histogram > histogramPrev) */
  isBull: boolean;
  /** histogram < 0 && falling (histogram < histogramPrev) */
  isBear: boolean;
  /** Raw histogram value */
  histogram: number;
  histogramPrev: number;
}
