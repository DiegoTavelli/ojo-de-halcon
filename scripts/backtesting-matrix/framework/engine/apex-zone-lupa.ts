/**
 * framework/engine/apex-zone-lupa.ts
 *
 * Score Lupa para CIMA (ZONE) — Score V2 validado OOS 2024-06-01 → 2026-06.
 *
 * Reglas CIMA Score V2 (16 símbolos, n=36440 base):
 *   rsi1hNorm ≤40 → +3 | ≤45 → +2 | ≤50 → +1 | >50 → 0
 *   effectiveDrop ≥8pp → +1
 *   shape1h W_BOTTOM        → +1  (1h consolidando → entrada limpia)
 *   shape1h FAILURE_SWING   → +1  (agotamiento real en 1h)
 *   shape1h ASCENDING_VALS  → −1  (1h alcista → CIMA en contra de marea)
 *   shape1h V_BOTTOM        → −1  (1h en recuperación fuerte)
 *   shape1h DESCENDING_PEAKS→ −1  (1h distribución activa)
 *   shape15m V_BOTTOM       → −1  (pico 15m poco confiable)
 *
 * Resultados validados gate ≥3:
 *   WR 67.5%  n=17013  cov=47%   (+5.9pp vs base 61.5%)
 *   WR 72.0%  n=7547   gate≥4
 *   WR 77.3%  n=1740   gate≥5
 *
 * M1A no usa este archivo — su gate es anchorFired (ver gates.ts).
 */

import type { ShapeType } from '../indicators/rsi-shape/shape-classifier';
import type { Trajectory } from '../indicators/rsi-shape/trajectory';

export interface ShapeContext {
  shape15m: ShapeType;
  traj15m:  Trajectory;
  shape1h:  ShapeType;
  traj1h:   Trajectory;
  ci1h:     number;
}

export interface ZoneLupaResult {
  score:     number;
  breakdown: string;
  gate:      boolean;
  threshold: number;
}

const ZONE_THRESHOLD = 3;

export function computeZoneLupa(
  rsi1h:         number,
  effectiveDrop: number,
  dir:           'SHORT' | 'LONG',
  shapeCtx:      ShapeContext,
): ZoneLupaResult {

  const parts: string[] = [];
  let score = 0;

  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsiScore = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
  score += rsiScore;
  parts.push(`rsi1h(${norm.toFixed(0)})=${rsiScore}`);

  const dropScore = effectiveDrop >= 8 ? 1 : 0;
  score += dropScore;
  if (dropScore) parts.push(`drop=${dropScore}`);

  let shape1hMod = 0;
  if (shapeCtx.shape1h === 'W_BOTTOM')          shape1hMod = +1;
  if (shapeCtx.shape1h === 'FAILURE_SWING')     shape1hMod = +1;
  if (shapeCtx.shape1h === 'ASCENDING_VALLEYS') shape1hMod = -1;
  if (shapeCtx.shape1h === 'V_BOTTOM')          shape1hMod = -1;
  if (shapeCtx.shape1h === 'DESCENDING_PEAKS')  shape1hMod = -1;
  score += shape1hMod;
  if (shape1hMod) parts.push(`shape1h(${shapeCtx.shape1h})=${shape1hMod}`);

  const shape15mMod = shapeCtx.shape15m === 'V_BOTTOM' ? -1 : 0;
  score += shape15mMod;
  if (shape15mMod) parts.push(`shape15m(V_BOTTOM)=${shape15mMod}`);

  return {
    score,
    breakdown: parts.join(' | '),
    gate:      score >= ZONE_THRESHOLD,
    threshold: ZONE_THRESHOLD,
  };
}
