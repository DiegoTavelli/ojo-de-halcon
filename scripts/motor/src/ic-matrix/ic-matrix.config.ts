/**
 * ic-matrix.config.ts
 *
 * Tabla IC por símbolo — validada en backtests lifetime (5+ años).
 * Cada entrada tiene: key, direction, ic4h, icir, sl_pct, tp_pct, capital, mechanism.
 *
 * Umbrales de producción:
 *   ic4h  > 0.30 → señal fuerte
 *   icir  > 0.50 → señal estable en el tiempo
 *   n     > 30   → muestra estadísticamente relevante
 *
 * Para agregar un símbolo: correr ic-matrix-[symbol]-lifetime.cjs
 * y agregar su entrada aquí. Cero cambios en IcMatrixService.
 */

import type { IcLookupEntry } from './ic-matrix.types';

// ─── SOLUSDT — validado lifetime Sep 2020 → Jun 2026 (N=48.065) ──────────────

const SOL_IC_TABLE: IcLookupEntry[] = [
  // ── Tipo A — señales continuas (alta N, ICIR alto) ─────────────────────────
  {
    key: 'BEAR+NEUTRAL',          // S1+RSI (sin S2)
    direction: 'SHORT',
    ic4h: -0.501, icir: 4.52, n: 7301,
    magWin: 1.61, magLoss: 2.16,
    sl_pct: 2.6, tp_pct: 1.3,
    capital: 60,
    entryMechanism: 'BB_DUAL',
    type: 'TYPE_A',
  },
  {
    key: 'BEAR+GRIS_CLEAN+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.510, icir: 2.55, n: 2701,
    magWin: 1.17, magLoss: 1.72,
    sl_pct: 2.1, tp_pct: 0.9,
    capital: 60,
    entryMechanism: 'BB_DUAL',
    type: 'TYPE_A',
  },
  {
    key: 'BEAR+LATERAL+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.658, icir: 1.57, n: 892,   // datos NEAR; SOL equiv ~-0.623
    magWin: 1.36, magLoss: 1.54,
    sl_pct: 1.9, tp_pct: 1.1,
    capital: 60,
    entryMechanism: 'BB_DUAL',
    type: 'TYPE_A',
  },
  {
    key: 'BEAR+GRIS_NOISY+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.530, icir: 1.21, n: 501,
    magWin: 1.01, magLoss: 1.84,
    sl_pct: 2.2, tp_pct: 0.8,
    capital: 50,
    entryMechanism: 'BB_DUAL',
    type: 'TYPE_A',
  },
  {
    key: 'NEUTRAL+PLATEAU_OB',
    direction: 'SHORT',
    ic4h: -0.516, icir: 2.22, n: 1511,
    magWin: 1.19, magLoss: 1.38,
    sl_pct: 1.7, tp_pct: 1.0,
    capital: 60,
    entryMechanism: 'BB_DUAL',
    type: 'TYPE_A',
  },

  // ── Tipo B — señales de evento (IC extremo, baja N) ────────────────────────
  {
    key: 'BULL+PLATEAU_OS',       // S1+RSI — fondo de corrección en bull run
    direction: 'LONG',
    ic4h: 1.000, icir: 0.00, n: 49,
    magWin: 5.44, magLoss: 0.00,
    sl_pct: 0.5, tp_pct: 4.3,
    capital: 150,
    entryMechanism: 'FAILURE_SWING',
    type: 'TYPE_B',
  },
  {
    key: 'BEAR+PLATEAU_OB',       // S1+RSI — agotamiento en bear
    direction: 'SHORT',
    ic4h: -0.927, icir: 5.65, n: 55,
    magWin: 0.35, magLoss: 3.95,
    sl_pct: 4.7, tp_pct: 0.3,
    capital: 150,
    entryMechanism: 'FAILURE_SWING',
    type: 'TYPE_B',
  },
  {
    key: 'NEUTRAL+TRENDING+EXTREME_OS',
    direction: 'LONG',
    ic4h: 0.756, icir: 1.92, n: 41,
    magWin: 4.10, magLoss: 1.80,
    sl_pct: 2.2, tp_pct: 3.3,
    capital: 100,
    entryMechanism: 'FAILURE_SWING',
    type: 'TYPE_B',
  },
];

