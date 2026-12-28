/**
 * smart-grids/framework/engine/regime.ts
 *
 * Clasificador de régimen sobre velas DIARIAS.
 * Timeframe base del sistema de smart grids: 1D.
 *
 * Output: array paralelo a las velas con:
 *   - el régimen de ese día (LATERAL / GRIS_CLEAN / GRIS_NOISY / TRENDING / NO_GRID)
 *   - los valores de ADX, DI+, DI-, CI, S1 para análisis
 *
 * El régimen diario es la Capa 0 del árbol de decisión.
 * Determina qué estrategia de grid aplica, si aplica alguna.
 */

import type { Candle, ImpulseState, GridRegime } from '../indicators/index';
import { calcAdx, calcCI, calcImpulse, sma, classifyRegime } from '../indicators/index';

export interface RegimeBar {
  ts:      number;
  price:   number;
  adx:     number;
  diP:     number;
  diN:     number;
  ci:      number;
  s1:      ImpulseState;
  sma50:   number;       // SMA 50 diaria — filtro de contexto de largo plazo
  aboveSma50: boolean;   // precio > SMA50 → sesgo estructural alcista
  regime:  GridRegime;
  trendDir: 'LONG' | 'SHORT' | null;  // si TRENDING, indica la dirección
}

export function calcRegime(candles: Candle[]): RegimeBar[] {
  const closes = candles.map((c) => c.c);
  const s1Arr  = calcImpulse(closes);
  const { adx, diP, diN } = calcAdx(candles, 14);
  const ci     = calcCI(candles, 14);
  const sma50  = sma(closes, 50);

  return candles.map((c, i) => {
    const regime  = classifyRegime(adx[i], diP[i], diN[i], ci[i], s1Arr[i]);
    const above50 = !isNaN(sma50[i]) && c.c > sma50[i];

    // Dirección de la tendencia: DI+ vs DI- + SMA50 como contexto
    let trendDir: 'LONG' | 'SHORT' | null = null;
    if (regime === 'TRENDING') {
      trendDir = diP[i] > diN[i] ? 'LONG' : 'SHORT';
    }

    return {
      ts:         c.ts,
      price:      c.c,
      adx:        adx[i],
      diP:        diP[i],
      diN:        diN[i],
      ci:         ci[i],
      s1:         s1Arr[i],
      sma50:      sma50[i],
      aboveSma50: above50,
      regime,
      trendDir,
    };
  });
}

/**
 * Estadística de distribución de régimen en un período.
 * Útil para entender cuánto tiempo pasa el mercado en cada estado.
 */
export function regimeDistribution(bars: RegimeBar[]): Record<GridRegime, { n: number; pct: number }> {
  const counts: Record<string, number> = {};
  for (const b of bars) {
    counts[b.regime] = (counts[b.regime] ?? 0) + 1;
  }
  const total = bars.length;
  const result: Record<string, { n: number; pct: number }> = {};
  for (const [r, n] of Object.entries(counts)) {
    result[r] = { n, pct: n / total * 100 };
  }
  return result as Record<GridRegime, { n: number; pct: number }>;
}

/**
 * Segmenta el array de régimen en períodos continuos del mismo tipo.
 * Útil para saber cuánto dura cada episodio de TRENDING, LATERAL, etc.
 */
export interface RegimeEpisode {
  regime:   GridRegime;
  trendDir: 'LONG' | 'SHORT' | null;
  startIdx: number;
  endIdx:   number;
  days:     number;
}

export function segmentEpisodes(bars: RegimeBar[]): RegimeEpisode[] {
  const episodes: RegimeEpisode[] = [];
  if (bars.length === 0) return episodes;

  let start = 0;
  for (let i = 1; i <= bars.length; i++) {
    const curr = bars[i];
    const prev = bars[i - 1];
    const changed = i === bars.length || curr.regime !== prev.regime ||
      (curr.regime === 'TRENDING' && curr.trendDir !== prev.trendDir);

    if (changed) {
      episodes.push({
        regime:   prev.regime,
        trendDir: prev.trendDir,
        startIdx: start,
        endIdx:   i - 1,
        days:     i - start,
      });
      start = i;
    }
  }
  return episodes;
}
