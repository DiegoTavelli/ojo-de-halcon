// ── Peak1 Quality Evaluator ───────────────────────────────────────────────────
// Punto de entrada único para evaluar la calidad del peak1 del failure swing.
//
// Agrega las 3 condiciones independientes y retorna un resultado consolidado.
// rsi-pattern.filter.ts llama solo este evaluador — no conoce las condiciones internas.
//
// Regla de decisión:
//   score ≥ 2 → peak válido (Mecanismo A o B confirmado)
//   score = 1 → válido pero débil — no altera el flujo (requirePeak2 lo decide)
//   score = 0 → sin respaldo, requirePeak2 = true como mínimo
//   score < 0 → peak débil estructuralmente, forzar requirePeak2

import type { Peak1Input, Peak1Result } from './peak1-quality.types';
import { evalVolObAggressive } from './conditions/vol-ob-aggressive.condition';
import { evalBidWithdrawal } from './conditions/bid-withdrawal.condition';
import { evalClvPeakConfirm } from './conditions/clv-peak-confirm.condition';

export function evaluatePeak1Quality(input: Peak1Input): Peak1Result {
  const volObAggressive = evalVolObAggressive(input);
  const bidWithdrawal = evalBidWithdrawal(input);
  const clvConfirm = evalClvPeakConfirm(input);

  const score = volObAggressive.score + bidWithdrawal.score + clvConfirm.score;

  // ── Lógica cruzada — contradicción vol alto + CLV alcista ─────────────────
  // Cuando el volumen es alto (candidato Mecanismo A) pero el CLV cierra en zona
  // alta (compradores absorbieron el spike), el volumen probablemente es compra,
  // no distribución. El "peak" es falso — el mercado absorbió la venta.
  // Fuente: A/D framework (Wyckoff) + orden flow literatura (HighStrike 2025).
  // Se activa sin necesitar obRatio — la contradicción interna es suficiente señal.
  const volHighClvContradiction =
    !isNaN(input.clvPeak1) &&
    input.volRatio >= 1.5 &&
    (input.direction === 'SHORT'
      ? input.clvPeak1 > 0.3 // vol alto + cierre alto → absorción, no distribución
      : input.clvPeak1 < -0.3); // vol alto + cierre bajo → distribución, no acumulación

  const requirePeak2 =
    volObAggressive.requirePeak2 ||
    bidWithdrawal.requirePeak2 ||
    clvConfirm.requirePeak2 ||
    volHighClvContradiction ||
    score < 0;

  const contradictionReason = volHighClvContradiction
    ? `vol=${input.volRatio.toFixed(2)}x alto + CLV=${input.clvPeak1.toFixed(2)} comprador → absorción, peak falso`
    : '';

  // Razón consolidada: prioriza condiciones activas
  const reasons = [
    volObAggressive.reason,
    bidWithdrawal.reason,
    clvConfirm.reason,
    contradictionReason,
  ]
    .filter(
      (r) =>
        r.length > 0 &&
        !r.includes('no aplica') &&
        !r.includes('no se cumplen') &&
        !r.includes('neutro') &&
        !r.includes('no disponible'),
    )
    .join(' | ');

  return {
    score,
    requirePeak2,
    reason: reasons || 'peak1: sin condición activa',
    conditions: { volObAggressive, bidWithdrawal, clvConfirm },
  };
}
