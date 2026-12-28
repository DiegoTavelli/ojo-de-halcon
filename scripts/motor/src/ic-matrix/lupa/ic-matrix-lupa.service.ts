/**
 * ic-matrix-lupa.service.ts
 *
 * Capa 3 del IC Matrix — calidad del pico M1.
 * Evalúa cuán extremo y limpio es el pico RSI (Cardwell 1994, Wilder).
 *
 * Score v3 (−1 a 13):
 *   RSI height      0–3pts  (≥65→+1, ≥70→+2, ≥75→+3  | ≤35→+1, ≤30→+2, ≤25→+3)
 *   peakCount       0–2pts  (≥1 pico previo→+1, ≥2→+2)
 *   timing          0–1pt   (hInWindow=0 o 1 → +1)
 *   slopeScore      0–2pts  (rsiSlope3>4→+2, >2→+1)
 *   wickScoreV3     0/1/3   (<0.20→+3, <0.35→+1 — mecha chica = rechazo fuerte)
 *   rsi4hScore      0–1pt   (rsi4hDirectional ≥65 → +1)
 *   macdComboA      0–1pt   (slope4h<0 AND slope1h<0 → +1)
 *   peakFlipPenalty 0/−1    (peakCount≥4 AND barsSinceFlip4h>8 → −1)
 *
 * Score-gate (v3):
 *   score ≥ 7 → enterOnM1=true   (entrada agresiva)
 *   score <  7 → BELOW_THRESHOLD  (no abrir M2 — esperar pico más fuerte)
 *
 * Sizing (v3):
 *   < 7  (bajo)    → $25
 *   7–9  (bueno)   → $38
 *   ≥10  (fuerte)  → $50
 *
 * Backward compat: los campos extra de LupaInput son opcionales.
 * Si no se pasan, v3 degrada a v1 (sin penalización).
 */

import { Injectable } from '@nestjs/common';

export interface LupaInput {
  /** RSI del pico M1 (SHORT: valor alto; LONG: valor bajo) */
  rsiPeak: number;
  direction: 'SHORT' | 'LONG';
  /** Picos/pisos RSI >55 (SHORT) o <45 (LONG) en las últimas 20 velas 15m */
  peakCount: number;
  /** Hora dentro de la ventana 4h activa: 0, 1, 2 o 3 */
  hInWindow: number;

  // ── Features adicionales v3 (opcionales — si no se pasan, se omiten del score) ──

  /** (rsiM1 - rsi[m1-3]) / 3 — velocidad de subida del pico */
  rsiSlope3?: number;
  /** Mecha superior / rango total (SHORT) o mecha inferior / rango (LONG) */
  wickRatio?: number;
  /** RSI 4h normalizado por dirección: SHORT=rsi4h, LONG=100-rsi4h → >65 siempre favorable */
  rsi4hDirectional?: number;
  /** Pendiente histograma MACD 4h (hist[i] - hist[i-1]) */
  macdHistSlope4h?: number;
  /** Pendiente histograma MACD 1h (hist[i] - hist[i-1]) */
  macdHistSlope1h?: number;
  /** Barras 4h consecutivas en el mismo régimen S1 */
  barsSinceFlip4h?: number;
  /** RSI de la última vela 1h cerrada — si < 55 (SHORT) / > 45 (LONG): boost +2 al threshold */
  rsi1h?: number;
}

export interface LupaResult {
  score: number;
  /**
   * Ratio del capital a usar: 0.50 / 0.75 / 1.00 de max_capital_usd.
   */
  capitalRatio: 0.5 | 0.75 | 1.0;
  conviction: 'LOW' | 'MEDIUM' | 'HIGH';
  /** Si true: score ≥ 7 (v3), entrar en M1. Si false: BELOW_THRESHOLD. */
  enterOnM1: boolean;
  /** Desglose de puntos para logging */
  breakdown: {
    rsiScore: number;
    peakScore: number;
    timingScore: number;
    slopeScore: number;
    wickScore: number;
    rsi4hScore: number;
    macdComboA: number;
    peakFlipPenalty: number;
  };
}

