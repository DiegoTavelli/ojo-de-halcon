/**
 * halcon.config.ts — Tipos y registro de símbolos Ojo de Halcón.
 *
 * Para agregar un símbolo nuevo:
 *   1. Correr backtest smcbb-backtest.cjs --symbol=XXXUSDT --export
 *   2. Crear filters/xxx-halcon.filter.ts calibrado desde datos reales
 *   3. Agregar entrada en HALCON_SYMBOLS
 *   4. Agregar parámetros en halcon-params.json
 *   Sin cambios en halcon.service.ts.
 */

export type {
  HalconSignal,
  HalconFilterResult,
  HalconSymbolConfig,
  HalconSymbolParams,
} from './halcon.types';

import { filterSOLHalcon } from './filters/sol-halcon.filter';
import type { HalconSymbolConfig } from './halcon.types';

export const HALCON_SYMBOLS: Record<string, HalconSymbolConfig> = {
  SOLUSDT: { filter: filterSOLHalcon },
};
