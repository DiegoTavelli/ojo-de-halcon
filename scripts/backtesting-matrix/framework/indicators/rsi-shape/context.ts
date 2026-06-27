/**
 * framework/indicators/rsi-shape/context.ts
 *
 * Punto de entrada principal del módulo RSI Shape Recognition.
 *
 * computeRsiShapeContext() ensambla todos los módulos en un solo objeto
 * que describe el "dibujo" del RSI alrededor de un pico detectado.
 *
 * Esta función es la única que los tests y el motor productivo necesitan importar.
 * Los módulos individuales (zigzag, trajectory, velocity, sequence, shape-classifier)
 * quedan internos — solo se re-exportan sus tipos desde index.ts.
 *
 * Uso típico en un test:
 *   const rsiShape = computeRsiShapeContext(rsiSeries, peakBar, candles);
 *   if (rsiShape.trajectory === 'FROM_BELOW') { ... }
 *
 * Migración a producción:
 *   Importar computeRsiShapeContext en ic-matrix.service.ts
 *   Pasar la serie RSI 15m acumulada y el bar del pico detectado.
 *   El objeto retornado se puede loguear o usar para ajustar el score Lupa.
 */

import type { Candle } from '../index';
import { computeZigZagRsi, recentPivots, lastPivotBefore } from './zigzag';
import { buildTrajectoryTimeline }                          from './trajectory';
import { peakVelocityContext }                              from './velocity';
import { tokenizePivots, matchSequencePattern, recentTokens } from './sequence';
import { classifyRsiShape }                                 from './shape-classifier';

export type { Trajectory, TrajectoryConfidence, TrajectoryPoint } from './trajectory';
export type { MovementPhase, RsiMovement }                        from './velocity';
export type { PivotToken, TokenizedPivot, PatternMatch }          from './sequence';
export type { ShapeType, ShapeResult }                            from './shape-classifier';
export type { Pivot, PivotType }                                  from './zigzag';

import type { Trajectory, TrajectoryConfidence } from './trajectory';
import type { MovementPhase }                    from './velocity';
import type { PivotToken, PatternMatch }         from './sequence';
import type { ShapeType }                        from './shape-classifier';

// ─── Tipo central ─────────────────────────────────────────────────────────────

export interface RsiShapeContext {
  // Trayectoria — ¿de dónde viene el RSI?
  trajectory:           Trajectory;
  trajectoryConfidence: TrajectoryConfidence;
  barsSinceExtreme:     number;       // velas desde que salió de zona overbought/oversold

  // Forma global del RSI
  shape:                ShapeType;
  shapeDetail:          string;

  // Velocidad al llegar al pico
  approachVelocity:     number;       // pts RSI/vela (neg = venía bajando, pos = subiendo)
  dropVelocity:         number;       // pts RSI/vela después del pico
  isRisingApproach:     boolean;      // llegó subiendo ≥ 0.5 pts/vela (recovery signature)
  isFallingApproach:    boolean;      // llegó bajando ≤ -0.3 pts/vela (distribución)
  isDropConfirmed:      boolean;      // drop fuerte confirmado post-pico

  // Secuencia de tokens de los últimos pivotes
  recentTokens:         PivotToken[]; // ej. ['HP', 'LP', 'LV']
  patternMatch:         PatternMatch | null;

  // Número de pivotes disponibles (calidad del análisis)
  pivotCount:           number;

  // ─── Neckline (V1) — Wilder original failure swing ───────────────────────
  // V1 = mínimo RSI entre el pico previo y el pico actual.
  // La entrada correcta según Wilder no es "cayó 5pp" sino "rompió V1".
  // null si no hay pico previo suficientemente cercano.
  neckline:             number | null;   // valor RSI de V1
  necklineDistance:     number | null;   // pts desde el pico actual hasta V1 (cuánto debe caer para romperlo)
  prevPeakRsi:          number | null;   // RSI del pico previo (para calcular LP/HP con contexto)
  prevPeakBarsAgo:      number | null;   // cuántas barras atrás estaba el pico previo
}

// ─── Opciones de configuración ────────────────────────────────────────────────

export interface ShapeContextOptions {
  // ZigZag
  zigzagMinReversal?:   number;   // Default: 4.0 RSI pts
  zigzagMinBars?:       number;   // Default: 3

  // Trajectory state machine
  overboughtThresh?:    number;   // Default: 65
  oversoldThresh?:      number;   // Default: 35
  trajectoryLookback?:  number;   // Default: 25 barras (≈6h en 15m)

  // Velocity
  velocityWindow?:      number;   // Default: 3 barras para el contexto del pico

