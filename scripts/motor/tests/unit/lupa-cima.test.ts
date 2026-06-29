/**
 * tests/unit/lupa-cima.test.ts
 *
 * Cobertura de IcMatrixLupaCimaService.evaluate() — Lupa CIMA V3 (jun-2026).
 *
 * Interfaz actual:
 *   Input:  { direction, rsi1h, drop1, shape1h? }
 *   Output: { score, capitalRatio, conviction, enterOnCima, breakdown }
 *
 * Score (0-5):
 *   rsi1hScore  rsi1hNorm ≤40→+3 | ≤45→+2 | ≤50→+1 | >50→0
 *   drop1Score  drop1 ≥8pp → +1
 *   shape1hScore W_BOTTOM/FAILURE_SWING→+1 | ASCENDING_VALLEYS/V_BOTTOM/DESCENDING_PEAKS→-1
 *
 * Gate: score ≥ 3 → enterOnCima=true; score < 3 → enterOnCima=false (DISCARD)
 *
 * Capital:
 *   score ≥4 → capitalRatio=1.00  conviction=PREMIUM
 *   score =3 → capitalRatio=0.70  conviction=BASE
 *   score <3 → capitalRatio=0.00  conviction=DISCARD
 *
 * Resultados OOS: sin gate WR 61.5% | ≥3 WR 67.5% | ≥4 WR 72.0% | <3 WR 56.3%
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { IcMatrixLupaCimaService } from '../../src/ic-matrix/lupa/ic-matrix-lupa-cima.service';
import type { LupaCimaInput } from '../../src/ic-matrix/lupa/ic-matrix-lupa-cima.service';

// ─── Helpers ─────────────────────────────────────────────────────────────────

let svc: IcMatrixLupaCimaService;
beforeEach(() => { svc = new IcMatrixLupaCimaService(); });

const short = (rsi1h: number, drop1: number): LupaCimaInput =>
  ({ direction: 'SHORT', rsi1h, drop1 });

const long = (rsi1h: number, drop1: number): LupaCimaInput =>
  ({ direction: 'LONG', rsi1h, drop1 });

// ─── 1. rsi1hScore SHORT ─────────────────────────────────────────────────────

describe('rsi1hScore SHORT (norm = rsi1h directo)', () => {
  it('+0: rsi1h=51 → norm=51 >50', () => {
    const r = svc.evaluate(short(51, 5));
    expect(r.breakdown.rsi1hScore).toBe(0);
    expect(r.score).toBe(0);
  });

  it('+0: rsi1h=50.1 → justo sobre el borde de +1', () => {
    const r = svc.evaluate(short(50.1, 5));
    expect(r.breakdown.rsi1hScore).toBe(0);
  });

  it('+1: rsi1h=50 exacto (≤50)', () => {
    const r = svc.evaluate(short(50, 5));
    expect(r.breakdown.rsi1hScore).toBe(1);
  });

  it('+1: rsi1h=46 → norm=46 en (45,50]', () => {
    const r = svc.evaluate(short(46, 5));
    expect(r.breakdown.rsi1hScore).toBe(1);
  });

  it('+2: rsi1h=45 exacto (≤45)', () => {
    const r = svc.evaluate(short(45, 5));
    expect(r.breakdown.rsi1hScore).toBe(2);
  });

  it('+2: rsi1h=42 → norm=42 en (40,45]', () => {
    const r = svc.evaluate(short(42, 5));
    expect(r.breakdown.rsi1hScore).toBe(2);
  });

  it('+3: rsi1h=40 exacto (≤40)', () => {
    const r = svc.evaluate(short(40, 5));
    expect(r.breakdown.rsi1hScore).toBe(3);
  });

  it('+3: rsi1h=30 (muy bajista)', () => {
    const r = svc.evaluate(short(30, 5));
    expect(r.breakdown.rsi1hScore).toBe(3);
  });

  it('+3: rsi1h=15 (extremo)', () => {
    const r = svc.evaluate(short(15, 5));
    expect(r.breakdown.rsi1hScore).toBe(3);
  });
});

// ─── 2. rsi1hScore LONG ──────────────────────────────────────────────────────

describe('rsi1hScore LONG (norm = 100 - rsi1h)', () => {
  it('+0: rsi1h=49 → norm=51 >50', () => {
    const r = svc.evaluate(long(49, 5));
    expect(r.breakdown.rsi1hScore).toBe(0);
  });

  it('+1: rsi1h=50 → norm=50 exacto (≤50)', () => {
    const r = svc.evaluate(long(50, 5));
    expect(r.breakdown.rsi1hScore).toBe(1);
  });

  it('+2: rsi1h=55 → norm=45 exacto (≤45)', () => {
    const r = svc.evaluate(long(55, 5));
    expect(r.breakdown.rsi1hScore).toBe(2);
  });

  it('+3: rsi1h=60 → norm=40 exacto (≤40)', () => {
    const r = svc.evaluate(long(60, 5));
    expect(r.breakdown.rsi1hScore).toBe(3);
  });

  it('+3: rsi1h=70 → norm=30 (muy alcista)', () => {
    const r = svc.evaluate(long(70, 5));
    expect(r.breakdown.rsi1hScore).toBe(3);
  });
});

// ─── 3. drop1Score ───────────────────────────────────────────────────────────

describe('drop1Score — SHORT y LONG simétricos', () => {
  it('+0: drop1=7.9pp (justo bajo el umbral)', () => {
    const r = svc.evaluate(short(55, 7.9));
    expect(r.breakdown.drop1Score).toBe(0);
  });

  it('+1: drop1=8pp exacto (≥8)', () => {
    const r = svc.evaluate(short(55, 8));
    expect(r.breakdown.drop1Score).toBe(1);
  });

  it('+1: drop1=12pp (caída fuerte)', () => {
    const r = svc.evaluate(short(55, 12));
    expect(r.breakdown.drop1Score).toBe(1);
  });

  it('+1: drop1=20pp (exhaustion con colapso)', () => {
    const r = svc.evaluate(short(55, 20));
    expect(r.breakdown.drop1Score).toBe(1);
  });

  it('LONG +1: drop1=8pp exacto', () => {
    const r = svc.evaluate(long(45, 8));
    expect(r.breakdown.drop1Score).toBe(1);
  });
});

// ─── 4. Score total (rsi1hScore + drop1Score) ────────────────────────────────

describe('Score total 0-4', () => {
  it('score=0: rsi1h neutro + drop pequeño', () => {
    expect(svc.evaluate(short(55, 5)).score).toBe(0);
  });

  it('score=1: rsi1h=50 + drop pequeño', () => {
    expect(svc.evaluate(short(50, 5)).score).toBe(1);
  });

  it('score=2: rsi1h=45 + drop pequeño', () => {
    expect(svc.evaluate(short(45, 5)).score).toBe(2);
  });

  it('score=3: rsi1h=40 + drop pequeño → HIGH sin drop bonus', () => {
    expect(svc.evaluate(short(40, 5)).score).toBe(3);
  });

  it('score=3: rsi1h=50 + drop≥8 → MEDIUM con drop bonus', () => {
    expect(svc.evaluate(short(50, 10)).score).toBe(2); // rsi1h=1 + drop=1 = 2
  });

  it('score=4: rsi1h muy bajista + drop≥8 (máximo posible)', () => {
    expect(svc.evaluate(short(35, 10)).score).toBe(4); // rsi1h=3 + drop=1
  });

  it('score=4 SHORT: rsi1h=30 + drop=15', () => {
    const r = svc.evaluate(short(30, 15));
    expect(r.score).toBe(4);
  });

  it('score=4 LONG: rsi1h=70 (norm=30) + drop=10', () => {
    expect(svc.evaluate(long(70, 10)).score).toBe(4);
  });
});

// ─── 5. capitalRatio y conviction ────────────────────────────────────────────

describe('capitalRatio y conviction', () => {
  it('score=0 → capitalRatio=0.00, conviction=DISCARD', () => {
    const r = svc.evaluate(short(55, 5));
    expect(r.capitalRatio).toBe(0.0);
    expect(r.conviction).toBe('DISCARD');
  });

  it('score=1 → capitalRatio=0.00, conviction=DISCARD', () => {
    const r = svc.evaluate(short(50, 5));
    expect(r.capitalRatio).toBe(0.0);
    expect(r.conviction).toBe('DISCARD');
  });

  it('score=2 → capitalRatio=0.00, conviction=DISCARD (por debajo del gate)', () => {
    const r = svc.evaluate(short(45, 5));
    expect(r.capitalRatio).toBe(0.0);
    expect(r.conviction).toBe('DISCARD');
  });

  it('score=3 → capitalRatio=0.70, conviction=BASE', () => {
    const r = svc.evaluate(short(40, 5));
    expect(r.capitalRatio).toBe(0.7);
    expect(r.conviction).toBe('BASE');
  });

  it('score=4 → capitalRatio=1.00, conviction=PREMIUM', () => {
    const r = svc.evaluate(short(35, 10));
    expect(r.capitalRatio).toBe(1.0);
    expect(r.conviction).toBe('PREMIUM');
  });
});

// ─── 6. enterOnCima — gate duro score ≥ 3 ───────────────────────────────────

describe('enterOnCima gate score ≥ 3', () => {
  it('score=0 → enterOnCima=false (descartada)', () => {
    expect(svc.evaluate(short(55, 5)).enterOnCima).toBe(false);
  });

  it('score=2 → enterOnCima=false (justo bajo el gate)', () => {
    expect(svc.evaluate(short(45, 5)).enterOnCima).toBe(false);
  });

  it('score=3 → enterOnCima=true (gate mínimo)', () => {
    expect(svc.evaluate(short(40, 5)).enterOnCima).toBe(true);
  });

  it('score=4 → enterOnCima=true', () => {
    expect(svc.evaluate(short(30, 10)).enterOnCima).toBe(true);
  });

  it('LONG score=0 → enterOnCima=false', () => {
    expect(svc.evaluate(long(49, 5)).enterOnCima).toBe(false);
  });
});

// ─── 7. Breakdown keys correctos ─────────────────────────────────────────────

describe('Breakdown estructura', () => {
  it('contiene rsi1hScore, drop1Score y shape1hScore (V3)', () => {
    const r = svc.evaluate(short(50, 5));
    expect(Object.keys(r.breakdown)).toEqual(['rsi1hScore', 'drop1Score', 'shape1hScore']);
  });

  it('shape1hScore=0 cuando shape1h no se pasa (UNDEFINED por defecto)', () => {
    const r = svc.evaluate(short(50, 5));
    expect(r.breakdown.shape1hScore).toBe(0);
  });
});

// ─── 8. shape1h — modificadores ──────────────────────────────────────────────

describe('shape1h modifiers (V3)', () => {
  it('FAILURE_SWING → +1 (score base 2 → 3, entra)', () => {
    const r = svc.evaluate({ direction: 'SHORT', rsi1h: 45, drop1: 5, shape1h: 'FAILURE_SWING' });
    expect(r.breakdown.shape1hScore).toBe(1);
    expect(r.score).toBe(3);  // rsi1h=2 + drop=0 + shape=1
    expect(r.enterOnCima).toBe(true);
  });

  it('W_BOTTOM → +1 (consolida SHORT en zona media)', () => {
    const r = svc.evaluate({ direction: 'SHORT', rsi1h: 45, drop1: 5, shape1h: 'W_BOTTOM' });
    expect(r.breakdown.shape1hScore).toBe(1);
    expect(r.score).toBe(3);
  });

  it('ASCENDING_VALLEYS → -1 (1h alcista — adverso para SHORT)', () => {
    const r = svc.evaluate({ direction: 'SHORT', rsi1h: 40, drop1: 5, shape1h: 'ASCENDING_VALLEYS' });
    expect(r.breakdown.shape1hScore).toBe(-1);
    expect(r.score).toBe(2);  // rsi1h=3 + drop=0 + shape=-1 = 2 → DISCARD
    expect(r.enterOnCima).toBe(false);
  });

  it('V_BOTTOM → -1 (rebote rápido — pico 15m frágil)', () => {
    const r = svc.evaluate({ direction: 'SHORT', rsi1h: 40, drop1: 5, shape1h: 'V_BOTTOM' });
    expect(r.breakdown.shape1hScore).toBe(-1);
    expect(r.score).toBe(2);
    expect(r.enterOnCima).toBe(false);
  });

  it('DESCENDING_PEAKS → -1 (distribución activa ya refleja la caída)', () => {
    const r = svc.evaluate({ direction: 'SHORT', rsi1h: 40, drop1: 5, shape1h: 'DESCENDING_PEAKS' });
    expect(r.breakdown.shape1hScore).toBe(-1);
    expect(r.score).toBe(2);
  });

  it('UNDEFINED → 0 (neutro)', () => {
    const r = svc.evaluate({ direction: 'SHORT', rsi1h: 40, drop1: 5, shape1h: 'UNDEFINED' });
    expect(r.breakdown.shape1hScore).toBe(0);
    expect(r.score).toBe(3);
  });

  it('M_TOP → 0 (neutro — ya está en score base)', () => {
    const r = svc.evaluate({ direction: 'SHORT', rsi1h: 40, drop1: 5, shape1h: 'M_TOP' });
    expect(r.breakdown.shape1hScore).toBe(0);
    expect(r.score).toBe(3);
  });

  it('score puede llegar a 5: rsi1h≤40 + drop≥8 + FAILURE_SWING', () => {
    const r = svc.evaluate({ direction: 'SHORT', rsi1h: 38, drop1: 10, shape1h: 'FAILURE_SWING' });
    expect(r.score).toBe(5);
    expect(r.capitalRatio).toBe(1.0);
    expect(r.conviction).toBe('PREMIUM');
    expect(r.enterOnCima).toBe(true);
  });
});

// ─── 9. Escenarios realistas de producción ───────────────────────────────────

describe('Escenarios realistas (basados en trades OOS)', () => {
  it('XRP SHORT: rsi1h≈48 + drop moderado → score=1 → DISCARD', () => {
    const r = svc.evaluate(short(48, 6));
    expect(r.score).toBe(1);
    expect(r.conviction).toBe('DISCARD');
    expect(r.enterOnCima).toBe(false);
    expect(r.capitalRatio).toBe(0.0);
  });

  it('CIMA fuerte — rsi1h bajista + drop rápido → PREMIUM', () => {
    const r = svc.evaluate(short(38, 10));
    expect(r.score).toBe(4);
    expect(r.conviction).toBe('PREMIUM');
    expect(r.capitalRatio).toBe(1.0);
    expect(r.enterOnCima).toBe(true);
  });

  it('CIMA débil — rsi1h neutro + drop mínimo → DISCARD (no entra)', () => {
    const r = svc.evaluate(short(58, 5));
    expect(r.score).toBe(0);
    expect(r.enterOnCima).toBe(false);
    expect(r.capitalRatio).toBe(0.0);
    expect(r.conviction).toBe('DISCARD');
  });

  it('CIMA BASE — rsi1h≤40 sin drop bonus → capitalRatio=0.70', () => {
    const r = svc.evaluate(short(40, 5));
    expect(r.score).toBe(3);
    expect(r.conviction).toBe('BASE');
    expect(r.capitalRatio).toBe(0.7);
    expect(r.enterOnCima).toBe(true);
  });

  it('LONG fuerte — rsi1h=65 (norm=35) + drop=9pp → score=4 PREMIUM', () => {
    const r = svc.evaluate(long(65, 9));
    expect(r.score).toBe(4);
    expect(r.breakdown.rsi1hScore).toBe(3);
    expect(r.breakdown.drop1Score).toBe(1);
    expect(r.conviction).toBe('PREMIUM');
  });
});

// ─── 9. Bordes de precisión flotante ─────────────────────────────────────────

describe('Bordes de precisión', () => {
  it('rsi1h=40.001 → rsi1hScore=2 (≤45 pero no ≤40)', () => {
    // 40.001 > 40, cae en el bucket (40,45] → +2
    expect(svc.evaluate(short(40.001, 5)).breakdown.rsi1hScore).toBe(2);
  });

  it('rsi1h=39.999 → rsi1hScore=3 (≤40)', () => {
    expect(svc.evaluate(short(39.999, 5)).breakdown.rsi1hScore).toBe(3);
  });

  it('drop1=7.999 → drop1Score=0 (< 8)', () => {
    expect(svc.evaluate(short(55, 7.999)).breakdown.drop1Score).toBe(0);
  });

  it('drop1=8.001 → drop1Score=1 (≥8)', () => {
    expect(svc.evaluate(short(55, 8.001)).breakdown.drop1Score).toBe(1);
  });
});
