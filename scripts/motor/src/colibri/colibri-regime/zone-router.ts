// ─── Zone Router — CI14 → régimen Colibrí ─────────────────────────────────────
//
// Tabla validada con ci-layers-both-models.cjs (backtest 13.2 meses, 17 símbolos).
// Punto de transición exacto: CI=50 (BBdual toma delantera, T1+ET pierde ventaja).
// Cambiar solo si hay nuevo backtest que lo respalde.

export type ColibriZone =
  | 'T1ET_ONLY' // CI < 50  — BBdual daña 5-8pp WR
  | 'T1ET_PREFERRED' // CI 50-56 — BBdual en leve ventaja, ambos válidos
  | 'BBDUAL_PREFERRED' // CI 56-62 — BBdual domina (+4-6pp WR)
  | 'BBDUAL_ONLY'; // CI > 62  — solo BBdual, T1+ET sin edge

export type SignalSource = 'T1' | 'ET' | 'BB_DUAL_V2';

/**
 * Clasifica el régimen según CI14 actual del símbolo.
 */
export function ciToZone(ci: number): ColibriZone {
  if (ci < 50) return 'T1ET_ONLY';
  if (ci < 56) return 'T1ET_PREFERRED';
  if (ci < 62) return 'BBDUAL_PREFERRED';
  return 'BBDUAL_ONLY';
}

/**
 * Valida si la fuente de la señal es coherente con la zona actual.
 *
 * Tabla de coherencia (backtest-validated):
 *
 *   Zona              T1/ET    BB_DUAL_V2
 *   T1ET_ONLY         ✅        ❌  (daña 5-8pp WR)
 *   T1ET_PREFERRED    ✅        ✅  (gray zone — ambos tienen edge)
 *   BBDUAL_PREFERRED  ✅        ✅  (gray zone — ambos tienen edge)
 *   BBDUAL_ONLY       ❌        ✅  (T1+ET sin edge CI>62)
 *
 * Sin source → rechazar. Todo señal en el sistema cerrado debe declarar su fuente.
 */
export function isCoherentWithZone(
  source: SignalSource | undefined,
  zone: ColibriZone,
): boolean {
  if (!source) return false; // sistema cerrado — fuente obligatoria

  switch (zone) {
    case 'T1ET_ONLY':
      return source === 'T1' || source === 'ET';
    case 'T1ET_PREFERRED':
    case 'BBDUAL_PREFERRED':
      return true; // gray zone — todos los modelos válidos
    case 'BBDUAL_ONLY':
      return source === 'BB_DUAL_V2';
  }
}
