// ── Condición: Vol de la vela trigger ────────────────────────────────────────
// Evalúa el volumen de la vela 15m cerrada que disparó PULLBACK_FOUND.
//
// Evidencia empírica (backtest 60d, 7 símbolos):
//   vol < 0.8x avg → WR consistentemente inferior al baseline (−4 a −11pp).
//   El umbral 0.8x ya activa requirePeak2 en bid-withdrawal.condition.ts.
//   Aquí evaluamos el extremo positivo: vol ≥ 1.5x = sellers activos en ESTE momento.
//
// Diferencia vs peak1-quality:
//   Peak1 quality evalúa el volumen de la vela del peak (5-15 candles atrás).
//   Esta condición evalúa la vela que ESTÁ disparando la señal ahora mismo.
//   Son momentos distintos: peak1 = agotamiento en el techo,
//   trigger = convicción de la caída actual.
//
// vol < 0.8x: ya manejado por bid-withdrawal → requirePeak2. Aquí = neutro.
// vol 0.8–1.5x: flujo normal → neutro.
// vol ≥ 1.5x: sellers/buyers activos en la vela del trigger → +1.

import type {
  FreshCandleInput,
  FreshCandleConditionResult,
} from '../fresh-candle.types';

const VOL_ACTIVE = 1.5; // ≥ 1.5x = convicción en la vela trigger

export function evalTriggerVol(
  input: FreshCandleInput,
): FreshCandleConditionResult {
  const { triggerCandle, vol20avg } = input;

  if (vol20avg <= 0) {
    return { score: 0, reason: 'trigger-vol: baseline no disponible' };
  }

  const volRatio = triggerCandle.volume / vol20avg;

  if (volRatio >= VOL_ACTIVE) {
    return {
      score: 1,
      reason: `vol_trigger=${volRatio.toFixed(2)}x≥${VOL_ACTIVE}x → convicción en la caída actual`,
    };
  }

  return {
    score: 0,
    reason: `vol_trigger=${volRatio.toFixed(2)}x → flujo normal`,
  };
}
