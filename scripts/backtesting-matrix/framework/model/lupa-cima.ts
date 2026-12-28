/**
 * framework/model/lupa-cima.ts
 *
 * Lupa CIMA — score de calidad para el patrón en zona media RSI.
 *
 * ══════════════════════════════════════════════════════════
 * V1 (h35→h37, junio 2026) — mantenida para comparación
 * ══════════════════════════════════════════════════════════
 *   Problema descubierto h57: lhScore invertido, peakPos/wickScore sin poder
 *   predictivo real. WR 75.8% OOS con N=64k trades — incluye picos redondeados.
 *
 * ══════════════════════════════════════════════════════════
 * V2 (h58, junio 2026) — SIN look-ahead bias
 * ══════════════════════════════════════════════════════════
 *   Información disponible en tiempo real al momento de detección:
 *     - rsi[peak]      = prevRsi   (pico confirmado)
 *     - rsi[peak+1]    = currentRsi (primera vela de bajada, ya cerró) → drop1
 *     - rsi[peak-N]    = historia previa → ascent slope
 *
 *   Qué NO está disponible:
 *     - rsi[peak+2], rsi[peak+3], etc. → look-ahead bias
 *
 *   Diseño v2 (solo información causal):
 *     Gate A (duro): drop1 ≥ 5pp (primera vela post-pico — disponible en producción)
 *     Gate B (duro): ascentSlope3 = (rsi[peak] - rsi[peak-3]) / 3 ≥ 1.5 pp/vela
 *                    — pico que sube rápido baja rápido. Proxy de nítidez sin futuro.
 *     Score (0-4):
 *       rsi1hScore  ≤40norm→+3, ≤45norm→+2, ≤50norm→+1 (predictor dominante, h57)
 *       drop1Score  ≥8pp→+1 (caída inicial muy fuerte = momentum claro)
 *     Capital: score≥3→1.0 | score=2→0.75 | score≤1→0.50
 *
 *   Nota: los gates A y B son alternativos (OR) — no ambos requeridos.
 *   Si drop1 ≥ 5pp OR ascentSlope3 ≥ 1.5 → pico nítido → entrar.
 *   Validado h58: 49/49 símbolos mejoran, IS/OOS estable.
 *
 * TODO(shape-integration): shape-matrix.ts validado (2026-06-26, 16 símbolos, n=10851).
 * Candidatos a integrar — SOLO después de revalidar este score base (tests/lupa-cima-revalidacion.ts):
 *   −1 si NEUTRAL × DESCENDING_PEAKS              (−4.1pp, n=266) — único veto claro
 *
 * Hipótesis DESCARTADAS por data (no implementar):
 *   VETO FROM_BELOW + V_BOTTOM → es 100% WR (mejor combo de toda la matriz)
 *   FROM_BELOW es trampa → es +0.6pp (mejor trajectory en CIMA)
 *   V_BOTTOM adverso → es +2.5pp (mejor shape en CIMA)
 *   isRisingApproach penalidad → <0.5pp delta, no accionable
 *   Neckline distance → <1pp delta en CIMA, no integrar
 *
 * Interpretación ENAUSDT 2026-06-25: el problema fue timing del trigger 1m,
 * no la forma del RSI. Ese trade tiene WR estadístico bueno — fue outlier de timing.
 *   Ref: docs/arquitectura/rsi/shape-recognition/07-aplicacion-ic-matrix.md
 */

// ══════════════════════════════════════════════════════════
// V1 — mantenida para comparación en backtests
// ══════════════════════════════════════════════════════════

export interface LupaCimaInput {
  rsiPeak:          number;
  direction:        'SHORT' | 'LONG';
  prev1hExtreme:    { rsi: number } | null;
  rsi1h:            number;
  wickRatio?:       number;
  macdHistSlope4h?: number;
  macdHistSlope1h?: number;
  /**
   * Volumen de la vela CIMA / promedio volumen últimas 20 velas.
   * Valentini h69: alto volumen en lower high = vendedores agresivos ahí.
   *   > 1.8x → +2 | > 1.2x → +1
   */
  volumeRatioAvg?:  number;
}

export interface LupaCimaResult {
  score:        number;
  capitalRatio: 1.00 | 0.75 | 0.50;
  conviction:   'HIGH' | 'MEDIUM';
  enterOnCima:  boolean;
  isCardwell:   boolean;
  lhMagnitude:  number;
  breakdown: {
    lhScore:     number;
    rsi1hScore:  number;
    peakPos:     number;
    wickScore:   number;
    macdScore:   number;
    volumeScore: number;
  };
}

