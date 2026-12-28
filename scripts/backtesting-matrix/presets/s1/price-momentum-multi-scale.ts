/**
 * presets/s1/price-momentum-multi-scale.ts
 *
 * Multi-Return Momentum Vote (MRM) — Time Series Momentum multi-horizonte.
 *
 * ESTADO: bajo validación — NO usar en producción hasta confirmar WR OOS.
 *
 * Fundamento teórico:
 *   Moskowitz et al. (2011) — "Time Series Momentum" (Journal of Financial Economics):
 *   "Each asset's own past return is a positive predictor of its future return."
 *   Para cripto el horizonte óptimo es 1-4 semanas (más corto que equities).
 *
 * Qué mide:
 *   El retorno de precio crudo (sin suavizar) en 4 ventanas temporales distintas.
 *   Cada ventana vota de forma independiente. El consenso entre ventanas es la señal.
 *
 *   ret5  = retorno últimas 5 barras 4h  → ~1 día
 *   ret10 = retorno últimas 10 barras 4h → ~2 días
 *   ret20 = retorno últimas 20 barras 4h → ~4 días
 *   ret50 = retorno últimas 50 barras 4h → ~10 días
 *
 * Por qué es ortogonal a MACD/EMA:
 *   MACD y EMA son suavizados exponenciales — ponderan más lo reciente.
 *   MRM usa el NIVEL exacto de la barra N períodos atrás: sin suavizado, sin ponderación.
 *   Dos activos con idéntico MACD/EMA pueden tener retornos históricos completamente distintos.
 *
 * Campos requeridos de BarContext4h:
 *   ctx.ts  — timestamp de la vela (para lookup de velas anteriores)
 *   ctx.c   — precio de cierre
 *
 * Lookup: map4h.get(ts - N * SLOT_4H) → barra N períodos atrás (siempre cerrada, sin lookforward)
 */

import type { BarContext4h } from '../../framework/data/context-builder';

const SLOT_4H = 4 * 60 * 60 * 1000;

export interface MrmResult {
  vote:  number;        // 0-4: cuántas ventanas apuntan en la dirección pedida
  ret5:  number | null; // retorno % en 5 barras (null si no hay historia suficiente)
  ret10: number | null;
  ret20: number | null;
  ret50: number | null;
  valid: boolean;       // true si al menos 3 de 4 ventanas tienen datos
}

/**
 * Retorno de precio entre la barra actual y N barras atrás.
 * @returns % de cambio, o null si la barra anterior no está disponible.
 */
function priceReturn(
  map4h: Map<number, BarContext4h>,
  ctx: BarContext4h,
  barsBack: number,
): number | null {
  const prev = map4h.get(ctx.ts - barsBack * SLOT_4H);
  if (!prev || prev.c === 0) return null;
  return ((ctx.c - prev.c) / prev.c) * 100;
}

/**
 * Calcula el Multi-Return Momentum Vote para una dirección.
 *
 * SHORT favorable: retornos negativos en la ventana (precio cayó)
 * LONG favorable:  retornos positivos en la ventana (precio subió)
 *
 * El "voto" cuenta cuántas de las 4 ventanas apuntan en la dirección solicitada.
 * 4/4 = máximo consenso, 0/4 = todo en contra.
 *
 * @param map4h  - mapa de contextos 4h (framework, sin lookforward)
 * @param ctx    - BarContext4h de la vela CERRADA anterior a la señal (sig.ctx4h)
 * @param dir    - dirección a evaluar
 */
export function calcMrm(
  map4h: Map<number, BarContext4h>,
  ctx: BarContext4h,
  dir: 'SHORT' | 'LONG',
): MrmResult {
  const ret5  = priceReturn(map4h, ctx, 5);
  const ret10 = priceReturn(map4h, ctx, 10);
  const ret20 = priceReturn(map4h, ctx, 20);
  const ret50 = priceReturn(map4h, ctx, 50);

  const rets = [ret5, ret10, ret20, ret50];
  const available = rets.filter(r => r !== null) as number[];

  if (available.length < 3) {
    return { vote: 0, ret5, ret10, ret20, ret50, valid: false };
  }

  const favorable = (r: number | null): boolean => {
    if (r === null) return false;
    return dir === 'SHORT' ? r < 0 : r > 0;
  };

  const vote = [ret5, ret10, ret20, ret50].filter(favorable).length;

  return { vote, ret5, ret10, ret20, ret50, valid: true };
}

/**
 * Versión simplificada: solo el voto (0-4).
 * Devuelve null si no hay historia suficiente.
 */
export function mrmVote(
  map4h: Map<number, BarContext4h>,
  ctx: BarContext4h,
  dir: 'SHORT' | 'LONG',
): number | null {
  const r = calcMrm(map4h, ctx, dir);
  return r.valid ? r.vote : null;
}

/**
 * Retorna el voto de divergencia entre escalas corta y larga.
 * SHORT divergence: ret5 < 0 pero ret50 > 0 → corrección dentro de uptrend
 * LONG divergence:  ret5 > 0 pero ret50 < 0 → rebote dentro de downtrend
 *
 * Esta condición describe el setup Elder: operar CONTRA la marea CORTA
 * pero A FAVOR de la marea LARGA (el dip dentro del uptrend).
 */
export function mrmDivergence(
  map4h: Map<number, BarContext4h>,
  ctx: BarContext4h,
): 'SHORT_IN_UPTREND' | 'LONG_IN_DOWNTREND' | 'ALIGNED' | null {
  const ret5  = priceReturn(map4h, ctx, 5);
  const ret50 = priceReturn(map4h, ctx, 50);
  if (ret5 === null || ret50 === null) return null;
  if (ret5 < 0 && ret50 > 0) return 'SHORT_IN_UPTREND';   // corrección bajista en tendencia alcista
  if (ret5 > 0 && ret50 < 0) return 'LONG_IN_DOWNTREND';  // rebote alcista en tendencia bajista
  return 'ALIGNED';
}
