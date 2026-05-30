// ── Condición: Magnitud del pullback RSI ─────────────────────────────────────
// Evalúa cuántos puntos RSI cayó el precio desde peak1 hasta el trigger.
//
// Evidencia empírica (backtest 60d, 7 símbolos):
//   Pullback ≥ 15pts → WR notablemente superior al baseline:
//     SOL SHORT: 86.7% WR (+36.7pp) | NEAR LONG: 75.0% (+31.1pp)
//   N es pequeño (15-27 señales por símbolo) pero la dirección es consistente.
//
// Interpretación: cuando el RSI cae mucho desde el peak, el momentum ya está
// establecido. No estamos anticipando — estamos confirmando una tendencia que
// ya se formó. El failure swing tiene más estructura.
//
// 7-10pts: mínimo para PULLBACK_FOUND. Pasó el gate, sin bonus.
// 10-15pts: rango normal. Neutro.
// ≥ 15pts: momentum establecido. Score +1.

import type {
  FreshCandleInput,
  FreshCandleConditionResult,
} from '../fresh-candle.types';

const PULLBACK_STRONG = 15; // ≥ 15pts RSI → momentum establecido

export function evalPullbackMagnitude(
  input: FreshCandleInput,
): FreshCandleConditionResult {
  const { pullbackPts } = input;

  if (isNaN(pullbackPts) || pullbackPts <= 0) {
    return { score: 0, reason: 'pullback: dato no disponible' };
  }

  if (pullbackPts >= PULLBACK_STRONG) {
    return {
      score: 1,
      reason: `pullback=${pullbackPts.toFixed(1)}pts≥${PULLBACK_STRONG} → momentum establecido`,
    };
  }

  return {
    score: 0,
    reason: `pullback=${pullbackPts.toFixed(1)}pts → rango normal`,
  };
}