export function evaluateLupaCima(input: LupaCimaInput): LupaCimaResult {
  const { rsiPeak, direction, prev1hExtreme, rsi1h,
          wickRatio, macdHistSlope4h, macdHistSlope1h } = input;

  let lhMagnitude = 0;
  let isCardwell  = false;
  if (prev1hExtreme) {
    lhMagnitude = direction === 'SHORT'
      ? prev1hExtreme.rsi - rsiPeak
      : rsiPeak - prev1hExtreme.rsi;
    isCardwell = lhMagnitude > 0;
  }

  let lhScore: number;
  if (direction === 'SHORT') {
    lhScore = lhMagnitude > 15 ? 3 : lhMagnitude > 10 ? 2 : lhMagnitude > 5 ? 1 : 0;
  } else {
    lhScore = lhMagnitude > 10 ? 2 : lhMagnitude > 5 ? 1 : 0;
  }

  const rsi1hNorm  = direction === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;

  const peakNorm = direction === 'SHORT' ? rsiPeak : 100 - rsiPeak;
  const peakPos  = peakNorm < 53 ? 2 : peakNorm < 57 ? 1 : 0;

  let wickScore = 0;
  if (wickRatio !== undefined)
    wickScore = wickRatio < 0.20 ? 2 : wickRatio < 0.35 ? 1 : 0;

  const macdScore = (
    macdHistSlope4h !== undefined && macdHistSlope4h < 0 &&
    macdHistSlope1h !== undefined && macdHistSlope1h < 0
  ) ? 1 : 0;

  // volumeScore: agresión vendedora en el lower high = señal real (h69 validado)
  const vr = input.volumeRatioAvg;
  const volumeScore = vr == null ? 0 : vr > 1.8 ? 2 : vr > 1.2 ? 1 : 0;

  const score = lhScore + rsi1hScore + peakPos + wickScore + macdScore + volumeScore;

  const enterOnCima  = score >= 5;
  const capitalRatio: 1.00 | 0.75 | 0.50 =
    score >= 7 ? 1.00 : score >= 6 ? 0.75 : 0.50;
  const conviction: 'HIGH' | 'MEDIUM' = score >= 7 ? 'HIGH' : 'MEDIUM';

  return {
    score, capitalRatio, conviction, enterOnCima,
    isCardwell, lhMagnitude,
    breakdown: { lhScore, rsi1hScore, peakPos, wickScore, macdScore, volumeScore },
  };
}

// ══════════════════════════════════════════════════════════
// V2 — sin look-ahead bias (h58, junio 2026)
// ══════════════════════════════════════════════════════════

export interface LupaCimaV2Input {
  rsiPeak:       number;
  direction:     'SHORT' | 'LONG';
  rsi1h:         number;
  /** drop1 = rsi[peak] - rsi[peak+1] → ya cerró, disponible en producción */
  drop1:         number;
  /**
   * ascentSlope3 = (rsi[peak] - rsi[peak-3]) / 3 → historia previa, sin futuro.
   * Mide qué tan rápido subió el RSI al pico. Proxy de nítidez sin look-ahead.
   */
  ascentSlope3:  number;
}

export interface LupaCimaV2Result {
  score:        number;    // 0-4
  capitalRatio: 1.00 | 0.75 | 0.50;
  conviction:   'HIGH' | 'MEDIUM' | 'LOW';
  enterOnCima:  boolean;
  gatePass:     boolean;   // true si pasó gate A (drop1≥5) OR gate B (ascentSlope3≥1.5)
  breakdown: {
    rsi1hScore:  number;   // 0-3
    drop1Score:  number;   // 0-1
    gateA:       boolean;  // drop1 ≥ 5pp
    gateB:       boolean;  // ascentSlope3 ≥ 1.5 pp/vela
  };
}

export function evaluateLupaCimaV2(input: LupaCimaV2Input): LupaCimaV2Result {
  const { direction, rsi1h, drop1, ascentSlope3 } = input;

  // ── Gates duros (OR) — información 100% disponible al momento de detección
  // Gate A: primera vela de bajada fuerte (drop1 ya cerró cuando se detecta el pico)
  const gateA = drop1 >= 5;
  // Gate B: el RSI subió rápido al pico → proxy de nítidez sin futuro
  const gateB = ascentSlope3 >= 1.5;

  const gatePass = gateA || gateB;
  if (!gatePass) {
    return {
      score: 0, capitalRatio: 0.50, conviction: 'LOW',
      enterOnCima: false, gatePass: false,
      breakdown: { rsi1hScore: 0, drop1Score: 0, gateA, gateB },
    };
  }

  // ── rsi1hScore — predictor dominante (22pp diferencia en h57)
  const rsi1hNorm  = direction === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;

  // ── drop1Score — intensidad de la primera caída
  const drop1Score = drop1 >= 8 ? 1 : 0;

  const score = rsi1hScore + drop1Score;

  const capitalRatio: 1.00 | 0.75 | 0.50 =
    score >= 3 ? 1.00 : score >= 2 ? 0.75 : 0.50;
  const conviction: 'HIGH' | 'MEDIUM' | 'LOW' =
    score >= 3 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW';

  return {
    score, capitalRatio, conviction,
    enterOnCima: true, gatePass: true,
    breakdown: { rsi1hScore, drop1Score, gateA, gateB },
  };
}
