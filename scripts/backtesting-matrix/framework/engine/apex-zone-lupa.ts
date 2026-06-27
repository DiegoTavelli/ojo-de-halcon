/**
 * framework/engine/apex-zone-lupa.ts
 *
 * Scores Lupa separados para APEX (ex-M1A) y ZONE (ex-CIMA).
 *
 * NO modifica lupaScoreV3 existente — ese sigue siendo el score productivo
 * hasta que validemos estos en backtesting y decidamos migrar.
 *
 * Hallazgos que motivan la separación (validados en 16 símbolos OOS):
 *
 *   APEX (RSI ≥60 peak + failure swing):
 *     - RSI 1h bajo (extreme <45 norm) → +8pp
 *     - CI 1h trending (<38.2)         → −4.7pp
 *     - Shape 1h V_BOTTOM              → −8pp  (1h en recuperación fuerte → no shortear)
 *     - Shape 1h DESCENDING_PEAKS      → +4.7pp (1h confirmando momentum bajista)
 *     - Shape 15m V_BOTTOM             → −5.8pp (pico poco confiable)
 *     - Shape 15m W_BOTTOM             → +2.4pp (techo de rebote → SHORT válido)
 *
 *   ZONE (RSI [48,62) peak + contexto BEAR stale):
 *     - Shape 1h ASCENDING_VALLEYS     → −9pp   (1h bullish → ZONE en contra de marea)
 *     - Shape 1h W_BOTTOM              → +5.5pp (1h consolidando → buena zona de entrada)
 *     - Shape 15m V_BOTTOM             → −3pp   (leve)
 *     - Shape 1h no discrimina mucho más allá de eso
 */

import type { ShapeType } from '../indicators/rsi-shape/shape-classifier';
import type { Trajectory } from '../indicators/rsi-shape/trajectory';
import type { SignalFeatures } from './feature-extractor';

// ─── Tipos ─────────────────────────────────────────────────────────────────────

export interface ShapeContext {
  shape15m: ShapeType;
  traj15m:  Trajectory;
  shape1h:  ShapeType;
  traj1h:   Trajectory;
  ci1h:     number;
}

export interface ApexLupaResult {
  score:       number;   // 0-17 aprox
  breakdown:   string;   // debug: qué sumó qué
  gate:        boolean;  // score ≥ threshold
  threshold:   number;
}

export interface ZoneLupaResult {
  score:       number;   // 0-8 aprox
  breakdown:   string;
  gate:        boolean;
  threshold:   number;
}

// ─── APEX Lupa ─────────────────────────────────────────────────────────────────

const APEX_THRESHOLD = 7;

/**
 * Score Lupa para señales APEX (ex-M1A).
 *
 * Base: lupaScoreV1 (0-8) del motor productivo — no se toca.
 * Adicional: modificadores validados en OOS que el V3 no capturaba.
 */
export function computeApexLupa(
  features:    SignalFeatures,
  shapeCtx:    ShapeContext,
  dir:         'SHORT' | 'LONG' = 'SHORT',
): ApexLupaResult {

  const parts: string[] = [];
  let score = features.lupaScoreV1;
  parts.push(`base=${score}`);

  // ── Componentes del V3 que se mantienen ──────────────────────────────────
  // slope
  const slopeScore = features.rsiSlope3 > 4 ? 2 : features.rsiSlope3 > 2 ? 1 : 0;
  score += slopeScore;
  if (slopeScore) parts.push(`slope=${slopeScore}`);

  // wick (el predictor más fuerte del V3)
  const wickScore = features.wickRatio < 0.20 ? 3 : features.wickRatio < 0.35 ? 1 : 0;
  score += wickScore;
  if (wickScore) parts.push(`wick=${wickScore}`);

  // macd combo A: ambos slopes negativos
  const macdA = features.macdComboA;
  score += macdA;
  if (macdA) parts.push(`macdA=${macdA}`);

  // peak flip penalty
  const penalty = features.peakCount >= 4 && features.barsSinceFlip4h > 8 ? -1 : 0;
  score += penalty;
  if (penalty) parts.push(`peakPenalty=${penalty}`);

  // ── Nuevo: RSI 1h como score continuo (antes era solo un gate binario) ──
  // norm SHORT = rsi1h crudo (<45 = oversold → divergencia con peak 15m = buena señal)
  // norm LONG  = 100 - rsi1h (>55 = equivalente a oversold en LONG)
  const rsi1hNorm  = dir === 'SHORT' ? features.rsi1h : 100 - features.rsi1h;
  const rsi1hScore = rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 55 ? 1 : 0;
  score += rsi1hScore;
  if (rsi1hScore) parts.push(`rsi1h=${rsi1hScore}`);

  // ── Nuevo: RSI 4h directional (antes ya estaba pero solo binario) ──
  const rsi4hScore = features.rsi4hDirectional >= 65 ? 1 : 0;
  score += rsi4hScore;
  if (rsi4hScore) parts.push(`rsi4h=${rsi4hScore}`);

  // ── Nuevo: CI 1h — trending puro es malo para APEX ───────────────────────
  const ciPenalty = (!isNaN(shapeCtx.ci1h) && shapeCtx.ci1h < 38.2) ? -1 : 0;
  score += ciPenalty;
  if (ciPenalty) parts.push(`ciTrend=${ciPenalty}`);

  // ── Nuevo: Shape 1h ────────────────────────────────────────────────────────
  let shape1hMod = 0;
  if (shapeCtx.shape1h === 'DESCENDING_PEAKS') shape1hMod = +1;
  if (shapeCtx.shape1h === 'V_BOTTOM')         shape1hMod = -1;
  // W_BOTTOM_1h también positivo para APEX (aunque leve)
  if (shapeCtx.shape1h === 'W_BOTTOM')          shape1hMod = +1;
  score += shape1hMod;
  if (shape1hMod) parts.push(`shape1h(${shapeCtx.shape1h})=${shape1hMod}`);

  // ── Nuevo: trajectory 1h — NEUTRAL es malo para APEX ─────────────────────
  const trajMod = shapeCtx.traj1h === 'NEUTRAL' ? -1 : 0;
  score += trajMod;
  if (trajMod) parts.push(`traj1h=NEUTRAL:${trajMod}`);

  // ── Nuevo: Shape 15m ───────────────────────────────────────────────────────
  let shape15mMod = 0;
  if (shapeCtx.shape15m === 'W_BOTTOM')    shape15mMod = +1;
  if (shapeCtx.shape15m === 'V_BOTTOM')    shape15mMod = -1;
  if (shapeCtx.shape15m === 'DESCENDING_PEAKS') shape15mMod = +1;
  score += shape15mMod;
  if (shape15mMod) parts.push(`shape15m(${shapeCtx.shape15m})=${shape15mMod}`);

  const threshold = APEX_THRESHOLD;
  return {
    score,
    breakdown: parts.join(' | '),
    gate:      score >= threshold,
    threshold,
  };
}

