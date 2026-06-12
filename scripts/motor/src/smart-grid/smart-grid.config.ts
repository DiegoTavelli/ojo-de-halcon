/**
 * smart-grid.config.ts
 *
 * Tabla de símbolos habilitados y parámetros del sistema Smart Grid.
 *
 * Parámetros validados en backtesting (sg-08, sg-09):
 *   spacingPct:  0.020  (2.0%) — óptimo encontrado en sg-08
 *   atrMult:     5      → rango = ATR(14,1D) × 5 × 0.80 ≈ ±14-28% según símbolo
 *   wel:         0.60   — límite de exposición anti-martingale
 *   leverage:    5
 *
 * Capital: el pool total ($1000) se divide en porciones por símbolo.
 *   Concurrencia promedio: 3.4 símbolos activos (de sg-09).
 *   Con $150/símbolo, 6 símbolos caben en el pool y el peak es 90%.
 *   Empezar conservador: 4 símbolos × $150 = $600 desplegado máximo.
 *
 * Para agregar un símbolo:
 *   1. Agregar entrada en SG_SYMBOL_PARAMS
 *   2. Agregar en SG_ACTIVE_SYMBOLS
 *   Cero cambios en ningún servicio.
 */

import type { SgSymbolParams } from './smart-grid.types';

// ─── Parámetros base (aplicados si no hay override) ─────────────────────────

export const SG_DEFAULTS: Omit<SgSymbolParams, 'enabled' | 'capitalUSD'> = {
  leverage: 5,
  spacingPct: 0.02, // 2.0%
  atrMult: 5, // rango trigger = ATR × 5 × 0.80
  wel: 0.8, // validado en sg-16: 0.80 óptimo (sg-10/11 usaban 0.60 — versión anterior)
  minAtrPct: 0.015, // no abrir si ATR < 1.5% (mercado demasiado quieto)
};

// ─── Parámetros por símbolo ───────────────────────────────────────────────────
//
// Ordenados por PnL en sg-09 (backtest 2020-2026):
//   DOT +$19,759 | ATOM +$14,158 | NEAR +$13,796 | SUI +$11,443
//   INJ +$10,448 | RENDER +$6,748 | APT +$6,374 | OP +$6,865

export const SG_SYMBOL_PARAMS: Record<string, SgSymbolParams> = {
  // ── Tier 1: mejores PnL/DD (arrancar con estos) ───────────────────────────

  DOTUSDT: {
    enabled: true,
    capitalUSD: 150,
    ...SG_DEFAULTS,
  },

  ATOMUSDT: {
    enabled: true,
    capitalUSD: 150,
    ...SG_DEFAULTS,
  },

  NEARUSDT: {
    enabled: true,
    capitalUSD: 150,
    ...SG_DEFAULTS,
  },

  SUIUSDT: {
    enabled: true,
    ...SG_DEFAULTS,
    // SUI tiene historia más corta — empezar conservador
    capitalUSD: 100,
  },

  // ── Tier 2: buenos PnL pero más DD (activar en segunda fase) ─────────────

  INJUSDT: {
    enabled: false, // activar después de validar Tier 1 en producción
    capitalUSD: 150,
    ...SG_DEFAULTS,
  },

  RENDERUSDT: {
    enabled: false,
    capitalUSD: 100,
    ...SG_DEFAULTS,
    // historia más corta (~2023)
    minAtrPct: 0.02,
  },

  APTUSDT: {
    enabled: false,
    capitalUSD: 100,
    ...SG_DEFAULTS,
  },

  OPUSDT: {
    enabled: false,
    ...SG_DEFAULTS,
    // OP tuvo el mayor MaxDD (-$3261) → capital más conservador
    capitalUSD: 75,
    wel: 0.45,
  },
};

// ─── Lista de símbolos activos (los que corren en producción) ─────────────────

export const SG_ACTIVE_SYMBOLS: string[] = Object.entries(SG_SYMBOL_PARAMS)
  .filter(([, p]) => p.enabled)
  .map(([sym]) => sym);

// ─── Config del pool ──────────────────────────────────────────────────────────

export const SG_POOL_CONFIG = {
  totalUSD: 1000,
  /** Mínimo que debe quedar disponible antes de abrir un nuevo grid */
  minReserveUSD: 100,
  /** Capital máximo que puede estar desplegado simultáneamente */
  maxDeployedPct: 0.9,
} as const;

// ─── Stop dinámico ────────────────────────────────────────────────────────────
//
// Stop = liqPrice × SG_STOP_BUFFER
// Validado en sg-15: buffer óptimo = 1.10 (10% sobre liquidación)
// → 44 liquidaciones evitadas, solo 7 falsos positivos vs 64 sin stop

export const SG_STOP_CONFIG = {
  /** Multiplicador sobre liqPrice para el stop: 1.10 = 10% sobre liquidación */
  buffer: 1.1,
  /** MMR de Binance para notional < $5,000 (todos nuestros grids) */
  mmr: 0.004,
  /** Mover el stop solo si el nuevo precio es mayor al actual (trailing up) */
  onlyMoveUp: true,
} as const;

// ─── Parámetros del motor ────────────────────────────────────────────────────

export const SG_ENGINE_CONFIG = {
  /** Velas diarias mínimas para calcular indicadores */
  minCandlesRequired: 60,
  /** ATR period */
  atrPeriod: 14,
  /** ADX period */
  adxPeriod: 14,
  /** SMA period para filtro de tendencia */
  smaPeriod: 50,
  /** CI period */
  ciPeriod: 14,
  /** Velas estables consecutivas para confirmar floor/ceiling antes de reabrir */
  floorConfirmBars: 2,
  /** Máximo días esperando floor antes de reabrir igual */
  floorMaxWaitDays: 5,
} as const;
