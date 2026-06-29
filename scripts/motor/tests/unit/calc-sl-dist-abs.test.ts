/**
 * tests/unit/calc-sl-dist-abs.test.ts
 *
 * Cobertura de computeSlDist — la math pura detrás de calcSlDistAbs.
 *
 * Contrato:
 *   slDistAbs = |m1High - refPrice| + atr × atrMult    (si m1High ≠ 0)
 *   slDistAbs = atr × atrMult                          (si m1High = 0)
 *
 * Bug histórico (jun-2026): calcSlDistAbs tenía atrMult=0.20 hardcodeado
 * en lugar de leer matrix-params.json (donde atr_mult=0.05).
 * La función ahora lee el archivo y llama computeSlDist con el valor correcto.
 * Estos tests verifican que la math produce el resultado esperado para cada
 * combinación de parámetros — si alguien rompe computeSlDist, el test falla.
 *
 * Escenarios:
 *   A) atrMult=0.05 (productivo) — resultado correcto
 *   B) atrMult=0.20 (bug anterior) — resultado incorrecto para ilustrar diferencia
 *   C) m1High=0 → solo buffer ATR, sin componente estructural
 *   D) m1High > refPrice (SHORT típico) → distancia positiva
 *   E) m1High < refPrice (LONG típico) → abs() garantiza positivo
 *   F) atrMult=0 → distancia estructural pura, sin buffer
 *   G) m1High = refPrice → distancia cero + buffer
 *   H) Cuantificación del bug: Δ entre 0.05 y 0.20 con ATR real
 */

import { describe, it, expect } from 'vitest';
import { computeSlDist } from '../../src/ic-matrix/entry-executor/failure-swing-entry.service';

// ATR de referencia para todos los tests (precio ~100, range vela ~20)
const ATR = 20;

describe('computeSlDist — atrMult desde matrix-params', () => {
  it('A) atrMult=0.05 (valor productivo actual)', () => {
    // m1High=110, refPrice=100 → dist=10; buffer=20×0.05=1 → total=11
    expect(computeSlDist(110, 100, ATR, 0.05)).toBeCloseTo(11, 4);
  });

  it('B) atrMult=0.20 (bug anterior — buffer 4x más ancho)', () => {
    // m1High=110, refPrice=100 → dist=10; buffer=20×0.20=4 → total=14
    expect(computeSlDist(110, 100, ATR, 0.2)).toBeCloseTo(14, 4);
  });
});

describe('computeSlDist — distancia estructural', () => {
  it('C) m1High=0 → solo buffer ATR, sin componente estructural', () => {
    expect(computeSlDist(0, 100, ATR, 0.05)).toBeCloseTo(ATR * 0.05, 4);
  });

  it('D) SHORT: m1High > refPrice → distancia positiva', () => {
    // pico en 150, precio en 100 → |150-100|=50
    expect(computeSlDist(150, 100, ATR, 0.05)).toBeCloseTo(50 + ATR * 0.05, 4);
    expect(computeSlDist(150, 100, ATR, 0.05)).toBeGreaterThan(0);
  });

  it('E) LONG: m1High < refPrice → abs() garantiza distancia positiva', () => {
    // m1High=80, refPrice=100 → |80-100|=20
    expect(computeSlDist(80, 100, ATR, 0.05)).toBeCloseTo(20 + ATR * 0.05, 4);
    expect(computeSlDist(80, 100, ATR, 0.05)).toBeGreaterThan(0);
  });

  it('F) atrMult=0 → distancia estructural pura, sin buffer', () => {
    expect(computeSlDist(110, 100, ATR, 0)).toBeCloseTo(10, 4);
  });

  it('G) m1High = refPrice → distancia cero + solo buffer ATR', () => {
    expect(computeSlDist(100, 100, ATR, 0.05)).toBeCloseTo(ATR * 0.05, 4);
  });
});

describe('computeSlDist — cuantificación del bug jun-2026', () => {
  it('H) Δ entre atrMult=0.05 y 0.20 es exactamente ATR × 0.15', () => {
    const with005 = computeSlDist(110, 100, ATR, 0.05);
    const with020 = computeSlDist(110, 100, ATR, 0.2);

    const delta = with020 - with005;

    // El bug infló el SL en ATR×0.15 = 3 unidades de precio (con ATR=20)
    expect(delta).toBeCloseTo(ATR * (0.2 - 0.05), 4);
    expect(delta).toBeGreaterThan(0);
  });

  it('H2) Con ATR=20 el bug producía slDistAbs 27% más ancho (14 vs 11)', () => {
    const correct = computeSlDist(110, 100, ATR, 0.05); // 11
    const buggy   = computeSlDist(110, 100, ATR, 0.20); // 14
    const inflation = (buggy - correct) / correct;

    // ~27% de inflación en el buffer sobre una entrada SHORT típica
    expect(inflation).toBeCloseTo(3 / 11, 2);
  });
});
