/**
 * tests/unit/lupa-cima.test.ts
 *
 * Cobertura de IcMatrixLupaCimaService.evaluate() — Lupa CIMA V3a (jun-2026).
 *
 * Score V3a (0-4):
 *   rsi1hScore   rsi1hNorm ≤45→+2 | ≤50→+1 | >50→0   (≤40 NO bonifica extra — h67)
 *   drop1Score   drop1 ≥8pp → +1
 *   lhScore      lower-high 1h confirmado → +1  (prevPeakRsi1h != null && pico actual < previo)
 *
 * Gate: score ≥ 3 → enterOnCima=true
 *   score ≥ 4 → PREMIUM  capitalRatio=1.0
 *   score = 3 → BASE     capitalRatio=0.7
 *   score < 3 → DISCARD  capitalRatio=0.0
 *
 * Validado h70b OOS 16 syms: PREMIUM WR 72.2% / BASE WR 65.5%
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { IcMatrixLupaCimaService } from '../../src/ic-matrix/lupa/ic-matrix-lupa-cima.service';
import type { LupaCimaInput } from '../../src/ic-matrix/lupa/ic-matrix-lupa-cima.service';

// ─── Helpers ─────────────────────────────────────────────────────────────────

let svc: IcMatrixLupaCimaService;
beforeEach(() => { svc = new IcMatrixLupaCimaService(); });

/** SHORT sin lower-high (baseline) */
const s = (rsi1h: number, drop1: number, prevPeak?: number | null): LupaCimaInput =>
  ({ direction: 'SHORT', rsi1h, drop1, prevPeakRsi1h: prevPeak });

/** LONG sin lower-high (baseline) */
const l = (rsi1h: number, drop1: number, prevPeak?: number | null): LupaCimaInput =>
  ({ direction: 'LONG', rsi1h, drop1, prevPeakRsi1h: prevPeak });

// ─── 1. rsi1hScore SHORT — techo en +2, ≤40 no bonifica ─────────────────────

describe('rsi1hScore SHORT (norm = rsi1h directo)', () => {
  it('+0: rsi1h=51 → norm=51 >50', () => {
    expect(svc.evaluate(s(51, 5)).breakdown.rsi1hScore).toBe(0);
  });

  it('+0: rsi1h=50.1 → justo sobre borde de +1', () => {
    expect(svc.evaluate(s(50.1, 5)).breakdown.rsi1hScore).toBe(0);
  });

  it('+1: rsi1h=50 exacto (≤50)', () => {
    expect(svc.evaluate(s(50, 5)).breakdown.rsi1hScore).toBe(1);
  });

  it('+1: rsi1h=46 → norm=46 en (45,50]', () => {
    expect(svc.evaluate(s(46, 5)).breakdown.rsi1hScore).toBe(1);
  });

  it('+2: rsi1h=45 exacto (≤45)', () => {
    expect(svc.evaluate(s(45, 5)).breakdown.rsi1hScore).toBe(2);
  });

  it('+2: rsi1h=40 → V3a techo: ≤40 NO bonifica extra, sigue siendo +2', () => {
    // h67: rsi1hNorm ≤40 performaba PEOR que ≤45 → eliminado el +3
    expect(svc.evaluate(s(40, 5)).breakdown.rsi1hScore).toBe(2);
  });

  it('+2: rsi1h=30 (extremo bajista) → sigue siendo +2, techo duro', () => {
    expect(svc.evaluate(s(30, 5)).breakdown.rsi1hScore).toBe(2);
  });

  it('+2: rsi1h=15 (extremo absoluto) → sigue siendo +2', () => {
    expect(svc.evaluate(s(15, 5)).breakdown.rsi1hScore).toBe(2);
  });
});

// ─── 2. rsi1hScore LONG — norm = 100 - rsi1h ─────────────────────────────────

