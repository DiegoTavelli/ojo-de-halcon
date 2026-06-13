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
// Universo validado en sg-13 (backtesting 2020-2026, 33 símbolos):
//   Tier 1 — Claros  (>$3,000 PnL, enabled: true  — activos desde el inicio)
//   Tier 2 — Buenos  ($2,000–3,000 PnL, enabled: true)
//   Tier 3 — Soporte (<$2,000 PnL o historia corta, enabled: false — activar post-validación Tier 1+2)
//
// Capital inicial testnet: $100 disponible
//   Tier 1 (7 símbolos): $7 c/u | Tier 2 (8 símbolos): $6 c/u
//   Máximo desplegado si todos abren: $7×7 + $6×8 = $97 (pool $100, buffer $3)
//   En práctica: 2-3 activos simultáneos — el pool controla la concurrencia

export const SG_SYMBOL_PARAMS: Record<string, SgSymbolParams> = {
  // ══════════════════════════════════════════════════════════════════════════
  // TIER 1 — Claros (>$3,000 PnL en backtesting)
  // ══════════════════════════════════════════════════════════════════════════

  DOTUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  NEARUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  AVAXUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  ATOMUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  RUNEUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  SOLUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  ETHUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },

  // ══════════════════════════════════════════════════════════════════════════
  // TIER 2 — Buenos ($2,000–3,000 PnL)
  // ══════════════════════════════════════════════════════════════════════════

  FILUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  LINKUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  CRVUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  XRPUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  AAVEUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  UNIUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  BNBUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  LTCUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },

  // ══════════════════════════════════════════════════════════════════════════
  // TIER 3 — Soporte (<$2,000 PnL o historia corta)
  // Nota: símbolos de precio muy bajo (ENA, STRK, SEI, 1000PEPE, DOGE)
  // pueden fallar por notional < $5/nivel — el pool libera capital automáticamente.
  // ══════════════════════════════════════════════════════════════════════════

  DOGEUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  BCHUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  OPUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  INJUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  LDOUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  WIFUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  FETUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  TIAUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  ARBUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  WLDUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  PENDLEUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  STRKUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  SUIUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  ENAUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  APTUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  '1000PEPEUSDT': { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  SEIUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
  JUPUSDT: { enabled: true, capitalUSD: 20, ...SG_DEFAULTS },
};

// ─── Lista de símbolos activos (los que corren en producción) ─────────────────

export const SG_ACTIVE_SYMBOLS: string[] = Object.entries(SG_SYMBOL_PARAMS)
  .filter(([, p]) => p.enabled)
  .map(([sym]) => sym);

// ─── Precisiones estáticas USDT-M (fallback si Binance no responde) ───────────
//
// Valores obtenidos de /fapi/v1/exchangeInfo el 2026-06-12.
// quantityPrecision y tickSize son fijos por contrato de futuros — solo cambian
// si Binance relista el par (se anunciaría con días de anticipación).
// Si se agrega un símbolo nuevo al universo: verificar en fapi y agregar aquí.

export const SG_SYMBOL_SPECS: Record<
  string,
  { quantityPrecision: number; tickSize: number }
> = {
  '1000PEPEUSDT': { quantityPrecision: 0, tickSize: 0.0000001 },
  AAVEUSDT: { quantityPrecision: 1, tickSize: 0.01 },
  APTUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  ARBUSDT: { quantityPrecision: 1, tickSize: 0.00001 },
  ATOMUSDT: { quantityPrecision: 2, tickSize: 0.001 },
  AVAXUSDT: { quantityPrecision: 0, tickSize: 0.001 },
  BCHUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  BNBUSDT: { quantityPrecision: 2, tickSize: 0.01 },
  CRVUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  DOGEUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  DOTUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  ENAUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  ETHUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  FETUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  FILUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  INJUSDT: { quantityPrecision: 1, tickSize: 0.001 },
  JUPUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  LDOUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  LINKUSDT: { quantityPrecision: 2, tickSize: 0.001 },
  LTCUSDT: { quantityPrecision: 3, tickSize: 0.01 },
  NEARUSDT: { quantityPrecision: 0, tickSize: 0.001 },
  OPUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  PENDLEUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  RUNEUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  SEIUSDT: { quantityPrecision: 0, tickSize: 0.00001 },
  SOLUSDT: { quantityPrecision: 2, tickSize: 0.01 },
  STRKUSDT: { quantityPrecision: 1, tickSize: 0.00001 },
  SUIUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  TIAUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  UNIUSDT: { quantityPrecision: 0, tickSize: 0.001 },
  WIFUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
  WLDUSDT: { quantityPrecision: 0, tickSize: 0.0001 },
  XRPUSDT: { quantityPrecision: 1, tickSize: 0.0001 },
};

// ─── Config del pool ──────────────────────────────────────────────────────────

export const SG_POOL_CONFIG = {
  totalUSD: 100,
  /** Mínimo que debe quedar disponible antes de abrir un nuevo grid */
  minReserveUSD: 6,
  /** Capital máximo que puede estar desplegado simultáneamente */
  maxDeployedPct: 0.97,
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