// ─── NEARUSDT — validado lifetime Ene 2021 → Jun 2026 (N=45.278) ─────────────

const NEAR_IC_TABLE: IcLookupEntry[] = [
  // ── Tipo A ──────────────────────────────────────────────────────────────────
  {
    key: 'BEAR+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.458, icir: 2.09, n: 7299,
    magWin: 1.72, magLoss: 2.22,
    sl_pct: 2.7, tp_pct: 1.4,
    capital: 47,
    entryMechanism: 'BB_DUAL',
    type: 'TYPE_A',
  },
  {
    key: 'BEAR+GRIS_CLEAN+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.505, icir: 2.45, n: 2411,
    magWin: 1.64, magLoss: 2.15,
    sl_pct: 2.6, tp_pct: 1.3,
    capital: 47,
    entryMechanism: 'BB_DUAL',
    type: 'TYPE_A',
  },
  {
    key: 'BEAR+LATERAL+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.529, icir: 1.57, n: 892,
    magWin: 1.55, magLoss: 2.09,
    sl_pct: 2.5, tp_pct: 1.2,
    capital: 47,
    entryMechanism: 'BB_DUAL',
    type: 'TYPE_A',
  },
  {
    key: 'NEUTRAL+TRENDING+PLATEAU_OB',
    direction: 'SHORT',
    ic4h: -0.576, icir: 1.28, n: 580,
    magWin: 1.82, magLoss: 2.27,
    sl_pct: 2.7, tp_pct: 1.5,
    capital: 47,
    entryMechanism: 'BB_DUAL',
    type: 'TYPE_A',
  },

  // ── Tipo B ──────────────────────────────────────────────────────────────────
  {
    key: 'BULL+PLATEAU_OS',
    direction: 'LONG',
    ic4h: 1.000, icir: 0.00, n: 56,
    magWin: 4.77, magLoss: 0.00,
    sl_pct: 0.5, tp_pct: 3.8,
    capital: 150,
    entryMechanism: 'FAILURE_SWING',
    type: 'TYPE_B',
  },
  {
    key: 'BEAR+PLATEAU_OB',
    direction: 'SHORT',
    ic4h: -0.925, icir: 4.26, n: 53,
    magWin: 2.14, magLoss: 4.17,
    sl_pct: 5.0, tp_pct: 1.7,
    capital: 120,
    entryMechanism: 'FAILURE_SWING',
    type: 'TYPE_B',
  },
  {
    key: 'NEUTRAL+TRENDING+EXTREME_OS',
    direction: 'LONG',
    ic4h: 0.610, icir: 1.37, n: 41,
    magWin: 5.24, magLoss: 2.73,
    sl_pct: 3.3, tp_pct: 4.2,
    capital: 100,
    entryMechanism: 'FAILURE_SWING',
    type: 'TYPE_B',
  },
];

// ─── Registro global por símbolo ──────────────────────────────────────────────

export const IC_TABLES: Record<string, IcLookupEntry[]> = {
  SOLUSDT: SOL_IC_TABLE,
  NEARUSDT: NEAR_IC_TABLE,
  // Agregar más símbolos a medida que se corran los backtests lifetime
};

/** Umbrales mínimos para emitir señal. Filters sobre la tabla. */
export const IC_THRESHOLDS = {
  minIc4h: 0.30,
  minIcir: 0.50,
  minN: 30,
} as const;

/** Palancas por tipo de señal */
export const IC_LEVERAGE: Record<'TYPE_A' | 'TYPE_B', number> = {
  TYPE_A: 10,
  TYPE_B: 7,
};
