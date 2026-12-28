/**
 * framework/model/detector.ts
 *
 * Re-exporta M1A y CIMA para backward-compatibility con todos los tests existentes.
 * La lógica está en los archivos especializados:
 *   detector-m1a.ts  → detectM1A
 *   detector-cima.ts → detectCimaProd, detectCima (legacy V1)
 *
 * Para tests nuevos, importar directamente desde los archivos específicos.
 */

import type { RawSignal } from '../engine/signal-scanner';
import type { LupaM1AResult } from './lupa-m1a';
import type { LupaCimaResult } from './lupa-cima';

// ─── Tipos compartidos ────────────────────────────────────────────────────────

export type Mechanism = 'M1A' | 'CIMA';

export interface DetectResult {
  fires:        boolean;
  mechanism:    Mechanism;
  score:        number;
  capitalRatio: number;
  conviction:   string;
  validated:    boolean;
  lupaM1A?:     LupaM1AResult;
  lupaCima?:    LupaCimaResult;
}

// ─── Re-exports ───────────────────────────────────────────────────────────────

export { detectM1A }      from './detector-m1a';
export { detectCimaProd, detectCima } from './detector-cima';

// ─── Legacy stubs (h33 usa MecC — mantener para no romper imports) ───────────
// MecC fue eliminado en h35. Los tests h33 están archivados pero siguen compilando.

export interface MecCState { active: false }
export function makeMecCState(): MecCState { return { active: false }; }
export function stepMecC(): null { return null; }
export function detectM1B(): null { return null; }