@Injectable()
export class IcMatrixLupaService {
  evaluate(input: LupaInput): LupaResult {
    const {
      rsiPeak,
      direction,
      peakCount,
      hInWindow,
      rsiSlope3,
      wickRatio,
      rsi4hDirectional,
      macdHistSlope4h,
      macdHistSlope1h,
      barsSinceFlip4h,
    } = input;

    // ── RSI height (0–3 pts) ─────────────────────────────────────────────────
    let rsiScore = 0;
    if (direction === 'SHORT') {
      if (rsiPeak >= 75) rsiScore = 3;
      else if (rsiPeak >= 70) rsiScore = 2;
      else if (rsiPeak >= 65) rsiScore = 1;
    } else {
      if (rsiPeak <= 25) rsiScore = 3;
      else if (rsiPeak <= 30) rsiScore = 2;
      else if (rsiPeak <= 35) rsiScore = 1;
    }

    // ── Peak count (0–2 pts) ─────────────────────────────────────────────────
    const peakScore = Math.min(peakCount, 2);

    // ── Timing (0–1 pt) ──────────────────────────────────────────────────────
    const timingScore = hInWindow <= 1 ? 1 : 0;

    // ── RSI slope 15m (0–2 pts) ──────────────────────────────────────────────
    // rsiSlope3: cuán rápido subió el RSI hasta el pico (run-up pronunciado = agotamiento)
    const slopeScore =
      rsiSlope3 != null ? (rsiSlope3 > 4 ? 2 : rsiSlope3 > 2 ? 1 : 0) : 0;

    // ── Wick ratio (0/1/3) ───────────────────────────────────────────────────
    // Mecha chica = precio rechazó con fuerza. Peso extra validado en backtest (0.186 OOS).
    const wickScore =
      wickRatio != null ? (wickRatio < 0.2 ? 3 : wickRatio < 0.35 ? 1 : 0) : 0;

    // ── RSI 4h directional (0–1 pt) ──────────────────────────────────────────
    const rsi4hScore =
      rsi4hDirectional != null && rsi4hDirectional >= 65 ? 1 : 0;

    // ── MACD Combo A (0–1 pt) ────────────────────────────────────────────────
    // slope4h < 0 AND slope1h < 0 → momentum macro cediendo en ambos timeframes
    const macdComboA =
      macdHistSlope4h != null && macdHistSlope1h != null
        ? macdHistSlope4h < 0 && macdHistSlope1h < 0
          ? 1
          : 0
        : 0;

    // ── Peak flip penalty (0/−1) ─────────────────────────────────────────────
    // Muchos picos + régimen 4h viejo = zona de distribución extendida, no exhaustion limpio
    const peakFlipPenalty =
      barsSinceFlip4h != null && peakCount >= 4 && barsSinceFlip4h > 8 ? -1 : 0;

    const score =
      rsiScore +
      peakScore +
      timingScore +
      slopeScore +
      wickScore +
      rsi4hScore +
      macdComboA +
      peakFlipPenalty;

    // Si los features opcionales no llegaron, la puntuación base (v1) llega a 6 como máximo.
    // En ese caso aplicar el threshold legacy (≥4) para no bloquear todas las entradas.
    const hasV3Features =
      wickRatio != null || rsiSlope3 != null || rsi4hDirectional != null;
    // Ajuste 1A boost+2: rsi1h bajo (<55 SHORT / >45 LONG) compensa 2 pts de score.
    // Validado OOS 2024-06→hoy, 25 símbolos: sc5+bajo WR=75.0% vs baseline WR=72.0%.
    const rsi1hLow =
      input.rsi1h != null
        ? input.direction === 'SHORT'
          ? input.rsi1h < 55
          : input.rsi1h > 45
        : false;
    const enterThreshold = hasV3Features ? (rsi1hLow ? 5 : 7) : 4;

    return {
      score,
      capitalRatio: score >= 10 ? 1.0 : score >= enterThreshold ? 0.75 : 0.5,
      conviction:
        score >= 10 ? 'HIGH' : score >= enterThreshold ? 'MEDIUM' : 'LOW',
      enterOnM1: score >= enterThreshold,
      breakdown: {
        rsiScore,
        peakScore,
        timingScore,
        slopeScore,
        wickScore,
        rsi4hScore,
        macdComboA,
        peakFlipPenalty,
      },
    };
  }
}

// ─── Helper exportado — calcular peakCount desde un array RSI ─────────────────

/**
 * Cuenta picos locales (SHORT) o pisos locales (LONG) en las últimas N velas.
 * Un pico es rsi[i] > rsi[i-1] && rsi[i] > rsi[i+1] && rsi[i] > threshold.
 * Excluye el último índice (pico actual que se está evaluando).
 */
export function countRsiPeaks(
  rsiArr: number[],
  direction: 'SHORT' | 'LONG',
  lookback = 20,
): number {
  const threshold = direction === 'SHORT' ? 55 : 45;
  const slice = rsiArr.slice(-lookback - 1, -1);
  let count = 0;
  for (let i = 1; i < slice.length - 1; i++) {
    const v = slice[i];
    if (direction === 'SHORT') {
      if (v > threshold && v > slice[i - 1] && v > slice[i + 1]) count++;
    } else {
      if (v < threshold && v < slice[i - 1] && v < slice[i + 1]) count++;
    }
  }
  return count;
}
