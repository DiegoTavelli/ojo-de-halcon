/**
 * ic-matrix-lupa-m1b.service.ts
 *
 * Capa de calidad para picos M1B: RSI 15m en [52,60).
 *
 * Mecanismo distinto a M1A (≥60): el pico no es extremo pero ocurre en contexto
 * de agotamiento multi-timeframe (rsi1h≤50 + BEAR fresco). La Lupa califica
 * cuán alineados están todos los indicadores en ese contexto.
 *
 * Score v2 (0–10):
 *   rsi1h sub-rango     (garantizado ≤50 por gate externo)
 *     ≤ 40 → +3  |  ≤ 45 → +2  |  ≤ 50 → +1
 *   barsSinceFlip4h     (garantizado ≤5 por gate externo)
 *     ≤ 2  → +2  |  ≤ 5  → +1
 *   m1Rsi < 55          → +1   (pico en zona baja del rango)
 *   hInWindow ≤ 1       → +1   (timing apretado dentro de vela 4h)
 *   wickRatio < 0.20    → +2   (mecha muy chica = cierre fuerte)
 *   wickRatio < 0.35    → +1   (mecha moderada)
 *   macdComboA          → +1   (slope4h<0 AND slope1h<0)
 *
 * Score-gate primario:  score ≥ 6 → enterOnM1=true, capitalRatio=0.75
 * Score-gate recovery:  score = 5 AND macdComboA=1 → enterOnM1=true, capitalRatio=0.50
 *   Motivo recovery: score 7-8 no supera OOS de 5-6 en datos (h30) — el tier alto no
 *   tiene respaldo empírico. El filtro macdComboA actúa como calidad adicional para score=5.
 *
 * Validado: h30-h31 con drop≥5pp (fiel a producción real)
 *   score≥6:              N=79,  OOS=95.3% Stab✓  ← threshold principal
 *   score=5 + macd=1:     N=41,  OOS=95.0% Stab✓  ← recovery rule (capitalRatio=0.50)
 *   Símbolos excluidos M1B: 1000PEPEUSDT, AAVEUSDT (OOS=44%), FETUSDT (OOS=60%)
 *   INJUSDT LONG: IS=100%/OOS=50% — en watchlist, aún no excluido.
 *
 * LONG: validado en h31 por simetría. OOS=95.3% al score≥6 (igual que SHORT).
 *   Threshold=6 confirmado para ambas direcciones.
 */

import { Injectable } from '@nestjs/common';

export interface LupaM1BInput {
  /** RSI del pico M1B (SHORT: valor [52,60)) */
  rsiPeak: number;
  direction: 'SHORT' | 'LONG';
  /** Hora dentro de la ventana 4h activa: 0, 1, 2 o 3 */
  hInWindow: number;
  /** RSI de la última vela 1h cerrada (garantizado ≤50 para SHORT por gate externo) */
  rsi1h: number;
  /** Barras 4h consecutivas en el régimen S1 actual (garantizado ≤5 por gate externo) */
  barsSinceFlip4h: number;
  /** Mecha superior / rango total (SHORT) — undefined si no disponible */
  wickRatio?: number;
  /** Pendiente histograma MACD 4h (hist[i] - hist[i-1]) */
  macdHistSlope4h?: number;
  /** Pendiente histograma MACD 1h (hist[i] - hist[i-1]) */
  macdHistSlope1h?: number;
}

export interface LupaM1BResult {
  score: number;
  capitalRatio: 0.75 | 0.5;
  conviction: 'MEDIUM' | 'LOW';
  /** true = score ≥ 6, o score = 5 con macdComboA=1 (recovery rule) */
  enterOnM1: boolean;
  breakdown: {
    rsi1hScore: number;
    flipScore: number;
    peakZoneScore: number;
    timingScore: number;
    wickScore: number;
    macdScore: number;
  };
}

@Injectable()
export class IcMatrixLupaMBService {
  evaluate(input: LupaM1BInput): LupaM1BResult {
    const {
      rsiPeak,
      direction,
      hInWindow,
      rsi1h,
      barsSinceFlip4h,
      wickRatio,
      macdHistSlope4h,
      macdHistSlope1h,
    } = input;

    // ── rsi1h sub-rango ────────────────────────────────────────────────────────
    // Para LONG: rsi1h normalizado → 100-rsi1h (≥50 ya garantizado por gate)
    const rsi1hNorm = direction === 'SHORT' ? rsi1h : 100 - rsi1h;
    let rsi1hScore: number;
    if (rsi1hNorm <= 40) rsi1hScore = 3;
    else if (rsi1hNorm <= 45) rsi1hScore = 2;
    else rsi1hScore = 1; // ≤50 garantizado

    // ── barsSinceFlip ──────────────────────────────────────────────────────────
    const flipScore = barsSinceFlip4h <= 2 ? 2 : 1; // ≤5 garantizado

    // ── posición del pico dentro del rango ────────────────────────────────────
    // SHORT: pico [52,55) → bono por estar en la sub-banda más baja del rango
    // LONG:  pico (40,45] → simétrico (sub-banda más baja / más extrema del rango)
    const peakLow = direction === 'SHORT' ? rsiPeak < 55 : rsiPeak < 45;
    const peakZoneScore = peakLow ? 1 : 0;

    // ── timing en ventana 4h ──────────────────────────────────────────────────
    const timingScore = hInWindow <= 1 ? 1 : 0;

    // ── wick ──────────────────────────────────────────────────────────────────
    let wickScore = 0;
    if (wickRatio !== undefined) {
      if (wickRatio < 0.2) wickScore = 2;
      else if (wickRatio < 0.35) wickScore = 1;
    }

    // ── macdComboA: slope4h<0 AND slope1h<0 ───────────────────────────────────
    const macdScore =
      macdHistSlope4h !== undefined &&
      macdHistSlope4h < 0 &&
      macdHistSlope1h !== undefined &&
      macdHistSlope1h < 0
        ? 1
        : 0;

    const score =
      rsi1hScore +
      flipScore +
      peakZoneScore +
      timingScore +
      wickScore +
      macdScore;

    const macdComboA = macdScore === 1;
    // Recovery rule: score=5 + macdComboA=1 tiene OOS=95.0% (h31) — capital reducido
    const isRecovery = score === 5 && macdComboA;
    const enterOnM1 = score >= 6 || isRecovery;
    const capitalRatio: 0.75 | 0.5 = score >= 6 ? 0.75 : 0.5;
    const conviction: 'MEDIUM' | 'LOW' = score >= 6 ? 'MEDIUM' : 'LOW';

    return {
      score,
      capitalRatio,
      conviction,
      enterOnM1,
      breakdown: {
        rsi1hScore,
        flipScore,
        peakZoneScore,
        timingScore,
        wickScore,
        macdScore,
      },
    };
  }
}
