/**
 * Pure MACD calculation — no I/O, no NestJS dependencies.
 * Mirrors the pattern of rsi-engine.ts.
 */

function calcEMA(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = [...values];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

export interface MacdResult {
  histogram: number;
  histogramPrev: number;
  macdLine: number;
  signalLine: number;
}

/**
 * Computes MACD on an array of closes.
 * Requires closes.length >= slow + signal + 2.
 * Returns null if insufficient data.
 */
export function calcMACD(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9,
): MacdResult | null {
  if (closes.length < slow + signal + 2) return null;

  const fastEMA = calcEMA(closes, fast);
  const slowEMA = calcEMA(closes, slow);
  const macdLine = fastEMA.map((f, i) => f - slowEMA[i]);
  const signalEMA = calcEMA(macdLine, signal);
  const histogram = macdLine.map((m, i) => m - signalEMA[i]);

  const last = histogram.length - 1;
  return {
    histogram: histogram[last],
    histogramPrev: histogram[last - 1],
    macdLine: macdLine[last],
    signalLine: signalEMA[last],
  };
}
