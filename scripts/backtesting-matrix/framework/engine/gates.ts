/**
 * framework/engine/gates.ts
 *
 * Gates del modelo final IC Matrix — 2026-06-27.
 *
 * Punto único de verdad para los criterios de entrada de M1A y CIMA.
 * Todo test de backtesting debe llamar estas funciones, no reimplementar la lógica.
 *
 * ── M1A ──────────────────────────────────────────────────────────────────────
 * Gate principal: anchorFired === true
 *
 * Tiers por rsi1hNorm (para capitalRatio — no vetan la entrada):
 *   Tier 1: rsi1hNorm ≤ 45   → WR ~74%   (capitalRatio 1.0)
 *   Tier 2: rsi1hNorm 45-50  → WR ~72%   (capitalRatio 0.85)
 *   Tier 3: rsi1hNorm 50-55  → WR ~69%   (capitalRatio 0.70)
 *   Tier 4: rsi1hNorm > 55   → WR ~69%   (capitalRatio 0.55)
 *
 * VAV rescate: anchorFired === false && rsi1hNorm ≤ 40  → WR ~60%  (capitalRatio 0.50)
 * VAV resto:   descartar
 *
 * Validado: 16 símbolos OOS 2024-06-01 → 2026-06, n=36884 ANCHOR
 *
 * ── CIMA ──────────────────────────────────────────────────────────────────────
 * Gate: computeZoneLupa(score) ≥ 3
 * Tier premium: score ≥ 4  → WR 72%  (capitalRatio 1.0)
 * Tier base:    score = 3  → WR 64%  (capitalRatio 0.70)
 *
 * Validado: n=17013 gate≥3, n=7547 gate≥4
 */

import type { RawSignal } from './signal-scanner';
import { computeZoneLupa } from './apex-zone-lupa';
import type { ShapeContext } from './apex-zone-lupa';

// ── M1A ───────────────────────────────────────────────────────────────────────

export type M1ATier = 1 | 2 | 3 | 4 | 'VAV_RESCUE' | 'DISCARD';

export interface M1AGateResult {
  gate:       boolean;       // true = operar
  tier:       M1ATier;
  rsi1hNorm:  number;
  anchorFired: boolean;
}

export function evaluateM1A(sig: RawSignal): M1AGateResult {
  const rsi1h    = (sig.ctx1h as any)?.rsi ?? 50;
  const rsi1hN   = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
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

  return { gate, tier, rsi1hNorm: rsi1hN, anchorFired: isAnchor };
}

// Capital ratio sugerido por tier (para uso futuro en producción)
export const M1A_CAPITAL_RATIO: Record<M1ATier, number> = {
  1:           1.00,
  2:           0.85,
  3:           0.70,
  4:           0.55,
  VAV_RESCUE:  0.50,
  DISCARD:     0.00,
};

// ── CIMA ──────────────────────────────────────────────────────────────────────

export interface CIMAGateResult {
  gate:      boolean;
  score:     number;
  breakdown: string;
  tier:      'PREMIUM' | 'BASE' | 'DISCARD';
}

export function evaluateCIMA(
  sig:       RawSignal,
  shapeCtx:  ShapeContext,
): CIMAGateResult {
  const rsi1h        = (sig.ctx1h as any)?.rsi ?? 50;
  const effectiveDrop = sig.effectiveDrop ?? 0;

  const lupa = computeZoneLupa(rsi1h, effectiveDrop, sig.dir, shapeCtx);

  const gate = lupa.gate;
  const tier = lupa.score >= 4 ? 'PREMIUM'
             : lupa.score >= 3 ? 'BASE'
             : 'DISCARD';

  return { gate, score: lupa.score, breakdown: lupa.breakdown, tier };
}

export const CIMA_CAPITAL_RATIO: Record<CIMAGateResult['tier'], number> = {
  PREMIUM: 1.00,
  BASE:    0.70,
  DISCARD: 0.00,
};
