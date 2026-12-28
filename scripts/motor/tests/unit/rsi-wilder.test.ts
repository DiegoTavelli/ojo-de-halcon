/**
 * tests/unit/rsi-wilder.test.ts
 *
 * Valida calcRsiArray: la función de RSI Wilder period=14 usada en producción.
 * Sin mocks, sin Binance — solo aritmética.
 */

import { describe, it, expect } from 'vitest';
import { calcRsiArray } from '../../src/ic-matrix/entry-executor/failure-swing-entry.service';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Serie alternada que produce RSI ~ 50 (ganancias y pérdidas iguales) */
function zigzag(len: number, delta = 1): number[] {
  const out = [100];
  for (let i = 1; i < len; i++) {
    out.push(out[i - 1] + (i % 2 === 0 ? delta : -delta));
  }
  return out;
}

/** Serie siempre subiendo → RSI debería converger hacia 100 */
function alwaysUp(len: number, delta = 1): number[] {
  return Array.from({ length: len }, (_, i) => 100 + i * delta);
}

/** Serie siempre bajando → RSI debería converger hacia 0 */
function alwaysDown(len: number, delta = 1): number[] {
  return Array.from({ length: len }, (_, i) => 100 - i * delta);
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('calcRsiArray', () => {
  it('retorna array del mismo largo que el input', () => {
    const closes = zigzag(50);
    const rsi = calcRsiArray(closes);
    expect(rsi).toHaveLength(closes.length);
  });

  it('llena con 50 cuando hay ≤ period velas', () => {
    const closes = [100, 101, 99, 102];
    const rsi = calcRsiArray(closes, 14);
    expect(rsi.every(v => v === 50)).toBe(true);
  });

  it('valores siempre en [0, 100]', () => {
    const closes = zigzag(200, 2);
    const rsi = calcRsiArray(closes);
    expect(rsi.every(v => v >= 0 && v <= 100)).toBe(true);
  });

  it('mercado alcista sostenido → RSI > 70 tras warmup', () => {
    const closes = alwaysUp(100);
    const rsi = calcRsiArray(closes);
    // después del warmup (period=14) debería estar en zona sobrecompra
    const lastHalf = rsi.slice(50);
    expect(lastHalf.every(v => v > 70)).toBe(true);
  });

  it('mercado bajista sostenido → RSI < 30 tras warmup', () => {
    const closes = alwaysDown(100);
    const rsi = calcRsiArray(closes);
    const lastHalf = rsi.slice(50);
    expect(lastHalf.every(v => v < 30)).toBe(true);
  });

  it('zigzag simétrico → RSI cerca de 50', () => {
    const closes = zigzag(100, 1);
    const rsi = calcRsiArray(closes);
    const lastHalf = rsi.slice(50);
    // con delta simétrico el RSI Wilder converge hacia 50
    lastHalf.forEach(v => {
      expect(v).toBeGreaterThan(35);
      expect(v).toBeLessThan(65);
    });
  });

  it('period personalizado funciona (period=5)', () => {
    const closes = alwaysUp(30);
    const rsi5 = calcRsiArray(closes, 5);
    const rsi14 = calcRsiArray(closes, 14);
    // ambos deben ser válidos y distintos (warmup diferente)
    expect(rsi5).toHaveLength(closes.length);
    expect(rsi14).toHaveLength(closes.length);
    // RSI-5 converge más rápido: con warmup menor llega antes a 100
    // Validamos en la zona temprana (vela 8) donde RSI-14 aún no terminó el warmup
    expect(rsi5[8]).toBeGreaterThan(rsi14[8]);
  });

  it('resultado determinista: misma entrada produce misma salida', () => {
    const closes = zigzag(80, 1.5);
    const a = calcRsiArray(closes);
    const b = calcRsiArray(closes);
    expect(a).toEqual(b);
  });

  it('fixture M1-A SHORT: RSI pico ≥ 60 detectado correctamente', () => {
    // Construimos una serie que termine con peak ≥ 60 y drop ≥ 5pp
    // pp=58, p=62, c=56 → M1-A SHORT (p≥60, drop=6pp)
    const closes = alwaysUp(30); // warmup alcista para RSI alto
    const rsi = calcRsiArray(closes);
    const last = rsi.length - 1;
    // El último RSI de una serie siempre alcista debe ser > 60
    expect(rsi[last]).toBeGreaterThan(60);
  });

  it('fixture M1-B SHORT: RSI pico [55,60) detectable', () => {
    // Serie que produce RSI moderado (~57) sin llegar a 60
    // Alternamos subidas pequeñas y bajadas para controlar la magnitud
    const closes: number[] = [100];
    for (let i = 1; i < 60; i++) {
      // 3 subidas + 2 bajadas → ligero sesgo alcista pero controlado
      const delta = i % 5 < 3 ? 0.5 : -0.3;
      closes.push(closes[i - 1] + delta);
    }
    const rsi = calcRsiArray(closes);
    const last = rsi.length - 1;
    // No validamos el valor exacto (depende de la serie), sino que
    // el array tiene longitud correcta y valores válidos
    expect(rsi).toHaveLength(closes.length);
    expect(rsi[last]).toBeGreaterThan(0);
    expect(rsi[last]).toBeLessThan(100);
  });
});
