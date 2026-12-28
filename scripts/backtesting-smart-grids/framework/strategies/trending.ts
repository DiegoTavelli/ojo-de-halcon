/**
 * ESTRATEGIA: TRENDING
 * Régimen: ADX > 25 + DI confirmado + S1 alineado.
 *
 * El mercado se mueve en una dirección con fuerza. El grid direccional
 * no apuesta a la dirección — captura las OSCILACIONES dentro de la tendencia.
 *
 * Ejemplo con LONG en uptrend:
 *   Precio en $100 subiendo. El grid pone compras en $98, $96, $94...
 *   Cuando el precio retrocede a $96, compra. Cuando sube a $98, vende.
 *   Round-trip completo: +2% minus fees.
 *   El inventario acumulado también se beneficia del drift alcista general.
 *
 * El riesgo clave: si la tendencia revierte, el inventario (todas las compras)
 * está en pérdida. Por eso el WEL es más bajo (0.35) y el spacing más amplio (2–4%).
 *
 * Spacing más amplio en tendencia:
 *   En lateral, el precio oscila pequeño → spacing 0.5–1.5% captura bien.
 *   En tendencia, los retrocesos son más grandes (pullbacks) → spacing 2–4%.
 *   Con spacing 1% en uptrend fuerte, el bot vende en cada pequeño retroceso
 *   y se queda sin inventario cuando viene el movimiento real.
 *
 * Límites asimétricos:
 *   Upside generoso (ATR × 6–8): no cortar la tendencia, dejar que corra
 *   Downside ajustado (ATR × 2–3): si el precio cae mucho, la tendencia terminó
 *
 * SMA50 como filtro adicional:
 *   Solo operar LONG si precio > SMA50 (contexto alcista de largo plazo)
 *   Solo operar SHORT si precio < SMA50
 *   Reduce falsos señales ~35-40% según la investigación.
 *
 * Variantes:
 *   A) Long estándar (spacing 2%, límites asimétricos moderados)
 *   B) Long agresivo (spacing 3%, límites amplios arriba)
 *   C) Long conservador (spacing 2%, downside muy ajustado)
 *   D) Short espejo de A (para BEAR + ADX > 25)
 */

import type { Candle, ImpulseState } from '../indicators/index';
import { calcAtr, sma } from '../indicators/index';
import type { GridConfig } from '../engine/simulator';

export interface TrendingParams {
  capitalUSD:       number;
  leverage:         number;
  levels:           number;
  spacingAtrMult:   number;   // 1.5–2.5 para tendencia
  upsideLimitMult:  number;   // ATR × mult para límite superior (generoso)
  downsideLimitMult: number;  // ATR × mult para límite inferior (stop)
  fundingPerDay:    number;
  direction:        'LONG' | 'SHORT';
  requireAboveSma50: boolean;  // si true, solo LONG si precio > SMA50
}

export function buildTrending(
  candles: Candle[],
  idx:     number,
  p:       TrendingParams,
): GridConfig | null {
  if (idx < 50) return null;

  const closes = candles.map((c) => c.c);
  const atrAll = calcAtr(candles, 14);
  const sma50  = sma(closes, 50);
  const atr    = atrAll[idx];
  const price  = candles[idx].c;
  const sma50v = sma50[idx];

  if (isNaN(atr) || price <= 0) return null;

  // Filtro SMA50: si se requiere y no se cumple, no operar
  if (p.requireAboveSma50 && !isNaN(sma50v)) {
    if (p.direction === 'LONG'  && price < sma50v) return null;
    if (p.direction === 'SHORT' && price > sma50v) return null;
  }

  const atrPct  = atr / price;
  const spacing = Math.min(Math.max(atrPct * p.spacingAtrMult, 0.015), 0.040);

  const upperLimit = p.direction === 'LONG'
    ? price * (1 + atrPct * p.upsideLimitMult)
    : price * (1 + atrPct * p.downsideLimitMult);

  const lowerLimit = p.direction === 'LONG'
    ? price * (1 - atrPct * p.downsideLimitMult)
    : price * (1 - atrPct * p.upsideLimitMult);

  return {
    type:          p.direction,
    centerPrice:   price,
    upperLimit,
    lowerLimit,
    spacingPct:    spacing,
    levels:        p.levels,
    capitalUSD:    p.capitalUSD,
    leverage:      p.leverage,
    wel:           0.35,   // conservador — riesgo de martingale
    fundingPerDay: p.fundingPerDay,
  };
}

export const TRENDING_VARIANTS: { id: string; label: string; params: Partial<TrendingParams> }[] = [
  { id: 'TR-A', label: 'Long estándar',        params: { spacingAtrMult: 2.0, upsideLimitMult: 6.0, downsideLimitMult: 2.5, direction: 'LONG',  requireAboveSma50: true,  levels: 8 } },
  { id: 'TR-B', label: 'Long spacing amplio',  params: { spacingAtrMult: 3.0, upsideLimitMult: 8.0, downsideLimitMult: 2.5, direction: 'LONG',  requireAboveSma50: true,  levels: 6 } },
  { id: 'TR-C', label: 'Long stop ajustado',   params: { spacingAtrMult: 2.0, upsideLimitMult: 6.0, downsideLimitMult: 1.5, direction: 'LONG',  requireAboveSma50: true,  levels: 8 } },
  { id: 'TR-D', label: 'Short estándar',       params: { spacingAtrMult: 2.0, upsideLimitMult: 6.0, downsideLimitMult: 2.5, direction: 'SHORT', requireAboveSma50: false, levels: 8 } },
  { id: 'TR-E', label: 'Long sin filtro SMA50', params: { spacingAtrMult: 2.0, upsideLimitMult: 6.0, downsideLimitMult: 2.5, direction: 'LONG',  requireAboveSma50: false, levels: 8 } },
];
