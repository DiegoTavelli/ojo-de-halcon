/**
 * framework/model/detector-cima.ts
 *
 * Detector de mecanismo CIMA — réplica exacta de producción (detectCimaProd)
 * más versión legacy para tests históricos (detectCima).
 *
 * CIMA: pico RSI [48,62) SHORT / trough (38,52] LONG.
 * Requiere S1 4h alineado, drop≥5pp, slope RSI 1h favorable.
 * Lupa CIMA V3a: rsi1hScore + drop1Score — score≥3 → PREMIUM (capitalRatio=1.0),
 *                score=2 → BASE (capitalRatio=0.75). Siempre fires=true si gates pasan.
 *
 * Uso (producción):
 *   const result = detectCimaProd(signal, drop, rsi1hSlope4h);
 *   if (result) { ... }  // CIMA siempre fires si drop+slope+zona pasan
 *
 * Uso (legacy / tests h35-h57):
 *   const result = detectCima(signal, drop, prev1hExtreme, wickRatio, ...);
 *   if (result?.fires) { ... }
 */

import type { RawSignal } from '../engine/signal-scanner';
import { evaluateLupaCima, type LupaCimaResult } from './lupa-cima';
import type { DetectResult } from './detector';

// ─── CIMA producción (V3a) ────────────────────────────────────────────────────

/**
 * Replica failure-swing-entry.service.ts + IcMatrixLupaCimaService de producción.
 * Gate duro: zona [48,62)/trough (38,52] + drop≥5 + S1 4h + slope RSI 1h.
 * Score: rsi1hScore(0-3) + drop1Score(0-1). PREMIUM si score≥3, BASE si score=2.
 * fires=true siempre que todos los gates pasen (score 0-1 → fires pero capitalRatio=0.5).
 */
export function detectCimaProd(
  signal:       RawSignal,
  drop:         number,
  rsi1hSlope4h?: number,
): DetectResult | null {
  const { dir, m1Rsi, ctx4h } = signal;

  const inZone = dir === 'SHORT'
    ? m1Rsi >= 48 && m1Rsi < 62
    : m1Rsi > 38 && m1Rsi <= 52;
  if (!inZone) return null;

  if (drop < 5) return null;

  const s1Gate = dir === 'SHORT' ? ctx4h.s1 === 'BEAR' : ctx4h.s1 === 'BULL';
  if (!s1Gate) return null;

  if (rsi1hSlope4h !== undefined) {
    const slopeOk = dir === 'SHORT' ? rsi1hSlope4h < 0 : rsi1hSlope4h > 0;
    if (!slopeOk) return null;
  }

  const rsi1h      = signal.ctx1h.rsi;
  const rsi1hNorm  = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;
  const drop1Score = drop >= 8 ? 1 : 0;
  const score      = rsi1hScore + drop1Score;

  // PREMIUM ≥3, BASE =2, WEAK ≤1 — todos entran, el capitalRatio diferencia sizing
  const capitalRatio = score >= 3 ? 1.0 : score >= 2 ? 0.75 : 0.5;
  const conviction   = score >= 3 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW';

  return {
    fires:        true,
    mechanism:    'CIMA',
    score,
    capitalRatio,
    conviction,
    validated:    true,
  };
}

// ─── CIMA legacy (V1 — tests h35-h57) ────────────────────────────────────────

const DROP_MIN_CIMA = 3;

/**
 * Versión V1 — mantiene compatibilidad con tests históricos (h35-h57).
 * No usar en tests nuevos. Usa LupaCima V1 que requiere extremo 1h previo.
 */
export function detectCima(
  signal:        RawSignal,
  drop:          number,
  prev1hExtreme: { rsi: number } | null,
  wickRatio?:    number,
  macdSlope4h?:  number,
  macdSlope1h?:  number,
): DetectResult | null {
  const { dir, m1Rsi, ctx4h } = signal;

  const inZone = dir === 'SHORT'
    ? m1Rsi >= 48 && m1Rsi < 62
    : m1Rsi > 38 && m1Rsi <= 52;
  if (!inZone) return null;

  if (drop < DROP_MIN_CIMA) return null;

  const s1Gate = dir === 'SHORT' ? ctx4h.s1 === 'BEAR' : ctx4h.s1 === 'BULL';
  if (!s1Gate) return null;

  const lupa = evaluateLupaCima({
    rsiPeak:          m1Rsi,
    direction:        dir,
    prev1hExtreme,
    rsi1h:            signal.ctx1h.rsi,
    wickRatio,
    macdHistSlope4h:  macdSlope4h ?? ctx4h.macdHistSlope,
    macdHistSlope1h:  macdSlope1h ?? signal.ctx1h.macdHistSlope,
  });

  return {
    fires:        lupa.enterOnCima,
    mechanism:    'CIMA',
    score:        lupa.score,
    capitalRatio: lupa.capitalRatio,
    conviction:   lupa.conviction,
    validated:    true,
    lupaCima:     lupa,
  };
}
