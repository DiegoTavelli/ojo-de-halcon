/**
 * RSI Engine — Wilder RSI calculator + Failure Swing detector
 *
 * Pure TypeScript, no framework dependencies.
 * Designed to be called from RsiService or any test harness.
 *
 * Failure Swing (Wilder original):
 *   SHORT: RSI makes peak1 ≥ threshold → pulls back → fails to exceed peak1
 *          on second push (peak2 < peak1) → breaks below pullback level → BEARISH signal
 *   LONG:  Mirror logic — trough1 ≤ threshold → rebounds → fails to drop below
 *          trough1 on second drop (trough2 > trough1) → breaks above rebound → BULLISH signal
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export interface FailureSwingResult {
  /** True when the full pattern (peak1 → pullback → peak2 < peak1 → break) is confirmed */
  detected: boolean;
  /** State of the pattern as it develops */
  phase:
    | 'NONE'
    | 'PEAK1_FOUND'
    | 'PULLBACK_FOUND'
    | 'PEAK2_FOUND'
    | 'CONFIRMED';
  /** RSI value of first peak (for SHORT) or first trough (for LONG) */
  extremum1: number;
  /** RSI value of the pullback low (SHORT) or rebound high (LONG) */
  pivot: number;
  /** RSI value of second peak/trough — must be less extreme than extremum1 */
  extremum2: number;
  /** The pivot level that was broken to confirm the pattern */
  breakLevel: number;
  /** Current RSI value at time of detection */
  currentRsi: number;
  /**
   * Index of peak1/trough1 within the lookback window (0=oldest, windowSize-1=newest).
   * NaN if not found. Use with windowSize to map back to price buffer candles.
   */
  peak1WinIdx: number;
  /**
   * Index of peak2/trough2 within the lookback window.
   * NaN if not found.
   */
  peak2WinIdx: number;
  /** Number of bars in the lookback window — needed to map *WinIdx to price buffer. */
  windowSize: number;
}

export interface RsiEngineConfig {
  /**
   * RSI must have reached this level or above (SHORT) / below (LONG)
   * to qualify as extremum1. Default: 60 SHORT / 40 LONG.
   */
  peakThreshold?: number;
  /**
   * Minimum RSI points the pullback must cover from extremum1 to pivot.
   * Default: 5
   */
  minPivotDrop?: number;
  /**
   * Minimum RSI points the rebound from pivot to extremum2 must cover.
   * Default: 3
   */
  minRebound?: number;
}

// ─── Wilder RSI ───────────────────────────────────────────────────────────────

/**
 * Calculates Wilder RSI(period) over an array of close prices (oldest first).
 * Returns an array of the same length — NaN until enough bars are available.
 */
export function calcWilderRsi(closes: number[], period = 14): number[] {
  const n = closes.length;
  const rsi = new Array<number>(n).fill(NaN);
  if (n <= period) return rsi;

  // Seed: simple average of first `period` gains/losses
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;

  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  // Wilder smoothing: EMA with α = 1/period
  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  return rsi;
}

// ─── Failure Swing ────────────────────────────────────────────────────────────

const EMPTY_RESULT: FailureSwingResult = {
  detected: false,
  phase: 'NONE',
  extremum1: NaN,
  pivot: NaN,
  extremum2: NaN,
  breakLevel: NaN,
  currentRsi: NaN,
  peak1WinIdx: NaN,
  peak2WinIdx: NaN,
  windowSize: 0,
};

/**
 * Detects a Wilder Failure Swing in the last `lookback` RSI values.
 *
 * For SHORT (bearish failure swing):
 *   1. Find the most recent RSI peak ≥ peakThreshold (extremum1)
 *   2. Find the lowest RSI after extremum1 that dropped ≥ minPivotDrop (pivot)
 *   3. Find the next RSI rebound ≥ minRebound above pivot, but < extremum1 (extremum2)
 *   4. Confirmed when current RSI breaks below pivot (breakLevel)
 *
 * For LONG (bullish failure swing): mirror logic.
 *
 * @param rsiSeries  Full RSI series, oldest first (NaN values filtered internally)
 * @param direction  'SHORT' or 'LONG'
 * @param lookback   How many recent valid RSI bars to search (default 20 = ~5h on 15m)
 * @param config     Thresholds (optional)
 */
