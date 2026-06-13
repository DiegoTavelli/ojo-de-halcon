/**
 * framework/model/lupa-cima.ts
 *
 * Lupa CIMA — score de calidad para el patrón Cardwell en zona media RSI.
 *
 * Validado h35→h37 (IS 2024-06 → OOS 2025-06 → presente, 29 símbolos):
 *   score≥5: N=15,377  OOS=86.7%  Stab=✓
 *   score≥6: N=3,289   OOS=89.9%  Stab=✓
 *   score≥7: N=753     OOS=91.0%  Stab=✓
 *
 * Score (0-11):
 *   lhScore     SHORT: >15pp→+3, >10pp→+2, >5pp→+1   (lower high vs pico 1h previo)
 *               LONG:  >10pp→+2,  >5pp→+1             (cap +2 — asimetría validada h36)
 *   rsi1hScore  ≤40(norm)→+3, ≤45→+2, ≤50→+1
 *   peakPos     <53(norm)→+2, <57→+1
 *   wickScore   <0.20→+2, <0.35→+1
 *   macdComboA  slope4h<0 AND slope1h<0 → +1
 *
 * Thresholds:
 *   score ≥ 7 → capitalRatio=1.00 conviction=HIGH
 *   score 5-6 → capitalRatio=0.75 conviction=MEDIUM   (score 6: 0.75)
 *   score = 5 → capitalRatio=0.50 conviction=MEDIUM
 *   score < 5 → enterOnCima=false
 *
 * Nota sobre el patrón Cardwell y el score:
 *   El gate binario isCardwell (lhMagnitude>0) es informativo pero NO requerido
 *   para enterOnCima. El lhScore dentro del score ya captura la magnitud del patrón.
 *   Validado en h36 Tabla 3b: score≥5 sin gate Cardwell = 86.7% OOS (igual que con gate).
 */

export interface LupaCimaInput {
  rsiPeak:          number;           // m1Rsi del pico/trough 15m
  direction:        'SHORT' | 'LONG';
  prev1hExtreme:    { rsi: number } | null;  // pico 1h previo (SHORT) o trough 1h previo (LONG)
  rsi1h:            number;           // RSI 1h al momento del pico
  wickRatio?:       number;
  macdHistSlope4h?: number;
  macdHistSlope1h?: number;
}

export interface LupaCimaResult {
  score:        number;
  capitalRatio: 1.00 | 0.75 | 0.50;
  conviction:   'HIGH' | 'MEDIUM';
  enterOnCima:  boolean;
  isCardwell:   boolean;   // informativo: ¿hay lower high / higher low?
  lhMagnitude:  number;    // pp de diferencia vs extremo 1h previo (0 si no hay previo)
  breakdown: {
    lhScore:    number;    // 0-3 SHORT / 0-2 LONG
    rsi1hScore: number;    // 0-3
    peakPos:    number;    // 0-2
    wickScore:  number;    // 0-2
    macdScore:  number;    // 0-1
  };
}

export function evaluateLupaCima(input: LupaCimaInput): LupaCimaResult {
  const { rsiPeak, direction, prev1hExtreme, rsi1h,
          wickRatio, macdHistSlope4h, macdHistSlope1h } = input;

  // ── Patrón Cardwell y lhScore
  let lhMagnitude = 0;
  let isCardwell  = false;

  if (prev1hExtreme) {
    lhMagnitude = direction === 'SHORT'
      ? prev1hExtreme.rsi - rsiPeak    // positivo = lower high (bearish)
      : rsiPeak - prev1hExtreme.rsi;   // positivo = higher low (bullish)
    isCardwell = lhMagnitude > 0;
  }

  // SHORT: cap +3 (magnitud alta = más distribución)
  // LONG:  cap +2 (magnitud alta = entrada tardía en rebote — asimetría h36)
  let lhScore: number;
  if (direction === 'SHORT') {
    lhScore = lhMagnitude > 15 ? 3 : lhMagnitude > 10 ? 2 : lhMagnitude > 5 ? 1 : 0;
  } else {
    lhScore = lhMagnitude > 10 ? 2 : lhMagnitude > 5 ? 1 : 0;
  }

  // ── RSI 1h normalizado por dirección
  const rsi1hNorm  = direction === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;

  // ── Posición del pico dentro de la zona [48,62) normalizada
  const peakNorm  = direction === 'SHORT' ? rsiPeak : 100 - rsiPeak;
  const peakPos   = peakNorm < 53 ? 2 : peakNorm < 57 ? 1 : 0;

  // ── Wick
  let wickScore = 0;
  if (wickRatio !== undefined)
    wickScore = wickRatio < 0.20 ? 2 : wickRatio < 0.35 ? 1 : 0;

  // ── MACD combo (mismo que Lupa M1A y M1B)
  const macdScore = (
    macdHistSlope4h !== undefined && macdHistSlope4h < 0 &&
    macdHistSlope1h !== undefined && macdHistSlope1h < 0
  ) ? 1 : 0;

  const score = lhScore + rsi1hScore + peakPos + wickScore + macdScore;

  const enterOnCima  = score >= 5;
  const capitalRatio: 1.00 | 0.75 | 0.50 =
    score >= 7 ? 1.00 :
    score >= 6 ? 0.75 :
    0.50;
  const conviction: 'HIGH' | 'MEDIUM' = score >= 7 ? 'HIGH' : 'MEDIUM';

  return {
    score, capitalRatio, conviction, enterOnCima,
    isCardwell, lhMagnitude,
    breakdown: { lhScore, rsi1hScore, peakPos, wickScore, macdScore },
  };
}
