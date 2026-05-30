// ── Condición: Patrones de vela japoneses + VSA estructural ──────────────────
// Detecta patrones de 1 y 2 velas en la trigger candle (y prevCandle si disponible).
// Complementa CLV y vol — añade la "forma" como tercer eje de confirmación.
//
// Patrones implementados (SHORT):
//
//   Patrón F — Spike extremo (1 vela):
//     spread_ratio ≥ 2.0 + vol ≥ 2.0x = Buying Climax Wyckoff Fase A
//     La vela del trigger ES el climax → score +2 (señal fuerte en contexto)
//     Nota: el spike mismo no es entrada, pero si el trigger candle es post-spike
//     y tiene este perfil, confirma que el pico ya se formó.
//     Win rate contexto: señal 4/4 VSA.
//
//   Patrón B — Upthrust fuerte (1 vela):
//     spread ≥ 1.2 + CLV < -0.40 (upper shadow proxy > 0.70)
//     → Shooting Star / Upthrust VSA → score +2 (Wyckoff 65-70% WR)
//     La combinación spread+shadow supera al CLV solo de clv-peak-confirm.
//     Este patrón en la trigger candle confirma que el momentum se invirtió ahí.
//
//   Patrón C — Bearish Engulfing (2 velas):
//     trigger (roja) cierra por debajo de prevCandle.open (verde)
//     coverage_body: trigger_body ≥ prev_body × 1.0 (engulle el cuerpo completo)
//     → score +2 (72% general, 65-75% en condiciones favorables)
//     Dark Cloud Cover (cobertura 50-100%): → score +1
//     Requiere prevCandle disponible.
//
//   Patrón D — Evening Star confirmación (2 velas):
//     prevCandle es "vela de lucha" (cuerpo ≤ 35% del rango)
//     + trigger no supera el high de prevCandle (confirmación Evening Star)
//     → score +1 (contexto de reversión confirmado — win rate Evening Star completo: 72%)
//     Nota: solo damos +1 aquí porque la confirmación real requiere 3 velas; esta
//     es la condición de que la vela 3 (trigger) no rompió el high de la vela 2.
//     Requiere prevCandle disponible.
//
// LONG (espejo): todos los criterios invertidos.
// Scores: informativos. requirePeak2Override = false siempre (pendiente producción).

import type {
  FreshCandleInput,
  FreshCandleConditionResult,
} from '../fresh-candle.types';
import { VSA } from '../../candle-ohlcv.utils';

// Thresholds (SHORT)
const SPIKE_SPREAD = 2.0; // Patrón F: spread extremo
const SPIKE_VOL = VSA.VOL_CLIMAX; // Patrón F: vol climax
const UPTHRUST_CLV = -0.4; // Patrón B: cierre en 30% inferior (CLV)
const SHADOW_STRONG = VSA.SHADOW_UPTHRUST_STRONG; // 0.70 = upper shadow > 70% del rango
const ENGULF_FULL = 1.0; // Patrón C: cobertura cuerpo completo
const ENGULF_PARTIAL = 0.5; // Dark Cloud Cover
const BODY_RATIO_MAX = 0.35; // Patrón D: cuerpo ≤ 35% = "vela de lucha"

type Candle = { high: number; low: number; close: number; volume: number };

function range(c: Candle) {
  return c.high - c.low;
}
function clv(c: Candle) {
  const r = range(c);
  return r > 0 ? ((c.close - c.low) / r) * 2 - 1 : 0;
}
function upperShadow(c: Candle) {
  const r = range(c);
  return r > 0 ? (c.high - c.close) / r : 0;
}