export function detectFailureSwing(
  rsiSeries: number[],
  direction: 'SHORT' | 'LONG',
  lookback = 20,
  config: RsiEngineConfig = {},
): FailureSwingResult {
  const isShort = direction === 'SHORT';
  const peakThreshold = config.peakThreshold ?? (isShort ? 60 : 40);
  const minPivotDrop = config.minPivotDrop ?? 7;
  const minRebound = config.minRebound ?? 5;

  // Work with valid values only, newest last
  const valid = rsiSeries.filter((v) => !isNaN(v));
  const window = valid.slice(-lookback);
  if (window.length < 6)
    return { ...EMPTY_RESULT, currentRsi: valid.at(-1) ?? NaN };

  const current = window[window.length - 1];

  if (isShort) {
    // ── SHORT: find bearish failure swing ────────────────────────────────────
    // Step 1: find peak1 — highest local max ≥ threshold in the window
    let peak1Idx = -1;
    let peak1Val = -Infinity;
    for (let i = 1; i < window.length - 1; i++) {
      if (
        window[i] >= peakThreshold &&
        window[i] > window[i - 1] &&
        window[i] >= window[i + 1]
      ) {
        // Highest peak wins — el techo estructural desde la señal BB es la referencia del failure swing
        if (window[i] > peak1Val) {
          peak1Val = window[i];
          peak1Idx = i;
        }
      }
    }
    if (peak1Idx === -1)
      return {
        ...EMPTY_RESULT,
        phase: 'NONE',
        currentRsi: current,
        windowSize: window.length,
      };

    // Step 2: find pullback low after peak1
    let pivotIdx = -1;
    let pivotVal = Infinity;
    for (let i = peak1Idx + 1; i < window.length; i++) {
      if (window[i] < pivotVal) {
        pivotVal = window[i];
        pivotIdx = i;
      }
    }
    if (pivotIdx === -1 || peak1Val - pivotVal < minPivotDrop) {
      return {
        ...EMPTY_RESULT,
        phase: 'PEAK1_FOUND',
        extremum1: peak1Val,
        currentRsi: current,
        peak1WinIdx: peak1Idx,
        windowSize: window.length,
      };
    }

    // Step 3: find peak2 after pullback — must be < peak1 and ≥ minRebound above pivot
    let peak2Idx = -1;
    let peak2Val = -Infinity;
    for (let i = pivotIdx + 1; i < window.length; i++) {
      if (window[i] > peak2Val) {
        peak2Val = window[i];
        peak2Idx = i;
      }
    }
    if (peak2Idx === -1 || peak2Val - pivotVal < minRebound) {
      return {
        ...EMPTY_RESULT,
        phase: 'PULLBACK_FOUND',
        extremum1: peak1Val,
        pivot: pivotVal,
        currentRsi: current,
        peak1WinIdx: peak1Idx,
        windowSize: window.length,
      };
    }
    if (peak2Val >= peak1Val) {
      // RSI exceeded peak1 → failure swing invalidated, trend continues
      return {
        ...EMPTY_RESULT,
        phase: 'NONE',
        currentRsi: current,
        windowSize: window.length,
      };
    }

    // Step 4: confirm — current RSI broke below the pullback level
    const confirmed = current <= pivotVal;
    return {
      detected: confirmed,
      phase: confirmed ? 'CONFIRMED' : 'PEAK2_FOUND',
      extremum1: peak1Val,
      pivot: pivotVal,
      extremum2: peak2Val,
      breakLevel: pivotVal,
      currentRsi: current,
      peak1WinIdx: peak1Idx,
      peak2WinIdx: peak2Idx,
      windowSize: window.length,
    };
  } else {
    // ── LONG: find bullish failure swing ─────────────────────────────────────
    // Step 1: find trough1 — lowest local min ≤ threshold
    let trough1Idx = -1;
    let trough1Val = Infinity;
    for (let i = 1; i < window.length - 1; i++) {
      if (
        window[i] <= peakThreshold &&
        window[i] < window[i - 1] &&
        window[i] <= window[i + 1]
      ) {
        // Lowest trough wins — el piso estructural desde la señal BB es la referencia del failure swing
        if (window[i] < trough1Val) {
          trough1Val = window[i];
          trough1Idx = i;
        }
      }
    }
    if (trough1Idx === -1)
      return {
        ...EMPTY_RESULT,
        phase: 'NONE',
        currentRsi: current,
        windowSize: window.length,
      };

    // Step 2: rebound high after trough1
    let pivotIdx = -1;
    let pivotVal = -Infinity;
    for (let i = trough1Idx + 1; i < window.length; i++) {
      if (window[i] > pivotVal) {
        pivotVal = window[i];
        pivotIdx = i;
      }
    }
    if (pivotIdx === -1 || pivotVal - trough1Val < minPivotDrop) {
      return {
        ...EMPTY_RESULT,
        phase: 'PEAK1_FOUND',
        extremum1: trough1Val,
        currentRsi: current,
        peak1WinIdx: trough1Idx,
        windowSize: window.length,
      };
    }

    // Step 3: trough2 after rebound — must be > trough1
    let trough2Idx = -1;
    let trough2Val = Infinity;
    for (let i = pivotIdx + 1; i < window.length; i++) {
      if (window[i] < trough2Val) {
        trough2Val = window[i];
        trough2Idx = i;
      }
    }
    if (trough2Idx === -1 || pivotVal - trough2Val < minRebound) {
      return {
        ...EMPTY_RESULT,
        phase: 'PULLBACK_FOUND',
        extremum1: trough1Val,
        pivot: pivotVal,
        currentRsi: current,
        peak1WinIdx: trough1Idx,
        windowSize: window.length,
      };
    }
    if (trough2Val <= trough1Val) {
      return {
        ...EMPTY_RESULT,
        phase: 'NONE',
        currentRsi: current,
        windowSize: window.length,
      };
    }

    // Step 4: confirm — current RSI broke above the rebound level
    const confirmed = current >= pivotVal;
    return {
      detected: confirmed,
      phase: confirmed ? 'CONFIRMED' : 'PEAK2_FOUND',
      extremum1: trough1Val,
      pivot: pivotVal,
      extremum2: trough2Val,
      breakLevel: pivotVal,
      currentRsi: current,
      peak1WinIdx: trough1Idx,
      peak2WinIdx: trough2Idx,
      windowSize: window.length,
    };
  }
}
