/**
 * ic-matrix.config.ts
 *
 * Tabla IC por símbolo — validada en backtests lifetime (5+ años).
 *
 * Capital: capital_actual = max_capital_usd (de colibri-params.json) × kelly_fraction
 *   LPSY:           kelly_fraction 0.47-0.60 — señales frecuentes, sizing moderado
 *   FAILURE_SWING:  kelly_fraction 1.00      — eventos raros, convicción máxima, usar tope
 *
 * Umbrales de producción:
 *   ic4h  > 0.30 → señal fuerte
 *   icir  > 0.50 → señal estable (excepto FAILURE_SWING que puede tener ICIR=0 con IC=1.000)
 *   n     > 30   → muestra estadísticamente relevante
 *
 * Para agregar un símbolo: correr ic-matrix-[symbol]-lifetime.cjs
 * y agregar su entrada aquí. Cero cambios en IcMatrixService.
 */

import type { IcLookupEntry } from './ic-matrix.types';

// ─── SOLUSDT — validado lifetime Sep 2020 → Jun 2026 (N=48.065) ──────────────

const SOL_IC_TABLE: IcLookupEntry[] = [
  // ── LPSY — señales de continuación (alta N, ICIR alto) ─────────────────────
  {
    key: 'BEAR+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.501,
    icir: 4.52,
    n: 7301,
    magWin: 1.61,
    magLoss: 2.16,
    sl_pct: 2.6,
    tp_pct: 1.3,
    kelly_fraction: 0.6,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'BEAR+GRIS_CLEAN+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.51,
    icir: 2.55,
    n: 2701,
    magWin: 1.17,
    magLoss: 1.72,
    sl_pct: 2.1,
    tp_pct: 0.9,
    kelly_fraction: 0.6,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'BEAR+LATERAL+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.658,
    icir: 1.57,
    n: 892,
    magWin: 1.36,
    magLoss: 1.54,
    sl_pct: 1.9,
    tp_pct: 1.1,
    kelly_fraction: 0.6,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'BEAR+GRIS_NOISY+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.53,
    icir: 1.21,
    n: 501,
    magWin: 1.01,
    magLoss: 1.84,
    sl_pct: 2.2,
    tp_pct: 0.8,
    kelly_fraction: 0.5,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'NEUTRAL+PLATEAU_OB',
    direction: 'SHORT',
    ic4h: -0.516,
    icir: 2.22,
    n: 1511,
    magWin: 1.19,
    magLoss: 1.38,
    sl_pct: 1.7,
    tp_pct: 1.0,
    kelly_fraction: 0.6,
    leverage: 10,
    entryMechanism: 'LPSY',
  },

  // ── FAILURE_SWING — señales de reversión en extremo (IC extremo, baja N) ───
  {
    key: 'BULL+PLATEAU_OS',
    direction: 'LONG',
    ic4h: 1.0,
    icir: 0.0,
    n: 49,
    magWin: 5.44,
    magLoss: 0.0,
    sl_pct: 0.5,
    tp_pct: 4.3,
    kelly_fraction: 1.0,
    leverage: 7,
    entryMechanism: 'FAILURE_SWING',
  },
  {
    key: 'BEAR+PLATEAU_OB',
    direction: 'SHORT',
    ic4h: -0.927,
    icir: 5.65,
    n: 55,
    magWin: 0.35,
    magLoss: 3.95,
    sl_pct: 4.7,
    tp_pct: 0.3,
    kelly_fraction: 1.0,
    leverage: 7,
    entryMechanism: 'FAILURE_SWING',
  },
  {
    key: 'NEUTRAL+TRENDING+EXTREME_OS',
    direction: 'LONG',
    ic4h: 0.756,
    icir: 1.92,
    n: 41,
    magWin: 4.1,
    magLoss: 1.8,
    sl_pct: 2.2,
    tp_pct: 3.3,
    kelly_fraction: 0.85,
    leverage: 7,
    entryMechanism: 'FAILURE_SWING',
  },
];

// ─── NEARUSDT — validado lifetime Ene 2021 → Jun 2026 (N=45.278) ─────────────

