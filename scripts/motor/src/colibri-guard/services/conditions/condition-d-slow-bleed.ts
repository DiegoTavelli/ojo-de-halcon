// ─── condition-d-slow-bleed.ts ────────────────────────────────────────────────
// Condición D — Slow bleed / CVD trend adverso.
//
// Detecta sangrado gradual que no activa los mecanismos anteriores:
//   1. CVD acumulado < threshold → flujo consistentemente adverso desde entry
//   2. 4 de las últimas 5 velas tuvieron NTI adverso → tendencia, no spike
//   3. El precio está bajando en la ventana (no absorción)
//   4. Ausencia de volumen favorable reciente → no hay compradores llegando
//
// Diferencia crítica con Condición A: esta no requiere 5m ni spike de vol.
// Es la detección del "trade que lentamente se pudre" sin señal obvia.
//
// Fundamento: CVD divergence como contexto acumulativo. La señal de CVD solo
// es válida cuando el precio SE MUEVE adversamente (no cuando hay absorción).
// ─────────────────────────────────────────────────────────────────────────────

import type { PressureState, Pressure1mConfig, ConditionResult } from '../pressure-1m.types';

export function evaluateConditionD(
  state: PressureState,
  cfg: Pressure1mConfig,
): ConditionResult {
  const EMPTY: ConditionResult = { fires: false, tag: 'D' };

  const cvdThreshold = cfg.cvdAdverseThreshold ?? -0.8;

  // 1. CVD acumulado adverso
  if (state.cvdRunning >= cvdThreshold) return EMPTY;

  // 2. Tendencia adversa sostenida (no un spike aislado)
  const last5 = state.window.slice(-5);
  if (last5.length < 4) return EMPTY;

  const adverseCount = last5.filter((c) =>
    cfg.direction === 'LONG' ? c.net < 0 : c.net > 0,
  ).length;

  if (adverseCount < 4) return EMPTY;

  // 3. El precio se movió adversamente en la ventana (no absorción)
  const windowStartPrice = last5[0].price;
  const windowEndPrice = last5[last5.length - 1].price;
  const priceDecline =
    cfg.direction === 'LONG'
      ? windowEndPrice < windowStartPrice
      : windowEndPrice > windowStartPrice;

  if (!priceDecline) return EMPTY;

  // 4. Sin volumen favorable reciente (nadie viene a salvar el trade)
  const recentFavVols = state.favorableVols.slice(-3);
  const favorableAbsent =
    recentFavVols.length === 0 ||
    recentFavVols[recentFavVols.length - 1] < state.baseline * 0.8;

  if (!favorableAbsent) return EMPTY;

  const priceDelta =
    ((windowEndPrice - windowStartPrice) / windowStartPrice) * 100;

  return {
    fires: true,
    tag: 'D',
    reason:
      `condD-slowbleed: cvd=${state.cvdRunning.toFixed(2)} ` +
      `adverso ${adverseCount}/5 velas ` +
      `priceDelta=${priceDelta.toFixed(3)}% ` +
      `favVol=ausente`,
  };
}
