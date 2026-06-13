/**
 * tests/unit/lupa-cima.test.ts
 *
 * Cobertura de IcMatrixLupaCimaService.evaluate() — Lupa CIMA (h37).
 *
 * Score (0-11):
 *   lhScore     SHORT: >15pp→+3, >10pp→+2, >5pp→+1 / LONG: >10pp→+2, >5pp→+1
 *   rsi1hScore  norm≤40→+3, ≤45→+2, ≤50→+1
 *   peakPos     norm<53→+2, <57→+1
 *   wickScore   <0.20→+2, <0.35→+1
 *   macdScore   slope4h<0 AND slope1h<0 → +1
 *
 * Thresholds: score≥7→HIGH 100%, score≥6→MEDIUM 75%, score≥5→MEDIUM 50%, <5→no entra
 *
 * Suite:
 *   1. Score por componente — cada factor en aislamiento
 *   2. Asimetría LONG (lhScore cap+2, no +3)
 *   3. Thresholds de entrada y capitalRatio
 *   4. Cardwell gate informativo (isCardwell / lhMagnitude)
 *   5. Escenarios compuestos realistas
 *   6. Edge cases: prev1hExtremeRsi null, wickRatio undefined, MACD parcial
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { IcMatrixLupaCimaService } from '../../src/ic-matrix/lupa/ic-matrix-lupa-cima.service';
import type { LupaCimaInput } from '../../src/ic-matrix/lupa/ic-matrix-lupa-cima.service';

// ─── Helpers ─────────────────────────────────────────────────────────────────

let svc: IcMatrixLupaCimaService;
beforeEach(() => { svc = new IcMatrixLupaCimaService(); });

/** Input mínimo SHORT válido (score=0 si no se pasan extras) */
const baseShort = (overrides: Partial<LupaCimaInput> = {}): LupaCimaInput => ({
  rsiPeak:          55,
  direction:        'SHORT',
  prev1hExtremeRsi: null,
  rsi1h:            55,   // rsi1hNorm=55 → rsi1hScore=0
  ...overrides,
});

const baseLong = (overrides: Partial<LupaCimaInput> = {}): LupaCimaInput => ({
  rsiPeak:          45,
  direction:        'LONG',
  prev1hExtremeRsi: null,
  rsi1h:            45,   // rsi1hNorm=100-45=55 → rsi1hScore=0
  ...overrides,
});

// ─── 1. Score por componente ──────────────────────────────────────────────────

describe('lhScore SHORT', () => {
  it('+0: sin extremo previo', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: null }));
    expect(r.breakdown.lhScore).toBe(0);
    expect(r.isCardwell).toBe(false);
  });

  it('+0: lhMagnitude ≤ 5pp (prev=57, peak=55 → mag=2)', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: 57, rsiPeak: 55 }));
    expect(r.breakdown.lhScore).toBe(0);
    expect(r.lhMagnitude).toBeCloseTo(2);
  });

  it('+1: lhMagnitude >5pp (prev=62, peak=55 → mag=7)', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: 62, rsiPeak: 55 }));
    expect(r.breakdown.lhScore).toBe(1);
    expect(r.isCardwell).toBe(true);
  });

  it('+2: lhMagnitude >10pp (prev=68, peak=55 → mag=13)', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: 68, rsiPeak: 55 }));
    expect(r.breakdown.lhScore).toBe(2);
  });

  it('+3: lhMagnitude >15pp (prev=72, peak=55 → mag=17)', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: 72, rsiPeak: 55 }));
    expect(r.breakdown.lhScore).toBe(3);
  });

  it('lhMagnitude negativo (rsiPeak > prev) → lhScore=0, isCardwell=false', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: 50, rsiPeak: 55 }));
    expect(r.breakdown.lhScore).toBe(0);
    expect(r.isCardwell).toBe(false);
    expect(r.lhMagnitude).toBeCloseTo(-5);
  });
});

describe('lhScore LONG', () => {
  it('+0: sin extremo previo', () => {
    const r = svc.evaluate(baseLong({ prev1hExtremeRsi: null }));
    expect(r.breakdown.lhScore).toBe(0);
  });

  it('+1: lhMagnitude >5pp (trough=38, peak=45 → mag=7)', () => {
    const r = svc.evaluate(baseLong({ prev1hExtremeRsi: 38, rsiPeak: 45 }));
    expect(r.breakdown.lhScore).toBe(1);
    expect(r.isCardwell).toBe(true);
  });

  it('+2: lhMagnitude >10pp (trough=32, peak=45 → mag=13)', () => {
    const r = svc.evaluate(baseLong({ prev1hExtremeRsi: 32, rsiPeak: 45 }));
    expect(r.breakdown.lhScore).toBe(2);
  });

  it('cap +2: lhMagnitude >15pp NO da +3 (asimetría h36)', () => {
    const r = svc.evaluate(baseLong({ prev1hExtremeRsi: 28, rsiPeak: 45 }));
    expect(r.breakdown.lhScore).toBe(2);   // cap, nunca 3
  });
});

