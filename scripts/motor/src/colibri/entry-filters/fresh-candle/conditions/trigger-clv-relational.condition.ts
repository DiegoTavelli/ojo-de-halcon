// ── Condición: CLV relacional de la vela trigger ─────────────────────────────
// CLV (Close Location Value) de la vela 15m que disparó PULLBACK_FOUND.
//
// Regla base: CLV solo NO predice (backtest propio lo confirmó).
// CLV es válido ÚNICAMENTE como confirmador cuando el volumen ya acompañó.
//
// Adición con spread: el spread_ratio añade el segundo eje VSA.
// Un CLV bajo con spread wide es un Upthrust / Shooting Star real.
// Un CLV bajo con spread narrow puede ser ruido de lateralización.
//
// Lógica (SHORT):
//   vol_trigger ≥ 1.5x + CLV < -0.2 + spread ≥ 1.2
//   → Upthrust con convicción → score +2 (spread confirma que el rechazo fue real)
//
//   vol_trigger ≥ 1.5x + CLV < -0.2 (sin spread wide)
//   → sellers activos → score +1 (mismo que antes)
//
//   vol_trigger ≥ 1.5x + CLV > 0.3 → compradores absorbieron → score -1 (absorción)
//
//   vol_trigger < 1.5x + cualquier CLV → neutro (CLV sin vol = ruido)
//
// LONG: espejo exacto.

import type {
  FreshCandleInput,
  FreshCandleConditionResult,
} from '../fresh-candle.types';
import { VSA } from '../../candle-ohlcv.utils';

const VOL_MIN_FOR_CLV = 1.5; // vol gate: sin esto, CLV es ignorado
const CLV_CONFIRM = -0.2; // SHORT: cierre bajo → sellers mantuvieron presión
const CLV_ABSORB = 0.3; // SHORT: cierre alto con vol alto → absorción
const SPREAD_WIDE = VSA.SPREAD_WIDE; // ≥ 1.2 = wide spread (convicción)

function calcClv(c: { high: number; low: number; close: number }): number {
  const range = c.high - c.low;
  return range > 0 ? ((c.close - c.low) / range) * 2 - 1 : 0;
}

export function evalTriggerClvRelational(
  input: FreshCandleInput,
): FreshCandleConditionResult {
  const { triggerCandle, vol20avg, triggerSpreadRatio, direction } = input;

  if (vol20avg <= 0) {
    return { score: 0, reason: 'trigger-clv: baseline no disponible' };
  }

  const volRatio = triggerCandle.volume / vol20avg;
  const clvVal = calcClv(triggerCandle);
  const hasSpread = !isNaN(triggerSpreadRatio);
  const spreadWide = hasSpread && triggerSpreadRatio >= SPREAD_WIDE;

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
      if (spreadWide) {
        return {
          score: 2,
          reason: `CLV=${clvVal.toFixed(2)}<${CLV_CONFIRM} + vol=${volRatio.toFixed(2)}x + spread=${triggerSpreadRatio.toFixed(2)}x≥${SPREAD_WIDE} → Upthrust convicción (wide spread)`,
        };
      }
      return {
        score: 1,
        reason: `CLV=${clvVal.toFixed(2)}<${CLV_CONFIRM} + vol=${volRatio.toFixed(2)}x → distribución confirmada${hasSpread ? ` (spread=${triggerSpreadRatio.toFixed(2)}x narrow)` : ''}`,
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
      if (spreadWide) {
        return {
          score: 2,
          reason: `CLV=${clvVal.toFixed(2)}>${-CLV_CONFIRM} + vol=${volRatio.toFixed(2)}x + spread=${triggerSpreadRatio.toFixed(2)}x≥${SPREAD_WIDE} → Spring wide spread`,
        };
      }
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
