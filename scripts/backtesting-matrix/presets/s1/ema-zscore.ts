/**
 * presets/s1/ema-zscore.ts
 *
 * EMA Z-Score — sobreextensión del precio normalizada por volatilidad.
 *
 * ESTADO: bajo validación — NO usar en producción hasta confirmar WR OOS.
 *
 * Fundamento:
 *   La distancia % al EMA13 (ema4hDistPct) dice CUÁNTO se alejó el precio.
 *   Pero 2% de distancia en un activo con ATR = 0.5% es muy diferente de
 *   2% en uno con ATR = 3%. El Z-score normaliza esa distancia por la volatilidad
 *   del activo, dando una medida comparativa y estadísticamente significativa.
 *
 *   Referencia institucional (Bhatti, SSRN 2024):
 *   "Volatility-normalized price deviations (Z-scores) for signal generation."
 *   Umbral empírico ampliamente usado: |Z| > 1.5-2.0 = sobreextensión estadística.
 *
 * Fórmula:
 *   atrPct    = (atr / close) × 100          → ATR en % del precio
 *   emaZscore = ema4hDistPct / atrPct         → unidades de volatilidad
 *
 *   emaZscore > +1.5  → precio >1.5σ sobre EMA → sobreextensión alcista (SHORT zone)
 *   emaZscore < -1.5  → precio >1.5σ bajo EMA  → sobreextensión bajista (LONG zone)
 *   |emaZscore| < 1.0 → precio cerca del EMA   → sin señal de sobreextensión
 *
 * Campos requeridos de BarContext4h:
 *   ctx.ema4hDistPct — distancia % del cierre al EMA13
 *   ctx.atr          — ATR Wilder 14 en precio absoluto
 *   ctx.c            — precio de cierre
 */

import type { BarContext4h } from '../../framework/data/context-builder';

export interface EmaZscoreResult {
  zscore:   number;        // unidades de volatilidad: positivo = sobre EMA, negativo = bajo EMA
  atrPct:   number;        // ATR como % del precio (normalización)
  valid:    boolean;       // false si atr o close son cero/inválidos
}

/**
 * Calcula el EMA Z-score de la vela 4h.
 *
 * Para SHORT: queremos zscore > +umbral (precio sobreextendido ARRIBA del EMA)
 * Para LONG:  queremos zscore < -umbral (precio sobreextendido ABAJO del EMA)
 */
export function calcEmaZscore(ctx: BarContext4h): EmaZscoreResult {
  if (!ctx || ctx.c === 0 || ctx.atr === 0 || isNaN(ctx.atr) || isNaN(ctx.ema4hDistPct)) {
    return { zscore: 0, atrPct: 0, valid: false };
  }
  const atrPct = (ctx.atr / ctx.c) * 100;
  if (atrPct === 0) return { zscore: 0, atrPct: 0, valid: false };
  const zscore = ctx.ema4hDistPct / atrPct;
  return { zscore, atrPct, valid: true };
}

/**
 * Bucket del Z-score para tablas de análisis.
 *
 * Para SHORT (precio sobre EMA = favorable para short):
 *   STRONG_OB  zscore > +2.0  → precio muy sobrecomprado
 *   OB         zscore 1.0..2.0 → precio sobrecomprado
 *   NEUTRAL    zscore -1.0..1.0 → precio cerca de EMA
 *   OS         zscore -2.0..-1.0 → precio sobrevendido
 *   STRONG_OS  zscore < -2.0  → precio muy sobrevendido
 */
export type ZscoreBucket = 'STRONG_OB' | 'OB' | 'NEUTRAL' | 'OS' | 'STRONG_OS';

export function zscoreBucket(zscore: number): ZscoreBucket {
  if (zscore >  2.0) return 'STRONG_OB';
  if (zscore >  1.0) return 'OB';
  if (zscore > -1.0) return 'NEUTRAL';
  if (zscore > -2.0) return 'OS';
  return 'STRONG_OS';
}

/**
 * Voto de sobreextensión para una dirección.
 *
 * SHORT favorable: precio sobreextendido ARRIBA (zscore > umbral)
 *   → el precio subió demasiado y es candidato a retornar a la media
 * LONG favorable: precio sobreextendido ABAJO (zscore < -umbral)
 *
 * Umbral por defecto: 1.0 (1 unidad de ATR de distancia del EMA)
 */
export function zscoreVote(
  result: EmaZscoreResult,
  dir: 'SHORT' | 'LONG',
  threshold = 1.0,
): boolean | null {
  if (!result.valid) return null;
  if (dir === 'SHORT') return result.zscore >  threshold;
  return                      result.zscore < -threshold;
}
