// ─── pressure-config.builder.ts ──────────────────────────────────────────────
// Calibra los parámetros del monitor de presión 1m según el mecanismo de entrada,
// dirección y contexto de volumen al momento de entrar.
//
// noProgressMinutes / noProgressMinMovePct:
//   Cuánto tiempo sin avance mínimo antes de considerar el trade "muerto".
//   Threshold: 0.10% para todos — si en N minutos no se movió 0.10% a favor,
//   el trade está genuinamente estancado. Los demás mecanismos (COND-A, COND-C,
//   SL) ya cubren los casos de reversión real.
//
// Escala de paciencia por confirmación del patrón:
//   M1_EARLY (especulativo)   → 20 min
//   M1 (pullback directo)     → 25 min
//   M3 (LPSY sin peak2)       → 20 min
//   M2 (failure swing full)   → 30 min  ← más confirmado = más paciencia
//
// Referencia: docs/arquitectura/colibri/entry-mechanisms/README.md
// ─────────────────────────────────────────────────────────────────────────────

import type { MechanismTag } from '../../colibri/entry-filters/entry-filter.interface';

export interface PressureConfigOverride {
  /** Score mínimo de velas adversas para disparar cierre. */
  exitScoreThreshold: number;
  /** Umbral CVD acumulado adverso (Σnet desde entry). */
  cvdAdverseThreshold: number;
  /** Minutos sin avance favorable para time stop. */
  noProgressMinutes: number;
  /** Velas adversas consecutivas requeridas (condición C). */
  consecutiveExitCandles: number;
  /** % bajo entry que define zona de pérdida. */
  lossZonePct: number;
  /** % mínimo de movimiento favorable para resetear time stop. */
  noProgressMinMovePct: number;
  /** Activar filtro estructural 5m en condición A (siempre true). */
  use5mFilter: boolean;
  /**
   * CLV mínimo de la vela 5m adversa para disparar Condición A.
   * Distingue presión real (cierra en parte alta del rango) de absorción (cierra cerca del mid).
   * Escala por confirmación del setup — menos confirmado = threshold más bajo = salida más rápida:
   *   M1_EARLY / M3: 0.20 — salida rápida, tesis más frágil
   *   M1:            0.25 — moderado
   *   M2:            0.30 — más confirmado, necesita evidencia más clara (threshold natural VSA)
   */
  clvAdverseThreshold: number;
}

// ─── Base por mecanismo ───────────────────────────────────────────────────────

const BASE: Record<MechanismTag, PressureConfigOverride> = {
  // Entrada anticipada SHORT — momentum activo, 0.6% TP.
  // CLV 0.20: salida rápida — threshold bajo porque el setup es frágil.
  // Si el mercado muestra presión real (close en top 60% del rango), salir.
  M1_EARLY: {
    exitScoreThreshold: 3,
    cvdAdverseThreshold: -0.5,
    noProgressMinutes: 20,
    consecutiveExitCandles: 2,
    lossZonePct: 0.002,
    noProgressMinMovePct: 0.1,
    use5mFilter: true,
    clvAdverseThreshold: 0.2,
  },
  // Pullback directo confirmado — 1% TP.
  // CLV 0.25: un poco más de paciencia que M1_EARLY.
  // Vela adversa con close en top 62.5%+ = presión real.
  M1: {
    exitScoreThreshold: 5,
    cvdAdverseThreshold: -0.9,
    noProgressMinutes: 25,
    consecutiveExitCandles: 3,
    lossZonePct: 0.003,
    noProgressMinMovePct: 0.1,
    use5mFilter: true,
    clvAdverseThreshold: 0.25,
  },
  // Failure swing completo — el más confirmado, más paciencia.
  // CLV 0.30: threshold natural de literatura VSA (close en top 65% del rango).
  // Necesita evidencia más clara para no salir en absorción de alta vol.
  M2: {
    exitScoreThreshold: 5,
    cvdAdverseThreshold: -0.8,
    noProgressMinutes: 30,
    consecutiveExitCandles: 3,
    lossZonePct: 0.003,
    noProgressMinMovePct: 0.1,
    use5mFilter: true,
    clvAdverseThreshold: 0.3,
  },
  // LPSY Wyckoff sin peak2 formal — riesgo mayor, igual tiempo que M1_EARLY.
  // CLV 0.20: mismo que M1_EARLY — sin confirmación estructural, salir rápido.
  M3: {
    exitScoreThreshold: 4,
    cvdAdverseThreshold: -0.6,
    noProgressMinutes: 20,
    consecutiveExitCandles: 2,
    lossZonePct: 0.002,
    noProgressMinMovePct: 0.1,
    use5mFilter: true,
    clvAdverseThreshold: 0.2,
  },
};

// ─── Override para M1_EARLY LONG ─────────────────────────────────────────────
// LONG espera que aparezca el rebote — no tiene momentum activo desde entrada.
// Mismos tiempos que SHORT EARLY pero umbrales de score más pacientes.
const M1_EARLY_LONG: PressureConfigOverride = {
  exitScoreThreshold: 4,
  cvdAdverseThreshold: -0.8,
  noProgressMinutes: 20,
  consecutiveExitCandles: 3,
  lossZonePct: 0.003,
  noProgressMinMovePct: 0.1,
  use5mFilter: true,
  clvAdverseThreshold: 0.2, // simétrico con SHORT M1_EARLY
};

// ─── Builder ─────────────────────────────────────────────────────────────────

/**
 * Retorna los parámetros de presión calibrados para el mecanismo, dirección y vol.
 *
 * @param mechanism      Mecanismo de entrada detectado por RsiPatternFilter
 * @param entryVolRatio  Vol de la vela de entrada / vol20avg. ≥ 2.0 = climax
 * @param direction      Dirección del trade — M1_EARLY LONG tiene config más paciente
 */
export function buildPressureConfig(
  mechanism: MechanismTag,
  entryVolRatio: number,
  direction: 'SHORT' | 'LONG' = 'SHORT',
): PressureConfigOverride {
  const base =
    mechanism === 'M1_EARLY' && direction === 'LONG'
      ? M1_EARLY_LONG
      : BASE[mechanism];
  const cfg = { ...base };

  // Vol climax: mercado en lucha real → salida más rápida
  if (entryVolRatio >= 2.0) {
    cfg.exitScoreThreshold = Math.max(3, cfg.exitScoreThreshold - 1);
    cfg.noProgressMinutes = Math.max(10, cfg.noProgressMinutes - 5);
  }

  return cfg;
}
