/**
 * tests/unit/trigger-blocks.test.ts
 *
 * calcBlockA y calcBlockB se mantienen en el servicio como funciones exportadas
 * porque el framework de backtesting las importa directamente.
 * Ya NO son usadas por el trigger en producción (removido en jun-2026 tras
 * backtesting 9.157 señales → no aportaban WR medible).
 *
 * Estos tests validan que la API pública de las funciones no se rompa,
 * manteniendo compatibilidad con el backtesting-matrix que las consume.
 */

import { describe, it, expect } from 'vitest';
import {
  calcBlockA,
  calcBlockB,
} from '../../src/ic-matrix/trigger/ic-matrix-trigger.service';

describe('calcBlockA — legacy (usado por backtesting-matrix)', () => {
  it('score ≥12 → 4 pts base', () => {
    expect(calcBlockA(12, 0)).toBe(4);
    expect(calcBlockA(13, 0)).toBe(4);
  });

  it('score 10-11 → 3 pts base', () => {
    expect(calcBlockA(10, 0)).toBe(3);
    expect(calcBlockA(11, 0)).toBe(3);
  });

  it('score 7-9 → 2 pts base', () => {
    expect(calcBlockA(7, 0)).toBe(2);
    expect(calcBlockA(9, 0)).toBe(2);
  });

  it('capitalRatio ≥ 1.0 → +1 pt bonus', () => {
    expect(calcBlockA(9, 1.0)).toBe(3);
    expect(calcBlockA(12, 1.0)).toBe(5);
  });

  it('capitalRatio 0.99 → sin bonus', () => {
    expect(calcBlockA(12, 0.99)).toBe(4);
  });
});

describe('calcBlockB — legacy (usado por backtesting-matrix)', () => {
  it('SHORT: todos los ejes activos → 4 pts', () => {
    expect(calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, -0.5)).toBe(4);
  });

  it('LONG: todos los ejes activos → 4 pts', () => {
    expect(calcBlockB('LONG', 35, 32, [0.7, 0.75, 0.8], 1500, 1000, 0.5)).toBe(4);
  });

  it('ningún eje activo → 0 pts', () => {
    expect(calcBlockB('SHORT', 80, 82, [], 500, 1000, 0)).toBe(0);
  });

  it('OB bajo (<3 candles) → no suma eje 1', () => {
    expect(calcBlockB('SHORT', 65, 68, [0.9, 0.9], 1500, 1000, -0.5)).toBe(3);
  });

  it('vol < 1.2× avg → no suma eje 2', () => {
    expect(calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1199, 1000, -0.5)).toBe(3);
  });

  it('CLV = -0.3 SHORT (borde) → no suma (necesita < -0.3)', () => {
    expect(calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, -0.3)).toBe(3);
  });

  it('RSI 1m fuera de zona SHORT → no suma eje 4', () => {
    expect(calcBlockB('SHORT', 54, 58, [0.7, 0.75, 0.8], 1500, 1000, -0.5)).toBe(3);
  });

  it('RSI 1m en zona pero subiendo SHORT → no suma eje 4', () => {
    expect(calcBlockB('SHORT', 65, 60, [0.7, 0.75, 0.8], 1500, 1000, -0.5)).toBe(3);
  });
});