// ─── ZONE Lupa ─────────────────────────────────────────────────────────────────

const ZONE_THRESHOLD = 3;

/**
 * Score Lupa para señales ZONE (ex-CIMA).
 *
 * ZONE no usaba el feature extractor — tenía su propia lógica simple
 * basada en RSI 1h norm + effectiveDrop. Este score la reemplaza
 * incorporando shape context.
 */
export function computeZoneLupa(
  rsi1h:        number,    // RSI 1h en el momento de la señal
  effectiveDrop: number,   // caída RSI desde el pico hasta ahora
  dir:          'SHORT' | 'LONG',
  shapeCtx:     ShapeContext,
): ZoneLupaResult {

  const parts: string[] = [];
  let score = 0;

  // ── RSI 1h norm — el core de ZONE ────────────────────────────────────────
  // Para SHORT: norm = rsi1h (queremos que sea bajo → zona media-baja)
  // Para LONG:  norm = 100 - rsi1h
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsiScore = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
  score += rsiScore;
  parts.push(`rsi1h(${norm.toFixed(0)})=${rsiScore}`);

  // ── Drop confirmado ────────────────────────────────────────────────────────
  const dropScore = effectiveDrop >= 8 ? 1 : 0;
  score += dropScore;
  if (dropScore) parts.push(`drop=${dropScore}`);

  // ── Shape 1h ───────────────────────────────────────────────────────────────
  let shape1hMod = 0;
  if (shapeCtx.shape1h === 'W_BOTTOM')          shape1hMod = +1;  // 1h consolidando → buena zona
  if (shapeCtx.shape1h === 'ASCENDING_VALLEYS') shape1hMod = -1;  // 1h bullish → en contra
  if (shapeCtx.shape1h === 'V_BOTTOM')          shape1hMod = -1;  // 1h en recuperación fuerte
  // V2: failure swing en 1h = agotamiento real; descending peaks = distribución activa
  if (shapeCtx.shape1h === 'FAILURE_SWING')     shape1hMod = +1;
  if (shapeCtx.shape1h === 'DESCENDING_PEAKS')  shape1hMod = -1;
  score += shape1hMod;
  if (shape1hMod) parts.push(`shape1h(${shapeCtx.shape1h})=${shape1hMod}`);

  // ── Shape 15m (leve) ──────────────────────────────────────────────────────
  const shape15mMod = shapeCtx.shape15m === 'V_BOTTOM' ? -1 : 0;
  score += shape15mMod;
  if (shape15mMod) parts.push(`shape15m(V_BOTTOM)=${shape15mMod}`);

  // ── Wick leve para ZONE ───────────────────────────────────────────────────
  // No tenemos wickRatio aquí directamente — se puede agregar si se necesita

  const threshold = ZONE_THRESHOLD;
  return {
    score,
    breakdown: parts.join(' | '),
    gate:      score >= threshold,
    threshold,
  };
}