const NEAR_IC_TABLE: IcLookupEntry[] = [
  // ── LPSY ────────────────────────────────────────────────────────────────────
  {
    key: 'BEAR+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.458,
    icir: 2.09,
    n: 7299,
    magWin: 1.72,
    magLoss: 2.22,
    sl_pct: 2.7,
    tp_pct: 1.4,
    kelly_fraction: 0.47,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'BEAR+GRIS_CLEAN+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.505,
    icir: 2.45,
    n: 2411,
    magWin: 1.64,
    magLoss: 2.15,
    sl_pct: 2.6,
    tp_pct: 1.3,
    kelly_fraction: 0.47,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'BEAR+LATERAL+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.529,
    icir: 1.57,
    n: 892,
    magWin: 1.55,
    magLoss: 2.09,
    sl_pct: 2.5,
    tp_pct: 1.2,
    kelly_fraction: 0.47,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'NEUTRAL+TRENDING+PLATEAU_OB',
    direction: 'SHORT',
    ic4h: -0.576,
    icir: 1.28,
    n: 580,
    magWin: 1.82,
    magLoss: 2.27,
    sl_pct: 2.7,
    tp_pct: 1.5,
    kelly_fraction: 0.47,
    leverage: 10,
    entryMechanism: 'LPSY',
  },

  // ── FAILURE_SWING ────────────────────────────────────────────────────────────
  {
    key: 'BULL+PLATEAU_OS',
    direction: 'LONG',
    ic4h: 1.0,
    icir: 0.0,
    n: 56,
    magWin: 4.77,
    magLoss: 0.0,
    sl_pct: 0.5,
    tp_pct: 3.8,
    kelly_fraction: 1.0,
    leverage: 7,
    entryMechanism: 'FAILURE_SWING',
  },
  {
    key: 'BEAR+PLATEAU_OB',
    direction: 'SHORT',
    ic4h: -0.925,
    icir: 4.26,
    n: 53,
    magWin: 2.14,
    magLoss: 4.17,
    sl_pct: 5.0,
    tp_pct: 1.7,
    kelly_fraction: 0.85,
    leverage: 7,
    entryMechanism: 'FAILURE_SWING',
  },
  {
    key: 'NEUTRAL+TRENDING+EXTREME_OS',
    direction: 'LONG',
    ic4h: 0.61,
    icir: 1.37,
    n: 41,
    magWin: 5.24,
    magLoss: 2.73,
    sl_pct: 3.3,
    tp_pct: 4.2,
    kelly_fraction: 0.85,
    leverage: 7,
    entryMechanism: 'FAILURE_SWING',
  },
];

// ─── ATOMUSDT — validado lifetime Ene 2021 → Jun 2026 (N=45.328) ─────────────
// Destacado: BULL+PLATEAU_OS tiene ICIR=5.20 (el más alto visto) — señal de producción continua

const ATOM_IC_TABLE: IcLookupEntry[] = [
  // ── LPSY ────────────────────────────────────────────────────────────────────
  {
    key: 'BEAR+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.48,
    icir: 3.28,
    n: 7411,
    magWin: 1.49,
    magLoss: 1.95,
    sl_pct: 2.3,
    tp_pct: 1.2,
    kelly_fraction: 0.48,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'BEAR+GRIS_CLEAN+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.452,
    icir: 2.21,
    n: 2580,
    magWin: 1.53,
    magLoss: 1.87,
    sl_pct: 2.2,
    tp_pct: 1.2,
    kelly_fraction: 0.48,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'BEAR+LATERAL+NEUTRAL',
    direction: 'SHORT',
    ic4h: -0.548,
    icir: 1.79,
    n: 970,
    magWin: 1.37,
    magLoss: 1.74,
    sl_pct: 2.1,
    tp_pct: 1.1,
    kelly_fraction: 0.48,
    leverage: 10,
    entryMechanism: 'LPSY',
  },
  {
    key: 'NEUTRAL+TRENDING+PLATEAU_OB',
    direction: 'SHORT',
    ic4h: -0.566,
    icir: 1.65,
    n: 617,
    magWin: 1.63,
    magLoss: 1.93,
    sl_pct: 2.3,
    tp_pct: 1.3,
    kelly_fraction: 0.48,
    leverage: 10,
    entryMechanism: 'LPSY',
  },

  // ── FAILURE_SWING ────────────────────────────────────────────────────────────
  {
    key: 'BULL+PLATEAU_OS',
    direction: 'LONG',
    // ICIR=5.20 — señal de producción continua (único en toda la matriz)
    ic4h: 0.957,
    icir: 5.2,
    n: 46,
    magWin: 5.18,
    magLoss: 0.0,
    sl_pct: 0.5,
    tp_pct: 4.1,
    kelly_fraction: 1.0,
    leverage: 7,
    entryMechanism: 'FAILURE_SWING',
  },
  {
    key: 'BEAR+PLATEAU_OB',
    direction: 'SHORT',
    ic4h: -1.0,
    icir: 0.0,
    n: 69,
    magWin: 0.0,
    magLoss: 3.4,
    // 100% accuracy → magWin=0 (nunca subió). TP = magLoss × 0.8 = caída promedio capturada.
    sl_pct: 1.5,
    tp_pct: 2.7,
    kelly_fraction: 1.0,
    leverage: 7,
    entryMechanism: 'FAILURE_SWING',
  },
  {
    key: 'NEUTRAL+TRENDING+EXTREME_OS',
    direction: 'LONG',
    ic4h: 0.939,
    icir: 2.12,
    n: 33,
    magWin: 3.91,
    magLoss: 0.0,
    sl_pct: 0.5,
    tp_pct: 3.1,
    kelly_fraction: 1.0,
    leverage: 7,
    entryMechanism: 'FAILURE_SWING',
  },
];

// ─── Registro global por símbolo ──────────────────────────────────────────────

export const IC_TABLES: Record<string, IcLookupEntry[]> = {
  SOLUSDT: SOL_IC_TABLE,
  NEARUSDT: NEAR_IC_TABLE,
  ATOMUSDT: ATOM_IC_TABLE,
  // Agregar más símbolos a medida que se corran los backtests lifetime
};

/** Umbrales mínimos para emitir señal */
export const IC_THRESHOLDS = {
  minIc4h: 0.3,
  minIcir: 0.5,
  minN: 30,
} as const;
