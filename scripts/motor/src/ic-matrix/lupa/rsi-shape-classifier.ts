/**
 * rsi-shape-classifier.ts
 *
 * Clasificación de formas globales del RSI para IC Matrix — producción.
 * Extraído del framework de backtesting (indicators/rsi-shape).
 *
 * Formas que impactan el CIMA Score V2:
 *   FAILURE_SWING   → +1 (agotamiento real de momentum)
 *   W_BOTTOM        → +1 (acumulación en 1h — SHORT en zona media sólido)
 *   ASCENDING_VALS  → −1 (momentum alcista en 1h — adverso para SHORT)
 *   V_BOTTOM        → −1 (rebote rápido — pico frágil)
 *   DESCENDING_PEAKS→ −1 (distribución activa — ya capturado en rsi1h pero refuerza)
 *   M_TOP / UNDEFINED → 0 (neutro)
 */

export type ShapeType =
  | 'M_TOP'
  | 'V_BOTTOM'
  | 'W_BOTTOM'
  | 'DESCENDING_PEAKS'
  | 'ASCENDING_VALLEYS'
  | 'FAILURE_SWING'
  | 'UNDEFINED';

interface Pivot {
  type: 'PEAK' | 'VALLEY';
  rsi: number;
  bar: number;
}

function computeZigZagRsi(
  rsiSeries: number[],
  minReversal = 5.0,
  minBars = 2,
): Pivot[] {
  const pivots: Pivot[] = [];
  let state: 'UP' | 'DOWN' | 'INIT' = 'INIT';
  let extremeRsi = NaN;
  let extremeBar = -1;

  for (let i = 0; i < rsiSeries.length; i++) {
    const rsi = rsiSeries[i];
    if (isNaN(rsi)) continue;
    if (state === 'INIT') { extremeRsi = rsi; extremeBar = i; state = 'UP'; continue; }
    if (state === 'UP') {
      if (rsi > extremeRsi) { extremeRsi = rsi; extremeBar = i; }
      else if (rsi < extremeRsi - minReversal && i - extremeBar >= minBars) {
        pivots.push({ type: 'PEAK', rsi: extremeRsi, bar: extremeBar });
        state = 'DOWN'; extremeRsi = rsi; extremeBar = i;
      }
    } else {
      if (rsi < extremeRsi) { extremeRsi = rsi; extremeBar = i; }
      else if (rsi > extremeRsi + minReversal && i - extremeBar >= minBars) {
        pivots.push({ type: 'VALLEY', rsi: extremeRsi, bar: extremeBar });
        state = 'UP'; extremeRsi = rsi; extremeBar = i;
      }
    }
  }
  return pivots;
}

function classifyShape(pivots: Pivot[], lastN = 5): ShapeType {
  const recent = pivots.slice(-lastN);
  const peaks   = recent.filter(p => p.type === 'PEAK');
  const valleys = recent.filter(p => p.type === 'VALLEY');

  if (recent.length >= 3) {
    const [p1, p2, p3] = recent.slice(-3);
    // Failure Swing: PEAK → VALLEY → lower PEAK
    if (p1.type === 'PEAK' && p2.type === 'VALLEY' && p3.type === 'PEAK' && p3.rsi < p1.rsi - 2)
      return 'FAILURE_SWING';
    // M-Top: PEAK → VALLEY → PEAK (no lower than failure swing)
    if (p1.type === 'PEAK' && p2.type === 'VALLEY' && p3.type === 'PEAK'
        && p3.rsi <= p1.rsi + 3 && p2.rsi <= p1.rsi - 5)
      return 'M_TOP';
    // W-Bottom: VALLEY → PEAK → VALLEY
    if (p1.type === 'VALLEY' && p2.type === 'PEAK' && p3.type === 'VALLEY'
        && p3.rsi >= p1.rsi - 3 && p2.rsi >= p1.rsi + 5)
      return 'W_BOTTOM';
  }

  // V-Bottom: un valley profundo (<35) con recuperación rápida (≥15pp en ≤5 barras)
  const lastV = [...recent].reverse().find(p => p.type === 'VALLEY');
  if (lastV && lastV.rsi <= 35) {
    const vIdx = pivots.findIndex(p => p.bar === lastV.bar);
    const nextPeak = vIdx >= 0 ? pivots.slice(vIdx + 1).find(p => p.type === 'PEAK') : undefined;
    if (nextPeak && nextPeak.bar - lastV.bar <= 5 && nextPeak.rsi - lastV.rsi >= 15)
      return 'V_BOTTOM';
  }

  // Descending Peaks / Ascending Valleys
  if (peaks.length >= 2) {
    const [pa, pb] = peaks.slice(-2);
    if (pb.rsi < pa.rsi - 2) return 'DESCENDING_PEAKS';
  }
  if (valleys.length >= 2) {
    const [va, vb] = valleys.slice(-2);
    if (vb.rsi > va.rsi + 2) return 'ASCENDING_VALLEYS';
  }

  return 'UNDEFINED';
}

/**
 * Computa la forma del RSI 1h a partir de una serie RSI ya calculada.
 * Parámetros del backtesting: minReversal=5.0, minBars=2, lastN=5.
 */
export function computeShape1h(rsi1hArr: number[]): ShapeType {
  if (rsi1hArr.length < 20) return 'UNDEFINED';
  const pivots = computeZigZagRsi(rsi1hArr, 5.0, 2);
  return classifyShape(pivots, 5);
}

/**
 * Retorna el RSI del pico previo en la serie 1h (zigzag, minReversal=4pp).
 * Null si no hay pivote PEAK anterior suficiente.
 * Usado en CIMA Score V3a: lower-high → +1 punto.
 */
export function getPrevPeakRsi1h(rsi1hArr: number[]): number | null {
  if (rsi1hArr.length < 10) return null;
  const pivots = computeZigZagRsi(rsi1hArr, 4.0, 3);
  // El último pivote es el pico actual; buscamos el anterior PEAK
  const peaks = pivots.filter(p => p.type === 'PEAK');
  if (peaks.length < 2) return null;
  return peaks[peaks.length - 2].rsi;
}
