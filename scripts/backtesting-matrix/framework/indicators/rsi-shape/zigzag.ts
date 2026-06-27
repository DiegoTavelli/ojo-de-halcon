/**
 * framework/indicators/rsi-shape/zigzag.ts
 *
 * Algoritmo ZigZag aplicado a series de RSI.
 * Convierte la serie continua de RSI en una secuencia discreta de pivotes
 * (picos locales y valles locales), filtrada por un umbral mínimo de reversal.
 *
 * Es la base de todos los módulos de shape recognition:
 *   trayectoria, forma, velocidad, secuencias, divergencia.
 *
 * Ref: jbn/ZigZag (PyPI), LuxAlgo ZigZag documentation.
 */

export type PivotType = 'PEAK' | 'VALLEY';

export interface Pivot {
  type:   PivotType;
  rsi:    number;
  bar:    number;    // índice en la serie RSI original
}

/**
 * Detecta pivotes ZigZag en una serie de RSI.
 *
 * @param rsiSeries  Array de valores RSI (NaN se salta)
 * @param minReversal  Puntos mínimos de RSI para registrar un giro. Default: 4.0
 * @param minBars  Barras mínimas entre pivotes consecutivos. Default: 3
 * @returns  Array de pivotes ordenados por barra ascendente
 */
export function computeZigZagRsi(
  rsiSeries: number[],
  minReversal: number = 4.0,
  minBars:     number = 3,
): Pivot[] {
  const pivots: Pivot[] = [];

  let state: 'UP' | 'DOWN' | 'INIT' = 'INIT';
  let extremeRsi = NaN;
  let extremeBar = -1;

  for (let i = 0; i < rsiSeries.length; i++) {
    const rsi = rsiSeries[i];
    if (isNaN(rsi)) continue;

    if (state === 'INIT') {
      extremeRsi = rsi;
      extremeBar = i;
      state = 'UP';   // estado inicial arbitrario — se corrige en la primera reversal
      continue;
    }

    if (state === 'UP') {
      if (rsi > extremeRsi) {
        extremeRsi = rsi;
        extremeBar = i;
      } else if (rsi < extremeRsi - minReversal && i - extremeBar >= minBars) {
        pivots.push({ type: 'PEAK', rsi: extremeRsi, bar: extremeBar });
        state      = 'DOWN';
        extremeRsi = rsi;
        extremeBar = i;
      }
    } else {
      if (rsi < extremeRsi) {
        extremeRsi = rsi;
        extremeBar = i;
      } else if (rsi > extremeRsi + minReversal && i - extremeBar >= minBars) {
        pivots.push({ type: 'VALLEY', rsi: extremeRsi, bar: extremeBar });
        state      = 'UP';
        extremeRsi = rsi;
        extremeBar = i;
      }
    }
  }

  return pivots;
}

/**
 * Retorna los últimos N pivotes anteriores a un bar dado.
 * Útil para calcular contexto local alrededor de una señal.
 */
export function recentPivots(pivots: Pivot[], beforeBar: number, n: number = 6): Pivot[] {
  return pivots
    .filter(p => p.bar < beforeBar)
    .slice(-n);
}

/**
 * Retorna el pivote más reciente antes de un bar dado, opcionalmente filtrando por tipo.
 */
export function lastPivotBefore(
  pivots: Pivot[],
  beforeBar: number,
  type?: PivotType,
): Pivot | undefined {
  const filtered = pivots.filter(p => p.bar < beforeBar && (!type || p.type === type));
  return filtered[filtered.length - 1];
}
