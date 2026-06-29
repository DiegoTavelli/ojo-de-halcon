/**
 * tests/unit/m1a-gate.test.ts
 *
 * Cobertura de evaluateM1AGate — Gate ANCHOR del modelo M1A (junio 2026).
 *
 * Modelo validado OOS (16 símbolos, 2024-06 → 2026-06, n=101657 señales M1A):
 *   ANCHOR: WR 69.7%  n=36884  (+14pp vs VAV)
 *   VAV:    WR 47.8%  n=64773  (−8pp vs base)
 *   VAV_RESCUE (rsi1hNorm≤40): WR ~60%  n=501
 *
 * Tiers por rsi1hNorm (norm = rsi1h para SHORT, 100−rsi1h para LONG):
 *   Tier 1 ≤45: capitalRatio=1.0   WR 74.2%  n=1089
 *   Tier 2 ≤50: capitalRatio=0.85  WR 71.5%  n=2750
 *   Tier 3 ≤55: capitalRatio=0.70  WR 69.3%  n=5972
 *   Tier 4 >55: capitalRatio=0.55  WR 69.4%  n=27073
 *   VAV_RESCUE: capitalRatio=0.50  WR ~60%   n=501
 *
 * Escenarios:
 *   A) ANCHOR → siempre gate=true (tiers 1-4)
 *   B) VAV + rsi1hNorm≤40 → VAV_RESCUE
 *   C) VAV + rsi1hNorm>40 → DISCARD
 *   D) Bordes exactos de tier (45, 50, 55)
 *   E) Dirección LONG (rsi1hNorm = 100 − rsi1h)
 *   F) Barrido capitalRatio vs datos backtesting
 *   G) Propiedad: ANCHOR siempre domina (VAV_RESCUE no puede surgir si anchorFired)
 *   H) Simetría SHORT/LONG — mismo rsi1hNorm produce mismo resultado
 */

import { describe, it, expect } from 'vitest';
import {
  evaluateM1AGate,
  type M1AGateResult,
} from '../../src/ic-matrix/entry-executor/failure-swing-entry.service';

// helpers
const anchor = (rsi1h: number, dir: 'SHORT' | 'LONG' = 'SHORT') =>
  evaluateM1AGate(true, rsi1h, dir);

const vav = (rsi1h: number, dir: 'SHORT' | 'LONG' = 'SHORT') =>
  evaluateM1AGate(false, rsi1h, dir);

// ─────────────────────────────────────────────────────────────────────────────

