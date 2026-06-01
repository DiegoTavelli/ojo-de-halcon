// ── Trend State Engine ────────────────────────────────────────────────────────
// Determina si hay una tendencia activa evaluando:
//   1. EMA 20 slope (pendiente negativa = downtrend, positiva = uptrend)
//   2. Candles consecutivos bajo/sobre el EMA 20 (mínimo 5)
//
// La pendiente del EMA es el discriminador principal — más robusto que
// "N velas bajo el EMA" porque es menos sensible a spikes individuales.
// ─────────────────────────────────────────────────────────────────────────────

import type { OhlcBar } from './regime.engine';

export type TrendDirection = 'DOWN' | 'UP' | 'NONE';

export interface TrendStateResult {
  direction: TrendDirection;
  ema20: number;
  slopeSign: 'negative' | 'positive' | 'flat';
  candlesInTrend: number; // velas consecutivas en la dirección
}

const EMA_PERIOD = 20;
const MIN_CANDLES_IN_TREND = 5;
const SLOPE_LOOKBACK = 3; // comparar EMA actual vs N velas atrás para calcular slope

/**
 * Calcula EMA con smoothing factor 2/(period+1).
 * Usa SMA de las primeras `period` velas como seed.
 */
export function calcEma(closes: number[], period: number): number[] {
  if (closes.length < period) return [];
  const k = 2 / (period + 1);
  const result: number[] = [];
  const seed = closes.slice(0, period).reduce((s, v) => s + v, 0) / period;
  result.push(seed);
  for (let i = period; i < closes.length; i++) {
    result.push(closes[i] * k + result[result.length - 1] * (1 - k));
  }
  return result;
}

/**
 * Evalúa la tendencia actual a partir del buffer de velas.
 * Devuelve la dirección, el EMA 20 actual, su pendiente y cuántas velas
 * llevan consecutivamente en esa dirección.
 */
export function evaluateTrendState(bars: OhlcBar[]): TrendStateResult {
  const noTrend: TrendStateResult = {
    direction: 'NONE',
    ema20: 0,
    slopeSign: 'flat',
    candlesInTrend: 0,
  };

  if (bars.length < EMA_PERIOD + SLOPE_LOOKBACK + 1) return noTrend;

  const closes = bars.map((b) => b.close);
  const emaValues = calcEma(closes, EMA_PERIOD);
  if (emaValues.length < SLOPE_LOOKBACK + 1) return noTrend;

  const ema20Now = emaValues[emaValues.length - 1];
  const ema20Prev = emaValues[emaValues.length - 1 - SLOPE_LOOKBACK];

  const slopePct = (ema20Now - ema20Prev) / ema20Prev;
  const FLAT_THRESHOLD = 0.0001; // 0.01%
  const slopeSign =
    slopePct < -FLAT_THRESHOLD
      ? 'negative'
      : slopePct > FLAT_THRESHOLD
        ? 'positive'
        : 'flat';

  // Contar velas consecutivas bajo/sobre el EMA desde el final del buffer
  let candlesDown = 0;
  let candlesUp = 0;
  for (let i = bars.length - 1; i >= 0; i--) {
    const emaIdx = emaValues.length - (bars.length - i);
    if (emaIdx < 0) break;
    const ema = emaValues[emaIdx];
    if (bars[i].close < ema) {
      if (candlesUp > 0) break;
      candlesDown++;
    } else if (bars[i].close > ema) {
      if (candlesDown > 0) break;
      candlesUp++;
    } else {
      break;
    }
  }

  // DOWN: pendiente negativa + precio bajo EMA por suficientes velas
  if (slopeSign === 'negative' && candlesDown >= MIN_CANDLES_IN_TREND) {
    return {
      direction: 'DOWN',
      ema20: ema20Now,
      slopeSign,
      candlesInTrend: candlesDown,
    };
  }
  // UP: pendiente positiva + precio sobre EMA por suficientes velas
  if (slopeSign === 'positive' && candlesUp >= MIN_CANDLES_IN_TREND) {
    return {
      direction: 'UP',
      ema20: ema20Now,
      slopeSign,
      candlesInTrend: candlesUp,
    };
  }

  return { direction: 'NONE', ema20: ema20Now, slopeSign, candlesInTrend: 0 };
}
