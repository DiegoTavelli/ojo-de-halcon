/**
 * colibri.config.ts — Tipos y registro de símbolos Colibrí.
 *
 * Para agregar un nuevo símbolo:
 *   1. Correr backtest 365d + populate-colibri-responses.cjs --symbol=XXXUSDT
 *   2. Crear filters/xxx.filter.ts con los vetos y scoring calibrados
 *   3. Agregar la entrada en COLIBRI_SYMBOLS abajo
 *   Cero cambios en colibri.service.ts ni en el controller.
 */

import type { SmcResponse } from '../smc/smc.service';

// ─── Tipos ────────────────────────────────────────────────────────────────────

/**
 * Contexto SMC enriquecido por ColibriService antes de pasar la señal a los filtros.
 * Cada filtro consume solo lo que necesita — swingBias, internalBias, recentStructure, etc.
 * Agregar nuevos intervalos acá sin tocar ColibriSignal ni los filtros que no los usen.
 */
export interface SmcContext {
  smc1h?: SmcResponse;
  smc4h?: SmcResponse;
  smc15m?: SmcResponse;
}

export interface ColibriSignal {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  score: number;
  entry: number;
  tp: number;
  sl: number;
  volRatio: number;
  mechaPct: number;
  btcBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  rsi15m: number;
  rsi1h: number;
  /** SMA(14) del RSI 1h — para detectar si RSI está por encima o debajo de su media */
  rsi1hSma?: number;
  hourUTC: number;
  monthUTC: number;
  funding: number; // % funding rate del par al momento del trigger
  bb_pct: number; // profundidad del toque BB: (price - bbMid) / (bbUpper - bbMid), negativo para LONG
  obRatio?: number; // bid_vol / ask_vol al momento de la señal — <1 más vendedores, >1 más compradores
  /** Contexto SMC enriquecido — disponible para todos los filtros, cada uno consume lo que necesita */
  smcContext?: SmcContext;
}

export interface FilterResult {
  approved: boolean;
  decision: 'ENTRAR' | 'ESPERAR' | 'SKIP';
  conviction: 'ALTA' | 'MEDIA' | 'BAJA' | 'VETO';
  score: number;
  /** Threshold mínimo para ENTRAR en este símbolo/dirección. Usado en el display de la barra. */
  threshold: number;
  reason: string;
}

export interface ColibriSymbolParams {
  enabled: boolean;
  capital: number;
  leverage: number;
  tp_pct: number;
  sl_pct: number;
  ts_callback: number;
  /** Step 1 — si el precio llega a este % de ganancia, mover SL al floor. */
  profit_lock_trigger_pct?: number;
  /** Step 1 — SL se mueve a este % de ganancia. */
  profit_lock_floor_pct?: number;
  /** Step 2 — segundo lock a mayor % de ganancia. */
  profit_lock_trigger_pct_2?: number;
  /** Step 2 — SL se mueve a este % de ganancia. */
  profit_lock_floor_pct_2?: number;
  /** BE lock — cuando el precio gana este %, mover SL a entry + be_lock_floor_pct. Default: 0.5% */
  be_lock_trigger_pct?: number;
  /** BE lock — SL se mueve a entry + este % (para cubrir fees). Default: 0.1% */
  be_lock_floor_pct?: number;
}

export interface SymbolConfig {
  filter: (signal: ColibriSignal) => FilterResult;
}

// ─── Registro de símbolos ─────────────────────────────────────────────────────

import { filterSOL } from './filters/sol.filter';
import { filterNEAR } from './filters/near.filter';
import { filterAVAX } from './filters/avax.filter';
import { filterDOT } from './filters/dot.filter';
import { filterLINK } from './filters/link.filter';
import { filterXRP } from './filters/xrp.filter';

export const COLIBRI_SYMBOLS: Record<string, SymbolConfig> = {
  SOLUSDT: { filter: filterSOL },
  NEARUSDT: { filter: filterNEAR },
  AVAXUSDT: { filter: filterAVAX },
  DOTUSDT: { filter: filterDOT },
  LINKUSDT: { filter: filterLINK },
  XRPUSDT: { filter: filterXRP },
};
