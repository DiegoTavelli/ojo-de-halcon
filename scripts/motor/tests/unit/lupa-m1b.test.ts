/**
 * tests/unit/lupa-m1b.test.ts
 *
 * Cobertura de IcMatrixLupaMBService.evaluate()
 *
 * Score v2 (0–10):
 *   rsi1h:        ≤40→+3, ≤45→+2, ≤50→+1   (garantizado ≤50 por gate)
 *   barsSinceFlip: ≤2→+2, ≤5→+1            (garantizado ≤5 por gate)
 *   peakZone:     m1Rsi<55→+1
 *   timing:       hInWindow≤1→+1
 *   wick:         <0.20→+2, <0.35→+1
 *   macdComboA:   slope4h<0 AND slope1h<0→+1
 *
 * Threshold: score≥5 → enterOnM1=true
 * Validado en h28-h29: score≥5 → N=544 OOS=84.6%
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { IcMatrixLupaMBService, type LupaM1BInput } from '../../src/ic-matrix/lupa/ic-matrix-lupa-m1b.service';

// Helper: input base con todos los factores negativos (score mínimo)
function baseInput(overrides: Partial<LupaM1BInput> = {}): LupaM1BInput {
  return {
    rsiPeak: 57,
    direction: 'SHORT',
    hInWindow: 3,           // timing malo → 0pts
    rsi1h: 50,              // ≤50 → 1pt
    barsSinceFlip4h: 5,     // ≤5 → 1pt (pero >2 → no +2)
    wickRatio: 0.60,        // mecha grande → 0pts
    macdHistSlope4h: 0.1,   // positivo → macdComboA=0
    macdHistSlope1h: 0.1,   // positivo → macdComboA=0
    ...overrides,
  };
}

let lupa: IcMatrixLupaMBService;

beforeEach(() => {
  lupa = new IcMatrixLupaMBService();
});

// ─────────────────────────────────────────────────────────────────────────────

describe('IcMatrixLupaMBService.evaluate()', () => {

  // ── Score mínimo ─────────────────────────────────────────────────────────

  describe('Score mínimo — solo gates garantizados', () => {
    it('score base = 2 (rsi1h≤50 + flip≤5, resto desfavorable)', () => {
      const r = lupa.evaluate(baseInput());
      // rsi1h=50→1, flip=5→1, pico≥55→0, hInWindow=3→0, wick=0.6→0, macd=0
      expect(r.score).toBe(2);
      expect(r.enterOnM1).toBe(false);
      expect(r.breakdown.rsi1hScore).toBe(1);
      expect(r.breakdown.flipScore).toBe(1);
    });
  });

  // ── Factor rsi1h ─────────────────────────────────────────────────────────

  describe('Factor rsi1h', () => {
    it('rsi1h=50 → +1pt', () => {
      const r = lupa.evaluate(baseInput({ rsi1h: 50 }));
      expect(r.breakdown.rsi1hScore).toBe(1);
    });

    it('rsi1h=45 → +2pts', () => {
      const r = lupa.evaluate(baseInput({ rsi1h: 45 }));
      expect(r.breakdown.rsi1hScore).toBe(2);
    });

    it('rsi1h=44.9 → +2pts (borde ≤45)', () => {
      const r = lupa.evaluate(baseInput({ rsi1h: 44.9 }));
      expect(r.breakdown.rsi1hScore).toBe(2);
    });

    it('rsi1h=40 → +3pts', () => {
      const r = lupa.evaluate(baseInput({ rsi1h: 40 }));
      expect(r.breakdown.rsi1hScore).toBe(3);
    });

    it('rsi1h=39 → +3pts (bajo umbral)', () => {
      const r = lupa.evaluate(baseInput({ rsi1h: 39 }));
      expect(r.breakdown.rsi1hScore).toBe(3);
    });
  });

  // ── Factor barsSinceFlip ──────────────────────────────────────────────────

  describe('Factor barsSinceFlip4h', () => {
    it('flip=5 → +1pt', () => {
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 5 }));
      expect(r.breakdown.flipScore).toBe(1);
    });

    it('flip=3 → +1pt', () => {
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 3 }));
      expect(r.breakdown.flipScore).toBe(1);
    });

    it('flip=2 → +2pts', () => {
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 2 }));
      expect(r.breakdown.flipScore).toBe(2);
    });

    it('flip=1 → +2pts', () => {
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 1 }));
      expect(r.breakdown.flipScore).toBe(2);
    });

    it('flip=0 → +2pts', () => {
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 0 }));
      expect(r.breakdown.flipScore).toBe(2);
    });
  });

  // ── Factor peakZone ───────────────────────────────────────────────────────

  describe('Factor peakZone (m1Rsi < 55)', () => {
    it('rsiPeak=54.9 → +1pt', () => {
      const r = lupa.evaluate(baseInput({ rsiPeak: 54.9 }));
      expect(r.breakdown.peakZoneScore).toBe(1);
    });

    it('rsiPeak=52 → +1pt (borde inferior rango)', () => {
      const r = lupa.evaluate(baseInput({ rsiPeak: 52 }));
      expect(r.breakdown.peakZoneScore).toBe(1);
    });

    it('rsiPeak=55 → 0pts (igual al umbral)', () => {
      const r = lupa.evaluate(baseInput({ rsiPeak: 55 }));
      expect(r.breakdown.peakZoneScore).toBe(0);
    });

    it('rsiPeak=59 → 0pts', () => {
      const r = lupa.evaluate(baseInput({ rsiPeak: 59 }));
      expect(r.breakdown.peakZoneScore).toBe(0);
    });
  });

  // ── Factor timing ─────────────────────────────────────────────────────────

  describe('Factor timing (hInWindow ≤ 1)', () => {
    it('hInWindow=0 → +1pt', () => {
      const r = lupa.evaluate(baseInput({ hInWindow: 0 }));
      expect(r.breakdown.timingScore).toBe(1);
    });

    it('hInWindow=1 → +1pt', () => {
      const r = lupa.evaluate(baseInput({ hInWindow: 1 }));
      expect(r.breakdown.timingScore).toBe(1);
    });

    it('hInWindow=2 → 0pts', () => {
      const r = lupa.evaluate(baseInput({ hInWindow: 2 }));
      expect(r.breakdown.timingScore).toBe(0);
    });

    it('hInWindow=3 → 0pts', () => {
      const r = lupa.evaluate(baseInput({ hInWindow: 3 }));
      expect(r.breakdown.timingScore).toBe(0);
    });
  });

  // ── Factor wick ───────────────────────────────────────────────────────────

  describe('Factor wick', () => {
    it('wickRatio=0.10 → +2pts (<0.20)', () => {
      const r = lupa.evaluate(baseInput({ wickRatio: 0.10 }));
      expect(r.breakdown.wickScore).toBe(2);
    });

    it('wickRatio=0.19 → +2pts (borde <0.20)', () => {
      const r = lupa.evaluate(baseInput({ wickRatio: 0.19 }));
      expect(r.breakdown.wickScore).toBe(2);
    });

    it('wickRatio=0.20 → +1pt (pasa a segunda banda)', () => {
      const r = lupa.evaluate(baseInput({ wickRatio: 0.20 }));
      expect(r.breakdown.wickScore).toBe(1);
    });

    it('wickRatio=0.34 → +1pt (borde <0.35)', () => {
      const r = lupa.evaluate(baseInput({ wickRatio: 0.34 }));
      expect(r.breakdown.wickScore).toBe(1);
    });

    it('wickRatio=0.35 → 0pts', () => {
      const r = lupa.evaluate(baseInput({ wickRatio: 0.35 }));
      expect(r.breakdown.wickScore).toBe(0);
    });

    it('wickRatio=0.60 → 0pts', () => {
      const r = lupa.evaluate(baseInput({ wickRatio: 0.60 }));
      expect(r.breakdown.wickScore).toBe(0);
    });

    it('wickRatio=undefined → 0pts (sin datos)', () => {
      const r = lupa.evaluate(baseInput({ wickRatio: undefined }));
      expect(r.breakdown.wickScore).toBe(0);
    });
  });

  // ── Factor macdComboA ─────────────────────────────────────────────────────

  describe('Factor macdComboA (slope4h<0 AND slope1h<0)', () => {
    it('ambos negativos → +1pt', () => {
      const r = lupa.evaluate(baseInput({ macdHistSlope4h: -0.1, macdHistSlope1h: -0.05 }));
      expect(r.breakdown.macdScore).toBe(1);
    });

    it('slope4h negativo, slope1h positivo → 0pts', () => {
      const r = lupa.evaluate(baseInput({ macdHistSlope4h: -0.1, macdHistSlope1h: 0.05 }));
      expect(r.breakdown.macdScore).toBe(0);
    });

    it('slope4h positivo, slope1h negativo → 0pts', () => {
      const r = lupa.evaluate(baseInput({ macdHistSlope4h: 0.1, macdHistSlope1h: -0.05 }));
      expect(r.breakdown.macdScore).toBe(0);
    });

    it('ambos positivos → 0pts', () => {
      const r = lupa.evaluate(baseInput({ macdHistSlope4h: 0.1, macdHistSlope1h: 0.05 }));
      expect(r.breakdown.macdScore).toBe(0);
    });

    it('slope4h=undefined → 0pts (sin datos)', () => {
      const r = lupa.evaluate(baseInput({ macdHistSlope4h: undefined, macdHistSlope1h: -0.05 }));
      expect(r.breakdown.macdScore).toBe(0);
    });

    it('slope1h=undefined → 0pts (sin datos)', () => {
      const r = lupa.evaluate(baseInput({ macdHistSlope4h: -0.1, macdHistSlope1h: undefined }));
      expect(r.breakdown.macdScore).toBe(0);
    });

    it('slope exacto 0 en 4h → 0pts (no es negativo)', () => {
      const r = lupa.evaluate(baseInput({ macdHistSlope4h: 0, macdHistSlope1h: -0.05 }));
      expect(r.breakdown.macdScore).toBe(0);
    });
  });

  // ── Score total y threshold ───────────────────────────────────────────────

  describe('Score total y enterOnM1', () => {
    it('score=4 → enterOnM1=false', () => {
      // rsi1h=50→1, flip=2→2, pico=54→1, hInWindow=3→0, wick=0.6→0, macd=0 = 4
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 2, rsiPeak: 54 }));
      expect(r.score).toBe(4);
      expect(r.enterOnM1).toBe(false);
    });

    it('score=5 → enterOnM1=true (threshold mínimo productivo)', () => {
      // rsi1h=50→1, flip=2→2, pico=54→1, hInWindow=1→1, wick=0.6→0, macd=0 = 5
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 2, rsiPeak: 54, hInWindow: 1 }));
      expect(r.score).toBe(5);
      expect(r.enterOnM1).toBe(true);
    });

    it('score=6 → enterOnM1=true', () => {
      // rsi1h=45→2, flip=2→2, pico=54→1, hInWindow=3→0, wick=0.6→0, macd=0 = 5... wait
      // rsi1h=45→2, flip=5→1, pico=54→1, hInWindow=1→1, wick=0.6→0, macd=0 = 5
      // rsi1h=45→2, flip=2→2, pico=54→1, hInWindow=1→1, wick=0.6→0, macd=0 = 6
      const r = lupa.evaluate(baseInput({ rsi1h: 45, barsSinceFlip4h: 2, rsiPeak: 54, hInWindow: 1 }));
      expect(r.score).toBe(6);
      expect(r.enterOnM1).toBe(true);
    });

    it('score máximo probable en condiciones ideales', () => {
      // rsi1h=38→3, flip=1→2, pico=53→1, hInWindow=0→1, wick=0.10→2, macd=1 = 10
      const r = lupa.evaluate({
        rsiPeak: 53,
        direction: 'SHORT',
        hInWindow: 0,
        rsi1h: 38,
        barsSinceFlip4h: 1,
        wickRatio: 0.10,
        macdHistSlope4h: -0.2,
        macdHistSlope1h: -0.1,
      });
      expect(r.score).toBe(10);
      expect(r.enterOnM1).toBe(true);
      expect(r.capitalRatio).toBe(1.0);
      expect(r.conviction).toBe('HIGH');
    });
  });

  // ── Sizing / capitalRatio ─────────────────────────────────────────────────

  describe('Sizing por score', () => {
    it('score < 5 → capitalRatio=0.5 (aunque no entra)', () => {
      const r = lupa.evaluate(baseInput()); // score=2
      expect(r.capitalRatio).toBe(0.5);
    });

    it('score 5 → capitalRatio=0.5', () => {
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 2, rsiPeak: 54, hInWindow: 1 }));
      expect(r.score).toBe(5);
      expect(r.capitalRatio).toBe(0.5);
    });

    it('score 6 → capitalRatio=0.5', () => {
      const r = lupa.evaluate(baseInput({ rsi1h: 45, barsSinceFlip4h: 2, rsiPeak: 54, hInWindow: 1 }));
      expect(r.score).toBe(6);
      expect(r.capitalRatio).toBe(0.5);
    });

    it('score 7 → capitalRatio=0.75', () => {
      // rsi1h=45→2, flip=2→2, pico=54→1, hInWindow=1→1, wick=0.19→2, macd=0 = ... let me count
      // 2+2+1+1+2+0 = 8... too high. Let's do:
      // rsi1h=45→2, flip=2→2, pico=54→1, hInWindow=0→1, wick=0.6→0, macd=1 = 7
      const r = lupa.evaluate(baseInput({ rsi1h: 45, barsSinceFlip4h: 2, rsiPeak: 54, hInWindow: 0, wickRatio: 0.6, macdHistSlope4h: -0.1, macdHistSlope1h: -0.05 }));
      expect(r.score).toBe(7);
      expect(r.capitalRatio).toBe(0.75);
      expect(r.conviction).toBe('MEDIUM');
    });

    it('score ≥ 9 → capitalRatio=1.0', () => {
      const r = lupa.evaluate({
        rsiPeak: 53, direction: 'SHORT', hInWindow: 0,
        rsi1h: 38, barsSinceFlip4h: 1,
        wickRatio: 0.10, macdHistSlope4h: -0.2, macdHistSlope1h: -0.1,
      });
      expect(r.score).toBeGreaterThanOrEqual(9);
      expect(r.capitalRatio).toBe(1.0);
      expect(r.conviction).toBe('HIGH');
    });
  });

  // ── Dirección LONG (normalización simétrica) ──────────────────────────────

  describe('Dirección LONG — normalización rsi1h', () => {
    it('LONG: rsi1h=50 → normalizado=50 → +1pt', () => {
      const r = lupa.evaluate({
        rsiPeak: 43, direction: 'LONG', hInWindow: 3,
        rsi1h: 50, barsSinceFlip4h: 5,
        wickRatio: 0.6,
      });
      expect(r.breakdown.rsi1hScore).toBe(1);
    });

    it('LONG: rsi1h=55 → normalizado=45 → +2pts', () => {
      const r = lupa.evaluate({
        rsiPeak: 43, direction: 'LONG', hInWindow: 3,
        rsi1h: 55, barsSinceFlip4h: 5,
        wickRatio: 0.6,
      });
      expect(r.breakdown.rsi1hScore).toBe(2);
    });

    it('LONG: rsi1h=60 → normalizado=40 → +3pts', () => {
      const r = lupa.evaluate({
        rsiPeak: 43, direction: 'LONG', hInWindow: 3,
        rsi1h: 60, barsSinceFlip4h: 5,
        wickRatio: 0.6,
      });
      expect(r.breakdown.rsi1hScore).toBe(3);
    });

    it('LONG: pico=47 (≤48, pero >45) → peakZone=0 (no es zona baja)', () => {
      const r = lupa.evaluate({
        rsiPeak: 47, direction: 'LONG', hInWindow: 3,
        rsi1h: 50, barsSinceFlip4h: 5,
      });
      expect(r.breakdown.peakZoneScore).toBe(0);
    });

    it('LONG: pico=43 (<45 mirror) → peakZone=1', () => {
      const r = lupa.evaluate({
        rsiPeak: 43, direction: 'LONG', hInWindow: 3,
        rsi1h: 50, barsSinceFlip4h: 5,
      });
      expect(r.breakdown.peakZoneScore).toBe(1);
    });
  });

  // ── Casos reales aproximados del backtesting ──────────────────────────────

  describe('Casos representativos (aproximados de h28-h29)', () => {
    it('caso mínimo productivo: score=5 → entra conservador', () => {
      // Condiciones: rsi1h=48 (1pt), flip=2 (2pts), pico=54 (1pt), timing=1 (1pt) = 5
      const r = lupa.evaluate({
        rsiPeak: 54, direction: 'SHORT', hInWindow: 1,
        rsi1h: 48, barsSinceFlip4h: 2,
        wickRatio: 0.5, macdHistSlope4h: 0.05, macdHistSlope1h: -0.01,
      });
      expect(r.score).toBe(5);
      expect(r.enterOnM1).toBe(true);
      expect(r.capitalRatio).toBe(0.5);
    });

    it('caso fuerte: macdComboA + wick chico → score≥6', () => {
      // rsi1h=45 (2pts), flip=2 (2pts), pico=53 (1pt), timing=3 (0), wick=0.18 (2pts), macd=1 = 8
      const r = lupa.evaluate({
        rsiPeak: 53, direction: 'SHORT', hInWindow: 3,
        rsi1h: 45, barsSinceFlip4h: 2,
        wickRatio: 0.18, macdHistSlope4h: -0.3, macdHistSlope1h: -0.1,
      });
      expect(r.score).toBe(8);
      expect(r.enterOnM1).toBe(true);
    });

    it('caso descartado: sin macdComboA + wick grande + timing malo = 3pts → no entra', () => {
      // rsi1h=50 (1pt), flip=5 (1pt), pico=59 (0), hInWindow=3 (0), wick=0.7 (0), macd=0 = 2
      const r = lupa.evaluate({
        rsiPeak: 59, direction: 'SHORT', hInWindow: 3,
        rsi1h: 50, barsSinceFlip4h: 5,
        wickRatio: 0.70, macdHistSlope4h: 0.1, macdHistSlope1h: 0.05,
      });
      expect(r.score).toBe(2);
      expect(r.enterOnM1).toBe(false);
    });
  });
});
