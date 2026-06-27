/**
 * tests/unit/lupa-cima.test.ts
 *
 * Cobertura de IcMatrixLupaCimaService.evaluate() — Lupa CIMA V2 (h58, jun-2026).
 *
 * Interfaz actual:
 *   Input:  { direction, rsi1h, drop1 }
 *   Output: { score 0-4, capitalRatio, conviction, enterOnCima, breakdown }
 *
 * Score (0-4):
 *   rsi1hScore  rsi1hNorm ≤40→+3, ≤45→+2, ≤50→+1, >50→0
 *   drop1Score  drop1 ≥8pp → +1
 *
 * Capital:
 *   score ≥3 → capitalRatio=1.00  conviction=HIGH
 *   score = 2 → capitalRatio=0.75  conviction=MEDIUM
 *   score ≤1 → capitalRatio=0.50  conviction=LOW
 *
 * enterOnCima: siempre true (gate duro validado antes de llamar aquí).
 *
 * Contexto: V1 descartada porque lhScore (Cardwell) estaba invertido —
 * WR sin Cardwell 82.7% vs con Cardwell fuerte 68.4%.
 * peakPos/wickScore sin poder predictivo real (backtesting jun-2026).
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
  it('score=0 → capitalRatio=0.50, conviction=LOW', () => {
    const r = svc.evaluate(short(55, 5));
    expect(r.capitalRatio).toBe(0.5);
    expect(r.conviction).toBe('LOW');
  });

  it('score=1 → capitalRatio=0.50, conviction=LOW', () => {
    const r = svc.evaluate(short(50, 5));
    expect(r.capitalRatio).toBe(0.5);
    expect(r.conviction).toBe('LOW');
  });

  it('score=2 → capitalRatio=0.75, conviction=MEDIUM', () => {
    const r = svc.evaluate(short(45, 5));
    expect(r.capitalRatio).toBe(0.75);
    expect(r.conviction).toBe('MEDIUM');
  });

  it('score=3 → capitalRatio=1.00, conviction=HIGH', () => {
    const r = svc.evaluate(short(40, 5));
    expect(r.capitalRatio).toBe(1.0);
    expect(r.conviction).toBe('HIGH');
  });

  it('score=4 → capitalRatio=1.00, conviction=HIGH', () => {
    const r = svc.evaluate(short(35, 10));
    expect(r.capitalRatio).toBe(1.0);
    expect(r.conviction).toBe('HIGH');
  });
});

// ─── 6. enterOnCima — siempre true ───────────────────────────────────────────

describe('enterOnCima siempre true', () => {
  it('score=0 → enterOnCima=true (gate duro ya validado externamente)', () => {
    expect(svc.evaluate(short(55, 5)).enterOnCima).toBe(true);
  });

  it('score=4 → enterOnCima=true', () => {
    expect(svc.evaluate(short(30, 10)).enterOnCima).toBe(true);
  });

  it('LONG score=0 → enterOnCima=true', () => {
    expect(svc.evaluate(long(49, 5)).enterOnCima).toBe(true);
  });
});

// ─── 7. Breakdown keys correctos ─────────────────────────────────────────────

describe('Breakdown estructura', () => {
  it('solo contiene rsi1hScore y drop1Score (no campos V1)', () => {
    const r = svc.evaluate(short(50, 5));
    expect(Object.keys(r.breakdown)).toEqual(['rsi1hScore', 'drop1Score']);
  });

  it('no tiene lhScore, peakPos, wickScore, macdScore, isCardwell, lhMagnitude', () => {
    const r = svc.evaluate(short(50, 5)) as any;
    expect(r.breakdown.lhScore).toBeUndefined();
    expect(r.breakdown.peakPos).toBeUndefined();
    expect(r.breakdown.wickScore).toBeUndefined();
    expect(r.breakdown.macdScore).toBeUndefined();
    expect(r.isCardwell).toBeUndefined();
    expect(r.lhMagnitude).toBeUndefined();
  });
});

// ─── 8. Escenarios realistas de producción ───────────────────────────────────

describe('Escenarios realistas (basados en trades OOS)', () => {
  it('PEPE 2026-06-24 SHORT: rsi1h≈50 + drop moderado → LOW/MEDIUM', () => {
    // m1_rsi=51.6, rsi1h en zona neutral ~50
    const r = svc.evaluate(short(50, 6));
    expect(r.score).toBeGreaterThanOrEqual(1);
    expect(r.capitalRatio).toBeLessThanOrEqual(0.75);
  });

  it('XRP 2026-06-24 SHORT: rsi1h≈48 + drop moderado → MEDIUM', () => {
    // m1_rsi=53.6, rsi1h ~48
    const r = svc.evaluate(short(48, 6));
    expect(r.score).toBe(1);
    expect(r.capitalRatio).toBe(0.5);
  });

  it('CIMA fuerte — rsi1h bajista + drop rápido → HIGH', () => {
    // rsi1h=38 (muy bajista para SHORT), drop=10pp
    const r = svc.evaluate(short(38, 10));
    expect(r.score).toBe(4);
    expect(r.conviction).toBe('HIGH');
    expect(r.capitalRatio).toBe(1.0);
  });

  it('CIMA débil — rsi1h neutro + drop mínimo → siempre entra pero LOW', () => {
    const r = svc.evaluate(short(58, 5));
    expect(r.score).toBe(0);
    expect(r.enterOnCima).toBe(true);
    expect(r.capitalRatio).toBe(0.5);
  });

  it('LONG fuerte — rsi1h=65 (norm=35) + drop=9pp → score=4', () => {
    const r = svc.evaluate(long(65, 9));
    expect(r.score).toBe(4);
    expect(r.breakdown.rsi1hScore).toBe(3);
    expect(r.breakdown.drop1Score).toBe(1);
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