describe('rsi1hScore SHORT', () => {
  it('+0: rsi1h=51 (norm=51)', () =>
    expect(svc.evaluate(baseShort({ rsi1h: 51 })).breakdown.rsi1hScore).toBe(0));

  it('+1: rsi1h=50 exacto (norm=50)', () =>
    expect(svc.evaluate(baseShort({ rsi1h: 50 })).breakdown.rsi1hScore).toBe(1));

  it('+2: rsi1h=44 (norm=44)', () =>
    expect(svc.evaluate(baseShort({ rsi1h: 44 })).breakdown.rsi1hScore).toBe(2));

  it('+3: rsi1h=40 exacto (norm=40)', () =>
    expect(svc.evaluate(baseShort({ rsi1h: 40 })).breakdown.rsi1hScore).toBe(3));

  it('+3: rsi1h=32 (norm=32, muy bajista)', () =>
    expect(svc.evaluate(baseShort({ rsi1h: 32 })).breakdown.rsi1hScore).toBe(3));
});

describe('rsi1hScore LONG (normalizado: 100-rsi1h)', () => {
  it('+0: rsi1h=49 → norm=51', () =>
    expect(svc.evaluate(baseLong({ rsi1h: 49 })).breakdown.rsi1hScore).toBe(0));

  it('+1: rsi1h=50 → norm=50', () =>
    expect(svc.evaluate(baseLong({ rsi1h: 50 })).breakdown.rsi1hScore).toBe(1));

  it('+3: rsi1h=60 → norm=40', () =>
    expect(svc.evaluate(baseLong({ rsi1h: 60 })).breakdown.rsi1hScore).toBe(3));
});

describe('peakPos SHORT (peakNorm = rsiPeak)', () => {
  it('+2: rsiPeak=50 → norm=50 <53', () =>
    expect(svc.evaluate(baseShort({ rsiPeak: 50 })).breakdown.peakPos).toBe(2));

  it('+2: rsiPeak=52.9 → norm=52.9 <53', () =>
    expect(svc.evaluate(baseShort({ rsiPeak: 52.9 })).breakdown.peakPos).toBe(2));

  it('+1: rsiPeak=54 → norm=54 en [53,57)', () =>
    expect(svc.evaluate(baseShort({ rsiPeak: 54 })).breakdown.peakPos).toBe(1));

  it('+0: rsiPeak=59 → norm=59 ≥57', () =>
    expect(svc.evaluate(baseShort({ rsiPeak: 59 })).breakdown.peakPos).toBe(0));
});

describe('peakPos LONG (peakNorm = 100-rsiPeak)', () => {
  it('+2: rsiPeak=50 → norm=50 <53', () =>
    expect(svc.evaluate(baseLong({ rsiPeak: 50 })).breakdown.peakPos).toBe(2));

  it('+1: rsiPeak=45 → norm=55 en [53,57)', () =>
    expect(svc.evaluate(baseLong({ rsiPeak: 45 })).breakdown.peakPos).toBe(1));

  it('+0: rsiPeak=41 → norm=59 ≥57', () =>
    expect(svc.evaluate(baseLong({ rsiPeak: 41 })).breakdown.peakPos).toBe(0));
});

describe('wickScore', () => {
  it('+0: sin wickRatio (undefined)', () =>
    expect(svc.evaluate(baseShort({ wickRatio: undefined })).breakdown.wickScore).toBe(0));

  it('+2: wickRatio=0.10 <0.20', () =>
    expect(svc.evaluate(baseShort({ wickRatio: 0.10 })).breakdown.wickScore).toBe(2));

  it('+2: wickRatio=0.19 (borde inferior)', () =>
    expect(svc.evaluate(baseShort({ wickRatio: 0.19 })).breakdown.wickScore).toBe(2));

  it('+1: wickRatio=0.20 exacto (borde <0.35)', () =>
    expect(svc.evaluate(baseShort({ wickRatio: 0.20 })).breakdown.wickScore).toBe(1));

  it('+1: wickRatio=0.30', () =>
    expect(svc.evaluate(baseShort({ wickRatio: 0.30 })).breakdown.wickScore).toBe(1));

  it('+0: wickRatio=0.35 exacto (fuera de +1)', () =>
    expect(svc.evaluate(baseShort({ wickRatio: 0.35 })).breakdown.wickScore).toBe(0));

  it('+0: wickRatio=0.80 (mecha muy grande)', () =>
    expect(svc.evaluate(baseShort({ wickRatio: 0.80 })).breakdown.wickScore).toBe(0));
});

