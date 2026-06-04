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
import type { SignalSource } from './colibri-regime/zone-router';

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
  /** Fuente del scanner: 'T1' | 'ET' | 'BB_DUAL_V2'. Undefined = scanner legacy (no vetar). */
  source?: SignalSource;
  /** CI14 al momento del trigger — enviado por el scanner, usado para trazabilidad */
  ci14?: number;
  /** SMA20 mid-band al momento de la señal — TP dinámico para BB_DUAL_V2 */
  bb_mid?: number;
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
  /** Capital máximo por trade en USD para IC Matrix — el sistema calcula capital_efectivo = max × kelly_fraction */
  max_capital_usd?: number;
  capital: number;
  leverage: number;
  tp_pct: number;
  sl_pct: number;
  /** be-entry.mechanism: mueve SL a entry+floor cuando el precio gana trigger_pct */
  break_even_lock?: {
    trigger_pct: number;
    floor_pct: number;
  };
  /** colibri-guard.service: mueve SL a entry+(floor×dist) cuando el precio gana trigger_pct */
  profit_lock?: {
    trigger_pct: number;
    floor_pct: number;
  };
  /** danger-check.mechanism: activa pressure_1m cuando el precio pierde trigger_pct */
  danger_check?: {
    trigger_pct: number;
    pressure_failsafe_pct: number;
  };
  /** pressure-1m.service: parámetros del loop de salida por velas 1m */
  pressure_1m?: {
    exit_score_threshold: number;
    loss_zone_pct: number;
    cvd_adverse_threshold?: number;
    no_progress_minutes?: number;
    no_progress_min_move_pct?: number;
    use_5m_filter?: boolean;
    consecutive_exit_candles?: number;
  };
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
import { filterSUI } from './filters/sui.filter';
import { filterAPT } from './filters/apt.filter';
import { filterOP } from './filters/op.filter';
import { filterATOM } from './filters/atom.filter';
import { filterARB } from './filters/arb.filter';
import { filterLDO } from './filters/ldo.filter';
import { filterPENDLE } from './filters/pendle.filter';
import { filterINJ } from './filters/inj.filter';
import { filterWLD } from './filters/wld.filter';
import { filterSEI } from './filters/sei.filter';
import { filterRUNE } from './filters/rune.filter';
import { filterTIA } from './filters/tia.filter';

export const COLIBRI_SYMBOLS: Record<string, SymbolConfig> = {
  // ── Calibrados con backtest T1+ET + datos reales de producción ───────────
  SOLUSDT:    { filter: filterSOL },
  NEARUSDT:   { filter: filterNEAR },
  AVAXUSDT:   { filter: filterAVAX },
  DOTUSDT:    { filter: filterDOT },
  LINKUSDT:   { filter: filterLINK },
  SUIUSDT:    { filter: filterSUI },
  APTUSDT:    { filter: filterAPT },
  // ── v0 — vetos BB dual v1 heredados + scoring base (pendiente populate.ts) ─
  OPUSDT:     { filter: filterOP },
  ATOMUSDT:   { filter: filterATOM },
  ARBUSDT:    { filter: filterARB },
  LDOUSDT:    { filter: filterLDO },
  PENDLEUSDT: { filter: filterPENDLE },
  INJUSDT:    { filter: filterINJ },
  WLDUSDT:    { filter: filterWLD },
  SEIUSDT:    { filter: filterSEI },
  RUNEUSDT:   { filter: filterRUNE },
  TIAUSDT:    { filter: filterTIA },
};
