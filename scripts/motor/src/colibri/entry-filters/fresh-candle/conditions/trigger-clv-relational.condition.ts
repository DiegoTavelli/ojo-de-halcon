// ── Condición: CLV relacional de la vela trigger ─────────────────────────────
// CLV (Close Location Value) de la vela 15m que disparó PULLBACK_FOUND.
//
// Regla clave: CLV solo NO predice (backtest propio lo confirmó).
// CLV es válido ÚNICAMENTE como confirmador cuando el volumen ya acompañó.
//
// Lógica (SHORT):
//   vol_trigger ≥ 1.5x (sellers activos) + CLV < -0.2 (cierre en zona baja)
//   → los sellers no solo entraron con fuerza sino que mantuvieron la presión
//     hasta el cierre → peak real de distribución → score +1
//
//   vol_trigger ≥ 1.5x (sellers activos) + CLV > 0.3 (compradores recuperaron cierre)
//   → vol alto pero los compradores absorbieron el final de la vela
//   → señal mixta, posible absorción → score -1 como señal de alerta
//   (Este -1 combinado sí tiene respaldo: A/D framework, Wyckoff absorption)
//
//   vol_trigger < 1.5x + cualquier CLV → neutro (CLV sin vol = ruido)
//
// LONG: espejo exacto.

import type {
  FreshCandleInput,
  FreshCandleConditionResult,
} from '../fresh-candle.types';

const VOL_MIN_FOR_CLV = 1.5; // vol gate: sin esto, CLV es ignorado
const CLV_CONFIRM = -0.2; // SHORT: cierre bajo → sellers mantuvieron presión
const CLV_ABSORB = 0.3; // SHORT: cierre alto con vol alto → absorción

function calcClv(c: { high: number; low: number; close: number }): number {
  const range = c.high - c.low;
  return range > 0 ? ((c.close - c.low) / range) * 2 - 1 : 0;
}

export function evalTriggerClvRelational(
  input: FreshCandleInput,
): FreshCandleConditionResult {
  const { triggerCandle, vol20avg, direction } = input;

  if (vol20avg <= 0) {
    return { score: 0, reason: 'trigger-clv: baseline no disponible' };
  }

  const volRatio = triggerCandle.volume / vol20avg;
  const clvVal = calcClv(triggerCandle);

  // Sin volumen suficiente: CLV es ruido → neutro siempre
  if (volRatio < VOL_MIN_FOR_CLV) {
    return {
      score: 0,
      reason: `trigger-clv: vol=${volRatio.toFixed(2)}x<${VOL_MIN_FOR_CLV}x → CLV ignorado (sin respaldo)`,
    };
  }

  // Vol alto — ahora CLV tiene significado
  if (direction === 'SHORT') {
    if (clvVal < CLV_CONFIRM) {
      return {
        score: 1,
        reason: `CLV=${clvVal.toFixed(2)}<${CLV_CONFIRM} + vol=${volRatio.toFixed(2)}x → distribución confirmada`,
      };
    }
    if (clvVal > CLV_ABSORB) {
      return {
        score: -1,
        reason: `CLV=${clvVal.toFixed(2)}>${CLV_ABSORB} + vol=${volRatio.toFixed(2)}x → absorción (compradores en el cierre)`,
      };
    }
  } else {
    // LONG espejo
    if (clvVal > -CLV_CONFIRM) {
      return {
        score: 1,
        reason: `CLV=${clvVal.toFixed(2)}>${-CLV_CONFIRM} + vol=${volRatio.toFixed(2)}x → acumulación confirmada`,
      };
    }
    if (clvVal < -CLV_ABSORB) {
      return {
        score: -1,
        reason: `CLV=${clvVal.toFixed(2)}<${-CLV_ABSORB} + vol=${volRatio.toFixed(2)}x → absorción bajista`,
      };
    }
  }

  return {
    score: 0,
    reason: `trigger-clv: vol=${volRatio.toFixed(2)}x CLV=${clvVal.toFixed(2)} → zona neutra`,
  };
}
