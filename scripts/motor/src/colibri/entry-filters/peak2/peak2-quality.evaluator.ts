// ── Peak2 Quality Evaluator ───────────────────────────────────────────────────
// Agrega las 4 condiciones de calidad del peak2 del failure swing.
// rsi-pattern.filter.ts llama solo este evaluador.
//
// Condiciones:
//   1. no-demand          — vol bajo en retest (No Demand VSA)
//   2. distribution-confirm — vol alto + OB/CLV/spread (distribución activa)
//   3. rsi-divergence-depth — gap RSI peak1-peak2 (degradación de momentum)
//   4. utad               — Upthrust After Distribution Wyckoff (false breakout)
//
// Lógica de decisión:
//   score ≥ 4  → peak2 muy fuerte (UTAD o Climax confirmado)
//                → entrar inmediato en PEAK2_FOUND
//   score 2-3  → peak2 fuerte (No Demand + divergencia, o distribución clara)
//                → entrar en PEAK2_FOUND
//   score 1    → peak2 aceptable
//                → entrar en PEAK2_FOUND (default)
//   score 0    → ambiguo (worker resolverá con OB live)
//   score < 0  → absorción detectada o señal débil
//                → requireConfirmed=true: esperar CONFIRMED con gap
//
// requireConfirmed: absorción (distribution-confirm o utad) o score muy negativo.

import type { Peak2Input, Peak2Result } from './peak2-quality.types';
import { evalNoDemand } from './conditions/no-demand.condition';
import { evalDistributionConfirm } from './conditions/distribution-confirm.condition';
import { evalRsiDivergenceDepth } from './conditions/rsi-divergence-depth.condition';
import { evalUtad } from './conditions/utad.condition';

export function evaluatePeak2Quality(input: Peak2Input): Peak2Result {
  const noDemand = evalNoDemand(input);
  const distributionConfirm = evalDistributionConfirm(input);
  const rsiDivergenceDepth = evalRsiDivergenceDepth(input);
  const utad = evalUtad(input);

  const score =
    noDemand.score +
    distributionConfirm.score +
    rsiDivergenceDepth.score +
    utad.score;

  // requireConfirmed: absorción detectada en distribution-confirm, utad (Stopping Volume),
  // o score muy negativo
  const requireConfirmed =
    distributionConfirm.requireConfirmed ||
    noDemand.requireConfirmed ||
    utad.requireConfirmed ||
    score <= -2;

  const reasons = [
    noDemand.reason,
    distributionConfirm.reason,
    rsiDivergenceDepth.reason,
    utad.reason,
  ]
    .filter(
      (r) =>
        !r.includes('insuficiente') &&
        !r.includes('no disponible') &&
        !r.includes('evaluar OB') &&
        !r.includes('no superó') &&
        !r.includes('no rompió'),
    )
    .join(' | ');

  return {
    score,
    requireConfirmed,
    reason: reasons || 'peak2: sin condición activa',
    conditions: { noDemand, distributionConfirm, rsiDivergenceDepth, utad },
  };
}
