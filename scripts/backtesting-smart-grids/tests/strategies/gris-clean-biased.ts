/**
 * ESTRATEGIA: GRIS_CLEAN — Grid con Bias Direccional Leve
 *
 * Cuándo aplica: ADX 15-22 + CI moderado (sin llegar a lateral confirmado)
 * Lo que significa en el scan: celda GRIS_CLEAN (ej: LINK, ETH, AAVE en el scan)
 *
 * La idea central:
 *   El mercado no está en tendencia clara pero tampoco en lateral perfecto.
 *   Hay un sesgo — si S1=BULL, el precio tiende a ir levemente arriba mientras oscila.
 *   Podemos explotar las oscilaciones con un grid que tiene más peso en la dirección correcta.
 *
 *   Grid "biased": en lugar de órdenes simétricas (5 arriba, 5 abajo),
 *   ponemos más órdenes en la dirección del bias (7 abajo, 3 arriba si S1=BULL).
 *   Así acumulamos más inventario cuando el precio baja (que queremos) y
 *   vendemos rápido cuando sube (capturando el bias).
 *
 * Diferencia con LATERAL:
 *   - LATERAL: precio vuelve al centro → grid simétrico
 *   - GRIS_CLEAN: precio tiene tendencia débil → grid asimétrico
 *
 * Parámetros de la investigación:
 *   - Spacing: 1.0–1.5% (un poco más que lateral — oscilaciones menos frecuentes)
 *   - Leverage: 2x (razonable, tendencia emergente da contexto)
 *   - Límites: ATR × 4-5 (más amplios que lateral — la tendencia puede extenderse)
 *   - Duración: 7-14 días
 *   - Exit: si ADX > 25 (pasó a TRENDING) o precio cruza límite inferior
 *
 * Lo que probamos aquí:
 *   Variante C1: bias leve (60/40), spacing normal
 *   Variante C2: bias fuerte (70/30), spacing normal
 *   Variante C3: sin bias (50/50), spacing normal — comparación de base
 *   Variante C4: bias leve con límites amplios
 */

import type { Candle } from '../../framework/indicators/index';
import { calcAtr } from '../../framework/indicators/index';
import type { GridConfig } from '../../framework/engine/grid-simulator';

export const STRATEGY_NAME = 'GRIS_CLEAN_BIASED';

export interface GrisCleanConfig {
  capitalUSD:   number;
  leverage:     number;
  levelsTotal:  number;    // total de niveles (se distribuyen según bias)
  biasRatio:    number;    // 0.5 = simétrico; 0.6 = 60% en dirección del sesgo
  atrMult:      number;    // spacing = ATR_pct × atrMult
  limitsMult:   number;
  fundingPer8h: number;
  s1:           string;    // 'BULL' | 'BEAR' | 'NEUTRAL'
}

export function buildGrisCleanConfig(
  candles4h: Candle[],
  barIdx:    number,
  opts:      GrisCleanConfig,
): GridConfig | null {
  if (barIdx < 30) return null;

  const atrAll = calcAtr(candles4h, 14);
  const atr    = atrAll[barIdx];
  const price  = candles4h[barIdx].c;

  if (isNaN(atr) || price <= 0) return null;

  const atrPct  = atr / price;
  const spacing = Math.min(Math.max(atrPct * opts.atrMult, 0.010), 0.020);

  // Límites moderados — hay tendencia leve pero no explosiva
  const upperLimit = price * (1 + atrPct * opts.limitsMult);
  const lowerLimit = price * (1 - atrPct * opts.limitsMult);

  // El bias se implementa a nivel de construcción de niveles:
  // Si S1=BULL: ponemos más niveles abajo (buy) que arriba (sell)
  // En el grid config usamos un tipo que refleja el bias
  // Por ahora simplificamos: si biasRatio > 0.55 y S1=BULL → tipo LONG (más niveles buy)
  //                           si biasRatio > 0.55 y S1=BEAR → tipo SHORT
  //                           si biasRatio ≤ 0.55 → NEUTRAL
  let type: GridConfig['type'] = 'NEUTRAL';
  if (opts.biasRatio > 0.55) {
    if (opts.s1 === 'BULL')  type = 'LONG';
    if (opts.s1 === 'BEAR')  type = 'SHORT';
  }

  return {
    type,
    centerPrice:  price,
    upperLimit,
    lowerLimit,
    spacingPct:   spacing,
    levels:       opts.levelsTotal ?? 8,
    capitalUSD:   opts.capitalUSD,
    leverage:     opts.leverage,
    wel:          0.50,
    fundingPer8h: opts.fundingPer8h,
  };
}

export const GRIS_CLEAN_VARIANTS: { name: string; opts: Partial<GrisCleanConfig> }[] = [
  { name: 'C1_bias_leve',        opts: { biasRatio: 0.60, atrMult: 0.6, limitsMult: 4.0 } },
  { name: 'C2_bias_fuerte',      opts: { biasRatio: 0.70, atrMult: 0.6, limitsMult: 4.0 } },
  { name: 'C3_neutral_base',     opts: { biasRatio: 0.50, atrMult: 0.6, limitsMult: 4.0 } },
  { name: 'C4_bias_wide_limits', opts: { biasRatio: 0.60, atrMult: 0.7, limitsMult: 6.0 } },
];
