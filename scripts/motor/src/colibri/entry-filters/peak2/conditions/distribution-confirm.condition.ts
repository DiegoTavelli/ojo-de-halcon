// ── Condición: Distribución confirmada en peak2 ───────────────────────────────
// Aplica solo cuando vol peak2 >= 1.5x (retest con energía).
// En ese caso, la pregunta es: ¿quién puso ese volumen — sellers o buyers?
//
// Score diferenciado por intensidad (SHORT):
//   vol ≥ 1.5x + OB < 0.55              → +2 (distribución activa, OB confirma)
//   vol ≥ 2.0x + OB < 0.55              → +3 (Climax distribución — señal VSA máxima)
//   vol ≥ 1.5x + CLV < -0.20            → +1 (sellers controlaron, sin OB)
//   vol ≥ 1.5x + CLV < -0.20 + spread ≥ 1.2 → +2 (wide spread + sellers = Upthrust peak2)
//   vol ≥ 1.5x + CLV > 0.30             → requireConfirmed -1 (absorción)
//   vol < 1.5x                          → 0 (pasa a no-demand.condition)
//
// El spread_ratio añade el segundo eje VSA: spread wide = rango con convicción.
// Un Upthrust (wide spread + close bajo) en peak2 es la señal de mayor fuerza
// porque confirma que la distribución continuó en el retest.
//
// Absorción (CLV > 0.3 + vol alto) es la red flag principal:
//   los compradores no solo compraron sino que cerraron la vela arriba
//   → peak2 podría romper peak1 en la próxima vela → requireConfirmed

import type { Peak2Input, Peak2ConditionResult } from '../peak2-quality.types';
import { VSA } from '../../candle-ohlcv.utils';

const VOL_MIN_DIST = 1.5; // vol mínimo para ser distribución activa
const VOL_CLIMAX = VSA.VOL_CLIMAX; // ≥ 2.0x = Climax distribución
const OB_SELL = 0.55; // OB threshold vendedor
const CLV_DIST = -0.2; // SHORT: cierre bajo = sellers controlaron
const CLV_ABSORB = 0.3; // SHORT: cierre alto = compradores absorbieron
const SPREAD_WIDE = VSA.SPREAD_WIDE; // ≥ 1.2x = Wide (convicción)

export function evalDistributionConfirm(
  input: Peak2Input,
): Peak2ConditionResult {
  const { peak2VolRatio, obRatio, clvPeak2, spreadRatioPeak2, direction } =
    input;

  // Solo aplica cuando hay vol activo en peak2
  if (isNaN(peak2VolRatio) || peak2VolRatio < VOL_MIN_DIST) {
    return {
      score: 0,
      requireConfirmed: false,
      reason: 'dist-confirm: vol insuficiente para evaluar',
    };
  }

  const hasSpread = !isNaN(spreadRatioPeak2);
  const spreadWide = hasSpread && spreadRatioPeak2 >= SPREAD_WIDE;
  const spreadStr = hasSpread ? `spread=${spreadRatioPeak2.toFixed(2)}x` : '';

  if (direction === 'SHORT') {
    // Mejor caso: OB confirma sellers + vol climax (Buying Climax en peak2)
    if (obRatio < OB_SELL && peak2VolRatio >= VOL_CLIMAX) {
      return {
        score: 3,
        requireConfirmed: false,
        reason: `Climax distribución: vol_p2=${peak2VolRatio.toFixed(2)}x≥${VOL_CLIMAX}x + OB=${obRatio.toFixed(2)}<${OB_SELL} → distribución extrema en retest`,
      };
    }
    // OB confirma sellers + vol high
    if (obRatio < OB_SELL) {
      return {
        score: 2,
        requireConfirmed: false,
        reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + OB=${obRatio.toFixed(2)}<${OB_SELL} → distribución activa confirmada`,
      };
    }
    // Sin OB: CLV como proxy — Upthrust fuerte si además spread es wide
    if (!isNaN(clvPeak2) && clvPeak2 < CLV_DIST) {
      if (spreadWide) {
        return {
          score: 2,
          requireConfirmed: false,
          reason: `Upthrust peak2: vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)}<${CLV_DIST} + ${spreadStr}≥${SPREAD_WIDE} → wide spread rechazo`,
        };
      }
      return {
        score: 1,
        requireConfirmed: false,
        reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)}<${CLV_DIST} → sellers controlaron el cierre${spreadStr ? ` (${spreadStr})` : ''}`,
      };
    }
    // Absorción: compradores tomaron el volumen
    if (!isNaN(clvPeak2) && clvPeak2 > CLV_ABSORB) {
      return {
        score: -1,
        requireConfirmed: true,
        reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)}>${CLV_ABSORB} → absorción, esperar CONFIRMED`,
      };
    }
    // Vol alto sin OB ni CLV fuerte: ambiguo — worker lo resolverá
    return {
      score: 0,
      requireConfirmed: false,
      reason: `vol_p2=${peak2VolRatio.toFixed(2)}x ambiguo (OB=${obRatio.toFixed(2)} CLV=${isNaN(clvPeak2) ? 'N/A' : clvPeak2.toFixed(2)}) → worker evaluará OB live`,
    };
  }

  // LONG espejo
  if (obRatio > 1 / OB_SELL && peak2VolRatio >= VOL_CLIMAX) {
    return {
      score: 3,
      requireConfirmed: false,
      reason: `Climax acumulación: vol_p2=${peak2VolRatio.toFixed(2)}x≥${VOL_CLIMAX}x + OB=${obRatio.toFixed(2)} → acumulación extrema`,
    };
  }
  if (obRatio > 1 / OB_SELL) {
    return {
      score: 2,
      requireConfirmed: false,
      reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + OB=${obRatio.toFixed(2)} → acumulación activa confirmada`,
    };
  }
  if (!isNaN(clvPeak2) && clvPeak2 > -CLV_DIST) {
    if (spreadWide) {
      return {
        score: 2,
        requireConfirmed: false,
        reason: `Spring trough2: vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)} + ${spreadStr}≥${SPREAD_WIDE} → wide spread absorción alcista`,
      };
    }
    return {
      score: 1,
      requireConfirmed: false,
      reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)} → buyers controlaron el cierre`,
    };
  }
  if (!isNaN(clvPeak2) && clvPeak2 < -CLV_ABSORB) {
    return {
      score: -1,
      requireConfirmed: true,
      reason: `vol_p2=${peak2VolRatio.toFixed(2)}x + CLV=${clvPeak2.toFixed(2)} → absorción bajista, esperar CONFIRMED`,
    };
  }
  return {
    score: 0,
    requireConfirmed: false,
    reason: `vol_p2=${peak2VolRatio.toFixed(2)}x ambiguo → worker evaluará OB live`,
  };
}
