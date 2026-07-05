/**
 * presets/s1/macd-ema-4h.ts
 *
 * Score S1 desde vela 4h cerrada (sig.ctx4h).
 *
 * ESTADO: bajo validación — pendiente Experimento 1 (MESA-CIENTIFICA-S1S2.md)
 * NO usar en producción hasta confirmar WR honesto OOS.
 *
 * Origen: lógica de h119/h122, extraída aquí para no reinventarla en cada test.
 * Diferencia con h122: ese test usaba map4h.get(alignTo4h(sig.ts)) — vela en formación.
 * Este preset opera sobre sig.ctx4h que ya es la vela 4h cerrada anterior (lookup4h correcto).
 *
 * Fórmula:
 *   s1Score = macdVote + emaVote ∈ [-4, +4]
 *   Umbral operacional documentado: ≥ 2
 *
 * Campos requeridos de ctx4h:
 *   ctx4h.macdHist      — valor del histograma MACD
 *   ctx4h.macdHistSlope — pendiente del histograma (positivo = subiendo)
 *   ctx4h.ema4hDistPct  — distancia % del precio al EMA13 4h (positivo = precio arriba)
 */

/**
 * Voto del MACD 4h.
 * SHORT favorable: histograma bajo cero y/o cayendo.
 * LONG favorable:  histograma sobre cero y/o subiendo.
 */
export function macdVote(hist: number, slope: number, dir: 'SHORT' | 'LONG'): number {
  const above = hist  > 0;
  const up    = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 :  0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;  // divergencia alcista emergente
  return               dir === 'SHORT' ? +2 : -2;       // histograma bajo cero y cayendo
}

/**
 * Voto de la distancia al EMA13 4h.
 * SHORT favorable: precio lejos por encima del EMA (sobreextendido al alza).
 * LONG favorable:  precio lejos por debajo del EMA (sobreextendido a la baja).
 */
export function emaVote(distPct: number, dir: 'SHORT' | 'LONG'): number {
  if (dir === 'SHORT') {
    if (distPct < -3) return +2;  // precio muy debajo del EMA: SHORT estructural
    if (distPct < -1) return +1;
    if (distPct <  0) return  0;
    return -1;                    // precio sobre EMA: SHORT contra tendencia
  } else {
    if (distPct >  3) return +2;
    if (distPct >  1) return +1;
    if (distPct > -1) return  0;
    if (distPct > -3) return -1;
    return -2;
  }
}

/**
 * Score S1 compuesto.
 * @param ctx4h  sig.ctx4h — objeto BarContext4h de la vela 4h CERRADA anterior
 * @param dir    dirección del trade
 * @returns      score ∈ [-4, +4]
 */
export function s1Score(ctx4h: any, dir: 'SHORT' | 'LONG'): number {
  const hist  = ctx4h?.macdHist      ?? 0;
  const slope = ctx4h?.macdHistSlope ?? 0;
  const dist  = ctx4h?.ema4hDistPct  ?? 0;
  return macdVote(hist, slope, dir) + emaVote(dist, dir);
}

/**
 * Verifica que ctx4h tiene los campos mínimos para calcular el score.
 * Devuelve false si algún campo es NaN o undefined.
 */
export function ctx4hValid(ctx4h: any): boolean {
  if (!ctx4h) return false;
  return !isNaN(ctx4h.macdHist) && !isNaN(ctx4h.macdHistSlope) && !isNaN(ctx4h.ema4hDistPct);
}
