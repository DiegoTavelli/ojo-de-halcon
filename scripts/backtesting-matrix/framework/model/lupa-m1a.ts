/**
 * framework/model/lupa-m1a.ts
 *
 * Lupa M1A v3 — réplica exacta de ic-matrix-lupa.service.ts (sin decoradores NestJS).
 *
 * Score v3 (−1 a 13):
 *   RSI height      0–3pts  (≥65→+1, ≥70→+2, ≥75→+3  | ≤35→+1, ≤30→+2, ≤25→+3)
 *   peakCount       0–2pts  (Math.min(peakCount, 2))
 *   timing          0–1pt   (hInWindow ≤ 1 → +1)
 *   slopeScore      0–2pts  (rsiSlope3>4→+2, >2→+1)
 *   wickScoreV3     0/1/3   (<0.20→+3, <0.35→+1)
 *   rsi4hScore      0–1pt   (rsi4hDirectional ≥65 → +1)
 *   macdComboA      0–1pt   (slope4h<0 AND slope1h<0 → +1)
 *   peakFlipPenalty 0/−1    (peakCount≥4 AND barsSinceFlip4h>8 → −1)
 *
 * Threshold: score ≥ 7 → enterOnM1=true
 * Boost: rsi1h < 55 (SHORT) / > 45 (LONG) → threshold baja a 5
 * Sizing: score ≥10 → 1.0 | score ≥ threshold → 0.75 | bajo → 0.5
 *
 * Validado h-series (IS 2024-06→2025-06, OOS 2025-06→hoy): WR≈85% con score≥7.
 *
 * TODO(shape-integration): shape-matrix.ts validado (2026-06-26, 16 símbolos, n=17515).
 * Candidatos a integrar — SOLO después de revalidar este score base (tests/lupa-m1a-revalidacion.ts):
 *   −1 si necklineDistance < 3pp                 (−1.8pp, n=8217)
 *   −1 si approachVelocity < −1.5                (−2.1pp, n=6635)
 *   +1 si FROM_ABOVE × FAILURE_SWING             (+4.9pp, n=420)
 *
 * Hipótesis DESCARTADAS por data (no implementar):
 *   isRisingApproach=true NO es penalidad → es +1.8pp (mejor WR)
 *   FAILURE_SWING como shape positivo → es −1.3pp (peor shape)
 *   LP token como señal bearish → es −1.3pp
 *   FROM_BELOW HIGH → −2 → es solo −0.9pp, no justifica penalidad fuerte
 *   Ref: docs/arquitectura/rsi/shape-recognition/07-aplicacion-ic-matrix.md
 */

export interface LupaM1AInput {
  rsiPeak:          number;
  direction:        'SHORT' | 'LONG';
  peakCount:        number;
  hInWindow:        number;
  rsiSlope3?:       number;
  wickRatio?:       number;
  rsi4hDirectional?: number;
  macdHistSlope4h?: number;
  macdHistSlope1h?: number;
  barsSinceFlip4h?: number;
  rsi1h?:           number;
  /**
   * Volumen de la vela M1 / promedio volumen últimas 20 velas.
   * Valentini h69: volumen BAJO en pico = compradores sin respaldo = techo real.
   *   < 0.5x → +2 | < 0.8x → +1 | > 1.8x → -1 | > 3.0x → -2
   */
  volumeRatio?:     number;
}

export interface LupaM1AResult {
  score:        number;
  capitalRatio: 0.5 | 0.75 | 1.0;
  conviction:   'LOW' | 'MEDIUM' | 'HIGH';
  enterOnM1:    boolean;
  breakdown: {
    rsiScore:        number;
    peakScore:       number;
    timingScore:     number;
    slopeScore:      number;
    wickScore:       number;
    rsi4hScore:      number;
    macdComboA:      number;
    peakFlipPenalty: number;
    volumeScore:     number;
  };
}

export function evaluateLupaM1A(input: LupaM1AInput): LupaM1AResult {
  const { rsiPeak, direction, peakCount, hInWindow,
          rsiSlope3, wickRatio, rsi4hDirectional,
          macdHistSlope4h, macdHistSlope1h, barsSinceFlip4h } = input;

  let rsiScore = 0;
  if (direction === 'SHORT') {
    if      (rsiPeak >= 75) rsiScore = 3;
    else if (rsiPeak >= 70) rsiScore = 2;
    else if (rsiPeak >= 65) rsiScore = 1;
  } else {
    if      (rsiPeak <= 25) rsiScore = 3;
    else if (rsiPeak <= 30) rsiScore = 2;
    else if (rsiPeak <= 35) rsiScore = 1;
  }

  const peakScore    = Math.min(peakCount, 2);
  const timingScore  = hInWindow <= 1 ? 1 : 0;
  const slopeScore   = rsiSlope3 != null ? (rsiSlope3 > 4 ? 2 : rsiSlope3 > 2 ? 1 : 0) : 0;
  const wickScore    = wickRatio  != null ? (wickRatio < 0.20 ? 3 : wickRatio < 0.35 ? 1 : 0) : 0;
  const rsi4hScore   = rsi4hDirectional != null && rsi4hDirectional >= 65 ? 1 : 0;
  const macdComboA   = (macdHistSlope4h != null && macdHistSlope1h != null &&
                        macdHistSlope4h < 0 && macdHistSlope1h < 0) ? 1 : 0;
  const peakFlipPenalty = (barsSinceFlip4h != null && peakCount >= 4 && barsSinceFlip4h > 8) ? -1 : 0;

  // volumeScore: pico en silencio = techo real (h69 validado 49 símbolos)
  const vr = input.volumeRatio;
  const volumeScore = vr == null ? 0
    : vr < 0.5  ? 2
    : vr < 0.8  ? 1
    : vr > 3.0  ? -2
    : vr > 1.8  ? -1
    : 0;

  const score = rsiScore + peakScore + timingScore + slopeScore + wickScore +
                rsi4hScore + macdComboA + peakFlipPenalty + volumeScore;

  const hasV3 = wickRatio != null || rsiSlope3 != null || rsi4hDirectional != null;
  const rsi1hLow = input.rsi1h != null
    ? (direction === 'SHORT' ? input.rsi1h < 55 : input.rsi1h > 45)
    : false;
  const threshold = hasV3 ? (rsi1hLow ? 5 : 7) : 4;

  return {
    score,
    capitalRatio: score >= 10 ? 1.0 : score >= threshold ? 0.75 : 0.5,
    conviction:   score >= 10 ? 'HIGH' : score >= threshold ? 'MEDIUM' : 'LOW',
    enterOnM1:    score >= threshold,
    breakdown: { rsiScore, peakScore, timingScore, slopeScore, wickScore,
                 rsi4hScore, macdComboA, peakFlipPenalty, volumeScore },
  };
}
