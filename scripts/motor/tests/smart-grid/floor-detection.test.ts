/**
 * tests/smart-grid/floor-detection.test.ts
 *
 * Lógica de detección de floor/ceiling después de un re-anchor.
 *
 * Después de DGT_DOWNSIDE, el sistema espera que el precio se estabilice
 * (2 velas consecutivas sin nuevo mínimo) antes de reabrir el grid.
 * Este "floor confirmation" evita reabrir en free-fall.
 *
 * La misma lógica aplica en sentido inverso para DGT_UPSIDE (ceiling).
 *
 * Parámetros validados: FLOOR_CONFIRM = 2, FLOOR_MAX_WAIT = 5
 */

import { describe, it, expect } from 'vitest';
import type { Candle } from '../../../backtesting-smart-grids/framework/indicators/index';

function candle(t: number, h: number, l: number): Candle {
  return { ts: t * 86400000, o: (h + l) / 2, h, l, c: (h + l) / 2, vol: 1000 };
}

// Extrae detectFloor como función pura para testear
// (misma lógica que en sg-12/sg-13/sg-16)
const FLOOR_CONFIRM  = 2;
const FLOOR_MAX_WAIT = 5;

function detectFloor(candles: Candle[], fromDay: number, dir: 'DOWN' | 'UP'): number {
  let extreme = dir === 'DOWN' ? candles[fromDay].l : candles[fromDay].h;
  let stable  = 0;
  for (let j = fromDay + 1; j < Math.min(fromDay + FLOOR_MAX_WAIT + 2, candles.length); j++) {
    if (dir === 'DOWN') {
      if (candles[j].l < extreme) { extreme = candles[j].l; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    } else {
      if (candles[j].h > extreme) { extreme = candles[j].h; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    }
  }
  return Math.min(fromDay + FLOOR_MAX_WAIT, candles.length - 2);
}

describe('detectFloor — dirección DOWN (después de DGT_DOWNSIDE)', () => {

  describe('confirmación rápida', () => {
    it('floor confirmado en 2 velas estables → retorna día siguiente al 2do stable', () => {
      const candles = [
        candle(0, 100, 90),  // fromDay: extreme = 90
        candle(1, 95,  88),  // nuevo mínimo 88
        candle(2, 92,  89),  // stable 1 (89 > 88)
        candle(3, 93,  90),  // stable 2 → retorna día 4
        candle(4, 92,  89),
        candle(5, 91,  88),
      ];
      const result = detectFloor(candles, 0, 'DOWN');
      expect(result).toBe(4); // j=3 es el 2do stable, retorna j+1=4
    });

    it('sin nuevo mínimo desde el primer día → confirma en 2 velas', () => {
      const candles = [
        candle(0, 100, 85),  // fromDay: extreme = 85
        candle(1, 92,  87),  // stable 1 (87 > 85)
        candle(2, 93,  88),  // stable 2 → retorna 3
        candle(3, 94,  89),
      ];
      const result = detectFloor(candles, 0, 'DOWN');
      expect(result).toBe(3);
    });
  });

  describe('floor con nuevos mínimos antes de estabilizar', () => {
    it('nuevo mínimo en el 1er día reinicia el contador', () => {
      const candles = [
        candle(0, 100, 85),  // extreme = 85
        candle(1, 90,  82),  // nuevo mínimo → extreme = 82, stable = 0
        candle(2, 88,  84),  // stable 1
        candle(3, 89,  85),  // stable 2 → retorna 4
        candle(4, 90,  86),
      ];
      const result = detectFloor(candles, 0, 'DOWN');
      expect(result).toBe(4);
    });

    it('múltiples nuevos mínimos seguidos → timeout si no se estabiliza en 5 días', () => {
      const candles = [
        candle(0, 100, 85),
        candle(1, 90,  84),  // nuevo mínimo
        candle(2, 88,  83),  // nuevo mínimo
        candle(3, 86,  82),  // nuevo mínimo
        candle(4, 84,  81),  // nuevo mínimo
        candle(5, 82,  80),  // nuevo mínimo
        candle(6, 81,  81),  // podría estabilizar aquí
        candle(7, 82,  82),
      ];
      const result = detectFloor(candles, 0, 'DOWN');
      // Timeout: MAX_WAIT = 5, retorna min(fromDay+5, candles.length-2)
      expect(result).toBeLessThanOrEqual(5);
    });
  });

  describe('timeout de espera (FLOOR_MAX_WAIT = 5)', () => {
    it('sin confirmación en 5 días → timeout, retorna fromDay + MAX_WAIT', () => {
      // Precio sigue cayendo indefinidamente
      const candles = Array.from({ length: 10 }, (_, i) =>
        candle(i, 100 - i, 90 - i)
      );
      const result = detectFloor(candles, 0, 'DOWN');
      expect(result).toBe(5); // fromDay(0) + FLOOR_MAX_WAIT(5)
    });
  });
});

describe('detectFloor — dirección UP (después de DGT_UPSIDE)', () => {

  it('ceiling confirmado: 2 velas sin nuevo máximo → retorna día +1', () => {
    const candles = [
      candle(0, 115, 110),  // fromDay: extreme = 115
      candle(1, 118, 112),  // nuevo máximo 118
      candle(2, 117, 113),  // stable 1 (117 < 118)
      candle(3, 116, 112),  // stable 2 → retorna 4
      candle(4, 115, 111),
    ];
    const result = detectFloor(candles, 0, 'UP');
    expect(result).toBe(4);
  });

  it('simetría DOWN/UP: misma lógica, dirección invertida', () => {
    // Construir candles que se estabilicen en 2 pasos
    const candles = [
      candle(0, 120, 115),
      candle(1, 119, 114),  // stable 1 (119 < 120)
      candle(2, 118, 113),  // stable 2 → retorna 3
      candle(3, 117, 112),
    ];
    expect(detectFloor(candles, 0, 'UP')).toBe(3);
  });
});

describe('detectFloor — edge cases', () => {
  it('fromDay al final del array → retorna dentro de bounds', () => {
    const candles = [
      candle(0, 100, 90),
      candle(1, 95, 88),
      candle(2, 93, 89),
    ];
    const result = detectFloor(candles, 1, 'DOWN');
    expect(result).toBeLessThanOrEqual(candles.length - 1);
    expect(result).toBeGreaterThan(0);
  });

  it('floor en el primer día → confirma inmediatamente en 2 velas', () => {
    const candles = [
      candle(0, 100, 85),   // extreme = 85
      candle(1, 92,  87),   // stable 1
      candle(2, 93,  88),   // stable 2 → retorna 3
      candle(3, 94,  89),
      candle(4, 95,  90),
    ];
    const result = detectFloor(candles, 0, 'DOWN');
    expect(result).toBe(3);
  });
});
