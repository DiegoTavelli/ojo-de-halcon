/**
 * ESTRATEGIA: GRIS_NOISY
 * Régimen: ADX 18–25, señales mixtas, oscilaciones erráticas.
 *
 * El régimen más peligroso para un grid. Las órdenes se llenan pero
 * el precio no vuelve a cerrar el ciclo → inventario acumulado sin profit.
 * El backtesting previo mostró 0 round-trips en todos los símbolos.
 *
 * Opciones válidas según la investigación:
 *   1. NO operar grid — capital en espera (baseline P&L = 0)
 *   2. Mini-grid muy conservador: pocos niveles, spacing amplio, capital reducido
 *   3. Solo en dirección del S1 (semi-direccional), si hay señal clara
 *
 * La variante "NO_GRID" sirve como benchmark: si el mini-grid no supera
 * el costo de oportunidad de no operar, la decisión es esperar.
 *
 * Parámetros clave cuando SE opera:
 *   - Levels: 3–4 máximo (no acumular inventario)
 *   - Spacing: 1.5–2.5% (amplio — evitar fills espurios)
 *   - Capital: 40–50% del capital base
 *   - WEL: 0.30 (muy conservador)
 */

import type { Candle, ImpulseState } from '../indicators/index';
import { calcAtr } from '../indicators/index';
import type { GridConfig } from '../engine/simulator';

export interface GrisNoisyParams {
  capitalUSD:     number;
  leverage:       number;
  levels:         number;       // 3–4
  spacingAtrMult: number;       // 1.5–2.5
  limitsAtrMult:  number;
  capitalRatio:   number;       // capital real = capitalUSD × ratio
  fundingPerDay:  number;
  s1:             ImpulseState;
  dirOnly:        boolean;      // si true, solo órdenes en dirección del S1
}

export function buildGrisNoisy(
  candles: Candle[],
  idx:     number,
  p:       GrisNoisyParams,
): GridConfig | null {
  if (idx < 50) return null;

  const atrAll = calcAtr(candles, 14);
  const atr    = atrAll[idx];
  const price  = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;

  const atrPct  = atr / price;
  const spacing = Math.min(Math.max(atrPct * p.spacingAtrMult, 0.015), 0.040);
  const capital = p.capitalUSD * p.capitalRatio;

  let type: GridConfig['type'] = 'NEUTRAL';
  if (p.dirOnly) {
    if (p.s1 === 'BULL') type = 'LONG';
    if (p.s1 === 'BEAR') type = 'SHORT';
  }

  return {
    type,
    centerPrice:   price,
    upperLimit:    price * (1 + atrPct * p.limitsAtrMult),
    lowerLimit:    price * (1 - atrPct * p.limitsAtrMult),
    spacingPct:    spacing,
    levels:        p.levels,
    capitalUSD:    capital,
    leverage:      p.leverage,
    wel:           0.30,
    fundingPerDay: p.fundingPerDay,
  };
}

export const GRIS_NOISY_VARIANTS: { id: string; label: string; params: Partial<GrisNoisyParams> }[] = [
  { id: 'GN-SKIP', label: 'No operar (baseline)',     params: { capitalRatio: 0.0 } },   // P&L = 0
  { id: 'GN-A',    label: 'Mini-grid 4 niveles',      params: { levels: 4, spacingAtrMult: 1.5, limitsAtrMult: 5.0, capitalRatio: 0.50, dirOnly: false } },
  { id: 'GN-B',    label: 'Micro-grid 3 niveles',     params: { levels: 3, spacingAtrMult: 2.0, limitsAtrMult: 6.0, capitalRatio: 0.40, dirOnly: false } },
  { id: 'GN-C',    label: 'Dirección S1 solamente',   params: { levels: 4, spacingAtrMult: 1.5, limitsAtrMult: 5.0, capitalRatio: 0.50, dirOnly: true  } },
];
