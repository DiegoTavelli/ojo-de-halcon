// ── Forming Candle Config Builder ─────────────────────────────────────────────
// Calibra los parámetros del FormingCandleWorker según el mecanismo de entrada.
// Mismo patrón que pressure-config.builder.ts — un Record<MechanismTag, Config>
// con una función buildWorkerConfig() que inyecta el referenceRsi dinámico.
//
// Watchdog types:
//   peak1_drop      — M1_EARLY: live drop desde peak1 < threshold → DEFER
//   peak2_recovery  — M2: RSI sube por encima de peak2 + threshold → DEFER
//   rsi_velocity    — M3: RSI sube > threshold pts entre snaps → DEFER
//   none            — M1 directo: sin watchdog RSI
//
// Referencia: docs/arquitectura/colibri/entry-mechanisms/README.md
// ─────────────────────────────────────────────────────────────────────────────

import type { MechanismTag } from '../entry-filters/entry-filter.interface';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type WatchdogType =
  | 'peak1_drop' // M1_EARLY
  | 'peak2_recovery' // M2
  | 'rsi_velocity' // M3
  | 'none'; // M1

export interface WatchdogConfig {
  type: WatchdogType;
  /** Threshold numérico que dispara el DEFER según el tipo */
  threshold: number;
  /**
   * RSI de referencia dinámica — se inyecta en buildWorkerConfig().
   * peak1_drop:     peak1Rsi del mecanismo M1_EARLY
   * peak2_recovery: peak2Rsi (swing.extremum2) del mecanismo M2
   * rsi_velocity:   no aplica (undefined)
   * none:           no aplica (undefined)
   */
  referenceRsi?: number;
}

export interface WorkerConfig {
  /** M/4 snaps confirmados para disparar ENTER */
  confirmThreshold: 1 | 2 | 3;
  /** Score mínimo por snapshot para contar como confirmación */
  snapshotConfirmScore: number;
  /** Minuto mínimo de la vela 15m antes de empezar a evaluar */
  minMinutes: number;
  /** Minuto máximo — después de este → EXPIRED */
  maxMinutes: number;
  /** Watchdog RSI que puede cancelar el worker antes de que confirme */
  watchdog: WatchdogConfig;
}

// ─── Config base por mecanismo ────────────────────────────────────────────────

const BASE: Record<MechanismTag, WorkerConfig> = {
  // Entrada anticipada — RSI todavía cayendo, peak2 no formado.
  // Estricto: snapshotScore=3 (CLV+body+OB alineados), esperar min 10 (2 velas 5m).
  // Watchdog: si live drop recupera < 5pts → tesis rota → DEFER al engine RSI.
  M1_EARLY: {
    confirmThreshold: 2,
    snapshotConfirmScore: 3,
    minMinutes: 10,
    maxMinutes: 12,
    watchdog: { type: 'peak1_drop', threshold: 5.0 },
  },

  // Pullback directo confirmado — peak1 fuerte, sin worker anterior.
  // Estándar: snapshotScore=2, min 5. Sin watchdog RSI.
  M1: {
    confirmThreshold: 2,
    snapshotConfirmScore: 2,
    minMinutes: 5,
    maxMinutes: 12,
    watchdog: { type: 'none', threshold: 0 },
  },

  // Failure swing en peak2 — entramos antes del CONFIRMED clásico.
  // Más exigente: 3/4 snaps score≥3, esperar min 8 para ver rechazo sostenido.
  // Watchdog: si RSI sube > peak2 + 1.5pts → rebote no falló → DEFER a CONFIRMED.
  M2: {
    confirmThreshold: 3,
    snapshotConfirmScore: 3,
    minMinutes: 8,
    maxMinutes: 13,
    watchdog: { type: 'peak2_recovery', threshold: 1.5 },
  },

  // LPSY — entrada sin peak2, velas cerradas ya confirmaron no demand.
  // Mini-Worker: solo validar que la vela actual no tiene compradores activos.
  // 2/3 snaps (los primeros 60s), expirar en minuto 8.
  // Watchdog: velocidad RSI — si sube > 3pts entre snaps → compradores → DEFER.
  M3: {
    confirmThreshold: 2,
    snapshotConfirmScore: 3,
    minMinutes: 2,
    maxMinutes: 8,
    watchdog: { type: 'rsi_velocity', threshold: 3.0 },
  },
};

// ─── Builder ──────────────────────────────────────────────────────────────────

/**
 * Retorna la WorkerConfig para el mecanismo dado, inyectando el referenceRsi
 * dinámico en el watchdog (peak1Rsi para M1_EARLY, peak2Rsi para M2).
 *
 * Para M1_EARLY: pasar peak1Rsi (swing.extremum1 capturado en live)
 * Para M2:       pasar peak2Rsi (swing.extremum2)
 * Para M1/M3:    referenceRsi no aplica (se ignora)
 */
export function buildWorkerConfig(
  mechanism: MechanismTag,
  referenceRsi?: number,
): WorkerConfig {
  const base = BASE[mechanism];
  // Spread profundo del watchdog para no mutar el BASE
  const watchdog: WatchdogConfig = {
    ...base.watchdog,
    referenceRsi: referenceRsi ?? base.watchdog.referenceRsi,
  };
  return { ...base, watchdog };
}
