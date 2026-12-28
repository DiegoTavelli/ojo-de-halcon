/**
 * framework/model/detector-m1a.ts
 *
 * Detector de mecanismo M1A — réplica exacta de producción.
 *
 * M1A: pico RSI ≥60 (SHORT) / ≤40 (LONG), drop≥5pp.
 * Lupa M1A v3: score≥7 (o ≥5 con rsi1h bajo). Threshold productivo validado IS/OOS.
 *
 * Uso:
 *   const result = detectM1A(signal, features, drop);
 *   if (result?.fires) { ... }  // fires=true → entrada confirmada por Lupa
 */

import type { RawSignal } from '../engine/signal-scanner';
import type { SignalFeatures } from '../engine/feature-extractor';
import { evaluateLupaM1A, type LupaM1AResult } from './lupa-m1a';
import type { DetectResult } from './detector';

const DROP_MIN_M1A = 5;

export function detectM1A(
  signal:   RawSignal,
  features: SignalFeatures,
  drop:     number,
): DetectResult | null {
  const { dir, m1Rsi } = signal;
  const isM1A = dir === 'SHORT' ? m1Rsi >= 60 : m1Rsi <= 40;
  if (!isM1A || drop < DROP_MIN_M1A) return null;

  const lupa = evaluateLupaM1A({
    rsiPeak:          m1Rsi,
    direction:        dir,
    peakCount:        signal.peakCount,
    hInWindow:        signal.hInWindow,
    rsiSlope3:        features.rsiSlope3,
    wickRatio:        features.wickRatio,
    rsi4hDirectional: features.rsi4hDirectional,
    macdHistSlope4h:  features.macdHistSlope4h,
    macdHistSlope1h:  features.macdHistSlope1h,
    barsSinceFlip4h:  features.barsSinceFlip4h,
    rsi1h:            features.rsi1h,
  });

  return {
    fires:        lupa.enterOnM1,
    mechanism:    'M1A',
    score:        lupa.score,
    capitalRatio: lupa.capitalRatio,
    conviction:   lupa.conviction,
    validated:    true,
    lupaM1A:      lupa,
  };
}
