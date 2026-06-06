/**
 * ic-matrix-lupa.service.ts
 *
 * Capa 3 del IC Matrix — calidad del pico M1.
 * Evalúa cuán extremo es el pico RSI dentro del rango bajista/alcista (Cardwell 1994).
 *
 * Score (0–8):
 *   RSI height  0–3pts  (≥65→+1, ≥70→+2, ≥75→+3  | ≤35→+1, ≤30→+2, ≤25→+3)
 *   peakCount   0–2pts  (≥1 pico previo→+1, ≥2→+2)
 *   timing      0–1pt   (hInWindow=0 o 1 dentro de ventana 4h → +1)
 *
 * Score-gate:
 *   score ≥ 4 → enterOnM1=true  (entrada agresiva, M1 suficiente)
 *   score <  4 → enterOnM1=false (esperar M2 para confirmación)
 *
 * Sizing:
 *   0–3 (débil)  → $25
 *   4–5 (bueno)  → $38
 *   6–8 (fuerte) → $50
 */

import { Injectable } from '@nestjs/common';

export interface LupaInput {
  /** RSI del pico M1 (SHORT: valor alto; LONG: valor bajo) */
  rsiPeak: number;
  direction: 'SHORT' | 'LONG';
  /** Número de picos/pisos RSI >55 (SHORT) o <45 (LONG) en las últimas 20 velas 15m */
  peakCount: number;
  /** Hora dentro de la ventana 4h activa: 0, 1, 2 o 3 */
  hInWindow: number;
}

export interface LupaResult {
  score: number;
  /**
   * Ratio del capital a usar: 0.50 / 0.75 / 1.00 de max_capital_usd.
   * El executor multiplica: margin = ratio × max_capital_usd.
   */
  capitalRatio: 0.5 | 0.75 | 1.0;
  conviction: 'LOW' | 'MEDIUM' | 'HIGH';
  /** Si true: score ≥ 4, entrar en M1. Si false: esperar M2. */
  enterOnM1: boolean;
}

@Injectable()
export class IcMatrixLupaService {
  evaluate(input: LupaInput): LupaResult {
    const { rsiPeak, direction, peakCount, hInWindow } = input;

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

    const score = rsiScore + peakScore + timingScore;

    return {
      score,
      capitalRatio: score >= 6 ? 1.0 : score >= 4 ? 0.75 : 0.5,
      conviction: score >= 6 ? 'HIGH' : score >= 4 ? 'MEDIUM' : 'LOW',
      enterOnM1: score >= 4,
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
  // Excluir el pico actual (último elemento)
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
