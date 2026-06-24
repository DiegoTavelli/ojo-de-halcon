/**
 * tests/unit/trigger-blocks.test.ts
 *
 * Cobertura de calcBlockA y calcBlockB del Trigger 1m.
 *
 * Block A: herencia score Lupa → 2-5 pts
 *   ≥12 → 4pts, ≥10 → 3pts, 7-9 → 2pts, +1 si capitalRatio ≥ 1.0
 *
 * Block B: microestructura 1m → 0-4 pts
 *   Eje 1: OB sostenido avg ≥ 0.65 sobre ≥3 candles
 *   Eje 2: volumen ≥ 1.2× avg
 *   Eje 3: CLV < -0.3 (SHORT) / > +0.3 (LONG)
 *   Eje 4: RSI 1m declinando en zona correcta
 *
 * Gate: BlockA + BlockB ≥ 5 → entra | ≥ 7 → capital completo
 */

import { describe, it, expect } from 'vitest';
import {
  calcBlockA,
  calcBlockB,
} from '../../src/ic-matrix/trigger/ic-matrix-trigger.service';

// ─────────────────────────────────────────────────────────────────────────────

describe('calcBlockA — herencia score Lupa', () => {
  describe('puntos base por score', () => {
    it('score ≥12 → 2 pts base máximo (4)', () => {
      expect(calcBlockA(12, 0)).toBe(4);
      expect(calcBlockA(13, 0)).toBe(4);
    });

    it('score ≥10 <12 → 3 pts base', () => {
      expect(calcBlockA(10, 0)).toBe(3);
      expect(calcBlockA(11, 0)).toBe(3);
    });

    it('score 7-9 → 2 pts base (mínimo válido)', () => {
      expect(calcBlockA(7, 0)).toBe(2);
      expect(calcBlockA(8, 0)).toBe(2);
      expect(calcBlockA(9, 0)).toBe(2);
    });
  });

  describe('bonus capitalRatio ≥ 1.0', () => {
    it('capitalRatio 1.0 → +1 pt', () => {
      expect(calcBlockA(9, 1.0)).toBe(3); // 2+1
      expect(calcBlockA(10, 1.0)).toBe(4); // 3+1
      expect(calcBlockA(12, 1.0)).toBe(5); // 4+1
    });

    it('capitalRatio 0.99 → sin bonus', () => {
      expect(calcBlockA(9, 0.99)).toBe(2);
      expect(calcBlockA(12, 0.99)).toBe(4);
    });

    it('capitalRatio 0 → sin bonus', () => {
      expect(calcBlockA(12, 0)).toBe(4);
    });
  });

  describe('combinaciones para gate total', () => {
    it('score 9 + ratio 0.5 → blockA=2 (necesita blockB≥3 para gate 5)', () => {
      expect(calcBlockA(9, 0.5)).toBe(2);
    });

    it('score 12 + ratio 1.0 → blockA=5 (gate completo solo, blockB puede ser 0)', () => {
      expect(calcBlockA(12, 1.0)).toBe(5);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('calcBlockB — microestructura 1m SHORT', () => {
  // Baseline: todos los ejes activos
  const allActive = () =>
    calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, -0.5);

  it('todos los ejes → 4 pts', () => {
    expect(allActive()).toBe(4);
  });

  describe('Eje 1 — OB sostenido', () => {
    it('obHistory avg ≥ 0.65 con ≥3 candles → +1', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.65, 0.65, 0.65], 1500, 1000, -0.5);
      expect(pts).toBe(4); // todos activos
    });

    it('obHistory avg < 0.65 → no suma', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.5, 0.5, 0.5], 1500, 1000, -0.5);
      expect(pts).toBe(3);
    });

    it('obHistory < 3 candles → no suma (independiente del valor)', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.9, 0.9], 1500, 1000, -0.5);
      expect(pts).toBe(3);
    });

    it('obHistory vacío → no suma', () => {
      const pts = calcBlockB('SHORT', 65, 68, [], 1500, 1000, -0.5);
      expect(pts).toBe(3);
    });

    it('borde exacto 0.65 → suma', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.65, 0.65, 0.65], 1200, 1000, -0.5);
      expect(pts).toBe(4); // vol 1200 ≥ 1000*1.2=1200 exacto
    });
  });

  describe('Eje 2 — Volumen', () => {
    it('vol ≥ 1.2× avg → +1', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1200, 1000, -0.5);
      expect(pts).toBe(4);
    });

    it('vol = 1.2× avg exacto (borde) → +1', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1200, 1000, -0.5);
      expect(pts).toBe(4);
    });

    it('vol < 1.2× avg → no suma', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1199, 1000, -0.5);
      expect(pts).toBe(3);
    });

    it('vol1mAvg = 0 → no divide (no suma)', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 0, -0.5);
      expect(pts).toBe(3);
    });
  });

  describe('Eje 3 — CLV', () => {
    it('CLV < -0.3 SHORT → +1', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, -0.31);
      expect(pts).toBe(4);
    });

    it('CLV = -0.3 (borde) SHORT → no suma (necesita < -0.3)', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, -0.3);
      expect(pts).toBe(3);
    });

    it('CLV -0.1 SHORT → no suma', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, -0.1);
      expect(pts).toBe(3);
    });

    it('CLV +0.5 SHORT → no suma (distribución pero CLV > 0)', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, 0.5);
      expect(pts).toBe(3);
    });
  });

  describe('Eje 4 — RSI 1m zona y dirección', () => {
    it('RSI 65 bajando desde 68 (en zona 55-75) → +1', () => {
      const pts = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, -0.5);
      expect(pts).toBe(4);
    });

    it('RSI 54 (bajo de zona 55-75) → no suma aunque baje', () => {
      const pts = calcBlockB('SHORT', 54, 58, [0.7, 0.75, 0.8], 1500, 1000, -0.5);
      expect(pts).toBe(3);
    });

    it('RSI 76 (alto de zona 55-75) → no suma', () => {
      const pts = calcBlockB('SHORT', 76, 78, [0.7, 0.75, 0.8], 1500, 1000, -0.5);
      expect(pts).toBe(3);
    });

    it('RSI 65 subiendo (no declina) → no suma', () => {
      const pts = calcBlockB('SHORT', 65, 60, [0.7, 0.75, 0.8], 1500, 1000, -0.5);
      expect(pts).toBe(3);
    });

    it('RSI 55 exacto en zona bajando → suma (borde inferior incluido)', () => {
      const pts = calcBlockB('SHORT', 55, 58, [0.7, 0.75, 0.8], 1500, 1000, -0.5);
      expect(pts).toBe(4);
    });

    it('RSI 75 exacto en zona bajando → suma (borde superior incluido)', () => {
      const pts = calcBlockB('SHORT', 75, 78, [0.7, 0.75, 0.8], 1500, 1000, -0.5);
      expect(pts).toBe(4);
    });
  });

  describe('ejes individuales aislados', () => {
    it('solo eje 1 activo → 1 pt', () => {
      // OB activo, vol bajo, CLV neutro, RSI fuera de zona
      const pts = calcBlockB('SHORT', 80, 82, [0.7, 0.75, 0.8], 500, 1000, 0);
      expect(pts).toBe(1);
    });

    it('solo eje 2 activo → 1 pt', () => {
      // OB bajo, vol alto, CLV neutro, RSI fuera de zona
      const pts = calcBlockB('SHORT', 80, 82, [0.3, 0.3, 0.3], 1500, 1000, 0);
      expect(pts).toBe(1);
    });

    it('solo eje 3 activo → 1 pt', () => {
      // OB bajo, vol bajo, CLV < -0.3, RSI fuera de zona
      const pts = calcBlockB('SHORT', 80, 82, [0.3, 0.3, 0.3], 500, 1000, -0.5);
      expect(pts).toBe(1);
    });

    it('solo eje 4 activo → 1 pt', () => {
      // OB bajo, vol bajo, CLV neutro, RSI en zona bajando
      const pts = calcBlockB('SHORT', 65, 68, [0.3, 0.3, 0.3], 500, 1000, 0);
      expect(pts).toBe(1);
    });

    it('ningún eje → 0 pts', () => {
      const pts = calcBlockB('SHORT', 80, 82, [], 500, 1000, 0);
      expect(pts).toBe(0);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('calcBlockB — microestructura 1m LONG (simetría)', () => {
  it('todos los ejes activos LONG → 4 pts', () => {
    // RSI 35 subiendo desde 32, OB alto, vol alto, CLV > 0.3
    const pts = calcBlockB('LONG', 35, 32, [0.7, 0.75, 0.8], 1500, 1000, 0.5);
    expect(pts).toBe(4);
  });

  it('CLV > +0.3 LONG → +1', () => {
    const pts = calcBlockB('LONG', 35, 32, [0.7, 0.75, 0.8], 1500, 1000, 0.31);
    expect(pts).toBe(4);
  });

  it('CLV = +0.3 LONG → no suma (necesita > +0.3)', () => {
    const pts = calcBlockB('LONG', 35, 32, [0.7, 0.75, 0.8], 1500, 1000, 0.3);
    expect(pts).toBe(3);
  });

  it('RSI 1m LONG zona 25-45 subiendo → +1', () => {
    const pts = calcBlockB('LONG', 35, 32, [0.3, 0.3, 0.3], 500, 1000, 0);
    expect(pts).toBe(1);
  });

  it('RSI 1m LONG 25 exacto subiendo → suma', () => {
    const pts = calcBlockB('LONG', 25, 22, [0.7, 0.75, 0.8], 1500, 1000, 0.5);
    expect(pts).toBe(4);
  });

  it('RSI 1m LONG 45 exacto subiendo → suma', () => {
    const pts = calcBlockB('LONG', 45, 42, [0.7, 0.75, 0.8], 1500, 1000, 0.5);
    expect(pts).toBe(4);
  });

  it('RSI 1m LONG 46 (fuera de zona) → no suma', () => {
    const pts = calcBlockB('LONG', 46, 43, [0.7, 0.75, 0.8], 1500, 1000, 0.5);
    expect(pts).toBe(3);
  });

  it('RSI 1m LONG en zona pero bajando → no suma', () => {
    const pts = calcBlockB('LONG', 35, 38, [0.7, 0.75, 0.8], 1500, 1000, 0.5);
    expect(pts).toBe(3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('Gate total BlockA + BlockB', () => {
  it('blockA=2 + blockB=3 = 5 → gate mínimo alcanzado', () => {
    const a = calcBlockA(9, 0.5);   // 2
    const b = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, -0.5); // 4 - 1 OB
    expect(a + b).toBeGreaterThanOrEqual(5);
  });

  it('blockA=2 + blockB=2 = 4 → debajo del gate (no entra)', () => {
    const a = calcBlockA(9, 0.5); // 2
    const b = calcBlockB('SHORT', 80, 82, [0.3, 0.3, 0.3], 1500, 1000, -0.5); // 1+1 = 2
    expect(a + b).toBe(4);
    expect(a + b).toBeLessThan(5);
  });

  it('blockA=5 (score12+ratio1.0) + blockB=0 = 5 → gate alcanzado sin microestructura', () => {
    const a = calcBlockA(12, 1.0); // 5
    const b = calcBlockB('SHORT', 80, 82, [], 500, 1000, 0); // 0
    expect(a + b).toBe(5);
  });

  it('blockA=4 + blockB=4 = 8 ≥ 7 → capital completo', () => {
    const a = calcBlockA(12, 0.5); // 4
    const b = calcBlockB('SHORT', 65, 68, [0.7, 0.75, 0.8], 1500, 1000, -0.5); // 4
    expect(a + b).toBe(8);
    expect(a + b).toBeGreaterThanOrEqual(7);
  });
});
