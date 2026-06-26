/**
 * framework/indicators/rsi-shape/sequence.ts
 *
 * Tokenización de secuencias de pivotes RSI.
 *
 * Cada pivote se clasifica respecto al pivote previo del mismo tipo:
 *   HP = Higher Peak   (pico más alto que el anterior)
 *   LP = Lower Peak    (pico más bajo que el anterior)
 *   HV = Higher Valley (valle más alto que el anterior)
 *   LV = Lower Valley  (valle más bajo que el anterior)
 *
 * Esta secuencia describe el estado del momentum RSI como un lenguaje discreto.
 * Permite detectar patrones de distribución, acumulación, continuation.
 *
 * Patrones bearish (útiles para SHORT):
 *   ['LP']       → Failure Swing básico
 *   ['LP','LV']  → Bearish continuation
 *   ['LP','LP']  → Double failure
 *   ['HP','LP']  → M-Top
 *
 * Patrones bullish (adversos para SHORT):
 *   ['HV']       → Primer rebote
 *   ['HV','HP']  → Bullish continuation
 *   ['LV','HV']  → W-Bottom recovery
 *
 * Ref: Thomas Bulkowski (thepatternsite.com), "Failure Swing" statistics.
 */

import type { Pivot } from './zigzag';

export type PivotToken = 'HP' | 'LP' | 'HV' | 'LV';

export interface TokenizedPivot {
  token:  PivotToken;
  pivot:  Pivot;
}

/**
 * Tokeniza una secuencia de pivotes.
 * Cada pivote se compara con el pivote previo del mismo tipo.
 *
 * @param pivots     Array de pivotes (output de computeZigZagRsi)
 * @param minDelta   Delta mínimo de RSI para considerar "más alto/bajo". Default: 2.0
 *                   Valores < minDelta se tratan como "igual al anterior" (mismo token que HP/HV)
 */
export function tokenizePivots(pivots: Pivot[], minDelta: number = 2.0): TokenizedPivot[] {
  const result: TokenizedPivot[] = [];

  for (let i = 0; i < pivots.length; i++) {
    const curr = pivots[i];

    // Buscar el pivote previo del mismo tipo
    const prevSameType = [...pivots.slice(0, i)].reverse().find(p => p.type === curr.type);
    if (!prevSameType) continue;

    const delta = curr.rsi - prevSameType.rsi;

    let token: PivotToken;
    if (curr.type === 'PEAK') {
      token = delta > minDelta ? 'HP' : delta < -minDelta ? 'LP' : 'HP';
    } else {
      token = delta > minDelta ? 'HV' : delta < -minDelta ? 'LV' : 'HV';
    }

    result.push({ token, pivot: curr });
  }

  return result;
}

// ─── Definiciones de patrones ─────────────────────────────────────────────────

interface PatternDef {
  direction:  'SHORT' | 'LONG';
  confidence: number;  // 0-1, estimación de WR basada en literatura
  name:       string;
}

const PATTERN_LIBRARY: Record<string, PatternDef> = {
  // ── Bearish (SHORT) ──
  'LP':          { direction: 'SHORT', confidence: 0.70, name: 'Failure Swing' },
  'LP,LV':       { direction: 'SHORT', confidence: 0.80, name: 'Bearish Continuation' },
  'LP,LP':       { direction: 'SHORT', confidence: 0.82, name: 'Double Failure' },
  'HP,LP':       { direction: 'SHORT', confidence: 0.78, name: 'M-Top' },
  'LP,LP,LV':    { direction: 'SHORT', confidence: 0.87, name: 'Classic Distribution' },
  'HP,LP,LV':    { direction: 'SHORT', confidence: 0.85, name: 'Peak-Fail-Break' },
  // ── Bullish (LONG / adverso para SHORT) ──
  'HV':          { direction: 'LONG',  confidence: 0.65, name: 'First Bounce' },
  'HV,HP':       { direction: 'LONG',  confidence: 0.75, name: 'Bullish Continuation' },
  'LV,HV':       { direction: 'LONG',  confidence: 0.78, name: 'W-Bottom Recovery' },
  'HV,HP,HV':    { direction: 'LONG',  confidence: 0.82, name: 'Triple Bullish' },
};

export interface PatternMatch {
  pattern:    string;
  name:       string;
  direction:  'SHORT' | 'LONG';
  confidence: number;
  tokenCount: number;  // cuántos tokens del patrón matchearon
}

/**
 * Busca el mejor patrón que matchee el final de la secuencia tokenizada.
 * Prioriza patrones más largos (mayor especificidad).
 *
 * @param tokenized  Output de tokenizePivots
 * @param maxTokens  Cuántos tokens recientes considerar. Default: 3
 */
export function matchSequencePattern(
  tokenized: TokenizedPivot[],
  maxTokens: number = 3,
): PatternMatch | null {

  for (let len = Math.min(maxTokens, tokenized.length); len >= 1; len--) {
    const sub = tokenized.slice(-len).map(t => t.token).join(',');
    const def = PATTERN_LIBRARY[sub];
    if (def) {
      return { pattern: sub, tokenCount: len, ...def };
    }
  }
  return null;
}

/**
 * Tokens de los últimos N pivotes antes de un bar dado.
 * Conveniente para obtener el contexto local de secuencia en una señal.
 */
export function recentTokens(
  tokenized: TokenizedPivot[],
  beforeBar: number,
  n: number = 4,
): PivotToken[] {
  return tokenized
    .filter(t => t.pivot.bar < beforeBar)
    .slice(-n)
    .map(t => t.token);
}
