/**
 * framework/engine/gates.ts
 *
 * Gates del modelo IC Matrix — V3a (junio 2026).
 *
 * Punto único de verdad para criterios de entrada de M1A y CIMA.
 * Todo test de backtesting debe llamar estas funciones, no reimplementar la lógica.
 *
 * ── M1A ──────────────────────────────────────────────────────────────────────
 * Gate principal: anchorFired === true
 *
 * Tiers por rsi1hNorm (para capitalRatio — no vetan la entrada):
 *   Tier 1: rsi1hNorm ≤ 45   → WR ~74%   (capitalRatio 1.0)
 *   Tier 2: rsi1hNorm 45-50  → WR ~72%   (capitalRatio 0.85)
 *   Tier 3: rsi1hNorm 50-55  → WR ~69%   (capitalRatio 0.80)
 *   Tier 4: rsi1hNorm > 55   → WR ~69%   (capitalRatio 0.75)
 *
 * VAV rescate: anchorFired === false && rsi1hNorm ≤ 40  → WR ~60%  (capitalRatio 0.50)
 * VAV resto:   descartar
 *
 * ── CIMA V3a ─────────────────────────────────────────────────────────────────
 * Gate: score ≥ 3
 * Score:
 *   rsi1hNorm ≤45 → +2 | ≤50 → +1
 *   drop ≥8pp     → +1
 *   lower-high 1h → +1  (pico actual RSI < pico previo — prevPeakRsi1h)
 *
 * Tiers (h70b OOS 16 syms):
 *   score ≥4 PREMIUM  WR 72.2%  EV 0.588  capitalRatio 1.00
 *   score =3 BASE     WR 65.5%  EV 0.442  capitalRatio 0.70
 *   score <3 DISCARD
 */

import type { RawSignal } from './signal-scanner';
import { computeCimaLupa } from './cima-lupa';

// ── M1A ───────────────────────────────────────────────────────────────────────

export type M1ATier = 1 | 2 | 3 | 4 | 'VAV_RESCUE' | 'DISCARD';

export interface M1AGateResult {
  gate:        boolean;
  tier:        M1ATier;
  rsi1hNorm:   number;
  anchorFired: boolean;
}

export function evaluateM1A(sig: RawSignal): M1AGateResult {
  const rsi1h  = (sig.ctx1h as any)?.rsi ?? 50;
  const rsi1hN = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const isAnchor = sig.anchorFired;

  let tier: M1ATier;
  let gate: boolean;

  if (isAnchor) {
    gate = true;
    tier = rsi1hN <= 45 ? 1
         : rsi1hN <= 50 ? 2
         : rsi1hN <= 55 ? 3
         : 4;
  } else if (rsi1hN <= 40) {
    gate = true;
    tier = 'VAV_RESCUE';
  } else {
    gate = false;
    tier = 'DISCARD';
  }

  // Gate OB <0.5% — h40: sin este gate el WR OOS baja de 85% a 72%.
  if (gate && sig.obDistPct !== undefined && sig.obDistPct < 0.5) {
    gate = false;
    tier = 'DISCARD';
  }

  return { gate, tier, rsi1hNorm: rsi1hN, anchorFired: isAnchor };
}

export const M1A_CAPITAL_RATIO: Record<M1ATier, number> = {
  1:          1.00,
  2:          0.85,
  3:          0.80,
  4:          0.75,
  VAV_RESCUE: 0.50,
  DISCARD:    0.00,
};

// ── CIMA V3a ──────────────────────────────────────────────────────────────────

export interface CIMAGateResult {
  gate:      boolean;
  score:     number;
  breakdown: string;
  tier:      'PREMIUM' | 'BASE' | 'DISCARD';
}

/**
 * @param sig            Señal cruda del scanner
 * @param prevPeakRsi1h  RSI del pico previo en 1h (de computeRsiShapeContext).
 *                       Null/undefined = sin datos de lower-high (no suma ni resta).
 */
export function evaluateCIMA(
  sig:            RawSignal,
  prevPeakRsi1h?: number | null,
): CIMAGateResult {
  // ANCHOR gate — VAV CIMA (drop en 1 vela) descartado: WR≈53% OOS (h80 v2)
  if (!sig.anchorFired) {
    return { gate: false, score: 0, breakdown: 'VAV_REJECTED', tier: 'DISCARD' };
  }

  // Gate slope RSI 1h — h39: +7-11pp OOS vs entradas contra-tendencia 1h.
  if (sig.cimaSlopeOk === false) {
    return { gate: false, score: 0, breakdown: 'SLOPE_REJECTED', tier: 'DISCARD' };
  }

  const rsi1h         = (sig.ctx1h as any)?.rsi ?? 50;
  const effectiveDrop = sig.effectiveDrop ?? 0;

  const lupa = computeCimaLupa(rsi1h, effectiveDrop, sig.dir, prevPeakRsi1h);

  const tier: CIMAGateResult['tier'] =
    lupa.score >= 4 ? 'PREMIUM' :
    lupa.score === 3 ? 'BASE' :
    'DISCARD';

  return {
    gate:      lupa.score >= 3,
    score:     lupa.score,
    breakdown: lupa.breakdown,
    tier,
  };
}

export const CIMA_CAPITAL_RATIO: Record<CIMAGateResult['tier'], number> = {
  PREMIUM: 1.00,
  BASE:    0.70,
  DISCARD: 0.00,
};
