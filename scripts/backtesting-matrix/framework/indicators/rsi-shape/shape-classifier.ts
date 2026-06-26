/**
 * framework/indicators/rsi-shape/shape-classifier.ts
 *
 * Clasificador de formas globales del RSI a partir de secuencias de pivotes.
 *
 * Formas detectadas:
 *   M_TOP          → Doble pico (distribución) — adverso para LONG, ideal para SHORT
 *   V_BOTTOM       → Rebote en V desde oversold — trampa para SHORT
 *   W_BOTTOM       → Doble mínimo (acumulación) — adverso para SHORT
 *   DESCENDING_PEAKS  → Picos decrecientes (momentum bajista) — ideal para SHORT
 *   ASCENDING_VALLEYS → Valles crecientes (momentum alcista) — adverso para SHORT
 *   FAILURE_SWING  → Peak→valley→lower peak (ya implementado en IC Matrix)
 *   UNDEFINED      → Sin patrón claro con los datos disponibles
 *
 * Ref: Bulkowski (thepatternsite.com), Wilder RSI original (1978).
 */

import type { Pivot } from './zigzag';

export type ShapeType =
  | 'M_TOP'
  | 'V_BOTTOM'
  | 'W_BOTTOM'
  | 'DESCENDING_PEAKS'
  | 'ASCENDING_VALLEYS'
  | 'FAILURE_SWING'
  | 'UNDEFINED';

export interface ShapeResult {
  shape:  ShapeType;
  detail: string;     // descripción corta de por qué se clasificó así
}

// ─── Detectores individuales ─────────────────────────────────────────────────

/** M-Top: peak1 → valley → peak2 (peak2 <= peak1 + 3) */
function detectMTop(p1: Pivot, mid: Pivot, p2: Pivot): boolean {
  return (
    p1.type  === 'PEAK'   &&
    mid.type === 'VALLEY' &&
    p2.type  === 'PEAK'   &&
    p2.rsi   <= p1.rsi + 3 &&   // segundo pico no supera al primero
    mid.rsi  <= p1.rsi - 5      // el valle entre ellos baja al menos 5pp
  );
}

/** W-Bottom: valley1 → peak → valley2 (valley2 >= valley1 - 3) */
function detectWBottom(p1: Pivot, mid: Pivot, p2: Pivot): boolean {
  return (
    p1.type  === 'VALLEY' &&
    mid.type === 'PEAK'   &&
    p2.type  === 'VALLEY' &&
    p2.rsi   >= p1.rsi - 3 &&   // segundo valle no baja más que el primero
    mid.rsi  >= p1.rsi + 5      // el pico entre ellos sube al menos 5pp
  );
}

/** Failure Swing: p1.PEAK → mid.VALLEY → p2.PEAK (p2.rsi < p1.rsi - 2) */
function detectFailureSwing(p1: Pivot, mid: Pivot, p2: Pivot): boolean {
  return (
    p1.type  === 'PEAK'   &&
    mid.type === 'VALLEY' &&
    p2.type  === 'PEAK'   &&
    p2.rsi   < p1.rsi - 2   // segundo pico explícitamente más bajo
  );
}

/** V-Bottom: un solo valley profundo (< 35) con recuperación rápida (≥15pp en ≤5 barras) */
function detectVBottom(pivots: Pivot[], valleyIdx: number): boolean {
  const valley = pivots[valleyIdx];
  if (valley.type !== 'VALLEY' || valley.rsi > 35) return false;

  const nextPeak = pivots.slice(valleyIdx + 1).find(p => p.type === 'PEAK');
  if (!nextPeak) return false;

  const barsToRecover = nextPeak.bar - valley.bar;
  const rsiRecover    = nextPeak.rsi - valley.rsi;
  return barsToRecover <= 5 && rsiRecover >= 15;
}

/** Descending Peaks: 2+ picos consecutivos decrecientes (diferencia > 2pp cada uno) */
function detectDescendingPeaks(peaks: Pivot[], minCount: number = 2): boolean {
  if (peaks.length < minCount) return false;
  const recent = peaks.slice(-minCount);
  for (let i = 1; i < recent.length; i++) {
    if (recent[i].rsi >= recent[i - 1].rsi - 2) return false;
  }
  return true;
}

