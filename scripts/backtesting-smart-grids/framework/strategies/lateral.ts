/**
 * ESTRATEGIA: LATERAL
 * Régimen: ADX < 20 + CI > 61.8 — el precio oscila sin dirección.
 *
 * El grid más simple y más eficiente: órdenes simétricas arriba y abajo.
 * Cada vez que el precio sube captura profit en la venta; al bajar, en la compra.
 * Ese ciclo completo (compra → venta) se llama round-trip.
 *
 * Parámetros clave para lateral:
 *   - Spacing pequeño (0.5–1.5%): oscilaciones frecuentes pero pequeñas
 *   - Límites amplios (ATR × 6–10): el grid tiene que sobrevivir días, no horas
 *   - WEL alto (0.6): el riesgo de acumulación unilateral es bajo en lateral
 *   - Muchos niveles (10–20): más oportunidades de capturar oscilaciones
 *
 * Variantes para testear:
 *   A) Spacing ajustado con límites moderados
 *   B) Spacing ajustado con límites amplios (vive más tiempo)
 *   C) Spacing estándar — balance entre frecuencia y profit por trip
 *   D) Spacing amplio — menos trips pero más profit por trip
 */

import type { Candle } from '../indicators/index';
import { calcAtr, calcBB } from '../indicators/index';
import type { GridConfig } from '../engine/simulator';

export interface LateralParams {
  capitalUSD:    number;
  leverage:      number;
  levels:        number;
  spacingAtrMult: number;   // spacing = ATR_pct × mult
  limitsAtrMult:  number;   // límites = precio ± ATR × mult
  fundingPerDay:  number;
}

export function buildLateral(
  candles: Candle[],
  idx:     number,
  p:       LateralParams,
): GridConfig | null {
  if (idx < 50) return null;

  const closes = candles.map((c) => c.c);
  const atrAll = calcAtr(candles, 14);
  const atr    = atrAll[idx];
  const price  = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;

  const atrPct    = atr / price;
  const spacing   = Math.max(atrPct * p.spacingAtrMult, 0.005);  // floor 0.5%

  return {
    type:          'NEUTRAL',
    centerPrice:   price,
    upperLimit:    price * (1 + atrPct * p.limitsAtrMult),
    lowerLimit:    price * (1 - atrPct * p.limitsAtrMult),
    spacingPct:    Math.min(spacing, 0.015),  // cap 1.5% en lateral
    levels:        p.levels,
    capitalUSD:    p.capitalUSD,
    leverage:      p.leverage,
    wel:           0.60,
    fundingPerDay: p.fundingPerDay,
  };
}

// Variantes con nombre explícito para los tests
export const LATERAL_VARIANTS: { id: string; label: string; params: Partial<LateralParams> }[] = [
  { id: 'L-A', label: 'Spacing ajustado, límites mod',   params: { spacingAtrMult: 0.5, limitsAtrMult: 6.0,  levels: 15 } },
  { id: 'L-B', label: 'Spacing ajustado, límites amplios', params: { spacingAtrMult: 0.5, limitsAtrMult: 10.0, levels: 15 } },
  { id: 'L-C', label: 'Spacing estándar',                params: { spacingAtrMult: 0.8, limitsAtrMult: 8.0,  levels: 12 } },
  { id: 'L-D', label: 'Spacing amplio',                  params: { spacingAtrMult: 1.2, limitsAtrMult: 8.0,  levels: 10 } },
];
