// ── Condición: Profundidad de la divergencia RSI peak1 → peak2 ───────────────
// El gap RSI entre peak1 y peak2 mide CUÁNTO momentum se perdió en el retest.
//
// Un gap pequeño (5-7pts, apenas pasa el mínimo del engine) = retest casi igual
//   al peak1 = divergencia frágil = podría romper peak1 en la próxima vela.
//
// Un gap grande (≥10pts) = la segunda ola alcista fue notablemente más débil
//   = la tendencia bajista está bien establecida = señal sólida.
//
// Thresholds empíricos (basados en el rango típico del failure swing 15m):
//   minRebound = 5pts (piso del engine)
//   gap 5-7pts:   frágil, solo pasó el mínimo → 0
//   gap 8-12pts:  divergencia sólida → +1
//   gap > 12pts:  divergencia fuerte, mucho momentum perdido → +2
//
// Nota: peak2 siempre < peak1 por definición del failure swing.
// Para LONG: gap = peak2 - peak1 (trough2 > trough1).

import type { Peak2Input, Peak2ConditionResult } from '../peak2-quality.types';

const GAP_STRONG  = 12; // > 12pts → divergencia fuerte
const GAP_SOLID   =  8; // ≥ 8pts  → divergencia sólida
// < 8pts → frágil, neutral (motor ya garantiza mínimo 5pts)

export function evalRsiDivergenceDepth(input: Peak2Input): Peak2ConditionResult {
  const { rsiPeak1, rsiPeak2, direction } = input;

  if (isNaN(rsiPeak1) || isNaN(rsiPeak2)) {
    return { score: 0, requireConfirmed: false, reason: 'rsi-divergence: datos no disponibles' };
  }

  const gap =
    direction === 'SHORT'
      ? rsiPeak1 - rsiPeak2   // peak1 > peak2 siempre
      : rsiPeak2 - rsiPeak1;  // trough2 > trough1 siempre

  if (gap > GAP_STRONG) {
    return {
      score: 2,
      requireConfirmed: false,
      reason: `RSI gap=${gap.toFixed(1)}pts>${GAP_STRONG} → divergencia fuerte, momentum muy degradado`,
    };
  }

  if (gap >= GAP_SOLID) {
    return {
      score: 1,
      requireConfirmed: false,
      reason: `RSI gap=${gap.toFixed(1)}pts≥${GAP_SOLID} → divergencia sólida`,
    };
  }

  // 5-8pts: apenas pasó el mínimo, neutro (no penaliza — el engine ya lo validó)
  return {
    score: 0,
    requireConfirmed: false,
    reason: `RSI gap=${gap.toFixed(1)}pts → divergencia mínima (5-8pts)`,
  };
}
