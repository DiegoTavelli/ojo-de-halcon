/**
 * smart-grids/framework/strategies/neutral.ts
 *
 * Estrategia NEUTRAL: grid simétrico sin bias direccional.
 * Condición óptima: ADX < 20 + CI > 61.8 (LATERAL en el scan del motor).
 * También opera en GRIS_CLEAN con capital reducido.
 */

import type { Candle } from '../indicators/index';
import { calcBB, calcAtr } from '../indicators/index';
import type { GridConfig } from '../engine/grid-simulator';

export interface NeutralStrategyConfig {
  capitalUSD:   number;
  leverage:     number;
  levels:       number;    // default: 10
  atrMultiplier: number;   // spacing = ATR_pct × multiplier (default: 0.6)
  fundingPer8h: number;
  /** Si true, el capital se reduce 30% (zona GRIS vs LATERAL confirmado) */
  reducedSize?: boolean;
}

/**
 * Construye un GridConfig neutral para una vela específica.
 * Los límites del grid se calculan con BB(20,2).
 */
export function buildNeutralConfig(
  candles:  Candle[],
  barIdx:   number,
  opts:     NeutralStrategyConfig,
): GridConfig | null {
  if (barIdx < 20) return null;

  const closes  = candles.map((c) => c.c);
  const bbAll   = calcBB(closes, 20, 2.0);
  const atrAll  = calcAtr(candles, 14);

  const bb    = { mid: bbAll.mid[barIdx], upper: bbAll.upper[barIdx], lower: bbAll.lower[barIdx] };
  const atr   = atrAll[barIdx];
  const price = candles[barIdx].c;

  if (isNaN(bb.mid) || isNaN(atr) || price <= 0) return null;

  const atrPct   = atr / price;
  const spacing  = Math.min(Math.max(atrPct * opts.atrMultiplier, 0.01), 0.04);
  const capital  = opts.reducedSize ? opts.capitalUSD * 0.70 : opts.capitalUSD;

  return {
    type:         'NEUTRAL',
    centerPrice:  bb.mid,
    upperLimit:   bb.upper,
    lowerLimit:   bb.lower,
    spacingPct:   spacing,
    levels:       opts.levels ?? 10,
    capitalUSD:   capital,
    leverage:     opts.leverage,
    wel:          0.50,
    fundingPer8h: opts.fundingPer8h,
  };
}
