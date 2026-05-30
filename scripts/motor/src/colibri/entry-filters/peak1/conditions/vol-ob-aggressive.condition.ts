// ── Condición: Mecanismo A — Active distribution / Selling pressure ────────────
// Detecta distribución activa: vendedores entran con market orders (vol alto)
// y el orderbook muestra desequilibrio vendedor (OB < 0.55).
//
// 2 tiers de intensidad (SHORT):
//   High vol (1.5x–2.0x) + OB < 0.55 → score +2 (distribución activa)
//   Climax vol (≥ 2.0x)  + OB < 0.55 → score +3 (Buying Climax VSA — evento extremo)
//
// El Climax (2.0x) es la definición VSA estándar (PyQuantLab, ATAS, Wyckoff):
//   "Volume Climax: vol ≥ 2× average — professionals are actively distributing"
// El High vol (1.5x) era nuestro umbral anterior — sigue siendo válido pero más débil.
//
// Vol alto sin OB vendedor: puede ser rebote o acumulación → score 0 (deja pasar Mec B).
// Solo vol bajo sin OB: condición no aplica → score 0.
//
// LONG (espejo): compradores activos + OB comprador → acumulación.

import type { Peak1Input, Peak1ConditionResult } from '../peak1-quality.types';
import { VSA } from '../../candle-ohlcv.utils';

const VOL_HIGH = 1.5; // ≥ 1.5x = sellers activos (umbral original validado)
const VOL_CLIMAX = VSA.VOL_CLIMAX; // ≥ 2.0x = Buying Climax VSA (distribución extrema)
const OB_MAX = 0.55; // OB < 0.55 = presión vendedora significativa
// Literatura (QuantStrategy, arXiv OBI crypto 2025): threshold ±0.55-0.60
// para señal direccional confiable en crypto perpetuos.

export function evalVolObAggressive(input: Peak1Input): Peak1ConditionResult {
  const { volRatio, obRatio, direction } = input;

  const obOk =
    direction === 'SHORT' ? obRatio <= OB_MAX : obRatio >= 1 / OB_MAX;

  // Tier Climax: vol ≥ 2.0x + OB → Buying Climax (distribución extrema)
  if (volRatio >= VOL_CLIMAX && obOk) {
    return {
      score: 3,
      requirePeak2: false,
      reason: `Climax: vol=${volRatio.toFixed(2)}x≥${VOL_CLIMAX}x + OB=${obRatio.toFixed(2)} → Buying Climax VSA (distribución extrema)`,
    };
  }

  // Tier High: vol ≥ 1.5x + OB → distribución activa confirmada
  if (volRatio >= VOL_HIGH && obOk) {
    return {
      score: 2,
      requirePeak2: false,
      reason: `vol=${volRatio.toFixed(2)}x≥${VOL_HIGH}x + OB=${obRatio.toFixed(2)} → distribución activa confirmada`,
    };
  }

  // Vol alto pero OB no confirma — no es Mecanismo A (podría ser rebote con volumen)
  if (volRatio >= VOL_HIGH && !obOk) {
    return {
      score: 0,
      requirePeak2: false,
      reason: `vol=${volRatio.toFixed(2)}x alto pero OB=${obRatio.toFixed(2)} no confirma presión vendedora`,
    };
  }

  // Vol bajo: Mecanismo A no aplica — continúa a bid-withdrawal
  return {
    score: 0,
    requirePeak2: false,
    reason: `vol=${volRatio.toFixed(2)}x < ${VOL_HIGH}x — Mecanismo A no aplica`,
  };
}
