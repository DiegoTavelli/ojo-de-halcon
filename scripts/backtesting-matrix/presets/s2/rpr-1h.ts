/**
 * presets/s2/rpr-1h.ts
 *
 * RPR 1h — Relative Price Rank del RSI en 1h (capa S2)
 *
 * ESTADO: bajo validación — NO usar en producción hasta confirmar WR OOS.
 *
 * Qué mide:
 *   El percentil del RSI 1h actual dentro de su propio rango histórico reciente.
 *   0   = RSI 1h en su MÍNIMO de las últimas N barras
 *   100 = RSI 1h en su MÁXIMO de las últimas N barras
 *
 * Por qué es S2 y no S1:
 *   S1 (4h) establece la marea. S2 (1h) busca el momento de entrada dentro de esa marea.
 *   El RPR 1h mide si la "ola" 1h está en posición de entrada favorable.
 *
 * CONFIGURACIÓN ASIMÉTRICA (SHORT vs LONG — no son espejo):
 *
 *   SHORT — voteShort(rpr < 30):
 *     RSI 1h en su mínimo reciente → la ola 1h no rebotó → precio continúa bajando.
 *     Fundamento: dentro de régimen 4h bajista, el 1h en piso = sin soporte local.
 *     Evitar: rpr < 10 (agotamiento extremo — puede haber rebote técnico).
 *
 *   LONG — voteLong(40 ≤ rpr ≤ 70):
 *     RSI 1h en zona de pullback moderado → no está sobrevendido (eso sería debilidad),
 *     ni sobrecomprado (eso sería tarde). Está en la "zona saludable" de corrección.
 *     Fundamento: en crypto con sesgo alcista, el LONG óptimo es el pullback al EMA,
 *     no el oversold extremo. RSI 1h 40-70 = precio bajó lo suficiente sin quebrarse.
 *     Referencia: literatura de momentum institucional — "buy the dip, not the crash".
 *
 * Campos requeridos:
 *   ctx1h.rsi — RSI Wilder 14 de la vela 1h cerrada
 *   map1h     — mapa de contextos 1h para el lookback
 */

import type { BarContext1h } from '../../framework/data/context-builder';

const SLOT_1H = 3_600_000;

export interface Rpr1hResult {
  rpr20: number | null;  // percentil en últimas 20 barras 1h
  rpr50: number | null;  // percentil en últimas 50 barras 1h
  valid: boolean;
}

/**
 * Calcula el percentil del RSI 1h actual en las últimas N barras.
 * 0 = mínimo reciente | 100 = máximo reciente.
 */
function calcPercentile(
  map1h: Map<number, BarContext1h>,
  ctx1h: BarContext1h,
  barsBack: number,
): number | null {
  const values: number[] = [];
  for (let i = 1; i <= barsBack; i++) {
    const prev = map1h.get(ctx1h.ts - i * SLOT_1H);
    if (!prev) break;
    values.push(prev.rsi);
  }
  if (values.length < Math.floor(barsBack * 0.7)) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max === min) return 50;
  return ((ctx1h.rsi - min) / (max - min)) * 100;
}

export function calcRpr1h(
  map1h: Map<number, BarContext1h>,
  ctx1h: BarContext1h,
): Rpr1hResult {
  const rpr20 = calcPercentile(map1h, ctx1h, 20);
  const rpr50 = calcPercentile(map1h, ctx1h, 50);
  return { rpr20, rpr50, valid: rpr20 !== null };
}

// ── Votos por dirección ────────────────────────────────────────────────────────

/**
 * SHORT: RSI 1h en su piso reciente → sin rebote → continuación bajista probable.
 * Umbral: rpr20 < 30 (probado en h151: rpr<30 → 67.3% N=199 EV=0.481)
 *
 * @param rpr resultado de calcRpr1h
 * @param threshold umbral máximo (default 30, probado en h151)
 */
export function voteShort(rpr: Rpr1hResult, threshold = 30): boolean | null {
  if (!rpr.valid || rpr.rpr20 === null) return null;
  return rpr.rpr20 < threshold;
}

/**
 * LONG: RSI 1h en pullback moderado → corrección saludable sin agotamiento.
 * Zona: 40 ≤ rpr20 ≤ 70 (pullback dentro del uptrend — no oversold, no sobrecomprado)
 *
 * Fundamento: en crypto alcista, el mejor LONG es el dip que no rompe, no el crash.
 * RSI 1h en su piso extremo (<20) = señal de debilidad, no de oportunidad LONG.
 *
 * @param rpr resultado de calcRpr1h
 * @param lo umbral inferior (default 40)
 * @param hi umbral superior (default 70)
 */
export function voteLong(rpr: Rpr1hResult, lo = 40, hi = 70): boolean | null {
  if (!rpr.valid || rpr.rpr20 === null) return null;
  return rpr.rpr20 >= lo && rpr.rpr20 <= hi;
}

/**
 * Bucket para tablas de análisis.
 */
export type RprBucket = 'FLOOR' | 'LOW' | 'MID' | 'HIGH' | 'CEILING';

export function rprBucket(rpr20: number | null): RprBucket | null {
  if (rpr20 === null) return null;
  if (rpr20 < 20)  return 'FLOOR';
  if (rpr20 < 40)  return 'LOW';
  if (rpr20 < 60)  return 'MID';
  if (rpr20 < 80)  return 'HIGH';
  return 'CEILING';
}
