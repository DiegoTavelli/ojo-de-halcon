import type { RsiSeriesResult } from '../../rsi/rsi.service';
import type {
  OversoldPlateau,
  RsiContext,
  RsiSnapshot,
  RsiZone,
} from '../signal-context.types';

// ─── Config ───────────────────────────────────────────────────────────────────

const OVERSOLD_UPPER = 42;
const OVERSOLD_LOWER = 28;
const OVERBOUGHT_LOWER = 58;
const OVERBOUGHT_UPPER = 72;
const PLATEAU_MIN_CANDLES = 3;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function rsiZone(value: number): RsiZone {
  if (value <= OVERSOLD_UPPER) return 'OVERSOLD';
  if (value >= OVERBOUGHT_LOWER) return 'OVERBOUGHT';
  return 'NEUTRAL';
}

function snapshot(series: RsiSeriesResult): RsiSnapshot {
  return {
    value: series.current,
    zone: rsiZone(series.current),
  };
}

/**
 * Detects a plateau: N consecutive recent candles where RSI stayed within
 * [lowerBound, upperBound] without breaking out.
 * The floor/ceiling holding = exhaustion, not continuation.
 */
function detectPlateau(
  series: number[],
  lowerBound: number,
  upperBound: number,
): OversoldPlateau {
  if (series.length < PLATEAU_MIN_CANDLES) {
    return { detected: false, candles: 0, avgRsi: 0 };
  }

  let count = 0;
  // Walk backwards from the latest candle
  for (let i = series.length - 1; i >= 0; i--) {
    const v = series[i];
    if (v >= lowerBound && v <= upperBound) {
      count++;
    } else {
      break;
    }
  }

  if (count < PLATEAU_MIN_CANDLES) {
    return { detected: false, candles: count, avgRsi: 0 };
  }

  const window = series.slice(series.length - count);
  const avgRsi = window.reduce((a, b) => a + b, 0) / window.length;

  return { detected: true, candles: count, avgRsi };
}

// ─── Main export ─────────────────────────────────────────────────────────────

/**
 * Builds the RsiContext from pre-fetched series.
 * Pure function — no I/O, no NestJS dependencies.
 */
export function analyzeRsi(
  rsi1hSeries: RsiSeriesResult,
  rsi4hSeries: RsiSeriesResult,
): RsiContext {
  return {
    rsi1h: snapshot(rsi1hSeries),
    rsi4h: snapshot(rsi4hSeries),
    oversoldPlateau: detectPlateau(
      rsi1hSeries.series,
      OVERSOLD_LOWER,
      OVERSOLD_UPPER,
    ),
    overboughtPlateau: detectPlateau(
      rsi1hSeries.series,
      OVERBOUGHT_LOWER,
      OVERBOUGHT_UPPER,
    ),
  };
}
