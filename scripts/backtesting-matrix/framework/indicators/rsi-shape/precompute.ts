/**
 * framework/indicators/rsi-shape/precompute.ts
 *
 * Precomputación eficiente de RSI shapes para backtesting.
 *
 * PROBLEMA QUE RESUELVE:
 *   computeRsiShapeContext() reconstruye el zigzag desde cero para cada señal → O(n) por señal.
 *   Con 3000 señales × 5000 barras = 15M iteraciones por símbolo → tests de 3+ min.
 *
 * SOLUCIÓN:
 *   1. Computar el zigzag UNA SOLA VEZ sobre la serie completa → O(n)
 *   2. Para cada señal en bar i, filtrar los pivotes hasta i → O(k) donde k ≈ 20-50 pivotes
 *   3. Clasificar shape directamente desde esos pivotes → O(1)
 *   Total por símbolo: O(n) + O(m × k)  vs anterior O(m × n)  →  100x más rápido
 *
 * USO:
 *   const idx = buildShapeIndex(rsiSeries, options);
 *   const { shape, trajectory } = idx(barI);  // O(k) — muy rápido
 */

import { computeZigZagRsi }      from './zigzag';
import { buildTrajectoryTimeline } from './trajectory';
import { classifyRsiShape }        from './shape-classifier';
import type { ShapeType }          from './shape-classifier';
import type { Trajectory }         from './trajectory';
import type { Pivot }              from './zigzag';

/** Un pivote clave del patrón detectado, con su posición en la serie. */
export interface ShapePivot {
  barIdx: number;         // índice en la serie de velas 1h (candles1h[barIdx].ts = timestamp)
  rsi:    number;
  type:   'PEAK' | 'VALLEY';
}

export interface ShapeAtBar {
  shape:        ShapeType;
  trajectory:   Trajectory;
  pivotCount:   number;    // cuántos pivotes había disponibles (calidad del análisis)
  /**
   * RSI del último peak confirmado antes de barIdx (vela cerrada).
   * NaN si no hay ningún peak disponible.
   * Usado para detectar pre-DESCENDING_PEAKS: lastPeakRsi < prevPeakRsi = primer peak decreciente.
   */
  lastPeakRsi:  number;
  /**
   * RSI del penúltimo peak confirmado antes de barIdx (vela cerrada).
   * NaN si no hay suficientes peaks.
   */
  prevPeakRsi:  number;
  /**
   * Pivotes que forman el patrón detectado, en orden cronológico.
   * Vacío si shape = UNDEFINED.
   * Cada barIdx → candles1h[barIdx].ts para obtener el timestamp.
   */
  shapePivots:  ShapePivot[];
}

export interface ShapeIndexOptions {
  zigzagMinReversal?:  number;   // Default: 4.0 (15m) o 5.0 (1h)
  zigzagMinBars?:      number;   // Default: 3
  overboughtThresh?:   number;   // Default: 65 (15m) o 60 (1h)
  oversoldThresh?:     number;   // Default: 35 (15m) o 40 (1h)
  trajectoryLookback?: number;   // Default: 25 (15m) o 20 (1h)
  shapeLookbackPivots?: number;  // Default: 5
}

/**
 * Construye un índice de shapes para toda la serie RSI.
 * Retorna una función de lookup O(k) por barra.
 *
 * @param rsiSeries  Serie RSI completa
 * @param options    Parámetros del zigzag y trayectoria
 */
