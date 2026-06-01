// ─── pressure-config.builder.ts ──────────────────────────────────────────────
// Calibra los parámetros del monitor de presión 1m según el mecanismo de entrada
// y el contexto de volumen al momento de entrar.
//
// Fundamento: el riesgo post-entrada es distinto según cómo se detectó la señal:
//   M1 (peak1 directo):   entramos en el techo → mejor precio → más margen de paciencia
//   M2 (failure swing):   entramos post-peak2 → precio ya bajó algo → parámetros medios
//   M3 (LPSY Wyckoff):   entrada más arriesgada sin confirmación peak2 → salida más rápida
//
// Modificador de volumen: si el vol de la vela de entrada era ≥ 2x baseline,
// el mercado estaba en lucha real → mayor volatilidad → salida más rápida.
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
  /** % mínimo de movimiento favorable para resetear time stop (fijo 0.20). */
  noProgressMinMovePct: number;
  /** Activar filtro estructural 5m en condición A (siempre true). */
  use5mFilter: boolean;
}

// ─── Base por mecanismo ───────────────────────────────────────────────────────

const BASE: Record<MechanismTag, PressureConfigOverride> = {
  // Entrada anticipada — pressure muy agresivo, los tramos dinámicos ajustan en runtime
  M1_EARLY: {
    exitScoreThreshold: 3,
    cvdAdverseThreshold: -0.5,
    noProgressMinutes: 5,
    consecutiveExitCandles: 2,
    lossZonePct: 0.002,
    noProgressMinMovePct: 0.2,
    use5mFilter: true,
  },
  M1: {
    exitScoreThreshold: 5,
    cvdAdverseThreshold: -0.9,
    noProgressMinutes: 20,
    consecutiveExitCandles: 3,
    lossZonePct: 0.003,
    noProgressMinMovePct: 0.2,
    use5mFilter: true,
  },
  M2: {
    exitScoreThreshold: 5,
    cvdAdverseThreshold: -0.8,
    noProgressMinutes: 15,
    consecutiveExitCandles: 3,
    lossZonePct: 0.003,
    noProgressMinMovePct: 0.2,
    use5mFilter: true,
  },
  M3: {
    exitScoreThreshold: 4,
    cvdAdverseThreshold: -0.6,
    noProgressMinutes: 10,
    consecutiveExitCandles: 2,
    lossZonePct: 0.002,
    noProgressMinMovePct: 0.2,
    use5mFilter: true,
  },
};

// ─── Builder ─────────────────────────────────────────────────────────────────

/**
 * Retorna los parámetros de presión calibrados para el mecanismo y contexto de vol.
 *
 * @param mechanism   Mecanismo de entrada detectado por RsiPatternFilter
 * @param entryVolRatio  Vol de la vela de entrada / vol20avg. ≥ 2.0 = climax
 */
export function buildPressureConfig(
  mechanism: MechanismTag,
  entryVolRatio: number,
): PressureConfigOverride {
  const cfg = { ...BASE[mechanism] };

  // Modificador vol climax: mercado en lucha real → salida más rápida
  if (entryVolRatio >= 2.0) {
    cfg.exitScoreThreshold = Math.max(3, cfg.exitScoreThreshold - 1);
    cfg.noProgressMinutes = Math.max(7, cfg.noProgressMinutes - 3);
  }

  return cfg;
}
