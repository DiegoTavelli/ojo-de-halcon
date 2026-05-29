// ─── condition-a-reversal.ts ──────────────────────────────────────────────────
// Condición A — Reversal estructural confirmado.
//
// Dispara cuando:
//   1. La última vela 5m cerrada es adversa con cuerpo real (>40% del rango)
//      Y su volumen supera 1.5x el baseline 5m → estructura rota en TF mayor
//   2. CVD acumulado desde entry es adverso (Σnet < threshold)
//      → el flujo de órdenes estuvo consistentemente en contra
//   3. El precio se alejó >0.1% del mejor punto favorable desde entry
//      → no es absorción (si el precio aguanta a pesar del vol, no salir)
//
// Fundamento: literatura CVD confirma que divergencia precio/delta SIN movimiento
// de precio = absorción (no salir). La condición 3 filtra ese caso.
// ─────────────────────────────────────────────────────────────────────────────

import type {
  PressureState,
  Pressure1mConfig,
  ConditionResult,
} from '../pressure-1m.types';

export function evaluateConditionA(
  state: PressureState,
  currentPrice: number,
  cfg: Pressure1mConfig,
): ConditionResult {
  const EMPTY: ConditionResult = { fires: false, tag: 'A' };

  if (!(cfg.use5mFilter ?? true)) return EMPTY;
  if (!state.last5mCandle) return EMPTY;

  const c5m = state.last5mCandle;
  const range5m = c5m.high - c5m.low;
  const body5m = range5m > 0 ? Math.abs(c5m.close - c5m.open) / range5m : 0;

  // 1. Vela 5m adversa con cuerpo real
  const is5mAdverse =
    cfg.direction === 'LONG'
      ? c5m.close < c5m.open && body5m > 0.4
      : c5m.close > c5m.open && body5m > 0.4;

  if (!is5mAdverse) return EMPTY;

  // Vol 5m elevado
  const vol5mRatio = state.baseline5m > 0 ? c5m.volume / state.baseline5m : 0;
  if (vol5mRatio < 1.5) return EMPTY;

  // 2. CVD acumulado adverso
  const cvdThreshold = cfg.cvdAdverseThreshold ?? -0.8;
  if (state.cvdRunning >= cvdThreshold) return EMPTY;

  // 3. Precio se movió adversamente (no absorción)
  const movementThreshold = cfg.entryPrice * 0.001; // 0.1%
  const priceMovedAdversely =
    cfg.direction === 'LONG'
      ? currentPrice < state.peakFavorablePrice - movementThreshold
      : currentPrice > state.peakFavorablePrice + movementThreshold;

  if (!priceMovedAdversely) return EMPTY;

  return {
    fires: true,
    tag: 'A',
    reason:
      `condA-reversal: 5m ${cfg.direction === 'LONG' ? 'bear' : 'bull'} ` +
      `body=${body5m.toFixed(2)} vol5m=${vol5mRatio.toFixed(2)}x ` +
      `cvd=${state.cvdRunning.toFixed(2)} ` +
      `priceDelta=${(((currentPrice - state.peakFavorablePrice) / cfg.entryPrice) * 100).toFixed(3)}%`,
  };
}
