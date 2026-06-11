/**
 * ESTRATEGIA: LATERAL — Grid Neutral Puro
 *
 * Cuándo aplica: ADX < 20 + CI > 61.8
 * Lo que significa en el scan del motor: celda LATERAL (ej: RUNE en el scan 01:00)
 *
 * La idea central:
 *   El precio oscila sin dirección. Si ponemos órdenes de compra abajo y venta arriba,
 *   cada vez que el precio sube capturamos profit en la venta, cada vez que baja
 *   capturamos profit en la compra. Ese ciclo se llama "round trip".
 *
 *   En lateral puro, esto funciona bien porque el precio VUELVE al centro.
 *   El riesgo principal: si el precio sale del rango y no vuelve → pérdida.
 *
 * Parámetros de la investigación (2024-2025):
 *   - Spacing: 0.8–1.2% (tight, oscilaciones frecuentes)
 *   - Leverage: 1-2x (bajo, el riesgo está en que el precio escape)
 *   - Límites: más amplios que BB 4h — usar ATR diario o BB diario
 *   - Duración esperada: 5-7 días antes de que cambie el régimen
 *   - Exit: si ADX sube a 25 o precio cierra fuera del rango
 *
 * Lo que probamos aquí:
 *   Variante L1: spacing ATR × 0.5 (ajustado), límites BB diario
 *   Variante L2: spacing ATR × 0.6, límites ATR × 4 del precio
 *   Variante L3: spacing ATR × 0.8 (más espaciado), límites ATR × 4
 *
 * Solo se activa cuando el régimen 4h es NEUTRAL + LATERAL.
 */

import type { Candle } from '../../framework/indicators/index';
import { calcAtr, calcBB } from '../../framework/indicators/index';
import type { GridConfig } from '../../framework/engine/grid-simulator';

export const STRATEGY_NAME = 'LATERAL_NEUTRAL';

export interface LateralConfig {
  capitalUSD:    number;
  leverage:      number;
  levels:        number;   // default 10
  atrMult:       number;   // spacing = ATR_pct × atrMult
  limitsMult:    number;   // límites = precio ± ATR × limitsMult
  fundingPer8h:  number;
}

export function buildLateralConfig(
  candles4h: Candle[],
  barIdx:    number,
  opts:      LateralConfig,
): GridConfig | null {
  if (barIdx < 30) return null;

  const closes  = candles4h.map((c) => c.c);
  const atrAll  = calcAtr(candles4h, 14);
  const atr     = atrAll[barIdx];
  const price   = candles4h[barIdx].c;

  if (isNaN(atr) || price <= 0) return null;

  const atrPct  = atr / price;
  // Spacing ajustado: lateral tiene baja volatilidad, spacing pequeño captura más oscilaciones
  const spacing = Math.min(Math.max(atrPct * opts.atrMult, 0.008), 0.015);

  // Límites amplios: en lateral el precio puede tocar los extremos históricamente
  // Usamos ATR × limitsMult para que el grid "respire" sin activar DGT innecesariamente
  const upperLimit = price * (1 + atrPct * opts.limitsMult);
  const lowerLimit = price * (1 - atrPct * opts.limitsMult);

  return {
    type:         'NEUTRAL',
    centerPrice:  price,
    upperLimit,
    lowerLimit,
    spacingPct:   spacing,
    levels:       opts.levels ?? 10,
    capitalUSD:   opts.capitalUSD,
    leverage:     opts.leverage,
    wel:          0.60,   // más permisivo — lateral tiene baja volatilidad
    fundingPer8h: opts.fundingPer8h,
  };
}

/**
 * Variantes a testear — importadas por el test runner
 */
export const LATERAL_VARIANTS: { name: string; opts: Partial<LateralConfig> }[] = [
  { name: 'L1_tight_spacing',    opts: { atrMult: 0.5, limitsMult: 3.0 } },
  { name: 'L2_standard',         opts: { atrMult: 0.6, limitsMult: 4.0 } },
  { name: 'L3_wider_spacing',    opts: { atrMult: 0.8, limitsMult: 4.0 } },
  { name: 'L4_wide_limits',      opts: { atrMult: 0.6, limitsMult: 6.0 } },
];
