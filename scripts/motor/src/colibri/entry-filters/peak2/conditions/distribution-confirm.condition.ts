// ── Condición: Distribución confirmada en peak2 ───────────────────────────────
// Aplica solo cuando vol peak2 >= 1.5x (retest con energía).
// En ese caso, la pregunta es: ¿quién puso ese volumen — sellers o buyers?
//
// SHORT:
//   vol >= 1.5x + OB < 0.55   → distribución activa confirmada → +2
//   vol >= 1.5x + CLV < -0.2  → sellers controlaron el cierre (sin OB) → +1
//   vol >= 1.5x + CLV > 0.3   → compradores absorbieron → requireConfirmed + score -1
//   vol >= 1.5x + neutro       → ambiguo → 0 (worker resolverá con OB live)
//
// Absorción (CLV > 0.3 + vol alto) es la red flag principal:
//   = los compradores no solo compraron sino que cerraron la vela arriba
//   = peak2 podría romper peak1 en la próxima vela
//   → mejor esperar CONFIRMED antes de entrar

import type { Peak2Input, Peak2ConditionResult } from '../peak2-quality.types';

const VOL_MIN_DIST   = 1.5;  // vol mínimo para ser distribución activa
const OB_SELL        = 0.55; // OB threshold vendedor (validado literatura OBI crypto 2025)
const CLV_DIST       = -0.2; // SHORT: cierre bajo = sellers controlaron
const CLV_ABSORB     =  0.3; // SHORT: cierre alto = compradores absorbieron

export function evalDistributionConfirm(input: Peak2Input): Peak2ConditionResult {
  const { peak2VolRatio, obRatio, clvPeak2, direction } = input;

  // Solo aplica cuando hay vol activo en peak2
  if (isNaN(peak2VolRatio) || peak2VolRatio < VOL_MIN_DIST) {
    return { score: 0, requireConfirmed: false, reason: 'dist-confirm: vol insuficiente para evaluar' };
  }

  if (direction === 'SHORT') {
    // Mejor caso: OB confirma sellers + vol alto
    if (obRatio < OB_SELL) {
      return {
        score: 2,
        requireConfirmed: false,
        reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + OB=${obRatio.toFixed(2)}<${OB_SELL} → distribución activa confirmada`,
      };
    }
    // Sin OB real: CLV como proxy
    if (!isNaN(clvPeak2) && clvPeak2 < CLV_DIST) {
      return {
        score: 1,
        requireConfirmed: false,
        reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)}<${CLV_DIST} → sellers controlaron el cierre`,
      };
    }
    // Absorción: compradores tomaron el volumen
    if (!isNaN(clvPeak2) && clvPeak2 > CLV_ABSORB) {
      return {
        score: -1,
        requireConfirmed: true,
        reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)}>${CLV_ABSORB} → absorción, esperar CONFIRMED`,
      };
    }
    // Vol alto sin OB ni CLV fuerte: ambiguo — worker lo resolverá
    return {
      score: 0,
      requireConfirmed: false,
      reason: `vol_p2=${peak2VolRatio.toFixed(2)}x ambiguo (OB=${obRatio.toFixed(2)} CLV=${clvPeak2.toFixed(2)}) → worker evaluará OB live`,
    };
  }

  // LONG espejo
  if (obRatio > 1 / OB_SELL) {
    return {
      score: 2,
      requireConfirmed: false,
      reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + OB=${obRatio.toFixed(2)} → acumulación activa confirmada`,
    };
  }
  if (!isNaN(clvPeak2) && clvPeak2 > -CLV_DIST) {
    return {
      score: 1,
      requireConfirmed: false,
      reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)} → buyers controlaron el cierre`,
    };
  }
  if (!isNaN(clvPeak2) && clvPeak2 < -CLV_ABSORB) {
    return {
      score: -1,
      requireConfirmed: true,
      reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)} → absorción bajista, esperar CONFIRMED`,
    };
  }
  return {
    score: 0,
    requireConfirmed: false,
    reason: `vol_p2=${peak2VolRatio.toFixed(2)}x ambiguo → worker evaluará OB live`,
  };
}
