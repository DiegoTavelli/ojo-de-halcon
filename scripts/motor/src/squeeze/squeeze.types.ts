/* eslint-disable prettier/prettier */
// ─── Squeeze (TTM) types ──────────────────────────────────────────────────────

export interface BollingerState {
  upper: number;
  lower: number;
  mid: number;
}

export interface KeltnerState {
  upper: number;
  lower: number;
}

export interface SqueezeQuery {
  symbol: string;
  /** BB period. Default 20. */
  bbPeriod?: number;
  /** BB multiplier (std devs). Default 2.0. */
  bbMult?: number;
  /** KC ATR period. Default 20. */
  kcPeriod?: number;
  /** KC ATR multiplier. Default 1.5. */
  kcMult?: number;
  /** CI period. Default 14. */
  ciPeriod?: number;
  /** Candles to fetch. Default 60. */
  limit?: number;
}

export interface SqueezeSeriesResult {
  symbol: string;

  // TTM Squeeze
  /** BB is inside KC → squeeze is active */
  sqzOn: boolean;
  /** First bar outside KC after squeeze — T1 trigger */
  sqzEnd: boolean;
  /** Consecutive bars with squeeze active (current session — resets on process restart) */
  sqzDur: number;

  // Indicators at last closed candle
  bb: BollingerState;
  ci14: number;
  /** EMA20 slope: (ema20[last] − ema20[last-3]) / ema20[last-3] */
  slope: number;
  /** Current close (last closed candle) */
  close: number;
  /** Current forming candle high (for ET SHORT touch detection) */
  curHigh: number;
  /** Current forming candle low (for ET LONG touch detection) */
  curLow: number;
  /** Current forming candle open (for mechaPct calculation in scanner) */
  curOpen: number;
  /** Current forming candle close (latest price) */
  curClose: number;

  // Pre-computed score components for T1
  /** CI < CI_STRONG threshold */
  s_ci: 0 | 1;
  /** sqzDur >= SQZ_MIN_T1 */
  s_sqz: 0 | 1;
  /** volRatio >= VOL_THRESHOLD */
  s_vol: 0 | 1;
  /** volRatio vs 20-bar average */
  volRatio: number;
}
