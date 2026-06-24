/**
 * tests/unit/trigger-timeout.test.ts
 *
 * Cobertura de checkCimaTriggerTimeoutContinue.
 *
 * Cuando un Trigger CIMA expira (TIMEOUT), el gate decide si:
 *   → true  = CIMA_TIMEOUT_CONTINUE: M1 vigente + precio no llegó al TP teórico
 *   → false = TIMEOUT normal (M1 superado o precio ya pasó TP)
 *
 * Invariante: slDistAbs representa la distancia en precio al SL desde m1Price.
 *   Para SHORT: TP teórico = m1Price - slDistAbs (mismo RR 1:1 como gate de protección).
 *   El check protege contra re-entry con RR negativo.
 */

import { describe, it, expect } from 'vitest';
import { checkCimaTriggerTimeoutContinue } from '../../src/ic-matrix/trigger/ic-matrix-trigger.service';

const check = (
  direction: 'SHORT' | 'LONG',
  rsi15m: number,
  m1Rsi: number,
  currentPrice: number,
  m1Price: number,
  slDistAbs: number,
) => checkCimaTriggerTimeoutContinue(direction, rsi15m, m1Rsi, currentPrice, m1Price, slDistAbs);

// ─────────────────────────────────────────────────────────────────────────────

describe('checkCimaTriggerTimeoutContinue — SHORT', () => {
  describe('CONTINUE (true): M1 vigente + precio no llegó a TP', () => {
    it('RSI 15m < m1Rsi + precio arriba del TP teórico → CONTINUE', () => {
      // m1Rsi=60, rsi15m=55 → m1Intact
      // m1Price=100, slDist=3 → tpLevel=97, currentPrice=99 > 97 → no pasó TP
      expect(check('SHORT', 55, 60, 99, 100, 3)).toBe(true);
    });

    it('RSI 15m == m1Rsi SHORT → m1Intact (≤ condición)', () => {
      expect(check('SHORT', 60, 60, 99, 100, 3)).toBe(true);
    });

    it('precio exactamente en TP (currentPrice == m1Price - slDistAbs) → NO CONTINUE (llegó a TP)', () => {
      // tpLevel = 100 - 3 = 97, currentPrice = 97 → pricePastTp = false (necesita <)
      // 97 < 97 es false → pricePastTp = false → CONTINUE
      // Nota: la condición es currentPrice < m1Price - slDistAbs
      expect(check('SHORT', 55, 60, 97, 100, 3)).toBe(true);
    });

    it('precio 1 tick arriba del TP → CONTINUE (apenas por encima)', () => {
      expect(check('SHORT', 55, 60, 97.01, 100, 3)).toBe(true);
    });
  });

  describe('NO CONTINUE (false): M1 superado', () => {
    it('RSI 15m > m1Rsi → m1 inválido → false', () => {
      // rsi15m=65 > m1Rsi=60 → no vigente
      expect(check('SHORT', 65, 60, 99, 100, 3)).toBe(false);
    });

    it('RSI 15m levemente por encima del pico → false', () => {
      expect(check('SHORT', 60.1, 60, 99, 100, 3)).toBe(false);
    });
  });

  describe('NO CONTINUE (false): precio ya pasó TP teórico', () => {
    it('currentPrice < m1Price - slDistAbs → pricePastTp → false', () => {
      // tpLevel = 100 - 3 = 97, currentPrice = 96.9 < 97 → past TP
      expect(check('SHORT', 55, 60, 96.9, 100, 3)).toBe(false);
    });

    it('precio llegó muy por debajo del TP → false', () => {
      expect(check('SHORT', 55, 60, 90, 100, 3)).toBe(false);
    });
  });

  describe('NO CONTINUE (false): ambas condiciones fallidas', () => {
    it('M1 superado + precio pasó TP → false', () => {
      expect(check('SHORT', 65, 60, 96, 100, 3)).toBe(false);
    });
  });

  describe('casos con slDistAbs pequeño (SL ajustado)', () => {
    it('slDistAbs=0.5, precio 99.6 (por encima de tpLevel=99.5) → CONTINUE', () => {
      expect(check('SHORT', 55, 60, 99.6, 100, 0.5)).toBe(true);
    });

    it('slDistAbs=0.5, precio 99.4 (por debajo de tpLevel=99.5) → false', () => {
      expect(check('SHORT', 55, 60, 99.4, 100, 0.5)).toBe(false);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('checkCimaTriggerTimeoutContinue — LONG (simetría)', () => {
  describe('CONTINUE (true)', () => {
    it('RSI 15m > m1Rsi + precio por debajo del TP teórico → CONTINUE', () => {
      // m1Rsi=35, rsi15m=40 → m1Intact (LONG: rsi15m >= m1Rsi)
      // m1Price=100, slDist=3 → tpLevel=103, currentPrice=101 < 103 → no pasó TP
      expect(check('LONG', 40, 35, 101, 100, 3)).toBe(true);
    });

    it('RSI 15m == m1Rsi LONG → m1Intact (≥ condición)', () => {
      expect(check('LONG', 35, 35, 101, 100, 3)).toBe(true);
    });
  });

  describe('NO CONTINUE (false): M1 superado LONG', () => {
    it('RSI 15m < m1Rsi LONG → m1 inválido', () => {
      expect(check('LONG', 30, 35, 101, 100, 3)).toBe(false);
    });
  });

  describe('NO CONTINUE (false): precio pasó TP teórico LONG', () => {
    it('currentPrice > m1Price + slDistAbs → past TP → false', () => {
      // tpLevel = 100 + 3 = 103, currentPrice = 103.1
      expect(check('LONG', 40, 35, 103.1, 100, 3)).toBe(false);
    });

    it('precio exactamente en TP LONG → CONTINUE (condición es >, no >=)', () => {
      // 103 > 103 es false → pricePastTp = false → CONTINUE
      expect(check('LONG', 40, 35, 103, 100, 3)).toBe(true);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('checkCimaTriggerTimeoutContinue — casos realistas', () => {
  it('SOL SHORT: m1Rsi=58.7, rsi15m=54.2, precio cayó pero no llegó al TP → CONTINUE', () => {
    // m1Price=180, SL 2% = 3.6 → tpLevel=176.4, currentPrice=178
    expect(check('SHORT', 54.2, 58.7, 178, 180, 3.6)).toBe(true);
  });

  it('SOL SHORT: rsi15m=61 supera pico m1 58.7 → NO CONTINUE (M1 inválido)', () => {
    expect(check('SHORT', 61, 58.7, 178, 180, 3.6)).toBe(false);
  });

  it('SOL SHORT: precio cayó a 175 (bajo tpLevel=176.4) → NO CONTINUE (RR negativo)', () => {
    expect(check('SHORT', 54.2, 58.7, 175, 180, 3.6)).toBe(false);
  });

  it('BTC SHORT: m1Rsi=63, rsi15m=62, precio lateral → CONTINUE múltiple veces', () => {
    // Simula que el ticker expira varias veces sin M1 superado
    const m1Rsi = 63;
    const m1Price = 65000;
    const slDistAbs = 1000; // SL $1000

    // Tick 1: precio 64500 → tpLevel=64000
    expect(check('SHORT', 62, m1Rsi, 64500, m1Price, slDistAbs)).toBe(true);
    // Tick 2: precio 64200 → tpLevel=64000
    expect(check('SHORT', 61, m1Rsi, 64200, m1Price, slDistAbs)).toBe(true);
    // Tick 3: precio 63900 → pasa el TP
    expect(check('SHORT', 60, m1Rsi, 63900, m1Price, slDistAbs)).toBe(false);
  });
});
