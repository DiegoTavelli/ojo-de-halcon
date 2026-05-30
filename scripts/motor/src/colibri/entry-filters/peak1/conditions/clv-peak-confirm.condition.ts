// ── Condición: CLV + Spread del peak1 — detección de Upthrust ────────────────
// Evalúa dónde cerró la vela del peak1 (CLV) combinado con el spread ratio.
// Mapea al patrón "Upthrust" de Wyckoff / "Shooting Star" japonés.
//
// 3 tiers de fuerza (SHORT):
//   Débil:  CLV < -0.20                          → score +1 (sellers cerraron abajo)
//   Medio:  CLV < -0.30 + spread ≥ 1.20          → score +2 (mecha + rango amplio)
//   Fuerte: CLV < -0.40 + spread ≥ 1.20          → score +3 (Upthrust VSA 4/4)
//
// El tier fuerte equivale al "Upthrust" de Wyckoff (UTAD) con win rate 65-70%.
// La diferenciación por spread es clave: un CLV bajo con rango narrow puede ser
// ruido de lateralización, mientras que CLV bajo + spread wide = rechazo real.
//
// Sin spread disponible (NaN): solo usa CLV → score máximo +1 (tier débil).
// El score negativo (compradores recuperaron) fue removido tras backtest 60d/7 símbolos.
//
// LONG (espejo): CLV > +0.20/+0.30/+0.40 + spread → buyers controlaron.

import type { Peak1Input, Peak1ConditionResult } from '../peak1-quality.types';
import { VSA } from '../../candle-ohlcv.utils';

// SHORT umbrales (espejo para LONG = negativo)
const CLV_WEAK = -0.2; // tier débil
const CLV_MED = -0.3; // tier medio (requiere spread)
const CLV_STRONG = -0.4; // tier fuerte (requiere spread)

export function evalClvPeakConfirm(input: Peak1Input): Peak1ConditionResult {
  const { clvPeak1, spreadRatioPeak1, direction } = input;

  if (isNaN(clvPeak1)) {
    return {
      score: 0,
      requirePeak2: false,
      reason: 'upthrust: CLV no disponible',
    };
  }

  const hasSpread = !isNaN(spreadRatioPeak1);
  const spreadWide = hasSpread && spreadRatioPeak1 >= VSA.SPREAD_WIDE;
  const spreadStr = hasSpread
    ? `spread=${spreadRatioPeak1.toFixed(2)}x`
    : 'spread=N/A';

  if (direction === 'SHORT') {
    // Tier fuerte: Upthrust VSA 4/4 — CLV muy bajo + rango amplio
    if (clvPeak1 < CLV_STRONG && spreadWide) {
      return {
        score: 3,
        requirePeak2: false,
        reason: `Upthrust fuerte: CLV=${clvPeak1.toFixed(2)}<${CLV_STRONG} + ${spreadStr}≥${VSA.SPREAD_WIDE} → rechazo wide spread (Wyckoff 4/4)`,
      };
    }
    // Tier medio: CLV bajo + rango amplio (o CLV muy bajo sin spread)
    if (clvPeak1 < CLV_MED && spreadWide) {
      return {
        score: 2,
        requirePeak2: false,
        reason: `Upthrust medio: CLV=${clvPeak1.toFixed(2)}<${CLV_MED} + ${spreadStr}≥${VSA.SPREAD_WIDE} → rechazo con convicción`,
      };
    }
    // Tier débil: solo CLV bajo (sin spread o spread narrow)
    if (clvPeak1 < CLV_WEAK) {
      const ctx = !hasSpread
        ? '(spread no disponible, degradado a tier débil)'
        : spreadWide
          ? ''
          : `(${spreadStr}<${VSA.SPREAD_WIDE} narrow — rango pequeño)`;
      return {
        score: 1,
        requirePeak2: false,
        reason:
          `Upthrust débil: CLV=${clvPeak1.toFixed(2)}<${CLV_WEAK} → sellers cerraron abajo ${ctx}`.trim(),
      };
    }
    return {
      score: 0,
      requirePeak2: false,
      reason: `upthrust: CLV=${clvPeak1.toFixed(2)} neutro (sin penalización sin obRatio)`,
    };
  }

  // LONG espejo: buyers controlaron el cierre (CLV positivo)
  if (clvPeak1 > -CLV_STRONG && spreadWide) {
    return {
      score: 3,
      requirePeak2: false,
      reason: `Spring fuerte: CLV=${clvPeak1.toFixed(2)}>${-CLV_STRONG} + ${spreadStr}≥${VSA.SPREAD_WIDE} → rechazo alcista wide spread`,
    };
  }
  if (clvPeak1 > -CLV_MED && spreadWide) {
    return {
      score: 2,
      requirePeak2: false,
      reason: `Spring medio: CLV=${clvPeak1.toFixed(2)}>${-CLV_MED} + ${spreadStr}≥${VSA.SPREAD_WIDE}`,
    };
  }
  if (clvPeak1 > -CLV_WEAK) {
    const ctx = !hasSpread ? '(spread no disponible)' : '';
    return {
      score: 1,
      requirePeak2: false,
      reason:
        `Spring débil: CLV=${clvPeak1.toFixed(2)}>${-CLV_WEAK} → buyers controlaron ${ctx}`.trim(),
    };
  }
  return {
    score: 0,
    requirePeak2: false,
    reason: `spring: CLV=${clvPeak1.toFixed(2)} neutro`,
  };
}