describe('macdScore', () => {
  it('+0: ambas undefined', () =>
    expect(svc.evaluate(baseShort()).breakdown.macdScore).toBe(0));

  it('+0: solo slope4h definida y negativa (falta 1h)', () =>
    expect(svc.evaluate(baseShort({ macdHistSlope4h: -0.5 })).breakdown.macdScore).toBe(0));

  it('+0: solo slope1h definida y negativa (falta 4h)', () =>
    expect(svc.evaluate(baseShort({ macdHistSlope1h: -0.3 })).breakdown.macdScore).toBe(0));

  it('+0: slope4h positiva (aunque 1h negativa)', () =>
    expect(svc.evaluate(baseShort({ macdHistSlope4h: 0.1, macdHistSlope1h: -0.3 })).breakdown.macdScore).toBe(0));

  it('+1: ambas negativas', () =>
    expect(svc.evaluate(baseShort({ macdHistSlope4h: -0.5, macdHistSlope1h: -0.2 })).breakdown.macdScore).toBe(1));

  it('+1: valores mínimamente negativos', () =>
    expect(svc.evaluate(baseShort({ macdHistSlope4h: -0.001, macdHistSlope1h: -0.001 })).breakdown.macdScore).toBe(1));
});

// ─── 2. Asimetría LONG confirmada ────────────────────────────────────────────

describe('Asimetría LONG — cap lhScore +2 validado h36', () => {
  it('mag=16pp SHORT → lhScore=3 (cap +3)', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: 71, rsiPeak: 55 }));
    expect(r.breakdown.lhScore).toBe(3);
  });

  it('mag=16pp LONG → lhScore=2 (cap +2, no +3)', () => {
    const r = svc.evaluate(baseLong({ prev1hExtremeRsi: 29, rsiPeak: 45 }));
    expect(r.breakdown.lhScore).toBe(2);
  });
});

// ─── 3. Thresholds de entrada y capitalRatio ─────────────────────────────────

describe('enterOnCima y capitalRatio', () => {
  it('score<5 → enterOnCima=false', () => {
    // Base sin extras: rsi1hNorm=55→0, peakPos 55→+1 = score=1 max sin lh/wick/macd
    const r = svc.evaluate(baseShort({ rsiPeak: 55, rsi1h: 55 }));
    expect(r.score).toBeLessThan(5);
    expect(r.enterOnCima).toBe(false);
  });

  it('score=5 → enterOnCima=true, capitalRatio=0.5', () => {
    // lhScore+2 (mag>10) + rsi1hScore+2 (norm≤45) + peakPos+1 (norm<57) = 5
    const r = svc.evaluate(baseShort({
      rsiPeak:          54,  // peakPos norm=54 → +1
      prev1hExtremeRsi: 66, // lh=12 → +2
      rsi1h:            44, // norm=44 → +2
    }));
    expect(r.score).toBe(5);
    expect(r.enterOnCima).toBe(true);
    expect(r.capitalRatio).toBe(0.5);
    expect(r.conviction).toBe('MEDIUM');
  });

  it('score=6 → capitalRatio=0.75', () => {
    // lhScore+2 + rsi1hScore+3 (≤40) + peakPos+1 = 6
    const r = svc.evaluate(baseShort({
      rsiPeak:          54,
      prev1hExtremeRsi: 66,
      rsi1h:            40,
    }));
    expect(r.score).toBe(6);
    expect(r.capitalRatio).toBe(0.75);
  });

  it('score=7 → capitalRatio=1.00, conviction=HIGH', () => {
    // lhScore+3 (mag>15) + rsi1hScore+3 (≤40) + peakPos+1 = 7
    const r = svc.evaluate(baseShort({
      rsiPeak:          54,
      prev1hExtremeRsi: 72,  // mag=18 → +3
      rsi1h:            40,
    }));
    expect(r.score).toBe(7);
    expect(r.capitalRatio).toBe(1.0);
    expect(r.conviction).toBe('HIGH');
    expect(r.enterOnCima).toBe(true);
  });

  it('score=11 (máximo posible SHORT)', () => {
    const r = svc.evaluate(baseShort({
      rsiPeak:          50,  // peakPos norm=50 <53 → +2
      prev1hExtremeRsi: 72,  // lhMag=22 → +3
      rsi1h:            38,  // norm=38 ≤40 → +3
      wickRatio:        0.10, // +2
      macdHistSlope4h:  -1.0,
      macdHistSlope1h:  -0.5, // +1
    }));
    expect(r.score).toBe(11);
    expect(r.capitalRatio).toBe(1.0);
  });
});

// ─── 4. Cardwell gate informativo ────────────────────────────────────────────