describe('rsi1hScore LONG (norm = 100 - rsi1h)', () => {
  it('+0: rsi1h=49 → norm=51 >50', () => {
    expect(svc.evaluate(l(49, 5)).breakdown.rsi1hScore).toBe(0);
  });

  it('+1: rsi1h=50 → norm=50 exacto (≤50)', () => {
    expect(svc.evaluate(l(50, 5)).breakdown.rsi1hScore).toBe(1);
  });

  it('+2: rsi1h=55 → norm=45 exacto (≤45)', () => {
    expect(svc.evaluate(l(55, 5)).breakdown.rsi1hScore).toBe(2);
  });

  it('+2: rsi1h=60 → norm=40 → techo +2 (≤40 no bonifica extra)', () => {
    expect(svc.evaluate(l(60, 5)).breakdown.rsi1hScore).toBe(2);
  });

  it('+2: rsi1h=70 → norm=30 → sigue siendo +2', () => {
    expect(svc.evaluate(l(70, 5)).breakdown.rsi1hScore).toBe(2);
  });
});

// ─── 3. drop1Score — umbral en 8pp ───────────────────────────────────────────

describe('drop1Score — umbral 8pp exacto', () => {
  it('+0: drop1=7.9pp', () => {
    expect(svc.evaluate(s(55, 7.9)).breakdown.drop1Score).toBe(0);
  });

  it('+0: drop1=7.999pp (justo bajo)', () => {
    expect(svc.evaluate(s(55, 7.999)).breakdown.drop1Score).toBe(0);
  });

  it('+1: drop1=8pp exacto (≥8)', () => {
    expect(svc.evaluate(s(55, 8)).breakdown.drop1Score).toBe(1);
  });

  it('+1: drop1=8.001pp', () => {
    expect(svc.evaluate(s(55, 8.001)).breakdown.drop1Score).toBe(1);
  });

  it('+1: drop1=12pp (caída fuerte)', () => {
    expect(svc.evaluate(s(55, 12)).breakdown.drop1Score).toBe(1);
  });

  it('+1: drop1=20pp (exhaustion con colapso)', () => {
    expect(svc.evaluate(s(55, 20)).breakdown.drop1Score).toBe(1);
  });

  it('LONG +1: drop1=8pp exacto', () => {
    expect(svc.evaluate(l(45, 8)).breakdown.drop1Score).toBe(1);
  });
});

// ─── 4. lhScore — lower-high 1h ──────────────────────────────────────────────

describe('lhScore — lower-high en 1h', () => {
  it('+0: sin prevPeakRsi1h (null) — no hay datos históricos', () => {
    expect(svc.evaluate(s(45, 5, null)).breakdown.lhScore).toBe(0);
  });

  it('+0: sin prevPeakRsi1h (undefined) — mismo resultado', () => {
    expect(svc.evaluate(s(45, 5, undefined)).breakdown.lhScore).toBe(0);
  });

  it('+1 SHORT: rsi1h=45 < prevPeak=60 → pico actual menor (lower-high ✅)', () => {
    // SHORT: norm actual = 45, prevNorm = 60 → 45 < 60 → lower-high
    expect(svc.evaluate(s(45, 5, 60)).breakdown.lhScore).toBe(1);
  });

  it('+0 SHORT: rsi1h=45 == prevPeak=45 → igual, no lower-high', () => {
    expect(svc.evaluate(s(45, 5, 45)).breakdown.lhScore).toBe(0);
  });

  it('+0 SHORT: rsi1h=50 > prevPeak=45 → higher-high, no lower-high', () => {
    expect(svc.evaluate(s(50, 5, 45)).breakdown.lhScore).toBe(0);
  });

  it('+1 LONG: rsi1h=55 (norm=45) < prevNorm=60 → lower-high ✅', () => {
    // LONG: rsi1h=55 → norm=45; prevPeak=40 → prevNorm=100-40=60; 45 < 60 → ✅
    expect(svc.evaluate(l(55, 5, 40)).breakdown.lhScore).toBe(1);
  });

  it('+0 LONG: rsi1h=45 (norm=55) > prevNorm=40 → higher-high', () => {
    // LONG: norm=55; prevPeak=60 → prevNorm=40; 55 > 40 → higher-high
    expect(svc.evaluate(l(45, 5, 60)).breakdown.lhScore).toBe(0);
  });
});

