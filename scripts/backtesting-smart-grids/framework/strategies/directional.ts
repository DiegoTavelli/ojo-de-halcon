/**
 * smart-grids/framework/strategies/directional.ts
 *
 * Estrategias LONG y SHORT: grids direccionales en mercados en tendencia.
 * Condición: ADX > 25 + DI+/DI- confirmado + S1 alineado.
 *
 * Diferencias clave vs neutral:
 * - WEL más conservador (0.35 vs 0.50) — el inventario acumulado es mayor riesgo
 * - Solo niveles en la dirección de la tendencia
 * - Límites asimétricos: DGT upside → redeploy; DGT downside → stop total
 */

import type { Candle } from '../indicators/index';
import { calcBB, calcAtr } from '../indicators/index';
import type { GridConfig, GridType } from '../engine/grid-simulator';

export interface DirectionalStrategyConfig {
  type:          GridType;   // 'LONG' | 'SHORT'
  capitalUSD:    number;
  leverage:      number;
  levels:        number;     // default: 8 (menos que neutral — más concentrado)
  atrMultiplier: number;     // spacing = ATR_pct × multiplier
  fundingPer8h:  number;
  /** Ratio del rango del grid vs ATR (cuánto ATR define los límites) */
  rangeAtrMult?: number;     // default: 3.0
}

/**
 * Construye un GridConfig direccional para una vela específica.
 * El grid long coloca niveles de compra abajo del precio actual.
 * El grid short coloca niveles de venta arriba del precio actual.
 */
export function buildDirectionalConfig(
  candles: Candle[],
  barIdx:  number,
  opts:    DirectionalStrategyConfig,
): GridConfig | null {
  if (barIdx < 20) return null;

  const closes  = candles.map((c) => c.c);
  const bbAll   = calcBB(closes, 20, 2.0);
  const atrAll  = calcAtr(candles, 14);

  const bb    = { upper: bbAll.upper[barIdx], lower: bbAll.lower[barIdx], mid: bbAll.mid[barIdx] };
  const atr   = atrAll[barIdx];
  const price = candles[barIdx].c;

  if (isNaN(bb.mid) || isNaN(atr) || price <= 0) return null;

  const atrPct    = atr / price;
  const spacing   = Math.min(Math.max(atrPct * opts.atrMultiplier, 0.01), 0.04);
  const rangeMult = opts.rangeAtrMult ?? 3.0;

  let centerPrice: number;
  let upperLimit:  number;
  let lowerLimit:  number;

  if (opts.type === 'LONG') {
    // Centro = precio actual, límites asimétricos: subida generosa, bajada con stop
    centerPrice = price;
    upperLimit  = price * (1 + atrPct * rangeMult);       // DGT upside → redeploy
    lowerLimit  = Math.max(price * (1 - atrPct * 1.5), bb.lower); // DGT downside → stop
  } else {
    // SHORT: inverso
    centerPrice = price;
    lowerLimit  = price * (1 - atrPct * rangeMult);       // DGT downside → redeploy
    upperLimit  = Math.min(price * (1 + atrPct * 1.5), bb.upper); // DGT upside → stop
  }

  return {
    type:         opts.type,
    centerPrice,
    upperLimit,
    lowerLimit,
    spacingPct:   spacing,
    levels:       opts.levels ?? 8,
    capitalUSD:   opts.capitalUSD,
    leverage:     opts.leverage,
    wel:          0.35,   // más conservador que neutral
    fundingPer8h: opts.fundingPer8h,
  };
}
