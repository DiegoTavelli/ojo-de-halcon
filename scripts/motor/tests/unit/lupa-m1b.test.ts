/**
 * tests/unit/lupa-m1b.test.ts
 *
 * Cobertura de IcMatrixLupaMBService.evaluate()
 *
 * Score v2 (0–10):
 *   rsi1h:        ≤40→+3, ≤45→+2, ≤50→+1   (garantizado ≤50 por gate)
 *   barsSinceFlip: ≤2→+2, ≤5→+1            (garantizado ≤5 por gate)
 *   peakZone:     SHORT m1Rsi<55→+1  /  LONG m1Rsi<45→+1
 *   timing:       hInWindow≤1→+1
 *   wick:         <0.20→+2, <0.35→+1
 *   macdComboA:   slope4h<0 AND slope1h<0→+1
 *
 * Threshold principal:  score≥6 → enterOnM1=true, capitalRatio=0.75
 * Recovery rule:        score=5 AND macdComboA=1 → enterOnM1=true, capitalRatio=0.50
 * Validado en h30-h31 (con drop≥5pp fiel a producción):
 *   score≥6:           N=79,  OOS=95.3% Stab ✓
 *   score=5 + macd=1:  N=41,  OOS=95.0% Stab ✓
 * Símbolos excluidos en producción: 1000PEPEUSDT, AAVEUSDT, FETUSDT
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { IcMatrixLupaMBService, type LupaM1BInput } from '../../src/ic-matrix/lupa/ic-matrix-lupa-m1b.service';

function baseInput(overrides: Partial<LupaM1BInput> = {}): LupaM1BInput {
  return {
    rsiPeak: 57,
    direction: 'SHORT',
    hInWindow: 3,           // timing malo → 0pts
    rsi1h: 50,              // ≤50 → 1pt
    barsSinceFlip4h: 5,     // ≤5 → 1pt
    wickRatio: 0.60,        // mecha grande → 0pts
    macdHistSlope4h: 0.1,   // positivo → 0pts
    macdHistSlope1h: 0.1,   // positivo → 0pts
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
      expect(r.score).toBe(2);
      expect(r.enterOnM1).toBe(false);
      expect(r.breakdown.rsi1hScore).toBe(1);
      expect(r.breakdown.flipScore).toBe(1);
    });
  });

  // ── Factor rsi1h ─────────────────────────────────────────────────────────

  describe('Factor rsi1h', () => {
    it('rsi1h=50 → +1pt', () => expect(lupa.evaluate(baseInput({ rsi1h: 50 })).breakdown.rsi1hScore).toBe(1));
    it('rsi1h=45 → +2pts', () => expect(lupa.evaluate(baseInput({ rsi1h: 45 })).breakdown.rsi1hScore).toBe(2));
    it('rsi1h=44.9 → +2pts (borde ≤45)', () => expect(lupa.evaluate(baseInput({ rsi1h: 44.9 })).breakdown.rsi1hScore).toBe(2));
    it('rsi1h=40 → +3pts', () => expect(lupa.evaluate(baseInput({ rsi1h: 40 })).breakdown.rsi1hScore).toBe(3));
    it('rsi1h=39 → +3pts (bajo umbral)', () => expect(lupa.evaluate(baseInput({ rsi1h: 39 })).breakdown.rsi1hScore).toBe(3));
  });

  // ── Factor barsSinceFlip ──────────────────────────────────────────────────

  describe('Factor barsSinceFlip4h', () => {
    it('flip=5 → +1pt', () => expect(lupa.evaluate(baseInput({ barsSinceFlip4h: 5 })).breakdown.flipScore).toBe(1));
    it('flip=3 → +1pt', () => expect(lupa.evaluate(baseInput({ barsSinceFlip4h: 3 })).breakdown.flipScore).toBe(1));
    it('flip=2 → +2pts', () => expect(lupa.evaluate(baseInput({ barsSinceFlip4h: 2 })).breakdown.flipScore).toBe(2));
    it('flip=1 → +2pts', () => expect(lupa.evaluate(baseInput({ barsSinceFlip4h: 1 })).breakdown.flipScore).toBe(2));
    it('flip=0 → +2pts', () => expect(lupa.evaluate(baseInput({ barsSinceFlip4h: 0 })).breakdown.flipScore).toBe(2));
  });

  // ── Factor peakZone ───────────────────────────────────────────────────────

  describe('Factor peakZone SHORT (m1Rsi < 55)', () => {
    it('rsiPeak=54.9 → +1pt', () => expect(lupa.evaluate(baseInput({ rsiPeak: 54.9 })).breakdown.peakZoneScore).toBe(1));
    it('rsiPeak=52 → +1pt (borde inferior rango)', () => expect(lupa.evaluate(baseInput({ rsiPeak: 52 })).breakdown.peakZoneScore).toBe(1));
    it('rsiPeak=55 → 0pts (igual al umbral)', () => expect(lupa.evaluate(baseInput({ rsiPeak: 55 })).breakdown.peakZoneScore).toBe(0));
    it('rsiPeak=59 → 0pts', () => expect(lupa.evaluate(baseInput({ rsiPeak: 59 })).breakdown.peakZoneScore).toBe(0));
  });

  describe('Factor peakZone LONG (m1Rsi < 45)', () => {
    const baseLong = (overrides: Partial<LupaM1BInput> = {}) => ({
      rsiPeak: 43, direction: 'LONG' as const, hInWindow: 3,
      rsi1h: 50, barsSinceFlip4h: 5, wickRatio: 0.6, ...overrides,
    });
    it('rsiPeak=44.9 → +1pt (borde <45)', () => expect(lupa.evaluate(baseLong({ rsiPeak: 44.9 })).breakdown.peakZoneScore).toBe(1));
    it('rsiPeak=41 → +1pt', () => expect(lupa.evaluate(baseLong({ rsiPeak: 41 })).breakdown.peakZoneScore).toBe(1));
    it('rsiPeak=45 → 0pts (igual al umbral)', () => expect(lupa.evaluate(baseLong({ rsiPeak: 45 })).breakdown.peakZoneScore).toBe(0));
    it('rsiPeak=47 → 0pts (sobre 45)', () => expect(lupa.evaluate(baseLong({ rsiPeak: 47 })).breakdown.peakZoneScore).toBe(0));
  });

  // ── Factor timing ─────────────────────────────────────────────────────────

  describe('Factor timing (hInWindow ≤ 1)', () => {
    it('hInWindow=0 → +1pt', () => expect(lupa.evaluate(baseInput({ hInWindow: 0 })).breakdown.timingScore).toBe(1));
    it('hInWindow=1 → +1pt', () => expect(lupa.evaluate(baseInput({ hInWindow: 1 })).breakdown.timingScore).toBe(1));
    it('hInWindow=2 → 0pts', () => expect(lupa.evaluate(baseInput({ hInWindow: 2 })).breakdown.timingScore).toBe(0));
    it('hInWindow=3 → 0pts', () => expect(lupa.evaluate(baseInput({ hInWindow: 3 })).breakdown.timingScore).toBe(0));
  });

  // ── Factor wick ───────────────────────────────────────────────────────────

  describe('Factor wick', () => {
    it('wickRatio=0.10 → +2pts (<0.20)', () => expect(lupa.evaluate(baseInput({ wickRatio: 0.10 })).breakdown.wickScore).toBe(2));
    it('wickRatio=0.19 → +2pts (borde <0.20)', () => expect(lupa.evaluate(baseInput({ wickRatio: 0.19 })).breakdown.wickScore).toBe(2));
    it('wickRatio=0.20 → +1pt (segunda banda)', () => expect(lupa.evaluate(baseInput({ wickRatio: 0.20 })).breakdown.wickScore).toBe(1));
    it('wickRatio=0.34 → +1pt (borde <0.35)', () => expect(lupa.evaluate(baseInput({ wickRatio: 0.34 })).breakdown.wickScore).toBe(1));
    it('wickRatio=0.35 → 0pts', () => expect(lupa.evaluate(baseInput({ wickRatio: 0.35 })).breakdown.wickScore).toBe(0));
    it('wickRatio=undefined → 0pts', () => expect(lupa.evaluate(baseInput({ wickRatio: undefined })).breakdown.wickScore).toBe(0));
  });

  // ── Factor macdComboA ─────────────────────────────────────────────────────

  describe('Factor macdComboA (slope4h<0 AND slope1h<0)', () => {
    it('ambos negativos → +1pt', () => expect(lupa.evaluate(baseInput({ macdHistSlope4h: -0.1, macdHistSlope1h: -0.05 })).breakdown.macdScore).toBe(1));
    it('slope4h negativo, slope1h positivo → 0pts', () => expect(lupa.evaluate(baseInput({ macdHistSlope4h: -0.1, macdHistSlope1h: 0.05 })).breakdown.macdScore).toBe(0));
    it('slope4h positivo, slope1h negativo → 0pts', () => expect(lupa.evaluate(baseInput({ macdHistSlope4h: 0.1, macdHistSlope1h: -0.05 })).breakdown.macdScore).toBe(0));
    it('ambos positivos → 0pts', () => expect(lupa.evaluate(baseInput({ macdHistSlope4h: 0.1, macdHistSlope1h: 0.05 })).breakdown.macdScore).toBe(0));
    it('slope4h=undefined → 0pts', () => expect(lupa.evaluate(baseInput({ macdHistSlope4h: undefined, macdHistSlope1h: -0.05 })).breakdown.macdScore).toBe(0));
    it('slope1h=undefined → 0pts', () => expect(lupa.evaluate(baseInput({ macdHistSlope4h: -0.1, macdHistSlope1h: undefined })).breakdown.macdScore).toBe(0));
    it('slope4h=0 → 0pts (cero no es negativo)', () => expect(lupa.evaluate(baseInput({ macdHistSlope4h: 0, macdHistSlope1h: -0.05 })).breakdown.macdScore).toBe(0));
  });

  // ── Threshold definitivo (score≥6) + recovery rule ──────────────────────

  describe('Threshold definitivo — score≥6 → enterOnM1=true (h31, OOS=95.3%)', () => {
    it('score=5 sin macd → enterOnM1=false', () => {
      // rsi1h=50→1, flip=2→2, pico=54→1, hInWindow=1→1, wick=0.6→0, macd=0 = 5
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 2, rsiPeak: 54, hInWindow: 1 }));
      expect(r.score).toBe(5);
      expect(r.enterOnM1).toBe(false);
    });

    it('score=6 → enterOnM1=true (threshold mínimo)', () => {
      // rsi1h=45→2, flip=2→2, pico=54→1, hInWindow=1→1, wick=0.6→0, macd=0 = 6
      const r = lupa.evaluate(baseInput({ rsi1h: 45, barsSinceFlip4h: 2, rsiPeak: 54, hInWindow: 1 }));
      expect(r.score).toBe(6);
      expect(r.enterOnM1).toBe(true);
    });

    it('score=4 → enterOnM1=false', () => {
      // rsi1h=50→1, flip=2→2, pico=54→1, hInWindow=3→0 = 4
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 2, rsiPeak: 54 }));
      expect(r.score).toBe(4);
      expect(r.enterOnM1).toBe(false);
    });

    it('score máximo = 10 → enterOnM1=true', () => {
      // rsi1h=38→3, flip=1→2, pico=53→1, hInWindow=0→1, wick=0.10→2, macd=1 = 10
      const r = lupa.evaluate({
        rsiPeak: 53, direction: 'SHORT', hInWindow: 0,
        rsi1h: 38, barsSinceFlip4h: 1,
        wickRatio: 0.10, macdHistSlope4h: -0.2, macdHistSlope1h: -0.1,
      });
      expect(r.score).toBe(10);
      expect(r.enterOnM1).toBe(true);
    });
  });

  // ── Sizing por regla ──────────────────────────────────────────────────────

  describe('capitalRatio — 0.75 para score≥6, 0.50 para recovery (score=5+macd=1)', () => {
    it('score=6 → capitalRatio=0.75, conviction=MEDIUM', () => {
      const r = lupa.evaluate(baseInput({ rsi1h: 45, barsSinceFlip4h: 2, rsiPeak: 54, hInWindow: 1 }));
      expect(r.score).toBe(6);
      expect(r.capitalRatio).toBe(0.75);
      expect(r.conviction).toBe('MEDIUM');
    });

    it('score=10 (máximo) → capitalRatio=0.75', () => {
      const r = lupa.evaluate({
        rsiPeak: 53, direction: 'SHORT', hInWindow: 0,
        rsi1h: 38, barsSinceFlip4h: 1,
        wickRatio: 0.10, macdHistSlope4h: -0.2, macdHistSlope1h: -0.1,
      });
      expect(r.score).toBe(10);
      expect(r.capitalRatio).toBe(0.75);
    });
  });

  // ── Recovery rule: score=5 + macdComboA=1 ────────────────────────────────

  describe('Recovery rule — score=5 AND macdComboA=1 → enterOnM1=true, capitalRatio=0.50 (h31, OOS=95.0%)', () => {
    it('score=5 + macd=1 → enterOnM1=true, capitalRatio=0.50, conviction=LOW', () => {
      // rsi1h=50→1, flip=2→2, pico=54→1, hInWindow=1→1, wick=0.6→0, macd=1 = 6? No: 5+1=6
      // Necesito score=5 exacto: rsi1h=50→1, flip=2→2, pico=57→0, hInWindow=1→1, macd=1 = 5
      const r = lupa.evaluate(baseInput({
        barsSinceFlip4h: 2,
        hInWindow: 1,
        macdHistSlope4h: -0.2,
        macdHistSlope1h: -0.1,
      }));
      // rsi1h=50→1, flip=2→2, pico=57→0, timing=1→1, wick=0.6→0, macd=1 = 5
      expect(r.score).toBe(5);
      expect(r.enterOnM1).toBe(true);
      expect(r.capitalRatio).toBe(0.50);
      expect(r.conviction).toBe('LOW');
    });

    it('score=5 + macd=0 → enterOnM1=false (recovery requiere macd)', () => {
      // rsi1h=50→1, flip=2→2, pico=54→1, timing=1→1, wick=0.6→0, macd=0 = 5
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 2, rsiPeak: 54, hInWindow: 1 }));
      expect(r.score).toBe(5);
      expect(r.enterOnM1).toBe(false);
    });

    it('score=4 + macd=1 → enterOnM1=false (recovery solo para score=5)', () => {
      // rsi1h=50→1, flip=2→2, pico=57→0, timing=3→0, macd=1 = 4
      const r = lupa.evaluate(baseInput({ barsSinceFlip4h: 2, macdHistSlope4h: -0.2, macdHistSlope1h: -0.1 }));
      expect(r.score).toBe(4);
      expect(r.enterOnM1).toBe(false);
    });
  });

  // ── Dirección LONG (normalización simétrica) ──────────────────────────────

  describe('Dirección LONG — normalización rsi1h (100 - rsi1h)', () => {
    it('LONG: rsi1h=50 → normalizado=50 → +1pt', () => {
      const r = lupa.evaluate({ rsiPeak: 43, direction: 'LONG', hInWindow: 3, rsi1h: 50, barsSinceFlip4h: 5, wickRatio: 0.6 });
      expect(r.breakdown.rsi1hScore).toBe(1);
    });

    it('LONG: rsi1h=55 → normalizado=45 → +2pts', () => {
      const r = lupa.evaluate({ rsiPeak: 43, direction: 'LONG', hInWindow: 3, rsi1h: 55, barsSinceFlip4h: 5, wickRatio: 0.6 });
      expect(r.breakdown.rsi1hScore).toBe(2);
    });

    it('LONG: rsi1h=60 → normalizado=40 → +3pts', () => {
      const r = lupa.evaluate({ rsiPeak: 43, direction: 'LONG', hInWindow: 3, rsi1h: 60, barsSinceFlip4h: 5, wickRatio: 0.6 });
      expect(r.breakdown.rsi1hScore).toBe(3);
    });
  });

  // ── Casos representativos ────────────────────────────────────────────────

  describe('Casos representativos (h30)', () => {
    it('caso descartado: solo gates mínimos = 2pts → no entra', () => {
      const r = lupa.evaluate({ rsiPeak: 59, direction: 'SHORT', hInWindow: 3, rsi1h: 50, barsSinceFlip4h: 5, wickRatio: 0.70, macdHistSlope4h: 0.1, macdHistSlope1h: 0.05 });
      expect(r.score).toBe(2);
      expect(r.enterOnM1).toBe(false);
    });

    it('caso borde: score=5 sin macd → no entra', () => {
      // rsi1h=48→1, flip=2→2, pico=54→1, timing=1→1, wick=0.5→0, macd=0 = 5
      const r = lupa.evaluate({ rsiPeak: 54, direction: 'SHORT', hInWindow: 1, rsi1h: 48, barsSinceFlip4h: 2, wickRatio: 0.5, macdHistSlope4h: 0.05, macdHistSlope1h: -0.01 });
      expect(r.score).toBe(5);
      expect(r.enterOnM1).toBe(false);
    });

    it('caso mínimo productivo: score=6 → entra a 0.75', () => {
      // rsi1h=45→2, flip=2→2, pico=54→1, timing=1→1, wick=0.5→0, macd=0 = 6
      const r = lupa.evaluate({ rsiPeak: 54, direction: 'SHORT', hInWindow: 1, rsi1h: 45, barsSinceFlip4h: 2, wickRatio: 0.5, macdHistSlope4h: 0.05, macdHistSlope1h: -0.01 });
      expect(r.score).toBe(6);
      expect(r.enterOnM1).toBe(true);
      expect(r.capitalRatio).toBe(0.75);
    });

    it('caso fuerte: wick + macd → score=8, entra', () => {
      // rsi1h=45→2, flip=2→2, pico=53→1, timing=3→0, wick=0.18→2, macd=1 = 8
      const r = lupa.evaluate({ rsiPeak: 53, direction: 'SHORT', hInWindow: 3, rsi1h: 45, barsSinceFlip4h: 2, wickRatio: 0.18, macdHistSlope4h: -0.3, macdHistSlope1h: -0.1 });
      expect(r.score).toBe(8);
      expect(r.enterOnM1).toBe(true);
    });
  });
});
