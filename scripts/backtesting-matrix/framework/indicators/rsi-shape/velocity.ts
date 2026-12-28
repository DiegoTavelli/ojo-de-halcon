/**
 * framework/indicators/rsi-shape/velocity.ts
 *
 * Velocidad y aceleración del RSI.
 *
 * Responde a: ¿el RSI llegó al pico subiendo o bajando? ¿rápido o lento?
 *
 * Para el IC Matrix:
 *   - Un pico CIMA con approachVelocity > 0 (llegó subiendo) = recovery signature
 *   - Un pico M1A con approachVelocity < 0 (llegó bajando) = distribución genuina
 *   - dropVelocity < -1.0 después del pico = drop confirmado rápido = entrada de calidad
 *
 * Ref: Delta-RSI Oscillator (tbtkg, TradingView), Sofien Kaabar (Medium).
 */

export type MovementPhase =
  | 'RISING_FAST'
  | 'RISING_SLOW'
  | 'FALLING_FAST'
  | 'FALLING_SLOW'
  | 'FLAT';

export interface RsiMovement {
  velocity:         number;          // puntos RSI/vela (con signo, promedio últimas n barras)
  speed:            number;          // |velocity|
  acceleration:     number;          // cambio de velocity respecto a la barra anterior
  isAccelerating:   boolean;         // aceleración > umbral
  phase:            MovementPhase;
}

/**
 * Slope por regresión lineal sobre una ventana de n barras.
 * Resultado: puntos de RSI por barra (con signo).
 *
 * Superior al delta simple (rsi[i] - rsi[i-1]) porque suaviza el ruido
 * de vela a vela.
 *
 * @param rsiSeries  Serie completa de RSI
 * @param i          Índice de la barra de interés
 * @param n          Ventana en barras. Default: 5 (= 75 min en 15m)
 */
export function rsiSlope(rsiSeries: number[], i: number, n: number = 5): number {
  if (i < n - 1) return 0;
  const window = rsiSeries.slice(i - n + 1, i + 1);
  if (window.some(isNaN)) return 0;

  const xMean = (n - 1) / 2;
  const yMean = window.reduce((s, v) => s + v, 0) / n;
  let num = 0, den = 0;

  for (let j = 0; j < n; j++) {
    num += (j - xMean) * (window[j] - yMean);
    den += (j - xMean) ** 2;
  }
  return den > 0 ? num / den : 0;
}

/**
 * Perfil de movimiento completo en una barra.
 *
 * Umbrales calibrados para RSI 14 en 15m:
 *   FLAT:          |velocity| < 0.3   (RSI casi estático)
 *   SLOW:          0.3 ≤ |velocity| < 1.2
 *   FAST:          |velocity| ≥ 1.2
 *
 * @param rsiSeries  Serie completa de RSI
 * @param i          Índice de la barra de interés
 * @param n          Ventana de slope. Default: 5
 */
export function rsiMovementProfile(rsiSeries: number[], i: number, n: number = 5): RsiMovement {
  const velocity     = rsiSlope(rsiSeries, i, n);
  const prevVelocity = i > 0 ? rsiSlope(rsiSeries, i - 1, n) : 0;
  const acceleration = velocity - prevVelocity;
  const speed        = Math.abs(velocity);

  const phase: MovementPhase =
    speed < 0.3 ? 'FLAT' :
    velocity > 0 && speed >= 1.2 ? 'RISING_FAST' :
    velocity > 0                 ? 'RISING_SLOW' :
    speed >= 1.2                 ? 'FALLING_FAST' : 'FALLING_SLOW';

  return {
    velocity,
    speed,
    acceleration,
    isAccelerating: Math.abs(acceleration) > 0.15,
    phase,
  };
}

/**
 * Contexto de velocidad específico para un pico detectado.
 * Calcula la velocidad de aproximación (n barras antes del pico)
 * y la velocidad de drop (n barras después del pico).
 *
 * @param rsiSeries  Serie completa de RSI
 * @param peakBar    Índice del pico en la serie
 * @param n          Ventana. Default: 3 (45 min en 15m — window corta para el pico local)
 */
export function peakVelocityContext(
  rsiSeries: number[],
  peakBar:   number,
  n:         number = 3,
): {
  approachVelocity: number;     // velocidad llegando al pico (neg = venía bajando)
  dropVelocity:     number;     // velocidad saliendo del pico (neg = está bajando)
  isRisingApproach: boolean;    // llegó subiendo (≥ 0.5 pts/vela) → recovery signature
  isFallingApproach: boolean;   // llegó bajando (≤ -0.3 pts/vela) → distribución
  isDropConfirmed:  boolean;    // caída confirmada después del pico (< -0.8)
} {
  const approachVelocity = rsiSlope(rsiSeries, peakBar, n);
  const dropBar          = Math.min(peakBar + 2, rsiSeries.length - 1);
  const dropVelocity     = rsiSlope(rsiSeries, dropBar, n);

  return {
    approachVelocity,
    dropVelocity,
    isRisingApproach:  approachVelocity >  0.5,
    isFallingApproach: approachVelocity < -0.3,
    isDropConfirmed:   dropVelocity     < -0.8,
  };
}
