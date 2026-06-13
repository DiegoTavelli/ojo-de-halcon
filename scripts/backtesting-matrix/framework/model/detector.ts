/**
 * framework/model/detector.ts
 *
 * Clasifica cada señal detectada por el scanner en un mecanismo del IC Matrix
 * y aplica la Lupa correspondiente.
 *
 * Mecanismos (post-CIMA, junio 2026):
 *   M1A  — pico RSI ≥60 (SHORT) / ≤40 (LONG), drop≥5pp, Lupa v3 score≥7
 *   CIMA — pico RSI [48,62) (SHORT) / trough [38,52] (LONG), drop≥3pp, Lupa CIMA score≥5
 *           Cardwell Negative/Positive Reversal: lower high / higher low vs extremo 1h previo
 *
 * Reemplazados:
 *   M1B  — eliminado, reemplazado por CIMA (h35-h37, 2026-06-12)
 *   MEC_C — eliminado, absorbido por CIMA score≥7 (caso de lhMagnitude alto garantizado)
 *
 * Uso desde un test:
 *   // M1A
 *   const result = detectM1A(signal, features, drop);
 *   if (result?.fires) { ... }
 *
 *   // CIMA — requiere extremo 1h previo (pico para SHORT, trough para LONG)
 *   const prev1h = findMostRecent(peaks1h or troughs1h, signal.ts);
 *   const result = detectCima(signal, drop, prev1h, wickRatio, macdSlope4h, macdSlope1h);
 *   if (result?.fires) { ... }
 */

import type { RawSignal } from '../engine/signal-scanner';
import type { SignalFeatures } from '../engine/feature-extractor';
import { evaluateLupaM1A, type LupaM1AResult } from './lupa-m1a';
import { evaluateLupaCima, type LupaCimaResult } from './lupa-cima';

export type Mechanism = 'M1A' | 'CIMA';

export interface DetectResult {
  fires:        boolean;
  mechanism:    Mechanism;
  score:        number;
  capitalRatio: number;
  conviction:   string;
  validated:    boolean;
  lupaM1A?:     LupaM1AResult;
  lupaCima?:    LupaCimaResult;
}

// ─── Drops mínimos por mecanismo ─────────────────────────────────────────────

const DROP_MIN_M1A  = 5;  // pp — igual a producción M1A
const DROP_MIN_CIMA = 3;  // pp — validado h37

// ─── M1A ─────────────────────────────────────────────────────────────────────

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
    fires:       lupa.enterOnM1,
    mechanism:   'M1A',
    score:       lupa.score,
    capitalRatio: lupa.capitalRatio,
    conviction:  lupa.conviction,
    validated:   true,
    lupaM1A:     lupa,
  };
}

// ─── CIMA ─────────────────────────────────────────────────────────────────────
//
// El detector necesita el extremo 1h previo calculado externamente.
// Para SHORT: el pico RSI 1h más reciente (local máximo ≥48) en las últimas 16h.
// Para LONG:  el trough RSI 1h más reciente (local mínimo ≤52) en las últimas 16h.
//
// Ver framework/model/rsi-memory-1h.ts para la función de lookup.

export function detectCima(
  signal:        RawSignal,
  drop:          number,
  prev1hExtreme: { rsi: number } | null,
  wickRatio?:    number,
  macdSlope4h?:  number,
  macdSlope1h?:  number,
): DetectResult | null {
  const { dir, m1Rsi, ctx4h } = signal;

  // Zona CIMA: [48,62) SHORT / (38,52] LONG
  const inZone = dir === 'SHORT'
    ? m1Rsi >= 48 && m1Rsi < 62
    : m1Rsi > 38 && m1Rsi <= 52;
  if (!inZone) return null;

  // Drop mínimo (más permisivo que M1A — zona media tiene impulsos más moderados)
  if (drop < DROP_MIN_CIMA) return null;

  // S1 4h alineado — el filtro más potente del sistema (+9.8pp, validado h06/2026)
  const s1Gate = dir === 'SHORT' ? ctx4h.s1 === 'BEAR' : ctx4h.s1 === 'BULL';
  if (!s1Gate) return null;

  const lupa = evaluateLupaCima({
    rsiPeak:          m1Rsi,
    direction:        dir,
    prev1hExtreme,
    rsi1h:            signal.ctx1h.rsi,
    wickRatio,
    macdHistSlope4h:  macdSlope4h ?? ctx4h.macdHistSlope,
    macdHistSlope1h:  macdSlope1h ?? signal.ctx1h.macdHistSlope,
  });

  return {
    fires:       lupa.enterOnCima,
    mechanism:   'CIMA',
    score:       lupa.score,
    capitalRatio: lupa.capitalRatio,
    conviction:  lupa.conviction,
    validated:   true,
    lupaCima:    lupa,
  };
}
