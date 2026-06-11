/**
 * smart-grids/framework/engine/grid-regime.ts
 *
 * Calcula el régimen de grid para cada barra usando los indicadores 4h.
 * Output: array paralelo a las velas con el tipo de grid recomendado.
 *
 * Esta es la Capa 0 del árbol de decisión de 06-arquitectura-propuesta.md.
 * La misma lógica que el motor usaría en tiempo real — aquí aplicada a histórico.
 */

import type { Candle, GridRegime } from '../indicators/index';
import { calcAdx, calcChoppiness, calcImpulseArray, classifyRegime } from '../indicators/index';

export interface RegimeBar {
  ts:     number;
  adx:    number;
  diP:    number;
  diN:    number;
  ci:     number;
  s1:     string;
  regime: GridRegime;
}

/**
 * Calcula el régimen para cada vela del array.
 * Usa el período estándar de 14 para ADX y CI.
 */
export function calcRegimeArray(candles: Candle[]): RegimeBar[] {
  const closes = candles.map((c) => c.c);
  const s1Arr  = calcImpulseArray(closes);
  const { adx, diP, diN } = calcAdx(candles, 14);
  const ci     = calcChoppiness(candles, 14);

  return candles.map((c, i) => {
    const regime = classifyRegime(adx[i], diP[i], diN[i], ci[i], s1Arr[i]);
    return { ts: c.ts, adx: adx[i], diP: diP[i], diN: diN[i], ci: ci[i], s1: s1Arr[i], regime };
  });
}

/**
 * Clasifica el régimen en el estilo de la tabla del scan del motor:
 * LATERAL / GRIS_CLEAN / GRIS_NOISY / TRENDING
 * (para comparabilidad con los logs del IC Matrix)
 */
export function classifyRegimeCategory(adxVal: number, ciVal: number): string {
  if (isNaN(adxVal) || isNaN(ciVal)) return 'UNKNOWN';
  if (adxVal < 20 && ciVal > 61.8)  return 'LATERAL';
  if (adxVal < 20)                   return 'GRIS_CLEAN';
  if (adxVal < 25)                   return 'GRIS_NOISY';
  return 'TRENDING';
}