  // Sequence
  tokenMinDelta?:       number;   // Default: 2.0 RSI pts
  sequenceMaxTokens?:   number;   // Default: 3

  // Shape classifier
  shapeLookbackPivots?: number;   // Default: 5 últimos pivotes
}

// ─── Función principal ────────────────────────────────────────────────────────

/**
 * Computa el contexto completo de forma RSI para un pico detectado.
 *
 * @param rsiSeries  Serie completa de RSI 15m hasta la barra de análisis (incluye peakBar)
 * @param peakBar    Índice del pico RSI en rsiSeries (para M1A/CIMA: el bar del pico detectado)
 * @param options    Overrides de parámetros (todos opcionales)
 */
export function computeRsiShapeContext(
  rsiSeries: number[],
  peakBar:   number,
  options:   ShapeContextOptions = {},
): RsiShapeContext {

  const {
    zigzagMinReversal   = 4.0,
    zigzagMinBars       = 3,
    overboughtThresh    = 65,
    oversoldThresh      = 35,
    trajectoryLookback  = 25,
    velocityWindow      = 3,
    tokenMinDelta       = 2.0,
    sequenceMaxTokens   = 3,
    shapeLookbackPivots = 5,
  } = options;

  // Trabajar solo con la serie hasta el pico (inclusive)
  const seriesUpToPeak = rsiSeries.slice(0, peakBar + 1);

  // ── 1. ZigZag ─────────────────────────────────────────────────────────────
  const pivots = computeZigZagRsi(seriesUpToPeak, zigzagMinReversal, zigzagMinBars);

  // ── 2. Trayectoria ────────────────────────────────────────────────────────
  const trajectoryTimeline = buildTrajectoryTimeline(
    seriesUpToPeak, overboughtThresh, oversoldThresh, trajectoryLookback,
  );
  const traj = trajectoryTimeline[trajectoryTimeline.length - 1] ?? {
    trajectory: 'NEUTRAL' as Trajectory,
    confidence: 'LOW' as TrajectoryConfidence,
    barsAgo: 0,
    extremeValue: NaN,
  };

  // ── 3. Velocidad ──────────────────────────────────────────────────────────
  const velCtx = peakVelocityContext(rsiSeries, peakBar, velocityWindow);

  // ── 4. Secuencia ──────────────────────────────────────────────────────────
  const tokenized   = tokenizePivots(pivots, tokenMinDelta);
  const tokens      = recentTokens(tokenized, peakBar + 1, 4);
  const patternMatch = matchSequencePattern(tokenized, sequenceMaxTokens);

  // ── 5. Forma ──────────────────────────────────────────────────────────────
  const shapeResult = classifyRsiShape(pivots, peakBar + 1, shapeLookbackPivots);

  // ── 6. Neckline (V1) — entrada original de Wilder ─────────────────────────
  // Pico previo = último PEAK antes del peakBar en los pivotes ZigZag.
  // V1 = mínimo RSI entre ese pico previo y el pico actual.
  // Wilder: la entrada es cuando RSI rompe V1, no cuando cae N puntos fijos.
  const prevPeak = [...pivots].reverse().find(p => p.type === 'PEAK' && p.bar < peakBar);
  let neckline:         number | null = null;
  let necklineDistance: number | null = null;
  let prevPeakRsi:      number | null = null;
  let prevPeakBarsAgo:  number | null = null;

  if (prevPeak) {
    prevPeakRsi     = prevPeak.rsi;
    prevPeakBarsAgo = peakBar - prevPeak.bar;
    // V1 = mínimo RSI en el rango (prevPeak.bar, peakBar) exclusivo
    const between = seriesUpToPeak.slice(prevPeak.bar + 1, peakBar);
    const validBetween = between.filter(v => !isNaN(v));
    if (validBetween.length > 0) {
      neckline         = Math.min(...validBetween);
      necklineDistance = rsiSeries[peakBar] - neckline; // cuánto debe caer para romper V1
    }
  }

  return {
    trajectory:           traj.trajectory,
    trajectoryConfidence: traj.confidence,
    barsSinceExtreme:     traj.barsAgo,

    shape:                shapeResult.shape,
    shapeDetail:          shapeResult.detail,

    approachVelocity:     velCtx.approachVelocity,
    dropVelocity:         velCtx.dropVelocity,
    isRisingApproach:     velCtx.isRisingApproach,
    isFallingApproach:    velCtx.isFallingApproach,
    isDropConfirmed:      velCtx.isDropConfirmed,

    recentTokens:         tokens,
    patternMatch,

    pivotCount:           pivots.length,

    neckline,
    necklineDistance,
    prevPeakRsi,
    prevPeakBarsAgo,
  };
}
