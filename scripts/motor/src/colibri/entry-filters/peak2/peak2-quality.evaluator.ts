// ── Peak2 Quality Evaluator ───────────────────────────────────────────────────
// Agrega las 3 condiciones de calidad del peak2 del failure swing.
// rsi-pattern.filter.ts llama solo este evaluador.
//
// Lógica de decisión:
//   score ≥ 3  → peak2 fuerte (No Demand + divergencia, o distribución clara)
//                → entrar en PEAK2_FOUND
//   score 1-2  → peak2 aceptable
//                → entrar en PEAK2_FOUND (default)
//   score 0    → ambiguo (worker resolverá con OB live)
//                → entrar en PEAK2_FOUND pero worker es más exigente
//   score < 0  → absorción detectada o señal débil
//                → requireConfirmed=true: esperar CONFIRMED con gap
//
// requireConfirmed prioriza absorción (distribution-confirm puede setearlo
// aunque no sea el score más negativo).

import type { Peak2Input, Peak2Result } from './peak2-quality.types';
import { evalNoDemand } from './conditions/no-demand.condition';
import { evalDistributionConfirm } from './conditions/distribution-confirm.condition';
import { evalRsiDivergenceDepth } from './conditions/rsi-divergence-depth.condition';

export function evaluatePeak2Quality(input: Peak2Input): Peak2Result {
  const noDemand           = evalNoDemand(input);
  const distributionConfirm = evalDistributionConfirm(input);
  const rsiDivergenceDepth = evalRsiDivergenceDepth(input);

  const score =
    noDemand.score + distributionConfirm.score + rsiDivergenceDepth.score;

  // requireConfirmed: absorción detectada en distribution-confirm o score muy negativo
  const requireConfirmed =
    distributionConfirm.requireConfirmed ||
    noDemand.requireConfirmed ||
    score <= -2;

  const reasons = [
    noDemand.reason,
    distributionConfirm.reason,
    rsiDivergenceDepth.reason,
  ]
    .filter(
      (r) =>
        !r.includes('insuficiente') &&
        !r.includes('no disponible') &&
        !r.includes('evaluar OB'),
    )
    .join(' | ');

  return {
    score,
    requireConfirmed,
    reason: reasons || 'peak2: sin condición activa',
    conditions: { noDemand, distributionConfirm, rsiDivergenceDepth },
  };
}
