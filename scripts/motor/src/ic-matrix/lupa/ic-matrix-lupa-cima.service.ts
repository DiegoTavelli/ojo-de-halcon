/**
 * ic-matrix-lupa-cima.service.ts
 *
 * Lupa CIMA V3a — Score rebalanceado (junio 2026, validado IS/OOS/REC h69).
 *
 * Cambios vs V2:
 *   - RSI capado en +2 (≤45 es el techo — h67: ≤40 performaba PEOR que ≤45)
 *   - lower-high 1h: +1 si pico actual < pico previo en RSI 1h (h66-h68)
 *   - shape1h eliminado del score (nunca se activaba en backtesting)
 *   - Gate subido a ≥4 (h69: IS 75.0% / OOS 73.4% / 2026 69.7% — drift 1.6pp)
 *
 * Score (0-4):
 *   rsi1hScore   rsi1hNorm ≤45→+2 | ≤50→+1 | >50→0   (≤40 ya no bonifica extra)
 *   drop1Score   drop1 ≥ 8pp → +1
 *   lhScore      lower-high 1h confirmado → +1 | sin prevPeak → 0
 *
 * Gate: score ≥ 4 — por debajo descarta la señal.
 *
 * Capital:
 *   score ≥ 4 → capitalRatio=1.00  conviction=PREMIUM
 *   score = 3 → capitalRatio=0.70  conviction=BASE
 *   score < 3 → capitalRatio=0.00  conviction=DISCARD  enterOnCima=false
 *
 * DISCARD ATR (h76, jun-2026):
 *   score = 3 + dropInATRs > 12 → capitalRatio=0.00  conviction=DISCARD
 *   Validado OOS 16 símbolos: WR 60.8% vs 66.3% sin filtro. EV puro 0.337 — sin edge.
 *
 * Resultados validados h69 (10 símbolos, IS 2023-H1 2024, OOS H2 2024-2025):
 *   V2 base gate≥3:  IS 68.5% / OOS 67.8% / 2026 66.2%  drift 0.7pp
 *   V3a gate≥4:      IS 75.0% / OOS 73.4% / 2026 69.7%  drift 1.6pp ✅
 *   Δ EV:            +0.144 IS / +0.123 OOS
 */

import { Injectable } from '@nestjs/common';
import type { ShapeType } from './rsi-shape-classifier';

export interface LupaCimaInput {
  direction: 'SHORT' | 'LONG';
  rsi1h: number;
  /** drop desde el pico (primera vela cerrada post-pico) — garantizado ≥5pp en detección */
  drop1: number;
  /**
   * RSI del pico previo en 1h (zigzag). Null = no hay pico previo suficiente.
   * lower-high confirmado (SHORT: prevPeak > rsi1h actual) → +1 punto.
   */
  prevPeakRsi1h?: number | null;
  /**
   * Distancia precio entry→high(30d) normalizada por ATR 4h.
   * Si score=3 y dropInATRs>12 → DISCARD (h76: WR 60.8%, EV 0.337 — sin edge).
   * Opcional: si no se pasa, el filtro ATR no se aplica.
   */
  dropInATRs?: number;
}

export interface LupaCimaResult {
  score: number;
  capitalRatio: 1.0 | 0.7 | 0.0;
  conviction: 'PREMIUM' | 'BASE' | 'DISCARD';
  enterOnCima: boolean;
  breakdown: {
    rsi1hScore: number;
    drop1Score: number;
    lhScore: number;
  };
}

@Injectable()
export class IcMatrixLupaCimaService {
  evaluate(input: LupaCimaInput): LupaCimaResult {
    const { direction, rsi1h, drop1, prevPeakRsi1h } = input;

    // RSI capado en +2 — el extremo (≤40) no bonifica extra (h67: ≤40 < ≤45 en WR)
    const rsi1hNorm = direction === 'SHORT' ? rsi1h : 100 - rsi1h;
    const rsi1hScore = rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;

    const drop1Score = drop1 >= 8 ? 1 : 0;

    // lower-high: pico actual < pico previo en RSI 1h → agotamiento confirmado
    let lhScore = 0;
    if (prevPeakRsi1h != null) {
      const currentRsi1h = direction === 'SHORT' ? rsi1h : 100 - rsi1h;
      const prevNorm =
        direction === 'SHORT' ? prevPeakRsi1h : 100 - prevPeakRsi1h;
      lhScore = currentRsi1h < prevNorm ? 1 : 0;
    }

    const score = rsi1hScore + drop1Score + lhScore;

    // DISCARD ATR: score=3 muy extendido (>12 ATRs desde high 30d) — sin edge OOS
    const atrDiscard =
      score === 3 && input.dropInATRs != null && input.dropInATRs > 12;

    const capitalRatio: 1.0 | 0.7 | 0.0 =
      score >= 4 ? 1.0 : score === 3 && !atrDiscard ? 0.7 : 0.0;
    const conviction: 'PREMIUM' | 'BASE' | 'DISCARD' =
      score >= 4 ? 'PREMIUM' : score === 3 && !atrDiscard ? 'BASE' : 'DISCARD';

    return {
      score,
      capitalRatio,
      conviction,
      enterOnCima: score >= 3 && !atrDiscard,
      breakdown: { rsi1hScore, drop1Score, lhScore },
    };
  }
}
