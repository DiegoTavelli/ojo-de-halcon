// ── Entry Candle Evaluator ────────────────────────────────────────────────────
// Analiza la vela 15m cerrada que disparó PULLBACK_FOUND (trigger candle).
// Lee la vela "como un trader": pullback, volumen, CLV relacional.
//
// Condiciones activas:
//   1. pullback-magnitude   — pts RSI desde peak1 (backtest: ≥15pts = mejor WR)
//   2. trigger-vol          — vol de la vela trigger vs avg (backtest validado)
//   3. trigger-clv-relational — CLV solo cuando vol ≥ 1.5x (deductivo, A/D framework)
//
// requirePeak2Override: DESACTIVADO.
//   Pendiente hasta acumular 30+ trades reales con scores logueados.
//   El evaluador loguea scores en cada señal para análisis post-hoc.
//
// El evaluador NO bloquea por sí solo — es informacional y de logging.
// Solo peak1Quality.requirePeak2 (vol<0.8x en peak1) tiene poder de bloqueo.

import type { FreshCandleInput, FreshCandleResult } from './fresh-candle.types';
import { evalPullbackMagnitude } from './conditions/pullback-magnitude.condition';
import { evalTriggerVol } from './conditions/trigger-vol.condition';
import { evalTriggerClvRelational } from './conditions/trigger-clv-relational.condition';

export function evaluateFreshCandle(
  input: FreshCandleInput,
): FreshCandleResult {
  const pullbackMagnitude = evalPullbackMagnitude(input);
  const triggerVol = evalTriggerVol(input);
  const triggerClvRelational = evalTriggerClvRelational(input);

  const score =
    pullbackMagnitude.score + triggerVol.score + triggerClvRelational.score;

  const confidence =
    score >= 2 ? 'HIGH' : score === 1 ? 'MEDIUM' : score === 0 ? 'LOW' : 'NONE';

  // Override desactivado — colectar datos antes de dar poder de decisión
  const requirePeak2Override = false;

  const reasons = [
    pullbackMagnitude.reason,
    triggerVol.reason,
    triggerClvRelational.reason,
  ]
    .filter(
      (r) =>
        !r.includes('normal') &&
        !r.includes('ignorado') &&
        !r.includes('neutro') &&
        !r.includes('disponible'),
    )
    .join(' | ');

  return {
    score,
    confidence,
    requirePeak2Override,
    reason: reasons || 'entry-candle: sin señal activa',
    conditions: { pullbackMagnitude, triggerVol, triggerClvRelational },
  };
}
