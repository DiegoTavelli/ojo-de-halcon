/**
 * framework/engine/cima-lupa.ts
 *
 * Score Lupa CIMA V3a — espejo del motor productivo (ic-matrix-lupa-cima.service.ts).
 *
 * Cambios vs V2 (validados h67/h68/h69, junio 2026):
 *
 *   1. RSI capado en +2 (≤45→+2, ≤50→+1, ≤40 ya NO bonifica extra).
 *      h67: rsi1hNorm ≤40 performance PEOR que ≤45 (IS -1pp, OOS -1.3pp).
 *
 *   2. lower-high 1h: +1 si pico actual RSI 1h < pico previo (agotamiento confirmado).
 *      Fuente: prevPeakRsi1h (computeRsiShapeContext zigzag 1h).
 *
 *   3. shape1h eliminado — nunca se activaba en backtesting (scanner no lo popula).
 *
 *   4. Gate subido a ≥4.
 *      h69 IS/OOS/REC: V3a gate≥4 → IS 75.0% / OOS 73.4% / 2026 69.7% — drift 1.6pp ✅
 *      vs V2 gate≥3:              → IS 68.5% / OOS 67.8% / 2026 66.2% — drift 0.7pp ✅
 *
 * Score (0-4):
 *   rsi1hNorm ≤45 → +2 | ≤50 → +1 | >50 → 0
 *   drop ≥8pp     → +1
 *   lower-high 1h → +1  (si prevPeakRsi disponible y pico actual < previo)
 *
 * Gate: ≥4  (requiere RSI en zona + al menos un factor adicional)
 */

export interface CimaLupaResult {
  score:     number;
  breakdown: string;
  gate:      boolean;
  threshold: number;
}

const ZONE_THRESHOLD = 4;

/**
 * @param rsi1h         RSI 1h actual (valor crudo, no normalizado)
 * @param effectiveDrop Caída efectiva desde el pico (pp)
 * @param dir           Dirección de la señal
 * @param prevPeakRsi1h RSI del pico previo en 1h (zigzag). Null = sin datos.
 */
export function computeCimaLupa(
  rsi1h:          number,
  effectiveDrop:  number,
  dir:            'SHORT' | 'LONG',
  prevPeakRsi1h?: number | null,
): CimaLupaResult {

  const parts: string[] = [];
  let score = 0;

  // ── A) RSI 1h normalizado (techo +2) ──────────────────────────────────────
  const norm      = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsiScore  = norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
  score += rsiScore;
  parts.push(`rsi1h(${norm.toFixed(0)})=${rsiScore}`);

  // ── B) Drop ≥8pp ──────────────────────────────────────────────────────────
  const dropScore = effectiveDrop >= 8 ? 1 : 0;
  score += dropScore;
  if (dropScore) parts.push(`drop=${dropScore}`);

  // ── C) Lower-high 1h ──────────────────────────────────────────────────────
  let lhScore = 0;
  if (prevPeakRsi1h != null) {
    const prevNorm = dir === 'SHORT' ? prevPeakRsi1h : 100 - prevPeakRsi1h;
    lhScore = norm < prevNorm ? 1 : 0;
    parts.push(`lh(prev=${prevNorm.toFixed(0)})=${lhScore}`);
  }
  score += lhScore;

  return {
    score,
    breakdown: parts.join(' | '),
    gate:      score >= ZONE_THRESHOLD,
    threshold: ZONE_THRESHOLD,
  };
}
