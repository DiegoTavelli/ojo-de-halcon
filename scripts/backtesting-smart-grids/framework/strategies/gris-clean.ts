/**
 * ESTRATEGIA: GRIS_CLEAN
 * Régimen: ADX 15–22, oscilaciones moderadas, sesgo direccional suave.
 *
 * No es lateral puro ni tendencia confirmada. El mercado tiene una dirección
 * preferida (S1 = BULL o BEAR) pero sigue oscilando. La estrategia aplica
 * un bias: más órdenes en la dirección del sesgo, menos en la contraria.
 *
 * Ejemplo con S1 = BULL:
 *   Grid tiene 10 niveles. En lugar de 5 BUY + 5 SELL simétrico,
 *   pone 6-7 BUY (abajo del precio) + 3-4 SELL (arriba).
 *   Acumula más inventario long cuando el precio baja (favorable si S1=BULL)
 *   y captura ganancias rápido cuando sube.
 *
 * Parámetros clave:
 *   - Spacing: 1.0–1.5% (un poco más que lateral — oscilaciones menos frecuentes)
 *   - Límites moderados (ATR × 5–8)
 *   - WEL 0.50 (balance entre exposición y oportunidad)
 *
 * Variantes:
 *   A) Sin bias (50/50) — comparación base
 *   B) Bias leve (60/40) — más órdenes en dirección del S1
 *   C) Bias fuerte (70/30)
 *   D) Sin bias pero con límites más amplios
 */

import type { Candle, ImpulseState } from '../indicators/index';
import { calcAtr } from '../indicators/index';
import type { GridConfig } from '../engine/simulator';

export interface GrisCleanParams {
  capitalUSD:     number;
  leverage:       number;
  levels:         number;
  spacingAtrMult: number;
  limitsAtrMult:  number;
  fundingPerDay:  number;
  s1:             ImpulseState;
  biasRatio:      number;   // 0.5 = simétrico; 0.7 = 70% en dirección del sesgo
}

export function buildGrisClean(
  candles: Candle[],
  idx:     number,
  p:       GrisCleanParams,
): GridConfig | null {
  if (idx < 50) return null;

  const atrAll = calcAtr(candles, 14);
  const atr    = atrAll[idx];
  const price  = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;

  const atrPct  = atr / price;
  const spacing = Math.min(Math.max(atrPct * p.spacingAtrMult, 0.010), 0.020);

  // El bias se expresa como tipo de grid:
  //   biasRatio > 0.60 + S1=BULL → LONG (más niveles de compra que de venta)
  //   biasRatio > 0.60 + S1=BEAR → SHORT
  //   biasRatio ≤ 0.60           → NEUTRAL (simétrico)
  let type: GridConfig['type'] = 'NEUTRAL';
  if (p.biasRatio > 0.60) {
    if (p.s1 === 'BULL') type = 'LONG';
    if (p.s1 === 'BEAR') type = 'SHORT';
  }

  return {
    type,
    centerPrice:   price,
    upperLimit:    price * (1 + atrPct * p.limitsAtrMult),
    lowerLimit:    price * (1 - atrPct * p.limitsAtrMult),
    spacingPct:    spacing,
    levels:        p.levels,
    capitalUSD:    p.capitalUSD,
    leverage:      p.leverage,
    wel:           0.50,
    fundingPerDay: p.fundingPerDay,
  };
}

export const GRIS_CLEAN_VARIANTS: { id: string; label: string; params: Partial<GrisCleanParams> }[] = [
  { id: 'GC-A', label: 'Sin bias (base)',       params: { biasRatio: 0.50, spacingAtrMult: 0.8, limitsAtrMult: 5.0, levels: 10 } },
  { id: 'GC-B', label: 'Bias leve 60/40',       params: { biasRatio: 0.60, spacingAtrMult: 0.8, limitsAtrMult: 5.0, levels: 10 } },
  { id: 'GC-C', label: 'Bias fuerte 70/30',     params: { biasRatio: 0.70, spacingAtrMult: 0.8, limitsAtrMult: 5.0, levels: 10 } },
  { id: 'GC-D', label: 'Sin bias límites amplios', params: { biasRatio: 0.50, spacingAtrMult: 0.8, limitsAtrMult: 8.0, levels: 10 } },
];
