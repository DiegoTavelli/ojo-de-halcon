// ─── sc-bc.overrides.ts ───────────────────────────────────────────────────────
// Socket de overrides: mapea evento SC/BC + símbolo + RSI 1h → ajuste del gate.
//
// Arquitectura:
//   Este módulo es el único punto donde se define qué combinación de
//   símbolo+evento+contexto justifica relajar el gate RSI 1h.
//   rsi-pattern.filter.ts no contiene lógica de mercado — solo llama aquí.
//
// Reglas validadas por backtest (sc-bc-recovery-v1-2026-05.cjs, 2026-05-29):
//
//   BC + RSI1h<30 → SHORT — cross-pair validado:
//     NEAR: WR 75.6% en 3v+0.5% (n=119) | SUI: WR 67.4% (n=227)
//     Ambos ≥65% threshold. Relaja SHORT_MIN de 40 → 25.
//
//   SC + RSI1h<30 → LONG — NEAR-específico (SUI 50% — no validado):
//     NEAR: WR 68.1% en 3v+0.5% (n=47) — aplica solo a NEARUSDT
//     SUI : WR 50.0% (n=50) — NO aplica
//     Relaja LONG_MIN de 40/35 → 25 solo para NEARUSDT.
//
//   BC + RSI1h>50 → NO aplicar (WR 44-50% — peor que baseline)
//
// Para agregar nueva regla por símbolo:
//   1. Backtest valida WR ≥65% en 3v+0.5% con N≥30
//   2. Agregar entrada en SC_RULES o BC_RULES abajo
//   3. Documentar en docs/arquitectura/colibri/sc-bc-detection/
// ─────────────────────────────────────────────────────────────────────────────

import type { ScBcResult } from './sc-bc.detector';

export interface RsiGateOverride {
  /** Nuevo threshold mínimo RSI 1h (reemplaza al calculado dinámicamente) */
  newMin: number;
  /** Descripción para logs */
  reason: string;
}

// ── Configuración por símbolo ──────────────────────────────────────────────────
// Símbolo '*' = aplica a todos los pares (cross-pair validado)

interface OverrideRule {
  symbols: string[]; // ['*'] = todos | ['NEARUSDT'] = específico
  type: 'SC' | 'BC';
  direction: 'LONG' | 'SHORT';
  rsi1hMaxFor: number; // aplica solo si rsi1h < este valor
  newMin: number; // nuevo threshold mínimo RSI 1h
  reason: string;
}

const OVERRIDE_RULES: OverrideRule[] = [
  // BC + RSI1h<30 → SHORT: cross-pair (NEAR 75.6%, SUI 67.4%)
  {
    symbols: ['*'],
    type: 'BC',
    direction: 'SHORT',
    rsi1hMaxFor: 30,
    newMin: 25,
    reason:
      'BC + RSI1h<30 — capitulación alcista, reversal bajista (NEAR 75.6% / SUI 67.4% en 3v)',
  },

  // SC + RSI1h<30 → LONG: solo NEAR (68.1%, SUI no validado 50%)
  {
    symbols: ['NEARUSDT'],
    type: 'SC',
    direction: 'LONG',
    rsi1hMaxFor: 30,
    newMin: 25,
    reason:
      'SC + RSI1h<30 NEAR — capitulación bajista, recovery alcista (WR 68.1% en 3v)',
  },
];

/**
 * Evalúa si el evento SC/BC detectado justifica relajar el gate RSI 1h.
 *
 * @param symbol    Par en evaluación (ej. 'NEARUSDT')
 * @param direction Dirección del trade
 * @param scBc      Resultado del detector (sc-bc.detector.ts)
 * @param rsi1h     RSI 1h actual en el momento de la señal
 * @returns Override con nuevo threshold mínimo, o null si no aplica ninguna regla
 */
export function getScBcRsiOverride(
  symbol: string,
  direction: 'LONG' | 'SHORT',
  scBc: ScBcResult,
  rsi1h: number,
): RsiGateOverride | null {
  if (!scBc.detected || scBc.type === null) return null;

  for (const rule of OVERRIDE_RULES) {
    const symbolMatch =
      rule.symbols.includes('*') || rule.symbols.includes(symbol);
    if (!symbolMatch) continue;
    if (rule.type !== scBc.type) continue;
    if (rule.direction !== direction) continue;
    if (rsi1h >= rule.rsi1hMaxFor) continue;

    return { newMin: rule.newMin, reason: rule.reason };
  }

  return null;
}
