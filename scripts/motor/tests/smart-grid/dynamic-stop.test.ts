/**
 * tests/smart-grid/dynamic-stop.test.ts
 *
 * Unit tests para la lógica del stop dinámico.
 * Valida: cálculo del stop, trailing up (no bajar nunca), edge cases.
 *
 * Contexto: validado en sg-15 — buffer 10% sobre liqPrice es óptimo
 * → 44 liquidaciones evitadas, 7 falsos triggers, +$250 PnL neto vs sin stop.
 */

import { describe, it, expect } from 'vitest';
import { SG_STOP_CONFIG } from '../../src/smart-grid/smart-grid.config';

// Replica la lógica de GridMonitorService.updateDynamicStop en aislamiento
function shouldUpdateStop(
  newStop: number,
  currentStop: number | null,
): boolean {
  if (!SG_STOP_CONFIG.onlyMoveUp) return true;
  if (currentStop === null) return true;
  return newStop > currentStop;
}

function calcStop(liqPrice: number): number {
  return parseFloat((liqPrice * SG_STOP_CONFIG.buffer).toFixed(4));
}

describe('Stop dinámico — config', () => {
  it('buffer es 1.10 (10% sobre liquidación)', () => {
    expect(SG_STOP_CONFIG.buffer).toBe(1.1);
  });

  it('MMR es 0.004 (0.40% para notional < $5k)', () => {
    expect(SG_STOP_CONFIG.mmr).toBe(0.004);
  });

  it('onlyMoveUp está activado', () => {
    expect(SG_STOP_CONFIG.onlyMoveUp).toBe(true);
  });
});

describe('Stop dinámico — trailing up', () => {
  it('primer stop siempre se coloca (currentStop null)', () => {
    expect(shouldUpdateStop(2.9, null)).toBe(true);
  });

  it('stop sube: nuevo > actual → actualizar', () => {
    expect(shouldUpdateStop(3.1, 2.9)).toBe(true);
  });

  it('stop no baja: nuevo < actual → no actualizar', () => {
    expect(shouldUpdateStop(2.7, 2.9)).toBe(false);
  });

  it('stop igual: nuevo = actual → no actualizar (evita llamadas innecesarias)', () => {
    expect(shouldUpdateStop(2.9, 2.9)).toBe(false);
  });
});

describe('Stop dinámico — cálculo', () => {
  it('calcStop: liqPrice × 1.10 redondeado a 4 decimales', () => {
    const liq = 2.6432;
    expect(calcStop(liq)).toBe(parseFloat((liq * 1.1).toFixed(4)));
  });

  it('stop calculado siempre > liqPrice', () => {
    expect(calcStop(2.64)).toBeGreaterThan(2.64);
  });

  it('escenario 5 fills DOT: stop sube con cada fill nuevo', () => {
    // liqPrices progresivos según se van acumulando BUYs
    const liqPrices = [-4.82, 1.5, 1.95, 2.25, 2.64];
    let currentStop: number | null = null;
    const history: number[] = [];

    for (const liq of liqPrices) {
      if (liq <= 0) continue;
      const newStop = calcStop(liq);
      if (shouldUpdateStop(newStop, currentStop)) {
        currentStop = newStop;
      }
      history.push(currentStop!);
    }

    // El stop nunca bajó
    for (let i = 1; i < history.length; i++) {
      expect(history[i]).toBeGreaterThanOrEqual(history[i - 1]);
    }
  });
});
