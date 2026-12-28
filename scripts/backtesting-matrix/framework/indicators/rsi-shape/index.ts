/**
 * framework/indicators/rsi-shape/index.ts
 *
 * Re-exports del módulo RSI Shape Recognition.
 *
 * Uso recomendado desde tests y motor:
 *
 *   import { computeRsiShapeContext } from '../indicators/rsi-shape';
 *   import type { RsiShapeContext }   from '../indicators/rsi-shape';
 *
 * Para uso avanzado (acceso directo a sub-módulos):
 *
 *   import { computeZigZagRsi }      from '../indicators/rsi-shape/zigzag';
 *   import { buildTrajectoryTimeline } from '../indicators/rsi-shape/trajectory';
 */

// ── Función principal y tipo central ──────────────────────────────────────────
export { computeRsiShapeContext }    from './context';
export type { RsiShapeContext, ShapeContextOptions } from './context';

// ── Tipos re-exportados desde context.ts ──────────────────────────────────────
export type {
  Trajectory, TrajectoryConfidence, TrajectoryPoint,
  MovementPhase, RsiMovement,
  PivotToken, TokenizedPivot, PatternMatch,
  ShapeType, ShapeResult,
  Pivot, PivotType,
} from './context';

// ── Sub-módulos (para uso avanzado o tests unitarios) ─────────────────────────
export { computeZigZagRsi, recentPivots, lastPivotBefore } from './zigzag';
export { buildTrajectoryTimeline, trajectoryAt }            from './trajectory';
export { rsiSlope, rsiMovementProfile, peakVelocityContext } from './velocity';
export { tokenizePivots, matchSequencePattern, recentTokens } from './sequence';
export { classifyRsiShape }                                  from './shape-classifier';