/** Ascending Valleys: 2+ valles consecutivos crecientes (diferencia > 2pp cada uno) */
function detectAscendingValleys(valleys: Pivot[], minCount: number = 2): boolean {
  if (valleys.length < minCount) return false;
  const recent = valleys.slice(-minCount);
  for (let i = 1; i < recent.length; i++) {
    if (recent[i].rsi <= recent[i - 1].rsi + 2) return false;
  }
  return true;
}

// ─── Clasificador principal ──────────────────────────────────────────────────

/**
 * Clasifica la forma global del RSI usando los últimos N pivotes.
 *
 * Orden de prioridad:
 *   1. Failure Swing (más específico — lo que busca el IC Matrix)
 *   2. M-Top / W-Bottom (formas de 3 pivotes)
 *   3. V-Bottom (forma de emergencia — valley profundo reciente)
 *   4. Descending Peaks / Ascending Valleys (tendencias de momentum)
 *   5. UNDEFINED
 *
 * @param pivots    Array completo de pivotes ZigZag hasta el punto de análisis
 * @param beforeBar Bar de referencia — solo considera pivotes anteriores a este
 * @param lastN     Cuántos pivotes recientes analizar. Default: 5
 */
export function classifyRsiShape(
  pivots:    Pivot[],
  beforeBar: number,
  lastN:     number = 5,
): ShapeResult {

  const recent  = pivots.filter(p => p.bar < beforeBar).slice(-lastN);
  const peaks   = recent.filter(p => p.type === 'PEAK');
  const valleys = recent.filter(p => p.type === 'VALLEY');

  // ── Failure Swing (3 pivotes: peak → valley → lower peak) ──
  if (recent.length >= 3) {
    const [p1, p2, p3] = recent.slice(-3);
    if (detectFailureSwing(p1, p2, p3)) {
      return {
        shape:  'FAILURE_SWING',
        detail: `peak=${p1.rsi.toFixed(1)} → valley=${p2.rsi.toFixed(1)} → lower_peak=${p3.rsi.toFixed(1)}`,
      };
    }
    if (detectMTop(p1, p2, p3)) {
      return {
        shape:  'M_TOP',
        detail: `peak1=${p1.rsi.toFixed(1)} valley=${p2.rsi.toFixed(1)} peak2=${p3.rsi.toFixed(1)}`,
      };
    }
    if (detectWBottom(p1, p2, p3)) {
      return {
        shape:  'W_BOTTOM',
        detail: `valley1=${p1.rsi.toFixed(1)} peak=${p2.rsi.toFixed(1)} valley2=${p3.rsi.toFixed(1)}`,
      };
    }
  }

  // ── V-Bottom (buscar en últimos valles) ──
  const lastValleyIdx = recent.length - 1 - [...recent].reverse().findIndex(p => p.type === 'VALLEY');
  if (lastValleyIdx >= 0 && lastValleyIdx < recent.length) {
    const globalLastValleyIdx = pivots.findIndex(p => p.bar === recent[lastValleyIdx]?.bar);
    if (globalLastValleyIdx >= 0 && detectVBottom(pivots, globalLastValleyIdx)) {
      return {
        shape:  'V_BOTTOM',
        detail: `valley=${pivots[globalLastValleyIdx].rsi.toFixed(1)} (rebote rápido desde oversold)`,
      };
    }
  }

  // ── Descending Peaks / Ascending Valleys (tendencias) ──
  if (detectDescendingPeaks(peaks)) {
    const rsiSeq = peaks.slice(-2).map(p => p.rsi.toFixed(1)).join(' → ');
    return { shape: 'DESCENDING_PEAKS', detail: `picos: ${rsiSeq}` };
  }
  if (detectAscendingValleys(valleys)) {
    const rsiSeq = valleys.slice(-2).map(p => p.rsi.toFixed(1)).join(' → ');
    return { shape: 'ASCENDING_VALLEYS', detail: `valles: ${rsiSeq}` };
  }

  return { shape: 'UNDEFINED', detail: `pivotes recientes: ${recent.length}` };
}
