// ─── condition-c-three-crows.ts ───────────────────────────────────────────────
// Condición C — Three crows / Three soldiers (mejorado con CLV).
//
// N velas consecutivas adversas (default 3) donde CADA UNA cumple:
//   - Dirección adversa (bear para LONG, bull para SHORT)
//   - Vol > 1.5x baseline (participación real, no ruido)
//   - CLV adverso: cierra en la parte baja del rango para LONG (<-0.3)
//     o en la parte alta para SHORT (>+0.3)
//     → descarta "absorption candles" que tienen vol pero no movimiento
// Y el precio se movió adversamente desde el inicio de la ventana.
//
// Fundamento: "three consecutive long red candles closing near the low with
// vol ≥1.5×" (literatura VSA). El CLV descarta velas con vol pero sin
// presión real — la distinción crítica que no hacía la versión anterior.
// ─────────────────────────────────────────────────────────────────────────────

import type { PressureState, PressureCandle, Pressure1mConfig, ConditionResult } from '../pressure-1m.types';

const CLV_QUALITY_THRESHOLD = 0.3;

function isAdverse(c: PressureCandle, direction: 'LONG' | 'SHORT'): boolean {
  return direction === 'LONG'
    ? c.dir === 'bear' || c.net < -0.1
    : c.dir === 'bull' || c.net > 0.1;
}

function hasClvQuality(c: PressureCandle, direction: 'LONG' | 'SHORT'): boolean {
  return direction === 'LONG'
    ? c.clv < -CLV_QUALITY_THRESHOLD  // cierra en parte baja (bears ganaron)
    : c.clv > CLV_QUALITY_THRESHOLD;  // cierra en parte alta (bulls ganaron)
}

export function evaluateConditionC(
  state: PressureState,
  cfg: Pressure1mConfig,
): ConditionResult {
  const EMPTY: ConditionResult = { fires: false, tag: 'C' };
  const n = cfg.consecutiveExitCandles ?? 3;

  if (state.window.length < n) return EMPTY;

  const lastN = state.window.slice(-n);

  // Todas adversas
  if (!lastN.every((c) => isAdverse(c, cfg.direction))) return EMPTY;

  // Todas con volumen elevado
  if (!lastN.every((c) => c.vsBase > 1.5)) return EMPTY;

  // Todas con CLV de calidad adversa (descarta absorción)
  if (!lastN.every((c) => hasClvQuality(c, cfg.direction))) return EMPTY;

  // El precio se movió adversamente en la ventana
  const windowStartPrice = lastN[0].price;
  const windowEndPrice = lastN[lastN.length - 1].price;
  const priceMovedAdversely =
    cfg.direction === 'LONG'
      ? windowEndPrice < windowStartPrice
      : windowEndPrice > windowStartPrice;

  if (!priceMovedAdversely) return EMPTY;

  const avgVsBase = lastN.reduce((s, c) => s + c.vsBase, 0) / lastN.length;
  const avgClv = lastN.reduce((s, c) => s + c.clv, 0) / lastN.length;
  const priceDelta = ((windowEndPrice - windowStartPrice) / windowStartPrice) * 100;

  return {
    fires: true,
    tag: 'C',
    reason:
      `condC-threecrows: ${n} velas adversas consecutivas ` +
      `vol=${avgVsBase.toFixed(2)}x clv=${avgClv.toFixed(2)} ` +
      `priceDelta=${priceDelta.toFixed(3)}%`,
  };
}
