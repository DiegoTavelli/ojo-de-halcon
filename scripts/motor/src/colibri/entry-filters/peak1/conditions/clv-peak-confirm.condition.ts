// ── Condición: CLV del peak — confirmación de cierre ─────────────────────────
// Evalúa dónde cerró la vela del peak1 dentro de su rango high-low.
//
// SHORT: cierre en parte baja del rango (CLV < -0.2) = sellers controlaron
//        la vela → peak con convicción → score +1.
//
// El score negativo (compradores recuperaron el cierre) fue removido tras
// backtest 60 días / 7 símbolos: CLV > 0.3 en peak1 no predice peor WR —
// en varios símbolos SHORT tiene WR igual o superior al baseline.
// Sin obRatio, el -1 solo añade ruido y activa requirePeak2 incorrectamente.
// Cuando obRatio esté disponible en producción, evaluar si restaurar el -1
// en combinación con obRatio vendedor confirmado.
//
// LONG (espejo): cierre en parte alta = buyers controlaron → +1.

import type { Peak1Input, Peak1ConditionResult } from '../peak1-quality.types';

const CLV_STRONG = -0.2; // SHORT: CLV < -0.2 = cierre en zona baja → +1

export function evalClvPeakConfirm(input: Peak1Input): Peak1ConditionResult {
  const { clvPeak1, direction } = input;

  if (isNaN(clvPeak1)) {
    return {
      score: 0,
      requirePeak2: false,
      reason: 'clv-confirm: dato no disponible',
    };
  }

  if (direction === 'SHORT') {
    if (clvPeak1 < CLV_STRONG) {
      return {
        score: 1,
        requirePeak2: false,
        reason: `CLV peak1=${clvPeak1.toFixed(2)}<${CLV_STRONG} → cierre bajo, sellers controlaron la vela`,
      };
    }
    return {
      score: 0,
      requirePeak2: false,
      reason: `CLV peak1=${clvPeak1.toFixed(2)} → neutro (sin penalización sin obRatio)`,
    };
  }

  // LONG (espejo): CLV > +0.2 = cierre en zona alta → buyers controlaron
  if (clvPeak1 > -CLV_STRONG) {
    return {
      score: 1,
      requirePeak2: false,
      reason: `CLV trough1=${clvPeak1.toFixed(2)}>${-CLV_STRONG} → cierre alto, buyers controlaron la vela`,
    };
  }
  return {
    score: 0,
    requirePeak2: false,
    reason: `CLV trough1=${clvPeak1.toFixed(2)} → neutro (sin penalización sin obRatio)`,
  };
}