describe('isCardwell / lhMagnitude', () => {
  it('isCardwell=true cuando hay lower high (SHORT)', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: 62, rsiPeak: 55 }));
    expect(r.isCardwell).toBe(true);
    expect(r.lhMagnitude).toBeCloseTo(7);
  });

  it('isCardwell=false cuando el pico actual supera el anterior (no hay lower high)', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: 50, rsiPeak: 55 }));
    expect(r.isCardwell).toBe(false);
  });

  it('isCardwell=false sin extremo previo', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: null }));
    expect(r.isCardwell).toBe(false);
    expect(r.lhMagnitude).toBe(0);
  });

  it('isCardwell=true para LONG (higher low)', () => {
    const r = svc.evaluate(baseLong({ prev1hExtremeRsi: 35, rsiPeak: 45 }));
    expect(r.isCardwell).toBe(true);
    expect(r.lhMagnitude).toBeCloseTo(10);
  });
});

// ─── 5. Escenarios compuestos realistas ──────────────────────────────────────

describe('Escenarios realistas', () => {
  it('SHORT débil — zona alta, sin Cardwell, RSI1h neutro → score bajo', () => {
    const r = svc.evaluate(baseShort({
      rsiPeak:          60,  // peakPos norm=60 ≥57 → +0
      prev1hExtremeRsi: null,
      rsi1h:            52,  // norm=52 >50 → +0
      wickRatio:        0.40, // +0
    }));
    expect(r.score).toBe(0);
    expect(r.enterOnCima).toBe(false);
  });

  it('SHORT medio — Cardwell moderado, RSI1h bajista, wick ok → score 5', () => {
    const r = svc.evaluate(baseShort({
      rsiPeak:          51,  // peakPos norm=51 <53 → +2
      prev1hExtremeRsi: 59,  // lh=8 → +1
      rsi1h:            42,  // norm=42 ≤45 → +2
      wickRatio:        0.25, // +1
    }));
    expect(r.score).toBe(6);
    expect(r.enterOnCima).toBe(true);
    expect(r.capitalRatio).toBe(0.75);
  });

  it('SHORT fuerte — Cardwell alto, RSI1h muy bajista, MACD alineado → score ≥8', () => {
    const r = svc.evaluate(baseShort({
      rsiPeak:          50,
      prev1hExtremeRsi: 70,  // lh=20 → +3
      rsi1h:            38,  // norm=38 ≤40 → +3
      wickRatio:        0.12, // +2
      macdHistSlope4h:  -2.0,
      macdHistSlope1h:  -0.8, // +1
    }));
    expect(r.score).toBe(11);
    expect(r.conviction).toBe('HIGH');
  });

  it('LONG fuerte — higher low amplio, RSI1h alcista, zona óptima', () => {
    const r = svc.evaluate(baseLong({
      rsiPeak:          50,  // peakPos norm=50 <53 → +2
      prev1hExtremeRsi: 33,  // lh=17 → +2 (cap LONG)
      rsi1h:            62,  // norm=38 ≤40 → +3
      wickRatio:        0.08, // +2
      macdHistSlope4h:  -0.5, // positivo una vez normalizado — MACD LONG requiere ambas <0
      macdHistSlope1h:  -0.3, // ambas <0 → +1
    }));
    expect(r.score).toBe(10); // 2+2+3+2+1=10
    expect(r.enterOnCima).toBe(true);
    expect(r.conviction).toBe('HIGH');
  });
});

// ─── 6. Edge cases ────────────────────────────────────────────────────────────

describe('Edge cases', () => {
  it('wickRatio=0 exacto → +2 (<0.20)', () =>
    expect(svc.evaluate(baseShort({ wickRatio: 0 })).breakdown.wickScore).toBe(2));

  it('macdHistSlope4h=0 (exactamente cero, no negativo) → macdScore=0', () =>
    expect(svc.evaluate(baseShort({ macdHistSlope4h: 0, macdHistSlope1h: -1 })).breakdown.macdScore).toBe(0));

  it('prev1hExtremeRsi=null no rompe nada — lhMagnitude=0', () => {
    const r = svc.evaluate(baseShort({ prev1hExtremeRsi: null }));
    expect(r.lhMagnitude).toBe(0);
    expect(r.isCardwell).toBe(false);
  });

  it('rsiPeak exacto en borde zona CIMA SHORT (48) → peakPos norm=48 <53 → +2', () =>
    expect(svc.evaluate(baseShort({ rsiPeak: 48 })).breakdown.peakPos).toBe(2));

  it('todos los componentes undefined/null → score=0, enterOnCima=false', () => {
    const r = svc.evaluate(baseShort({
      prev1hExtremeRsi: null,
      rsi1h:            55,
      rsiPeak:          60,
      wickRatio:        undefined,
      macdHistSlope4h:  undefined,
      macdHistSlope1h:  undefined,
    }));
    expect(r.score).toBe(0);
    expect(r.enterOnCima).toBe(false);
  });
});