// ─── 5. Score total y gate ≥4 ────────────────────────────────────────────────

describe('Score total (0-4) y gate ≥4', () => {
  it('score=0: rsi1h neutro, drop pequeño, sin lh', () => {
    const r = svc.evaluate(s(55, 5));
    expect(r.score).toBe(0);
    expect(r.enterOnCima).toBe(false);
  });

  it('score=1: rsi1h=50, drop pequeño, sin lh', () => {
    const r = svc.evaluate(s(50, 5));
    expect(r.score).toBe(1);
    expect(r.enterOnCima).toBe(false);
  });

  it('score=2: rsi1h=45, drop pequeño, sin lh', () => {
    const r = svc.evaluate(s(45, 5));
    expect(r.score).toBe(2);
    expect(r.enterOnCima).toBe(false);
  });

  it('score=3: rsi1h=45 + drop≥8, sin lh → BASE, entra', () => {
    const r = svc.evaluate(s(45, 8));
    expect(r.score).toBe(3);
    expect(r.enterOnCima).toBe(true);
    expect(r.conviction).toBe('BASE');
  });

  it('score=3: rsi1h=45 + lower-high, sin drop → BASE, entra', () => {
    const r = svc.evaluate(s(45, 5, 60));
    expect(r.score).toBe(3);
    expect(r.enterOnCima).toBe(true);
    expect(r.conviction).toBe('BASE');
  });

  it('score=4 (gate): rsi1h=45 + drop≥8 + lower-high → ENTRA', () => {
    const r = svc.evaluate(s(45, 8, 60));
    expect(r.score).toBe(4);
    expect(r.enterOnCima).toBe(true);
    expect(r.conviction).toBe('PREMIUM');
    expect(r.capitalRatio).toBe(1.0);
  });

  it('score=3: rsi1h=50 + drop≥8 + lower-high → BASE, entra (mínimo RSI para gate)', () => {
    const r = svc.evaluate(s(50, 8, 60));
    expect(r.score).toBe(3);   // rsi=1 + drop=1 + lh=1 = 3 → BASE
    expect(r.enterOnCima).toBe(true);
    expect(r.conviction).toBe('BASE');
  });

  it('score máximo = 4: rsi1h=30 + drop=15 + lower-high', () => {
    const r = svc.evaluate(s(30, 15, 70));
    expect(r.score).toBe(4);  // rsi=2 + drop=1 + lh=1 = 4 (no puede ser >4)
    expect(r.enterOnCima).toBe(true);
  });
});

// ─── 6. capitalRatio y conviction — solo PREMIUM o DISCARD en V3a ─────────────

describe('capitalRatio y conviction V3a (PREMIUM / BASE / DISCARD)', () => {
  it('score<3 → capitalRatio=0.0, conviction=DISCARD', () => {
    [s(55, 5), s(50, 5), s(45, 5)].forEach(input => {
      const r = svc.evaluate(input);
      expect(r.capitalRatio).toBe(0.0);
      expect(r.conviction).toBe('DISCARD');
      expect(r.enterOnCima).toBe(false);
    });
  });

  it('score=3 → capitalRatio=0.70, conviction=BASE, enterOnCima=true', () => {
    const r = svc.evaluate(s(45, 8));  // rsi=2 + drop=1 = 3, sin lh
    expect(r.score).toBe(3);
    expect(r.capitalRatio).toBe(0.7);
    expect(r.conviction).toBe('BASE');
    expect(r.enterOnCima).toBe(true);
  });

  it('score=4 → capitalRatio=1.0, conviction=PREMIUM, enterOnCima=true', () => {
    const r = svc.evaluate(s(45, 8, 60));  // rsi=2 + drop=1 + lh=1 = 4
    expect(r.score).toBe(4);
    expect(r.capitalRatio).toBe(1.0);
    expect(r.conviction).toBe('PREMIUM');
    expect(r.enterOnCima).toBe(true);
  });
});

