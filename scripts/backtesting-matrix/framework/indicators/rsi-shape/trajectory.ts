/**
 * framework/indicators/rsi-shape/trajectory.ts
 *
 * Clasificación de trayectoria RSI: ¿de dónde viene el RSI?
 *
 *   FROM_ABOVE = RSI descendió desde zona overbought (≥overboughtThreshold)
 *   FROM_BELOW = RSI ascendió desde zona oversold (≤oversoldThreshold)
 *   NEUTRAL    = no cruzó zona extrema recientemente (o hace demasiado tiempo)
 *
 * El caso de uso principal: un pico RSI en zona media (48-62) es interpretado
 * diferente según su trayectoria:
 *   FROM_ABOVE → distribución legítima → SHORT válido
 *   FROM_BELOW → recovery bounce → potencialmente inválido
 *
 * Algoritmo: state machine que rastrea la última zona extrema visitada
 * con un contador de barras desde que se salió de esa zona.
 *
 * Ref: "Last Zone Crossing" method, O(1) por barra, sin lookback variable.
 */

export type Trajectory = 'FROM_ABOVE' | 'FROM_BELOW' | 'NEUTRAL';
export type TrajectoryConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

type ExtremeZone = 'OVERBOUGHT' | 'OVERSOLD' | 'NONE';

export interface TrajectoryPoint {
  trajectory:  Trajectory;
  confidence:  TrajectoryConfidence;
  barsAgo:     number;    // velas desde que salió de la zona extrema
  extremeValue: number;   // valor RSI en la zona extrema
}

interface StateMachineState {
  lastExtreme:  ExtremeZone;
  barsAgo:      number;
  extremeValue: number;
}

/**
 * Calcula la trayectoria RSI para cada barra de la serie.
 * Retorna un array paralelo a rsiSeries con el contexto de trayectoria.
 *
 * @param rsiSeries          Array de valores RSI (los NaN se propagan sin cambiar estado)
 * @param overboughtThresh   Umbral superior de zona extrema. Default: 65
 * @param oversoldThresh     Umbral inferior de zona extrema. Default: 35
 * @param maxLookback        Barras máximas que se recuerda la zona (≈ 1 sesión). Default: 25
 */
export function buildTrajectoryTimeline(
  rsiSeries:          number[],
  overboughtThresh:   number = 65,
  oversoldThresh:     number = 35,
  maxLookback:        number = 25,
): TrajectoryPoint[] {

  const result: TrajectoryPoint[] = [];
  const state: StateMachineState = {
    lastExtreme:  'NONE',
    barsAgo:      0,
    extremeValue: NaN,
  };

  let prevRsi = NaN;

  for (const rsi of rsiSeries) {
    if (isNaN(rsi)) {
      result.push({ trajectory: 'NEUTRAL', confidence: 'LOW', barsAgo: 0, extremeValue: NaN });
      prevRsi = rsi;
      continue;
    }

    // Detectar cruce de salida de zonas extremas (barra a barra)
    if (!isNaN(prevRsi)) {
      if (prevRsi >= overboughtThresh && rsi < overboughtThresh) {
        state.lastExtreme  = 'OVERBOUGHT';
        state.barsAgo      = 0;
        state.extremeValue = prevRsi;
      } else if (prevRsi <= oversoldThresh && rsi > oversoldThresh) {
        state.lastExtreme  = 'OVERSOLD';
        state.barsAgo      = 0;
        state.extremeValue = prevRsi;
      } else {
        state.barsAgo++;
      }
    }

    // Clasificar
    let trajectory:  Trajectory          = 'NEUTRAL';
    let confidence:  TrajectoryConfidence = 'LOW';

    if (state.lastExtreme !== 'NONE' && state.barsAgo <= maxLookback) {
      trajectory = state.lastExtreme === 'OVERBOUGHT' ? 'FROM_ABOVE' : 'FROM_BELOW';
      confidence = state.barsAgo <= 5  ? 'HIGH'
                 : state.barsAgo <= 12 ? 'MEDIUM'
                 : 'LOW';
    }

    result.push({
      trajectory,
      confidence,
      barsAgo:      state.barsAgo,
      extremeValue: state.extremeValue,
    });

    prevRsi = rsi;
  }

  return result;
}

/**
 * Versión conveniente: retorna la trayectoria en un bar específico.
 * Más eficiente que buildTrajectoryTimeline cuando solo se necesita un punto.
 */
export function trajectoryAt(
  rsiSeries:        number[],
  bar:              number,
  overboughtThresh: number = 65,
  oversoldThresh:   number = 35,
  maxLookback:      number = 25,
): TrajectoryPoint {
  const timeline = buildTrajectoryTimeline(
    rsiSeries.slice(0, bar + 1),
    overboughtThresh,
    oversoldThresh,
    maxLookback,
  );
  return timeline[timeline.length - 1] ?? { trajectory: 'NEUTRAL', confidence: 'LOW', barsAgo: 0, extremeValue: NaN };
}
