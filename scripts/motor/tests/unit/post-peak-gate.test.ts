/**
 * tests/unit/post-peak-gate.test.ts
 *
 * Valida las funciones puras del PPCO (Post-Peak Candle Observer).
 * Sin mocks, sin Binance — solo aritmética y lógica de phase.
 */

import { describe, it, expect } from 'vitest';
import {
  calcClvBar,
  checkPpcoGate,
  extractPpcoMetrics,
  countClosedAfterM1,
  type PpcoCandle,
} from '../../src/ic-matrix/post-peak-gate/post-peak-gate';

// ─── calcClvBar ───────────────────────────────────────────────────────────────

describe('calcClvBar', () => {
  it('cierre en el high → +1 (comprador total)', () => {
    expect(calcClvBar({ h: 100, l: 90, c: 100 })).toBeCloseTo(1);
  });

  it('cierre en el low → -1 (vendedor total)', () => {
    expect(calcClvBar({ h: 100, l: 90, c: 90 })).toBeCloseTo(-1);
  });

  it('cierre en el mid → 0', () => {
    expect(calcClvBar({ h: 100, l: 90, c: 95 })).toBeCloseTo(0);
  });

  it('rango cero → 0 (evita división por cero)', () => {
    expect(calcClvBar({ h: 100, l: 100, c: 100 })).toBe(0);
  });

  it('cierre en el cuartil inferior → ~-0.5', () => {
    // c = 92.5 → (2×92.5 - 90 - 100) / 10 = (185 - 190) / 10 = -0.5
    expect(calcClvBar({ h: 100, l: 90, c: 92.5 })).toBeCloseTo(-0.5);
  });
});

// ─── checkPpcoGate ────────────────────────────────────────────────────────────

describe('checkPpcoGate', () => {
  it('pasa cuando ambas condiciones se cumplen', () => {
    expect(checkPpcoGate(-0.3, 4)).toBe(true);
  });

  it('rechaza si rsiDrop2 <= 3 (exacto)', () => {
    expect(checkPpcoGate(-0.3, 3)).toBe(false);
  });

  it('rechaza si avgClv2 >= -0.2 (exacto)', () => {
    expect(checkPpcoGate(-0.2, 4)).toBe(false);
  });

  it('rechaza si ninguna condición se cumple', () => {
    expect(checkPpcoGate(0.1, 1)).toBe(false);
  });

  it('pasa con valores en el límite exacto positivo', () => {
    // rsiDrop2 > 3 (no >=), avgClv2 < -0.2 (no <=)
    expect(checkPpcoGate(-0.201, 3.001)).toBe(true);
  });
});

// ─── Helpers para extractPpcoMetrics y countClosedAfterM1 ────────────────────

function makeCandle(ts: number, h: number, l: number, c: number): PpcoCandle {
  return { ts, h, l, c };
}

/** Array de RSI artificial de 5 valores */
const RSI_ARR = [70, 68, 65, 60, 55];

/**
 * Candles: índice 0 = M1 (ts=1000), 1 = M1+1 (ts=1900), 2 = M1+2 (ts=2800)
 * Más 2 candles extra para tener margen.
 */
const CANDLES: PpcoCandle[] = [
  makeCandle(1000, 100, 90, 90),   // M1 idx=0: CLV=-1
  makeCandle(1900, 100, 90, 92),   // M1+1 idx=1: CLV = (184-190)/10 = -0.6
  makeCandle(2800, 100, 90, 91),   // M1+2 idx=2: CLV = (182-190)/10 = -0.8
  makeCandle(3700, 100, 90, 95),   // idx=3
  makeCandle(4600, 100, 90, 98),   // idx=4
];

// ─── extractPpcoMetrics ───────────────────────────────────────────────────────

describe('extractPpcoMetrics', () => {
  it('retorna null si la vela M1 no está en el array', () => {
    expect(extractPpcoMetrics(9999, CANDLES, RSI_ARR, 70)).toBeNull();
  });

  it('retorna null si hay menos de 2 velas cerradas después de M1', () => {
    // Solo hay 1 vela después del índice 3
    const shortCandles = CANDLES.slice(0, 4); // índices 0-3; M1 en idx=3 → solo 0 después
    expect(extractPpcoMetrics(3700, shortCandles, RSI_ARR, 60)).toBeNull();
  });

  it('retorna null si M1 es el último elemento (0 velas después)', () => {
    const shortCandles = CANDLES.slice(0, 3);
    expect(extractPpcoMetrics(2800, shortCandles, RSI_ARR, 65)).toBeNull();
  });

  it('retorna null si RSI post-pico son NaN', () => {
    const rsiWithNaN = [70, NaN, NaN, 60, 55];
    expect(extractPpcoMetrics(1000, CANDLES, rsiWithNaN, 70)).toBeNull();
  });

  it('calcula correctamente clv1, clv2, avgClv2 y rsiDrop2', () => {
    const result = extractPpcoMetrics(1000, CANDLES, RSI_ARR, 70);
    expect(result).not.toBeNull();

    // clv1: candle idx=1: (2×92 - 90 - 100) / 10 = (184 - 190) / 10 = -0.6
    expect(result!.clv1).toBeCloseTo(-0.6);
    // clv2: candle idx=2: (2×91 - 90 - 100) / 10 = (182 - 190) / 10 = -0.8
    expect(result!.clv2).toBeCloseTo(-0.8);
    // avgClv2: (-0.6 + -0.8) / 2 = -0.7
    expect(result!.avgClv2).toBeCloseTo(-0.7);
    // rsiDrop2: m1Rsi(70) - RSI[idx=2](65) = 5
    expect(result!.rsiDrop2).toBeCloseTo(5);
  });

  it('el gate PPCO pasa con los datos de ejemplo', () => {
    const result = extractPpcoMetrics(1000, CANDLES, RSI_ARR, 70);
    expect(checkPpcoGate(result!.avgClv2, result!.rsiDrop2)).toBe(true);
  });
});

// ─── countClosedAfterM1 ───────────────────────────────────────────────────────

describe('countClosedAfterM1', () => {
  it('retorna -1 si M1 no está en el array', () => {
    expect(countClosedAfterM1(9999, CANDLES)).toBe(-1);
  });

  it('retorna 0 si M1 es el último elemento', () => {
    expect(countClosedAfterM1(4600, CANDLES)).toBe(0);
  });

  it('retorna 1 si hay exactamente una vela después de M1', () => {
    expect(countClosedAfterM1(3700, CANDLES)).toBe(1);
  });

  it('retorna 4 si M1 es el primero de 5 candles', () => {
    expect(countClosedAfterM1(1000, CANDLES)).toBe(4);
  });
});
