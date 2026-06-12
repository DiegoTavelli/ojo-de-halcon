/**
 * tests/smart-grid/regime-classifier.test.ts
 *
 * Capa 0 del modelo: classifyRegime.
 * Es la primera decisión del sistema — si el régimen está mal, todo lo demás falla.
 *
 * Cubre todos los branches del árbol de decisión:
 *   NaN → NO_GRID
 *   ADX > 40 → NO_GRID
 *   ADX > 25 → TRENDING (con confirmación) o NO_GRID (sin ella)
 *   ADX < 20 + CI > 61.8 → LATERAL
 *   ADX < 20 → GRIS_CLEAN
 *   20 ≤ ADX ≤ 25 → GRIS_NOISY
 */

import { describe, it, expect } from 'vitest';
import { classifyRegime } from '../../src/smart-grid/regime-detector/regime-detector.service';

// La función classifyRegime es privada en el service. La re-exportamos
// aquí como función pura para testearla en aislamiento.
// Si classifyRegime no está exportada, este archivo documenta el contrato esperado
// y puede usarse como referencia para extraerla en el futuro.

// ── Wrapper que llama al método privado via prototype ─────────────────────────
// (evita cambiar el servicio solo para tests)
type ClassifyFn = (
  adx: number,
  diP: number,
  diN: number,
  ci: number,
  s1: string,
) => string;
const classify = (RegimeDetectorService_prototype_classifyRegime: ClassifyFn) =>
  RegimeDetectorService_prototype_classifyRegime;

import { RegimeDetectorService } from '../../src/smart-grid/regime-detector/regime-detector.service';
const classifyFn = (RegimeDetectorService.prototype as any).classifyRegime.bind(
  {},
) as ClassifyFn;

