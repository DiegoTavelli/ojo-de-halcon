// ── Condición: No Demand en peak2 ────────────────────────────────────────────
// Detecta el patrón VSA "No Demand": nadie quiso comprar en el retest fallido.
// Sin compradores activos = sin resistencia = el SHORT puede avanzar solo.
//
// Es la señal MÁS LIMPIA de peak2 — no necesita OB porque la ausencia de vol
// ya dice todo: el mercado no defiende ese nivel.
//
// SHORT: si vol en peak2 < 1.0x avg → nadie compró en el retest → +2
//        si vol en peak2 < 1.5x avg pero >= 1.0x → vol leve, neutral → 0
//        si vol >= 1.5x → retest con energía → no es No Demand → 0 (deja a distribution-confirm)
//
// La relación peak2/peak1 agrega contexto:
//   peak2 vol < peak1 vol: divergencia alcista de vol (menos energía en retest) → refuerza
//   peak2 vol >= peak1 vol: los compradores pusieron más energía → señal de alerta

import type { Peak2Input, Peak2ConditionResult } from '../peak2-quality.types';

const VOL_NO_DEMAND = 1.0; // < 1.0x = No Demand claro
const VOL_WEAK = 1.5; // < 1.5x pero >= 1.0x = vol leve, neutro

export function evalNoDemand(input: Peak2Input): Peak2ConditionResult {
  const { peak2VolRatio, peak1VolRatio } = input;

  if (isNaN(peak2VolRatio)) {
    return {
      score: 0,
      requireConfirmed: false,
      reason: 'no-demand: dato no disponible',
    };
  }

  // No Demand: retest sin compradores
  if (peak2VolRatio < VOL_NO_DEMAND) {
    const divergence = !isNaN(peak1VolRatio) && peak2VolRatio < peak1VolRatio;
    return {
      score: 2,
      requireConfirmed: false,
      reason:
        `vol_p2=${peak2VolRatio.toFixed(2)}x<${VOL_NO_DEMAND}x → No Demand` +
        (divergence
          ? ` (p2<p1: ${peak1VolRatio.toFixed(2)}x → divergencia vol confirmada)`
          : ''),
    };
  }

  // Vol leve (1.0-1.5x): ni No Demand ni distribución activa
  if (peak2VolRatio < VOL_WEAK) {
    // Si además peak2 < peak1 vol, es una divergencia relativa
    const divergence = !isNaN(peak1VolRatio) && peak2VolRatio < peak1VolRatio;
    return {
      score: divergence ? 1 : 0,
      requireConfirmed: false,
      reason: divergence
        ? `vol_p2=${peak2VolRatio.toFixed(2)}x < vol_p1=${peak1VolRatio.toFixed(2)}x → divergencia relativa`
        : `vol_p2=${peak2VolRatio.toFixed(2)}x → vol normal, no No Demand`,
    };
  }

  // vol >= 1.5x: retest con energía — deja evaluar a distribution-confirm
  return {
    score: 0,
    requireConfirmed: false,
    reason: `vol_p2=${peak2VolRatio.toFixed(2)}x≥${VOL_WEAK}x → vol activo, evaluar OB/CLV`,
  };
}
