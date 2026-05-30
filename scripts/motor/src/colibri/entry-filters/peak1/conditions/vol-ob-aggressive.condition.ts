// ── Condición: Mecanismo A — Aggressive selling ───────────────────────────────
// Detecta distribución activa: vendedores entran con market orders (vol alto)
// y el orderbook muestra desequilibrio vendedor (OB < 0.85).
//
// Ambas condiciones deben cumplirse: vol sin OB vendedor puede ser rebote,
// OB vendedor sin vol puede ser bid-withdrawal (→ ver bid-withdrawal.condition.ts).

import type { Peak1Input, Peak1ConditionResult } from '../peak1-quality.types';

const VOL_MIN = 1.5; // vol ≥ 1.5x = sellers activos con convicción (VSA/Wyckoff)
const OB_MAX = 0.55; // OB < 0.55 = presión vendedora significativa
// Literatura (QuantStrategy, arXiv OBI crypto 2025): threshold ±0.55-0.60
// para señal direccional confiable. 0.85 capturaba demasiado ruido.

export function evalVolObAggressive(input: Peak1Input): Peak1ConditionResult {
  const { volRatio, obRatio, direction } = input;

  // Para LONG el espejo: compradores activos + OB comprador
  const volOk =
    direction === 'SHORT' ? volRatio >= VOL_MIN : volRatio >= VOL_MIN;
  const obOk =
    direction === 'SHORT' ? obRatio <= OB_MAX : obRatio >= 1 / OB_MAX;

  if (volOk && obOk) {
    return {
      score: 2,
      requirePeak2: false,
      reason: `vol=${volRatio.toFixed(2)}x≥${VOL_MIN}x + OB=${obRatio.toFixed(2)} → distribución activa confirmada`,
    };
  }

  // Vol alto pero OB no confirma — no es Mecanismo A, podría ser rebote con volumen
  if (volOk && !obOk) {
    return {
      score: 0,
      requirePeak2: false,
      reason: `vol=${volRatio.toFixed(2)}x alto pero OB=${obRatio.toFixed(2)} no confirma presión vendedora`,
    };
  }

  // Ninguna condición: score neutro, deja pasar a bid-withdrawal
  return {
    score: 0,
    requirePeak2: false,
    reason: `vol=${volRatio.toFixed(2)}x < ${VOL_MIN}x — Mecanismo A no aplica`,
  };
}
