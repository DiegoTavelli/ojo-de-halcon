/**
 * ESTRATEGIA: TRENDING — Grid Direccional (Long-Only o Short-Only)
 *
 * Cuándo aplica: ADX > 25 + DI+ > DI- + S1 alineado
 * Lo que significa en el scan: celda TRENDING (ej: ATOM, SUI, ARB, CRV)
 *
 * La idea central:
 *   Cuando hay tendencia confirmada, un grid neutral es la peor estrategia posible.
 *   Si el mercado sube, un grid neutral tiene órdenes de venta en cada nivel —
 *   el precio las llena pero nunca vuelve a cerrar el ciclo de compra → pérdida.
 *
 *   La solución: grid en UNA SOLA DIRECCIÓN.
 *   Grid LONG en uptrend: solo órdenes de compra escalonadas abajo del precio.
 *     Cada vez que el precio baja un poco, llenamos una compra.
 *     Cada vez que sube, vendemos en precio + spacing = round-trip completo.
 *     Además, el inventario acumulado sube con la tendencia = doble ganancia.
 *
 *   El riesgo es la trampa del martingale: si el precio baja mucho, acumulamos
 *   inventario en pérdida. Por eso el WEL (límite de exposición) es crítico.
 *
 * Diferencia entre TRENDING y GRIS:
 *   GRIS: oscilaciones impredecibles, grid como fuente de profit
 *   TRENDING: tendencia como fuente de profit, grid captura las correcciones dentro de la tendencia
 *
 * Parámetros de la investigación:
 *   - Spacing: 1.5-2.5% (más amplio — las tendencias hacen movimientos más grandes)
 *   - Leverage: 2-3x (la tendencia da contexto, pero el riesgo es mayor)
 *   - WEL: 0.35 (límite de exposición conservador)
 *   - Límites: ATR × 3-4 para el downside (stop), ATR × 6-8 para el upside (deja correr)
 *   - Duración: hasta que ADX baje de 25 (la tendencia se agote)
 *
 * Lo que probamos aquí:
 *   Variante T1: grid long, spacing estándar, límites asiméticos (ancho arriba, ajustado abajo)
 *   Variante T2: grid long, spacing más amplio (captura correcciones grandes)
 *   Variante T3: grid corto (short-only en BEAR + ADX > 25)
 *   Variante T4: grid long con trailing (límite superior se mueve con el precio)
 *
 * Nota sobre DGT en TRENDING:
 *   Upside break → NO cerrar, mover el grid arriba (el precio se fue en nuestra dirección)
 *   Downside break → CERRAR TODO (la tendencia se revirtió)
 *   Esto es el corazón del DGT: capturar todo el upside, cortar el downside.
 */

import type { Candle } from '../../framework/indicators/index';
import { calcAtr } from '../../framework/indicators/index';
import type { GridConfig } from '../../framework/engine/grid-simulator';

export const STRATEGY_NAME = 'TRENDING_DIRECTIONAL';

export interface TrendingConfig {
  capitalUSD:      number;
  leverage:        number;
  levels:          number;    // 6-8 (menos que neutral — el precio hace movimientos más grandes)
  atrMult:         number;    // spacing = ATR_pct × atrMult (1.5-2.5)
  upsideLimitMult: number;    // límite superior: ATR × mult (generoso — deja correr)
  downsideLimitMult: number;  // límite inferior: ATR × mult (ajustado — stop de tendencia)
  fundingPer8h:    number;
  direction:       'LONG' | 'SHORT';
}

export function buildTrendingConfig(
  candles4h: Candle[],
  barIdx:    number,
  opts:      TrendingConfig,
): GridConfig | null {
  if (barIdx < 30) return null;

  const atrAll = calcAtr(candles4h, 14);
  const atr    = atrAll[barIdx];
  const price  = candles4h[barIdx].c;

  if (isNaN(atr) || price <= 0) return null;

  const atrPct  = atr / price;
  // Spacing más amplio en tendencias — el precio hace correcciones más grandes
  const spacing = Math.min(Math.max(atrPct * opts.atrMult, 0.015), 0.040);

  let upperLimit: number;
  let lowerLimit: number;

  if (opts.direction === 'LONG') {
    // Asimétrico: arriba generoso (no cortar la tendencia), abajo ajustado (stop si revierte)
    upperLimit = price * (1 + atrPct * opts.upsideLimitMult);
    lowerLimit = price * (1 - atrPct * opts.downsideLimitMult);
  } else {
    // SHORT: inverso
    lowerLimit = price * (1 - atrPct * opts.upsideLimitMult);
    upperLimit = price * (1 + atrPct * opts.downsideLimitMult);
  }

  return {
    type:         opts.direction,
    centerPrice:  price,
    upperLimit,
    lowerLimit,
    spacingPct:   spacing,
    levels:       opts.levels ?? 7,
    capitalUSD:   opts.capitalUSD,
    leverage:     opts.leverage,
    wel:          0.35,   // conservador — el inventario acumulado puede sangrar
    fundingPer8h: opts.fundingPer8h,
  };
}

export const TRENDING_VARIANTS: { name: string; opts: Partial<TrendingConfig> }[] = [
  { name: 'T1_standard_long',   opts: { atrMult: 1.5, upsideLimitMult: 6.0, downsideLimitMult: 2.5, direction: 'LONG'  } },
  { name: 'T2_wide_spacing',    opts: { atrMult: 2.0, upsideLimitMult: 6.0, downsideLimitMult: 2.5, direction: 'LONG'  } },
  { name: 'T3_short',           opts: { atrMult: 1.5, upsideLimitMult: 6.0, downsideLimitMult: 2.5, direction: 'SHORT' } },
  { name: 'T4_tight_downstop',  opts: { atrMult: 1.5, upsideLimitMult: 8.0, downsideLimitMult: 1.5, direction: 'LONG'  } },
];