export function evalCandlePattern(
  input: FreshCandleInput,
): FreshCandleConditionResult {
  const {
    triggerCandle: t,
    prevCandle: p,
    vol20avg,
    triggerSpreadRatio,
    direction,
  } = input;

  const volRatio = vol20avg > 0 ? t.volume / vol20avg : NaN;
  const hasSpread = !isNaN(triggerSpreadRatio);

  if (direction === 'SHORT') {
    const clvT = clv(t);
    const shadowT = upperShadow(t);

    // ── Patrón F: Spike extremo — Buying Climax VSA ───────────────────────
    if (
      hasSpread &&
      triggerSpreadRatio >= SPIKE_SPREAD &&
      !isNaN(volRatio) &&
      volRatio >= SPIKE_VOL
    ) {
      return {
        score: 2,
        reason: `Spike/BC extremo: spread=${triggerSpreadRatio.toFixed(2)}x≥${SPIKE_SPREAD}x + vol=${volRatio.toFixed(2)}x≥${SPIKE_VOL}x → Buying Climax VSA (distribución extrema)`,
      };
    }

    // ── Patrón B: Upthrust fuerte — Shooting Star + wide spread ──────────
    if (
      clvT < UPTHRUST_CLV &&
      shadowT >= SHADOW_STRONG &&
      hasSpread &&
      triggerSpreadRatio >= VSA.SPREAD_WIDE
    ) {
      return {
        score: 2,
        reason: `Upthrust fuerte: CLV=${clvT.toFixed(2)}<${UPTHRUST_CLV} + shadow=${shadowT.toFixed(2)}≥${SHADOW_STRONG} + spread=${triggerSpreadRatio.toFixed(2)}x → Shooting Star wide (Wyckoff)`,
      };
    }

    // ── Patrón C: Bearish Engulfing / Dark Cloud Cover ────────────────────
    if (p) {
      const clvP = clv(p);
      const isBullishPrev = clvP > 0; // prevCandle cerró arriba (verde proxy)

      if (isBullishPrev) {
        const rangeT = range(t);
        const rangeP = range(p);
        const bodyT = Math.abs(t.close - t.high); // proxy body = distance high-close (SHORT)
        const bodyP = Math.abs(p.high - p.low) * Math.max(0, clvP); // proxy body prev verde

        // Coverage sobre rango total (nuestra métrica conservadora — incluye mechas)
        const coverageRango = rangeP > 0 ? rangeT / rangeP : 0;
        // Coverage sobre CLV proxy del body
        const coverageBody = bodyP > 0 ? bodyT / bodyP : 0;

        if (coverageBody >= ENGULF_FULL || coverageRango >= 0.8) {
          return {
            score: 2,
            reason: `Bearish Engulfing: trigger cubre ${(Math.max(coverageBody, coverageRango) * 100).toFixed(0)}% de prevCandle → reversión confirmada (65-75% WR)`,
          };
        }
        if (coverageRango >= ENGULF_PARTIAL) {
          return {
            score: 1,
            reason: `Dark Cloud Cover: trigger cubre ${(coverageRango * 100).toFixed(0)}% rango prevCandle → presión vendedora moderada`,
          };
        }
      }
    }

    // ── Patrón D: Evening Star — prevCandle como "vela de lucha" ─────────
    if (p) {
      const rangeP = range(p);
      const bodyP = rangeP * Math.abs(clv(p)); // |CLV| como proxy del body ratio
      const bodyRatioP = rangeP > 0 ? bodyP / rangeP : 1;

      const isLucha =
        bodyRatioP <= BODY_RATIO_MAX && // cuerpo pequeño ≤ 35% del rango
        rangeP > 0;

      const noBreakAbove = t.high <= p.high * 1.002; // trigger no superó el high de la lucha

      if (isLucha && noBreakAbove) {
        return {
          score: 1,
          reason: `Evening Star parcial: prevCandle "vela de lucha" (body=${(bodyRatioP * 100).toFixed(0)}%≤${BODY_RATIO_MAX * 100}%) + trigger no rompió el high → Wyckoff LPSY`,
        };
      }
    }

    return {
      score: 0,
      reason: 'candle-pattern: sin patrón japonés/VSA detectado',
    };
  }

  // LONG (espejo)
  const clvT = clv(t);
  const shadowBot = 1 - upperShadow(t); // lower shadow proxy

  // Spike extremo LONG (Selling Climax)
  if (
    hasSpread &&
    triggerSpreadRatio >= SPIKE_SPREAD &&
    !isNaN(volRatio) &&
    volRatio >= SPIKE_VOL
  ) {
    return {
      score: 2,
      reason: `Selling Climax: spread=${triggerSpreadRatio.toFixed(2)}x≥${SPIKE_SPREAD}x + vol=${volRatio.toFixed(2)}x≥${SPIKE_VOL}x → absorción alcista extrema`,
    };
  }

  // Spring fuerte (espejo Upthrust)
  if (
    clvT > -UPTHRUST_CLV &&
    shadowBot >= SHADOW_STRONG &&
    hasSpread &&
    triggerSpreadRatio >= VSA.SPREAD_WIDE
  ) {
    return {
      score: 2,
      reason: `Spring fuerte: CLV=${clvT.toFixed(2)}>${-UPTHRUST_CLV} + shadow_low=${shadowBot.toFixed(2)}≥${SHADOW_STRONG} + spread=${triggerSpreadRatio.toFixed(2)}x`,
    };
  }

  // Bullish Engulfing (espejo)
  if (p) {
    const clvP = clv(p);
    const isBearishPrev = clvP < 0;
    if (isBearishPrev) {
      const coverageRango = range(p) > 0 ? range(t) / range(p) : 0;
      if (coverageRango >= 0.8) {
        return {
          score: 2,
          reason: `Bullish Engulfing: trigger cubre ${(coverageRango * 100).toFixed(0)}% de prevCandle → reversión alcista`,
        };
      }
      if (coverageRango >= ENGULF_PARTIAL) {
        return {
          score: 1,
          reason: `Bullish Piercing: trigger cubre ${(coverageRango * 100).toFixed(0)}% prevCandle → presión compradora moderada`,
        };
      }
    }
  }

  // Morning Star (espejo Evening Star)
  if (p) {
    const rangeP = range(p);
    const bodyRatioP = rangeP > 0 ? (rangeP * Math.abs(clv(p))) / rangeP : 1;
    const isLucha = bodyRatioP <= BODY_RATIO_MAX;
    const noBreakBelow = t.low >= p.low * 0.998;
    if (isLucha && noBreakBelow) {
      return {
        score: 1,
        reason: `Morning Star parcial: prevCandle "vela de lucha" (body=${(bodyRatioP * 100).toFixed(0)}%≤${BODY_RATIO_MAX * 100}%) + trigger no rompió el low`,
      };
    }
  }

  return {
    score: 0,
    reason: 'candle-pattern: sin patrón japonés/VSA detectado',
  };
}