export function buildShapeIndex(
  rsiSeries: number[],
  options:   ShapeIndexOptions = {},
): (barIdx: number) => ShapeAtBar {

  const {
    zigzagMinReversal   = 4.0,
    zigzagMinBars       = 3,
    overboughtThresh    = 65,
    oversoldThresh      = 35,
    trajectoryLookback  = 25,
    shapeLookbackPivots = 5,
  } = options;

  // ── 1. Zigzag completo — UNA SOLA VEZ ────────────────────────────────────
  const allPivots: Pivot[] = computeZigZagRsi(rsiSeries, zigzagMinReversal, zigzagMinBars);

  // ── 2. Trajectory timeline completo — UNA SOLA VEZ ───────────────────────
  const trajTimeline = buildTrajectoryTimeline(
    rsiSeries, overboughtThresh, oversoldThresh, trajectoryLookback,
  );

  // ── 3. Función de lookup por bar ──────────────────────────────────────────
  return function getShapeAtBar(barIdx: number): ShapeAtBar {

    // Pivotes hasta este bar (los más recientes al final).
    // Guard estricto: pivot.bar + zigzagMinBars <= barIdx
    // Un pivot en bar j se confirma cuando el RSI revierte en bar k >= j+minBars.
    // Si k > barIdx, el pivot se incluyó con datos futuros → look-ahead.
    // El guard garantiza que la confirmación ocurrió antes de barIdx.
    const pivotsUntil: Pivot[] = [];
    for (let i = allPivots.length - 1; i >= 0; i--) {
      if (allPivots[i].bar + zigzagMinBars <= barIdx) {
        pivotsUntil.unshift(allPivots[i]);
        if (pivotsUntil.length >= shapeLookbackPivots + 2) break; // suficientes
      }
    }

    // Clasificar shape con los pivotes disponibles
    const shapeResult = classifyRsiShape(pivotsUntil, barIdx, shapeLookbackPivots);

    // Trayectoria: último punto del timeline hasta este bar
    let trajectory: Trajectory = 'NEUTRAL';
    for (let i = trajTimeline.length - 1; i >= 0; i--) {
      if (i <= barIdx) {
        trajectory = trajTimeline[i].trajectory;
        break;
      }
    }

    // Últimos dos peaks confirmados (pivotes tipo 'PEAK' = highs del zigzag)
    const peaks = pivotsUntil.filter(p => p.type === 'PEAK');
    const lastPeakRsi = peaks.length >= 1 ? peaks[peaks.length - 1].rsi : NaN;
    const prevPeakRsi = peaks.length >= 2 ? peaks[peaks.length - 2].rsi : NaN;

    // Pivotes clave que forman el patrón detectado
    const recent   = pivotsUntil.slice(-shapeLookbackPivots);
    const recPeaks = recent.filter(p => p.type === 'PEAK');
    const recValls = recent.filter(p => p.type === 'VALLEY');
    let shapePivots: ShapePivot[] = [];
    const sh = shapeResult.shape;
    if (sh === 'FAILURE_SWING' || sh === 'M_TOP' || sh === 'W_BOTTOM') {
      shapePivots = recent.slice(-3).map(p => ({ barIdx: p.bar, rsi: p.rsi, type: p.type }));
    } else if (sh === 'V_BOTTOM') {
      const lastV = recValls[recValls.length - 1];
      const nextP = lastV ? recent.find(p => p.type === 'PEAK' && p.bar > lastV.bar) : undefined;
      if (lastV) shapePivots.push({ barIdx: lastV.bar, rsi: lastV.rsi, type: 'VALLEY' });
      if (nextP) shapePivots.push({ barIdx: nextP.bar, rsi: nextP.rsi, type: 'PEAK' });
    } else if (sh === 'DESCENDING_PEAKS') {
      shapePivots = recPeaks.slice(-2).map(p => ({ barIdx: p.bar, rsi: p.rsi, type: p.type }));
    } else if (sh === 'ASCENDING_VALLEYS') {
      shapePivots = recValls.slice(-2).map(p => ({ barIdx: p.bar, rsi: p.rsi, type: p.type }));
    }

    return {
      shape:       shapeResult.shape,
      trajectory,
      pivotCount:  pivotsUntil.length,
      lastPeakRsi,
      prevPeakRsi,
      shapePivots,
    };
  };
}
