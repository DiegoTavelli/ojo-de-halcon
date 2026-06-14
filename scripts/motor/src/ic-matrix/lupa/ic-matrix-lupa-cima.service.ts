/**
 * ic-matrix-lupa-cima.service.ts
 *
 * Lupa CIMA V2 — calidad del patrón en zona media RSI [48,62) / (38,52].
 *
 * V2 (h58, junio 2026) — SIN look-ahead bias, validado 49/49 símbolos:
 *   Gate duro: drop1 ≥ 5pp (primera vela cerrada post-pico) — ya garantizado
 *              por el gate de detección en failure-swing-entry.service.ts
 *
 *   Score (0-4):
 *     rsi1hScore  rsi1h normalizado ≤40→+3, ≤45→+2, ≤50→+1  (predictor dominante, 22pp diff h57)
 *     drop1Score  drop1 ≥ 8pp → +1  (caída inicial muy fuerte = momentum claro)
 *
 *   Capital:
 *     score ≥ 3 → capitalRatio=1.00  conviction=HIGH
 *     score = 2 → capitalRatio=0.75  conviction=MEDIUM
 *     score ≤ 1 → capitalRatio=0.50  conviction=LOW
 *
 *   enterOnCima: siempre true (el gate duro ya fue validado antes de llamar aquí)
 *
 * V1 (h35→h37) descartada: lhScore (Cardwell) estaba invertido — WR sin Cardwell
 * 82.7% vs con Cardwell fuerte 68.4%. peakPos/wickScore sin poder predictivo real.
 */

import { Injectable } from '@nestjs/common';

export interface LupaCimaInput {
  direction: 'SHORT' | 'LONG';
  rsi1h: number;
  /** drop1 = prevRsi - currentRsi (primera vela cerrada post-pico) */
  drop1: number;
}

export interface LupaCimaResult {
  score: number;
  capitalRatio: 1.0 | 0.75 | 0.5;
  conviction: 'HIGH' | 'MEDIUM' | 'LOW';
  enterOnCima: boolean;
  breakdown: {
    rsi1hScore: number;
    drop1Score: number;
  };
}

@Injectable()
export class IcMatrixLupaCimaService {
  evaluate(input: LupaCimaInput): LupaCimaResult {
    const { direction, rsi1h, drop1 } = input;

    const rsi1hNorm = direction === 'SHORT' ? rsi1h : 100 - rsi1h;
    const rsi1hScore =
      rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;

    const drop1Score = drop1 >= 8 ? 1 : 0;

    const score = rsi1hScore + drop1Score;

    const capitalRatio: 1.0 | 0.75 | 0.5 =
      score >= 3 ? 1.0 : score >= 2 ? 0.75 : 0.5;
    const conviction: 'HIGH' | 'MEDIUM' | 'LOW' =
      score >= 3 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW';

    return {
      score,
      capitalRatio,
      conviction,
      enterOnCima: true,
      breakdown: { rsi1hScore, drop1Score },
    };
  }
}
