/**
 * ic-matrix-lupa-cima.service.ts
 *
 * Lupa CIMA V3 — Score con shape 1h (junio 2026, validado OOS 16 símbolos).
 *
 * Score (0-5):
 *   rsi1hScore   rsi1hNorm ≤40→+3 | ≤45→+2 | ≤50→+1 | >50→0
 *   drop1Score   drop1 ≥ 8pp → +1
 *   shape1hScore W_BOTTOM→+1  FAILURE_SWING→+1
 *                ASCENDING_VALLEYS→-1  V_BOTTOM→-1  DESCENDING_PEAKS→-1
 *
 * Gate: score ≥ 3 — por debajo descarta la señal (no entra).
 *
 * Capital:
 *   score ≥ 4 → capitalRatio=1.00  conviction=PREMIUM
 *   score = 3 → capitalRatio=0.70  conviction=BASE
 *   score < 3 → capitalRatio=0.00  conviction=DISCARD  enterOnCima=false
 *
 * Resultados OOS (n=36440 señales CIMA, 16 sym, 2024-06 → 2026-06):
 *   sin gate:   WR 61.5%
 *   score ≥ 3:  WR 67.5%  n=17013  (+5.9pp)
 *   score ≥ 4:  WR 72.0%  n=7547   (+10.4pp)
 *   score < 3:  WR 56.3%  n=19427  (descartadas)
 */

import { Injectable } from '@nestjs/common';
import type { ShapeType } from './rsi-shape-classifier';

export interface LupaCimaInput {
  direction: 'SHORT' | 'LONG';
  rsi1h: number;
  /** drop desde el pico (primera vela cerrada post-pico) — garantizado ≥5pp en detección */
  drop1: number;
  /** Forma del RSI 1h en el momento del pico (de computeShape1h) */
  shape1h?: ShapeType;
}

export interface LupaCimaResult {
  score: number;
  capitalRatio: 1.0 | 0.7 | 0.0;
  conviction: 'PREMIUM' | 'BASE' | 'DISCARD';
  enterOnCima: boolean;
  breakdown: {
    rsi1hScore: number;
    drop1Score: number;
    shape1hScore: number;
  };
}

@Injectable()
export class IcMatrixLupaCimaService {
  evaluate(input: LupaCimaInput): LupaCimaResult {
    const { direction, rsi1h, drop1, shape1h = 'UNDEFINED' } = input;

    const rsi1hNorm = direction === 'SHORT' ? rsi1h : 100 - rsi1h;
    const rsi1hScore =
      rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;

    const drop1Score = drop1 >= 8 ? 1 : 0;

    const shape1hScore =
      shape1h === 'W_BOTTOM'
        ? 1
        : shape1h === 'FAILURE_SWING'
          ? 1
          : shape1h === 'ASCENDING_VALLEYS'
            ? -1
            : shape1h === 'V_BOTTOM'
              ? -1
              : shape1h === 'DESCENDING_PEAKS'
                ? -1
                : 0;

    const score = rsi1hScore + drop1Score + shape1hScore;

    const capitalRatio: 1.0 | 0.7 | 0.0 =
      score >= 4 ? 1.0 : score >= 3 ? 0.7 : 0.0;
    const conviction: 'PREMIUM' | 'BASE' | 'DISCARD' =
      score >= 4 ? 'PREMIUM' : score >= 3 ? 'BASE' : 'DISCARD';

    return {
      score,
      capitalRatio,
      conviction,
      enterOnCima: score >= 3,
      breakdown: { rsi1hScore, drop1Score, shape1hScore },
    };
  }
}
