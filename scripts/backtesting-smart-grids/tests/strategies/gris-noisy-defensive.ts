/**
 * ESTRATEGIA: GRIS_NOISY — Grid Defensivo con Spacing Amplio
 *
 * Cuándo aplica: ADX 18-25 + CI moderado-bajo (señales mixtas)
 * Lo que significa en el scan: celda GRIS_NOISY (ej: SOL, AVAX, DOT, BNB)
 *
 * La idea central:
 *   Esta es la condición más peligrosa para un grid. El mercado no está en lateral
 *   (precio hace movimientos erráticos) ni en tendencia clara (ADX < 25).
 *   Las oscilaciones son impredecibles — a veces el precio llena una orden y no vuelve.
 *
 *   La respuesta correcta NO es un grid normal sino un "mini-grid defensivo":
 *   - Menos niveles (3-4 en lugar de 10)
 *   - Spacing más amplio (1.5-2%) para evitar llenar órdenes en cada movimiento pequeño
 *   - Capital reducido (50-60% del normal)
 *   - Exit agresivo: si 3+ órdenes se llenan sin round-trip, cerrar todo
 *   - Duración máxima: 3-5 días
 *
 *   La investigación dice que en NOISY la peor estrategia es un grid grande — muchas
 *   órdenes se llenan pero el precio no vuelve a cerrarlas → inventario acumulado sin profit.
 *
 * Alternativa válida:
 *   NO operar grid en GRIS_NOISY y esperar a que el régimen se clarifique.
 *   Probamos ambas: operar mini-grid vs no operar, para ver cuál es mejor.
 *
 * Lo que probamos aquí:
 *   Variante N1: mini-grid (4 niveles, spacing wide)
 *   Variante N2: micro-grid (3 niveles, spacing muy wide)
 *   Variante N3: no grid (capital en espera) — baseline de comparación
 *   Variante N4: mini-grid solo en dirección del S1 (semi-direccional)
 */

import type { Candle } from '../../framework/indicators/index';
import { calcAtr } from '../../framework/indicators/index';
import type { GridConfig } from '../../framework/engine/grid-simulator';

export const STRATEGY_NAME = 'GRIS_NOISY_DEFENSIVE';

export interface GrisNoisyConfig {
  capitalUSD:      number;
  leverage:        number;
  levels:          number;    // 3-4 máximo
  atrMult:         number;    // spacing más ancho: ATR_pct × 1.5-2.0
  limitsMult:      number;
  capitalRatio:    number;    // capital real = capitalUSD × capitalRatio (0.5-0.7)
  fundingPer8h:    number;
  s1:              string;
  dirOnly:         boolean;   // si true, solo órdenes en dirección del S1
}

export function buildGrisNoisyConfig(
  candles4h: Candle[],
  barIdx:    number,
  opts:      GrisNoisyConfig,
): GridConfig | null {
  if (barIdx < 30) return null;

  const atrAll = calcAtr(candles4h, 14);
  const atr    = atrAll[barIdx];
  const price  = candles4h[barIdx].c;

  if (isNaN(atr) || price <= 0) return null;

  const atrPct  = atr / price;
  // Spacing amplio para evitar fills espurios en movimientos de ruido
  const spacing = Math.min(Math.max(atrPct * opts.atrMult, 0.015), 0.035);
  const capital = opts.capitalUSD * (opts.capitalRatio ?? 0.50);

  // Límites amplios — en noisy el precio puede hacer excursiones grandes
  const upperLimit = price * (1 + atrPct * opts.limitsMult);
  const lowerLimit = price * (1 - atrPct * opts.limitsMult);

  let type: GridConfig['type'] = 'NEUTRAL';
  if (opts.dirOnly) {
    if (opts.s1 === 'BULL') type = 'LONG';
    if (opts.s1 === 'BEAR') type = 'SHORT';
  }

  return {
    type,
    centerPrice:  price,
    upperLimit,
    lowerLimit,
    spacingPct:   spacing,
    levels:       opts.levels ?? 3,
    capitalUSD:   capital,
    leverage:     opts.leverage,
    wel:          0.35,   // muy conservador — alta incertidumbre
    fundingPer8h: opts.fundingPer8h,
  };
}

export const GRIS_NOISY_VARIANTS: { name: string; opts: Partial<GrisNoisyConfig> }[] = [
  { name: 'N1_mini_grid',         opts: { levels: 4, atrMult: 1.5, limitsMult: 4.0, capitalRatio: 0.50, dirOnly: false } },
  { name: 'N2_micro_grid',        opts: { levels: 3, atrMult: 2.0, limitsMult: 5.0, capitalRatio: 0.40, dirOnly: false } },
  // N3: no grid → el runner lo simula como grid con capitalUSD=0 (baseline P&L=0 trivial)
  { name: 'N4_directional_only',  opts: { levels: 4, atrMult: 1.5, limitsMult: 4.0, capitalRatio: 0.50, dirOnly: true  } },
];
