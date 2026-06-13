/**
 * tests/unit/cima-gate-b.test.ts
 *
 * Cobertura de checkCimaGateBSlope — Gate B RSI 1h (validado h39: +7-11pp OOS).
 *
 * Regla:
 *   SHORT → slope < 0  (RSI 1h declinando en las últimas 4h)
 *   LONG  → slope > 0  (RSI 1h subiendo en las últimas 4h)
 *   undefined → true   (sin dato: no vetar, degradación segura)
 *
 * Caso real que motivó el gate: NEAR SHORT 2026-06-13, slope positivo → SL hit -$13.53
 */

import { describe, it, expect } from 'vitest';
import { checkCimaGateBSlope } from '../../src/ic-matrix/entry-executor/failure-swing-entry.service';

describe('checkCimaGateBSlope — SHORT', () => {
  it('slope negativo → pasa (tendencia 1h a favor)', () =>
    expect(checkCimaGateBSlope(-3.5, 'SHORT')).toBe(true));

  it('slope muy negativo → pasa', () =>
    expect(checkCimaGateBSlope(-15, 'SHORT')).toBe(true));

  it('slope positivo → bloqueado (caso NEAR 2026-06-13)', () =>
    expect(checkCimaGateBSlope(2.1, 'SHORT')).toBe(false));

  it('slope cero exacto → bloqueado (no es declinante)', () =>
    expect(checkCimaGateBSlope(0, 'SHORT')).toBe(false));

  it('slope undefined → pasa (sin dato no vetamos)', () =>
    expect(checkCimaGateBSlope(undefined, 'SHORT')).toBe(true));
});

describe('checkCimaGateBSlope — LONG', () => {
  it('slope positivo → pasa (tendencia 1h a favor)', () =>
    expect(checkCimaGateBSlope(4.0, 'LONG')).toBe(true));

  it('slope muy positivo → pasa', () =>
    expect(checkCimaGateBSlope(12, 'LONG')).toBe(true));

  it('slope negativo → bloqueado (1h bajando mientras queremos LONG)', () =>
    expect(checkCimaGateBSlope(-2.5, 'LONG')).toBe(false));

  it('slope cero exacto → bloqueado', () =>
    expect(checkCimaGateBSlope(0, 'LONG')).toBe(false));

  it('slope undefined → pasa (sin dato no vetamos)', () =>
    expect(checkCimaGateBSlope(undefined, 'LONG')).toBe(true));
});