describe('classifyRegime — árbol de decisión completo', () => {
  describe('datos inválidos → NO_GRID siempre', () => {
    it('ADX = NaN → NO_GRID', () => {
      expect(classifyFn(NaN, 20, 15, 65, 'BULL')).toBe('NO_GRID');
    });

    it('CI = NaN → NO_GRID', () => {
      expect(classifyFn(15, 20, 15, NaN, 'NEUTRAL')).toBe('NO_GRID');
    });

    it('ambos NaN → NO_GRID', () => {
      expect(classifyFn(NaN, 20, 15, NaN, 'BEAR')).toBe('NO_GRID');
    });
  });

  describe('ADX > 40 → tendencia extrema, NO_GRID', () => {
    it('ADX = 41 → NO_GRID sin importar el resto', () => {
      expect(classifyFn(41, 30, 10, 50, 'BULL')).toBe('NO_GRID');
    });

    it('ADX = 60 → NO_GRID', () => {
      expect(classifyFn(60, 50, 10, 40, 'BULL')).toBe('NO_GRID');
    });

    it('ADX = 40 exacto → cae al branch ADX>25 (no es > 40), puede ser TRENDING', () => {
      // 40 no es > 40, cae a: if (adxVal > 25) → 40 > 25 = true
      // Con DI+>DI- y BULL → TRENDING
      expect(classifyFn(40, 30, 10, 50, 'BULL')).toBe('TRENDING');
    });
  });

  describe('25 < ADX ≤ 40 → TRENDING o NO_GRID según confirmación', () => {
    it('DI+ > DI- + S1=BULL → TRENDING (alcista confirmado)', () => {
      expect(classifyFn(30, 25, 15, 55, 'BULL')).toBe('TRENDING');
    });

    it('DI- > DI+ + S1=BEAR → TRENDING (bajista confirmado)', () => {
      expect(classifyFn(30, 15, 25, 55, 'BEAR')).toBe('TRENDING');
    });

    it('DI+ > DI- pero S1=BEAR → NO_GRID (señal contradictoria)', () => {
      expect(classifyFn(30, 25, 15, 55, 'BEAR')).toBe('NO_GRID');
    });

    it('DI- > DI+ pero S1=BULL → NO_GRID (señal contradictoria)', () => {
      expect(classifyFn(30, 15, 25, 55, 'BULL')).toBe('NO_GRID');
    });

    it('DI+ > DI- + S1=NEUTRAL → NO_GRID (sin confirmación de impulso)', () => {
      expect(classifyFn(30, 25, 15, 55, 'NEUTRAL')).toBe('NO_GRID');
    });

    it('DI+ = DI- → NO_GRID (empate sin dirección)', () => {
      expect(classifyFn(30, 20, 20, 55, 'BULL')).toBe('NO_GRID');
    });

    it('ADX = 25.1 → entra en esta rama (borde superior)', () => {
      expect(classifyFn(25.1, 25, 15, 55, 'BULL')).toBe('TRENDING');
    });

    it('ADX = 25 exacto → NO entra en esta rama (≤ 25 cae abajo)', () => {
      // ADX 25 no es > 25 → cae a la siguiente rama
      const result = classifyFn(25, 25, 15, 65, 'BULL');
      expect(['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY']).toContain(result);
    });
  });

  describe('ADX < 20 → consolidación pura', () => {
    it('ADX < 20 + CI > 61.8 → LATERAL (consolidación con baja extensión)', () => {
      expect(classifyFn(15, 20, 15, 65, 'NEUTRAL')).toBe('LATERAL');
    });

    it('ADX < 20 + CI = 61.8 exacto → NO es LATERAL (> no ≥)', () => {
      expect(classifyFn(15, 20, 15, 61.8, 'NEUTRAL')).toBe('GRIS_CLEAN');
    });

    it('ADX < 20 + CI < 61.8 → GRIS_CLEAN', () => {
      expect(classifyFn(15, 20, 15, 55, 'NEUTRAL')).toBe('GRIS_CLEAN');
    });

    it('ADX = 10 + CI = 80 → LATERAL (consolidación fuerte)', () => {
      expect(classifyFn(10, 20, 15, 80, 'BEAR')).toBe('LATERAL');
    });

    it('el S1 no importa para LATERAL/GRIS_CLEAN (solo ADX y CI)', () => {
      expect(classifyFn(15, 20, 15, 65, 'BULL')).toBe('LATERAL');
      expect(classifyFn(15, 20, 15, 65, 'BEAR')).toBe('LATERAL');
      expect(classifyFn(15, 20, 15, 65, 'NEUTRAL')).toBe('LATERAL');
    });
  });

  describe('20 ≤ ADX ≤ 25 → GRIS_NOISY (zona gris de transición)', () => {
    it('ADX = 20 → GRIS_NOISY', () => {
      expect(classifyFn(20, 20, 15, 55, 'NEUTRAL')).toBe('GRIS_NOISY');
    });

    it('ADX = 22 → GRIS_NOISY', () => {
      expect(classifyFn(22, 20, 15, 60, 'NEUTRAL')).toBe('GRIS_NOISY');
    });

    it('ADX = 24.9 → GRIS_NOISY (justo bajo el umbral TRENDING)', () => {
      expect(classifyFn(24.9, 20, 15, 55, 'NEUTRAL')).toBe('GRIS_NOISY');
    });

    it('GRIS_NOISY con CI alto → sigue siendo GRIS_NOISY (CI solo importa si ADX < 20)', () => {
      expect(classifyFn(22, 20, 15, 70, 'NEUTRAL')).toBe('GRIS_NOISY');
    });
  });

  describe('casos extremos de mercado real', () => {
    it('crash violento: ADX = 55 → NO_GRID', () => {
      expect(classifyFn(55, 5, 45, 30, 'BEAR')).toBe('NO_GRID');
    });

    it('mercado muerto: ADX = 5, CI = 90 → LATERAL', () => {
      expect(classifyFn(5, 10, 8, 90, 'NEUTRAL')).toBe('LATERAL');
    });

    it('transición lateral→tendencia: ADX=26 + DI+ fuerte + BULL → TRENDING', () => {
      expect(classifyFn(26, 28, 12, 58, 'BULL')).toBe('TRENDING');
    });
  });
});