// ─── 7. Breakdown keys correctos para V3a ────────────────────────────────────

describe('Breakdown estructura V3a', () => {
  it('contiene rsi1hScore, drop1Score, lhScore (ya NO shape1hScore)', () => {
    const r = svc.evaluate(s(50, 5));
    expect(Object.keys(r.breakdown)).toEqual(['rsi1hScore', 'drop1Score', 'lhScore']);
  });

  it('lhScore=0 cuando prevPeakRsi1h no se pasa', () => {
    expect(svc.evaluate(s(50, 5)).breakdown.lhScore).toBe(0);
  });
});

// ─── 8. Escenarios realistas de producción ───────────────────────────────────

describe('Escenarios realistas (V3a producción)', () => {
  it('XRP SHORT: rsi1h≈48 + drop=6 → score=1 → DISCARD', () => {
    const r = svc.evaluate(s(48, 6));
    expect(r.score).toBe(1);
    expect(r.conviction).toBe('DISCARD');
    expect(r.enterOnCima).toBe(false);
  });

  it('SOL SHORT calidad alta: rsi1h=42 + drop=9 + lower-high → score=4 PREMIUM', () => {
    const r = svc.evaluate(s(42, 9, 65));
    expect(r.breakdown.rsi1hScore).toBe(2);
    expect(r.breakdown.drop1Score).toBe(1);
    expect(r.breakdown.lhScore).toBe(1);
    expect(r.score).toBe(4);
    expect(r.conviction).toBe('PREMIUM');
    expect(r.enterOnCima).toBe(true);
  });

  it('CIMA sin lower-high data: rsi1h=44 + drop=9 → score=3, entra como BASE', () => {
    const r = svc.evaluate(s(44, 9, null));
    expect(r.score).toBe(3);
    expect(r.enterOnCima).toBe(true);
    expect(r.conviction).toBe('BASE');
  });

  it('CIMA borderline: rsi1h=50 + drop=8 + lower-high → score=3, entra como BASE', () => {
    // rsi=1 + drop=1 + lh=1 = 3 → BASE (gate≥3)
    const r = svc.evaluate(s(50, 8, 70));
    expect(r.score).toBe(3);
    expect(r.enterOnCima).toBe(true);
  });

  it('LONG fuerte: rsi1h=65 (norm=35) + drop=9 + lower-high → score=4 PREMIUM', () => {
    // LONG: norm=35 → +2; drop=9 → +1; prevPeak=30 → prevNorm=70 > norm=35 → lh +1
    const r = svc.evaluate(l(65, 9, 30));
    expect(r.score).toBe(4);
    expect(r.conviction).toBe('PREMIUM');
    expect(r.enterOnCima).toBe(true);
  });
});

// ─── 9. Bordes de precisión flotante ─────────────────────────────────────────

describe('Bordes de precisión', () => {
  it('rsi1h=45.001 → rsi1hScore=1 (>45, no ≤45)', () => {
    expect(svc.evaluate(s(45.001, 5)).breakdown.rsi1hScore).toBe(1);
  });

  it('rsi1h=44.999 → rsi1hScore=2 (≤45)', () => {
    expect(svc.evaluate(s(44.999, 5)).breakdown.rsi1hScore).toBe(2);
  });

  it('drop1=7.999 → drop1Score=0', () => {
    expect(svc.evaluate(s(55, 7.999)).breakdown.drop1Score).toBe(0);
  });

  it('drop1=8.0 → drop1Score=1', () => {
    expect(svc.evaluate(s(55, 8.0)).breakdown.drop1Score).toBe(1);
  });
});
