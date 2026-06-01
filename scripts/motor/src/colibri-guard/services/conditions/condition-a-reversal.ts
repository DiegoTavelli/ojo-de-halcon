// ─── condition-a-reversal.ts ──────────────────────────────────────────────────
// Condición A — Reversal estructural confirmado.
//
// Dispara cuando:
//   1. La última vela 5m cerrada es adversa con:
//      - cuerpo real > 40% del rango (magnitud mínima)
//      - CLV ≥ clvAdverseThreshold (cierra en parte alta del rango = presión real)
//        CLV < threshold = absorción (sellers institucionales absorbieron el movimiento)
//      - vol > 1.5x baseline 5m (participación real)
//   2. CVD acumulado desde entry es adverso (Σnet < threshold)
//      → el flujo de órdenes estuvo consistentemente en contra
//   3. El precio se alejó >0.1% del mejor punto favorable desde entry
//      → no es absorción (si el precio aguanta a pesar del vol, no salir)
//
// CLV: Close Location Value = (close-low)/(high-low)*2-1 ∈ [-1,+1]
//   CLV ≈ 0  → cierre al medio del rango → absorción (no salir)
//   CLV ≥ 0.3 → cierre en top 65% del rango → presión real (literature VSA: "bulls won")
//   CLV < 0  → cierre en mitad baja → sellers absorbieron a pesar del cuerpo alcista
//
// Threshold por mecanismo (calibrado por nivel de confirmación del setup):
//   M1_EARLY/M3: 0.20 — salida rápida, setup frágil
//   M1:          0.25 — moderado
//   M2:          0.30 — threshold natural VSA, setup más confirmado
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
  // CLV: dónde cerró el precio dentro del rango high-low
  // > 0 = cierra en mitad alta (bulls), < 0 = cierra en mitad baja (bears / absorción)
  const clv5m = range5m > 0 ? ((c5m.close - c5m.low) / range5m) * 2 - 1 : 0;
  const clvThr = cfg.clvAdverseThreshold ?? 0.25;

  // 1. Vela 5m adversa con cuerpo real Y CLV confirma presión direccional (no absorción)
  // Para SHORT: vela alcista (close > open) + cierra en parte alta (clv ≥ threshold) = presión real
  // Para LONG:  vela bajista (close < open) + cierra en parte baja (clv ≤ -threshold) = presión real
  const is5mAdverse =
    cfg.direction === 'LONG'
      ? c5m.close < c5m.open && body5m > 0.4 && clv5m <= -clvThr
      : c5m.close > c5m.open && body5m > 0.4 && clv5m >= clvThr;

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
      `body=${body5m.toFixed(2)} clv=${clv5m.toFixed(2)}(thr=${clvThr}) ` +
      `vol5m=${vol5mRatio.toFixed(2)}x ` +
      `cvd=${state.cvdRunning.toFixed(2)} ` +
      `priceDelta=${(((currentPrice - state.peakFavorablePrice) / cfg.entryPrice) * 100).toFixed(3)}%`,
  };
}