describe('A) ANCHOR → gate=true, tier 1-4 según rsi1hNorm SHORT', () => {
  it('rsi1h=30 → norm=30 → Tier 1 (≤45), cap=1.0', () => {
    const r = anchor(30);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(1);
    expect(r.capitalRatio).toBe(1.0);
    expect(r.rsi1hNorm).toBe(30);
  });

  it('rsi1h=45 → norm=45 → Tier 1 (≤45 exacto)', () => {
    const r = anchor(45);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(1);
    expect(r.capitalRatio).toBe(1.0);
  });

  it('rsi1h=45.1 → norm=45.1 → Tier 2 (>45, ≤50)', () => {
    const r = anchor(45.1);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(2);
    expect(r.capitalRatio).toBe(0.85);
  });

  it('rsi1h=50 → norm=50 → Tier 2 (≤50 exacto)', () => {
    const r = anchor(50);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(2);
    expect(r.capitalRatio).toBe(0.85);
  });

  it('rsi1h=50.1 → norm=50.1 → Tier 3 (>50, ≤55)', () => {
    const r = anchor(50.1);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(3);
    expect(r.capitalRatio).toBe(0.7);
  });

  it('rsi1h=55 → norm=55 → Tier 3 (≤55 exacto)', () => {
    const r = anchor(55);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(3);
    expect(r.capitalRatio).toBe(0.7);
  });

  it('rsi1h=55.1 → norm=55.1 → Tier 4 (>55)', () => {
    const r = anchor(55.1);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(4);
    expect(r.capitalRatio).toBe(0.55);
  });

  it('rsi1h=70 → norm=70 → Tier 4 (>55)', () => {
    const r = anchor(70);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(4);
    expect(r.capitalRatio).toBe(0.55);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('B) VAV + rsi1hNorm≤40 → VAV_RESCUE (WR ~60%, n=501)', () => {
  it('rsi1h=40 SHORT → norm=40 → VAV_RESCUE, cap=0.50', () => {
    const r = vav(40);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe('VAV_RESCUE');
    expect(r.capitalRatio).toBe(0.5);
  });

  it('rsi1h=35 SHORT → norm=35 → VAV_RESCUE', () => {
    const r = vav(35);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe('VAV_RESCUE');
    expect(r.capitalRatio).toBe(0.5);
  });

  it('rsi1h=20 SHORT → norm=20 → VAV_RESCUE (extremo)', () => {
    const r = vav(20);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe('VAV_RESCUE');
  });

  it('rsi1h=40.1 SHORT → norm=40.1 → DISCARD (supera el borde)', () => {
    const r = vav(40.1);
    expect(r.gate).toBe(false);
    expect(r.tier).toBe('DISCARD');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('C) VAV + rsi1hNorm>40 → DISCARD (WR 47.8%, no operar)', () => {
  it('rsi1h=41 SHORT → norm=41 → DISCARD', () => {
    const r = vav(41);
    expect(r.gate).toBe(false);
    expect(r.tier).toBe('DISCARD');
    expect(r.capitalRatio).toBe(0);
  });

  it('rsi1h=55 SHORT → norm=55 → DISCARD (zona media sin anchor)', () => {
    const r = vav(55);
    expect(r.gate).toBe(false);
    expect(r.tier).toBe('DISCARD');
    expect(r.capitalRatio).toBe(0);
  });

  it('rsi1h=80 SHORT → norm=80 → DISCARD (RSI 1h alcista, VAV puro ruido)', () => {
    const r = vav(80);
    expect(r.gate).toBe(false);
    expect(r.tier).toBe('DISCARD');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('D) Bordes exactos de tier (45, 50, 55)', () => {
  it('Tier 1/2 boundary: 45 → Tier1, 45.001 → Tier2', () => {
    expect(anchor(45).tier).toBe(1);
    expect(anchor(45.001).tier).toBe(2);
  });

  it('Tier 2/3 boundary: 50 → Tier2, 50.001 → Tier3', () => {
    expect(anchor(50).tier).toBe(2);
    expect(anchor(50.001).tier).toBe(3);
  });

  it('Tier 3/4 boundary: 55 → Tier3, 55.001 → Tier4', () => {
    expect(anchor(55).tier).toBe(3);
    expect(anchor(55.001).tier).toBe(4);
  });

  it('VAV_RESCUE boundary: 40 → RESCUE, 40.001 → DISCARD', () => {
    expect(vav(40).tier).toBe('VAV_RESCUE');
    expect(vav(40.001).tier).toBe('DISCARD');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('E) Dirección LONG — rsi1hNorm = 100 − rsi1h', () => {
  // Para LONG, rsi1hNorm alto = RSI 1h muy OB = espacio para caída
  // rsi1h=55 LONG → norm=45 → Tier 1

  it('LONG rsi1h=55 → norm=45 → Tier 1 (OB extremo 1h)', () => {
    const r = anchor(55, 'LONG');
    expect(r.rsi1hNorm).toBe(45);
    expect(r.tier).toBe(1);
    expect(r.capitalRatio).toBe(1.0);
  });

  it('LONG rsi1h=50 → norm=50 → Tier 2', () => {
    const r = anchor(50, 'LONG');
    expect(r.rsi1hNorm).toBe(50);
    expect(r.tier).toBe(2);
    expect(r.capitalRatio).toBe(0.85);
  });

  it('LONG rsi1h=45 → norm=55 → Tier 3', () => {
    const r = anchor(45, 'LONG');
    expect(r.rsi1hNorm).toBe(55);
    expect(r.tier).toBe(3);
    expect(r.capitalRatio).toBe(0.7);
  });

  it('LONG rsi1h=30 → norm=70 → Tier 4 (RSI 1h muy bajo, poco espacio)', () => {
    const r = anchor(30, 'LONG');
    expect(r.rsi1hNorm).toBe(70);
    expect(r.tier).toBe(4);
    expect(r.capitalRatio).toBe(0.55);
  });

  it('LONG VAV rsi1h=60 → norm=40 → VAV_RESCUE', () => {
    const r = vav(60, 'LONG');
    expect(r.rsi1hNorm).toBe(40);
    expect(r.tier).toBe('VAV_RESCUE');
    expect(r.gate).toBe(true);
  });

  it('LONG VAV rsi1h=59 → norm=41 → DISCARD', () => {
    const r = vav(59, 'LONG');
    expect(r.rsi1hNorm).toBe(41);
    expect(r.gate).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('F) Barrido capitalRatio — alineado con datos OOS backtesting', () => {
  // Datos OOS: Tier1 74.2%, Tier2 71.5%, Tier3 69.3%, Tier4 69.4%
  // El capitalRatio escala monotónicamente con WR
  const cases: Array<{ rsi1h: number; expectedCap: number; expectedTier: number }> = [
    { rsi1h: 40,   expectedCap: 1.0,  expectedTier: 1 }, // WR 74.2% — máxima confianza
    { rsi1h: 43,   expectedCap: 1.0,  expectedTier: 1 },
    { rsi1h: 45,   expectedCap: 1.0,  expectedTier: 1 },
    { rsi1h: 47,   expectedCap: 0.85, expectedTier: 2 }, // WR 71.5%
    { rsi1h: 50,   expectedCap: 0.85, expectedTier: 2 },
    { rsi1h: 52,   expectedCap: 0.7,  expectedTier: 3 }, // WR 69.3%
    { rsi1h: 55,   expectedCap: 0.7,  expectedTier: 3 },
    { rsi1h: 60,   expectedCap: 0.55, expectedTier: 4 }, // WR 69.4%
    { rsi1h: 70,   expectedCap: 0.55, expectedTier: 4 },
  ];

  it.each(cases)(
    'ANCHOR rsi1h=$rsi1h → Tier$expectedTier cap=$expectedCap',
    ({ rsi1h, expectedCap, expectedTier }) => {
      const r = anchor(rsi1h);
      expect(r.capitalRatio).toBe(expectedCap);
      expect(r.tier).toBe(expectedTier);
    },
  );
});

// ─────────────────────────────────────────────────────────────────────────────

describe('G) Propiedad estructural — ANCHOR siempre domina VAV', () => {
  // Si anchorFired=true, nunca puede dar VAV_RESCUE ni DISCARD
  // Mismos rsi1h que darían VAV_RESCUE o DISCARD deben dar tier 1-4 con ANCHOR

  it('rsi1h=35 VAV → VAV_RESCUE; pero con ANCHOR → Tier 1', () => {
    expect(vav(35).tier).toBe('VAV_RESCUE');
    expect(anchor(35).tier).toBe(1);
  });

  it('rsi1h=50 VAV → DISCARD; con ANCHOR → Tier 2', () => {
    expect(vav(50).gate).toBe(false);
    expect(anchor(50).gate).toBe(true);
    expect(anchor(50).tier).toBe(2);
  });

  it('capitalRatio ANCHOR siempre ≥ capitalRatio VAV para mismo rsi1h', () => {
    const rsi1hValues = [30, 40, 45, 50, 55, 60, 70];
    for (const rsi1h of rsi1hValues) {
      const a = anchor(rsi1h);
      const v = vav(rsi1h);
      expect(a.capitalRatio).toBeGreaterThanOrEqual(v.capitalRatio);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('H) Simetría SHORT/LONG — mismo rsi1hNorm produce mismo tier', () => {
  // SHORT rsi1h=45 → norm=45 → Tier1
  // LONG  rsi1h=55 → norm=45 → Tier1
  // ambos deben dar el mismo resultado

  const symmetricCases: Array<{ shortRsi1h: number; longRsi1h: number; expectedTier: number }> = [
    { shortRsi1h: 40, longRsi1h: 60, expectedTier: 1 },
    { shortRsi1h: 45, longRsi1h: 55, expectedTier: 1 },
    { shortRsi1h: 50, longRsi1h: 50, expectedTier: 2 },
    { shortRsi1h: 55, longRsi1h: 45, expectedTier: 3 },
    { shortRsi1h: 60, longRsi1h: 40, expectedTier: 4 },
    { shortRsi1h: 70, longRsi1h: 30, expectedTier: 4 },
  ];

  it.each(symmetricCases)(
    'SHORT rsi1h=$shortRsi1h ≡ LONG rsi1h=$longRsi1h → Tier$expectedTier',
    ({ shortRsi1h, longRsi1h, expectedTier }) => {
      const s = anchor(shortRsi1h, 'SHORT');
      const l = anchor(longRsi1h, 'LONG');
      expect(s.tier).toBe(expectedTier);
      expect(l.tier).toBe(expectedTier);
      expect(s.capitalRatio).toBe(l.capitalRatio);
      expect(s.rsi1hNorm).toBe(l.rsi1hNorm);
    },
  );
});

// ─────────────────────────────────────────────────────────────────────────────

describe('I) Escenarios realistas de producción (señales reales OOS)', () => {
  it('SOL SHORT ANCHOR rsi1h=62: Tier4 — caso típico alta frecuencia', () => {
    const r = anchor(62);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(4);
    expect(r.capitalRatio).toBe(0.55);
  });

  it('XRP SHORT ANCHOR rsi1h=42: Tier1 — señal premium', () => {
    const r = anchor(42);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(1);
    expect(r.capitalRatio).toBe(1.0);
  });

  it('ETH SHORT VAV rsi1h=55: DISCARD — WR 47.8%, no operar', () => {
    const r = vav(55);
    expect(r.gate).toBe(false);
    expect(r.capitalRatio).toBe(0);
  });

  it('NEAR LONG ANCHOR rsi1h=55 (norm=45): Tier1 premium', () => {
    const r = anchor(55, 'LONG');
    expect(r.gate).toBe(true);
    expect(r.tier).toBe(1);
    expect(r.capitalRatio).toBe(1.0);
  });

  it('ADA LONG VAV rsi1h=62 (norm=38): VAV_RESCUE con sizing mínimo', () => {
    const r = vav(62, 'LONG');
    expect(r.rsi1hNorm).toBe(38);
    expect(r.gate).toBe(true);
    expect(r.tier).toBe('VAV_RESCUE');
    expect(r.capitalRatio).toBe(0.5);
  });
});
