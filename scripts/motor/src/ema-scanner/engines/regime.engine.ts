// ── Regime Engine — Choppiness Index ──────────────────────────────────────────
// Detecta si el mercado está en tendencia (CI < 38.2) o lateralización (CI > 61.8).
//
// CI = 100 × log10(Σ ATR₁ / (max_high_N - min_low_N)) / log10(N)
//   → CI < 38.2: tendencia fuerte → EMA scanner activo
//   → CI > 61.8: lateralización  → BB scanner (modo actual)
//   → Entre 38.2-61.8: transición → modo actual con score reducido
//
// Nota: thresholds 38.2/61.8 son los originales de Dreiss (Fibonacci).
// LuxAlgo sugiere 35/65 para activos volátiles — calibrar con backtest propio.
// ─────────────────────────────────────────────────────────────────────────────

export type MarketRegime = 'trending' | 'lateral' | 'transition';

export interface RegimeResult {
  ci: number;
  regime: MarketRegime;
}

export interface OhlcBar {
  high: number;
  low: number;
  close: number;
}

const CI_TRENDING_THRESHOLD = 38.2;
const CI_LATERAL_THRESHOLD = 61.8;

/**
 * Calcula el Choppiness Index sobre las últimas `period` velas.
 * Requiere al menos `period + 1` velas (la extra es para el TR de la primera).
 */
export function calcChoppinessIndex(
  bars: OhlcBar[],
  period = 14,
): RegimeResult {
  if (bars.length < period + 1) {
    return { ci: 50, regime: 'transition' };
  }

  const window = bars.slice(-(period + 1));

  // Σ ATR(1) — True Range de cada vela vs su cierre anterior
  let atrSum = 0;
  for (let i = 1; i < window.length; i++) {
    const c = window[i];
    const prevClose = window[i - 1].close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose),
    );
    atrSum += tr;
  }

  const priceWindow = window.slice(1); // mismas velas que los TRs
  const highMax = Math.max(...priceWindow.map((b) => b.high));
  const lowMin = Math.min(...priceWindow.map((b) => b.low));
  const totalRange = highMax - lowMin;

  if (totalRange === 0 || atrSum === 0) {
    return { ci: 50, regime: 'transition' };
  }

  const ci = parseFloat(
    ((100 * Math.log10(atrSum / totalRange)) / Math.log10(period)).toFixed(2),
  );

  const regime: MarketRegime =
    ci < CI_TRENDING_THRESHOLD
      ? 'trending'
      : ci > CI_LATERAL_THRESHOLD
        ? 'lateral'
        : 'transition';

  return { ci, regime };
}
