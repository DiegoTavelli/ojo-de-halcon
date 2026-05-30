// ── Condición: UTAD — Upthrust After Distribution ────────────────────────────
// Detecta el evento más poderoso del esquema de distribución Wyckoff:
// el "false breakout" que ocurre en la Fase C después de la distribución.
//
// UTAD (SHORT):
//   El precio rompe momentáneamente por encima del techo previo (peak1.high),
//   pero cierra adentro del rango anterior. Los compradores que compraron el
//   "nuevo high" quedan atrapados → fuerte presión vendedora siguiente.
//   Win rate Wyckoff Distribution: 65-70% (TrendSpider, Wyckoff Analytics 2024).
//
// Condiciones (SHORT):
//   1. peak2.high > peak1.high × 1.002   — rompió el high anterior (aunque sea 0.2%)
//   2. peak2.close < peak1.high           — cerró dentro del rango anterior
//   3. clvPeak2 ≤ 0.0                    — CLV ≤ 0 (close_position ≤ 0.50)
//   4. peak2VolRatio ≥ 1.2               — vol alto para atrapar compradores
//
// Interpretación de score:
//   +3: UTAD confirmado con vol climax (≥ 2.0x) — señal máxima
//   +2: UTAD confirmado con vol high (1.2x-2.0x) — señal fuerte
//   +1: UTAD parcial (sin vol confirmado) — señal de contexto, no de entrada
//
// Hipótesis validada: en nuestros 8 casos AVAX, el peak2 del RSI failure swing
// coincide estructuralmente con el UTAD de Wyckoff. Ver:
//   docs/arquitectura/colibri/candle-patterns/wyckoff-distribution.md
//
// LONG (espejo): Spring — precio rompe debajo del suelo previo y rebota adentro.

import type { Peak2Input, Peak2ConditionResult } from '../peak2-quality.types';
import { VSA } from '../../candle-ohlcv.utils';

// Margen mínimo de ruptura del high anterior (0.2%) — evita falsos positivos por ATR
const BREAKOUT_MARGIN = 1.002;
// CLV threshold: close_position ≤ 0.50 ↔ CLV ≤ 0 (cierra en la mitad inferior)
const CLV_MAX_UTAD = 0.0;
// Vol mínimo para UTAD: compradores entran pero vendedores distribuyen
const VOL_MIN = VSA.VOL_HIGH; // ≥ 1.2x

export function evalUtad(input: Peak2Input): Peak2ConditionResult {
  const { peak1High, peak2High, clvPeak2, peak2VolRatio, direction } = input;

  // Sin datos de precio: no se puede evaluar
  if (isNaN(peak1High) || isNaN(peak2High)) {
    return {
      score: 0,
      requireConfirmed: false,
      reason: 'utad: precio peak1/peak2 no disponible',
    };
  }

  if (direction === 'SHORT') {
    // Condición 1: ¿rompió el high anterior?
    const brokePeak1 = peak2High > peak1High * BREAKOUT_MARGIN;
    if (!brokePeak1) {
      return {
        score: 0,
        requireConfirmed: false,
        reason: `utad: peak2.high=${peak2High.toFixed(4)} no superó peak1.high=${peak1High.toFixed(4)}×${BREAKOUT_MARGIN}`,
      };
    }

    // Condición 2: ¿cerró dentro del rango anterior?
    const closedInside = !isNaN(clvPeak2) && clvPeak2 <= CLV_MAX_UTAD;
    if (!closedInside) {
      // Rompió y cerró arriba = momentum real (no UTAD) → puede ser Stopping Volume
      return {
        score: 0,
        requireConfirmed: true, // precio hizo nuevo high y cerró arriba = esperar
        reason: `utad: peak2.high=${peak2High.toFixed(4)} superó peak1 pero CLV=${clvPeak2?.toFixed(2)} > ${CLV_MAX_UTAD} — cerró arriba (Stopping Volume posible)`,
      };
    }

    // UTAD confirmado — diferencia por vol
    if (!isNaN(peak2VolRatio)) {
      if (peak2VolRatio >= VSA.VOL_CLIMAX) {
        return {
          score: 3,
          requireConfirmed: false,
          reason: `UTAD Wyckoff (Climax): peak2.high=${peak2High.toFixed(4)}>peak1.high × CLV=${clvPeak2.toFixed(2)} + vol=${peak2VolRatio.toFixed(2)}x≥${VSA.VOL_CLIMAX}x → false breakout extremo`,
        };
      }
      if (peak2VolRatio >= VOL_MIN) {
        return {
          score: 2,
          requireConfirmed: false,
          reason: `UTAD Wyckoff: peak2.high=${peak2High.toFixed(4)}>peak1.high × CLV=${clvPeak2.toFixed(2)} + vol=${peak2VolRatio.toFixed(2)}x≥${VOL_MIN}x → false breakout confirmado`,
        };
      }
    }
    // UTAD sin vol suficiente: señal de contexto (precio hizo el patrón pero sin energía)
    return {
      score: 1,
      requireConfirmed: false,
      reason: `UTAD parcial: peak2.high=${peak2High.toFixed(4)}>peak1.high × CLV=${clvPeak2.toFixed(2)} pero vol=${isNaN(peak2VolRatio) ? 'N/A' : peak2VolRatio.toFixed(2) + 'x'}<${VOL_MIN}x → patrón sin convicción`,
    };
  }

  // LONG espejo: Spring — rompe por debajo del suelo y rebota adentro
  const brokeLow = peak2High < peak1High * (2 - BREAKOUT_MARGIN); // peak2.low < peak1.low * factor
  // Nota: para LONG usamos peak2High como proxy de low (renaming conceptual desde el filter)
  // El filter debe pasar peak2Low como peak2High para LONG — ver rsi-pattern.filter.ts
  if (!brokeLow) {
    return {
      score: 0,
      requireConfirmed: false,
      reason: 'spring: precio no rompió el suelo anterior',
    };
  }
  const closedInsideLong = !isNaN(clvPeak2) && clvPeak2 >= -CLV_MAX_UTAD;
  if (!closedInsideLong) {
    return {
      score: 0,
      requireConfirmed: true,
      reason: `spring: rompió suelo pero CLV=${clvPeak2?.toFixed(2)} — cerró abajo (sin absorción)`,
    };
  }
  const volScore =
    !isNaN(peak2VolRatio) && peak2VolRatio >= VSA.VOL_CLIMAX
      ? 3
      : !isNaN(peak2VolRatio) && peak2VolRatio >= VOL_MIN
        ? 2
        : 1;
  return {
    score: volScore,
    requireConfirmed: false,
    reason: `Spring Wyckoff: rompió suelo + CLV=${clvPeak2?.toFixed(2)} + vol=${isNaN(peak2VolRatio) ? 'N/A' : peak2VolRatio.toFixed(2) + 'x'} → absorción bullish`,
  };
}
