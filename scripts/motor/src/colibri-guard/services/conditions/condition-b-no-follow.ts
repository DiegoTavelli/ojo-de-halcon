// ─── condition-b-no-follow.ts ─────────────────────────────────────────────────
// Condición B — No follow-through / Time stop.
//
// Dispara cuando el trade lleva N minutos sin avanzar hacia el TP:
//   1. minuteCount >= noProgressMinutes (default 15)
//      → tiempo suficiente para que el setup se desarrolle
//   2. El precio nunca se alejó más de noProgressMinMovePct% del entry (default 0.20%)
//      → el trade nunca "arrancó"
//   3. NTI promedio reciente es neutro o adverso
//      → no hay compradores/vendedores defendiendo la dirección
//
// Fundamento: "Exit after 5-15 minutes if the trade hasn't moved" (literatura
// de scalping). Capital atado en un trade plano = costo de oportunidad.
// ─────────────────────────────────────────────────────────────────────────────

import type { PressureState, Pressure1mConfig, ConditionResult } from '../pressure-1m.types';

export function evaluateConditionB(
  state: PressureState,
  cfg: Pressure1mConfig,
): ConditionResult {
  const EMPTY: ConditionResult = { fires: false, tag: 'B' };

  const noProgressMinutes = cfg.noProgressMinutes ?? 15;
  const noProgressMinMovePct = cfg.noProgressMinMovePct ?? 0.2;

  // 1. Tiempo suficiente
  if (state.minuteCount < noProgressMinutes) return EMPTY;

  // 2. No hubo movimiento favorable significativo
  const progressPct =
    (Math.abs(state.peakFavorablePrice - cfg.entryPrice) / cfg.entryPrice) * 100;
  if (progressPct >= noProgressMinMovePct) return EMPTY;

  // 3. NTI reciente neutro o adverso (no hay momentum favorable activo)
  const recent = state.window.slice(-5);
  if (recent.length < 3) return EMPTY;

  const avgNti = recent.reduce((s, c) => s + c.net, 0) / recent.length;
  const ntiNeutralOrAdverse =
    cfg.direction === 'LONG'
      ? avgNti < 0.05   // sin fuerte presión compradora
      : avgNti > -0.05; // sin fuerte presión vendedora

  if (!ntiNeutralOrAdverse) return EMPTY;

  return {
    fires: true,
    tag: 'B',
    reason:
      `condB-nofollow: ${state.minuteCount}min ` +
      `maxMove=${progressPct.toFixed(3)}% < ${noProgressMinMovePct}% ` +
      `avgNti=${avgNti.toFixed(3)}`,
  };
}
