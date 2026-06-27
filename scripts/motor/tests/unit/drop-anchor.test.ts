/**
 * tests/unit/drop-anchor.test.ts
 *
 * Cobertura de evalDropAnchor — accumulated drop cap=2 (2026-06-24).
 *
 * Backtest OOS SOLUSDT: VAV baseline 404 señales WR 83.6%.
 * Con anchor cap=2: +188 señales nuevas WR 79.3% (M1A +61 WR 78.7% | CIMA +127 WR 79.5%).
 *
 * Escenarios cubiertos:
 *   A) Creación del anchor (M1A y CIMA)
 *   B) Firing en tick 2 (drop acumulado ≥ 5pp)
 *   C) Casos de incremento sin firing
 *   D) Invalidación: RSI supera peak
 *   E) Invalidación: cap expirado (ticksActive > 2)
 *   F) Invalidación: S1 gate falla al momento de firing CIMA
 *   G) Dirección LONG — simetría del mecanismo
 *   H) Borde exacto 5pp
 *   I) No crea anchor cuando drop1 ya sería VAV (≥ 5pp)
 *   J) Precedencia: VAV detecta directamente → caller limpia anchor (no responsabilidad de evalDropAnchor)
 */

import { describe, it, expect } from 'vitest';
import {
  evalDropAnchor,
  type DropAnchorState,
} from '../../src/ic-matrix/entry-executor/failure-swing-entry.service';

// helpers
const s = (pp: number, p: number, c: number, s1 = true) =>
  evalDropAnchor(pp, p, c, 'SHORT', s1, undefined);

const sA = (
  pp: number,
  p: number,
  c: number,
  anchor: DropAnchorState,
  s1 = true,
) => evalDropAnchor(pp, p, c, 'SHORT', s1, anchor);

const L = (pp: number, p: number, c: number, s1 = true) =>
  evalDropAnchor(pp, p, c, 'LONG', s1, undefined);

const LA = (
  pp: number,
  p: number,
  c: number,
  anchor: DropAnchorState,
  s1 = true,
) => evalDropAnchor(pp, p, c, 'LONG', s1, anchor);

const anchorM1A = (peakRsi: number, ticks = 1): DropAnchorState => ({
  peakRsi,
  peakBarIndex: 5,
  zone: 'M1A',
  ticksActive: ticks,
});

const anchorCima = (peakRsi: number, ticks = 1): DropAnchorState => ({
  peakRsi,
  peakBarIndex: 5,
  zone: 'CIMA',
  ticksActive: ticks,
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — A) Creación del anchor', () => {
  it('M1A SHORT: pico ≥60, drop < 5pp → crea anchor M1A', () => {
    const { effect, nextAnchor } = s(58, 65, 62);
    expect(effect.type).toBe('CREATED');
    if (effect.type === 'CREATED') {
      expect(effect.zone).toBe('M1A');
      expect(effect.peakRsi).toBe(65);
      expect(effect.drop1).toBeCloseTo(3);
    }
    expect(nextAnchor?.zone).toBe('M1A');
    expect(nextAnchor?.peakRsi).toBe(65);
    expect(nextAnchor?.ticksActive).toBe(1);
  });

  it('CIMA SHORT: pico [48,62), S1 BEAR, drop < 5pp → crea anchor CIMA', () => {
    const { effect, nextAnchor } = s(50, 55, 53);
    expect(effect.type).toBe('CREATED');
    if (effect.type === 'CREATED') expect(effect.zone).toBe('CIMA');
    expect(nextAnchor?.zone).toBe('CIMA');
    expect(nextAnchor?.peakRsi).toBe(55);
  });

  it('M1A borde inferior ≥60: pico exacto 60, drop 3pp → crea M1A', () => {
    const { effect } = s(58, 60, 57);
    expect(effect.type).toBe('CREATED');
    if (effect.type === 'CREATED') expect(effect.zone).toBe('M1A');
  });

  it('CIMA borde inferior 48: pico exacto 48, drop 3pp → crea CIMA', () => {
    const { effect } = s(46, 48, 45.5);
    expect(effect.type).toBe('CREATED');
    if (effect.type === 'CREATED') expect(effect.zone).toBe('CIMA');
  });

  it('pico 59.9 (bajo umbral M1A, sobre umbral CIMA) con S1 BEAR → CIMA', () => {
    const { effect } = s(57, 59.9, 57.5);
    expect(effect.type).toBe('CREATED');
    if (effect.type === 'CREATED') expect(effect.zone).toBe('CIMA');
  });

  it('CIMA sin S1 BEAR (cimaS1Gate=false) → NONE (no crea anchor)', () => {
    const { effect, nextAnchor } = s(50, 55, 53, false);
    expect(effect.type).toBe('NONE');
    expect(nextAnchor).toBeUndefined();
  });

  it('RSI no forma pico local (prevRsi < prevPrevRsi) → NONE', () => {
    const { effect } = s(68, 62, 58); // prevRsi < prevPrevRsi
    expect(effect.type).toBe('NONE');
  });

  it('RSI plano (prevRsi == prevPrevRsi) → NONE', () => {
    const { effect } = s(62, 62, 59);
    expect(effect.type).toBe('NONE');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — B) Firing en tick 2', () => {
  it('M1A: anchor en 65, tick 2 con RSI 59 → drop 6pp ≥ 5pp → FIRED M1A', () => {
    const anchor = anchorM1A(65);
    const { effect, nextAnchor } = sA(63, 61, 59, anchor);
    expect(effect.type).toBe('FIRED');
    if (effect.type === 'FIRED') {
      expect(effect.zone).toBe('M1A');
      expect(effect.effectivePeakRsi).toBe(65);
      expect(effect.effectiveDrop).toBeCloseTo(6);
    }
    expect(nextAnchor).toBeUndefined();
  });

  it('CIMA: anchor en 54, tick 2 con RSI 48 → drop 6pp → FIRED CIMA', () => {
    const anchor = anchorCima(54);
    const { effect } = sA(51, 50, 48, anchor);
    expect(effect.type).toBe('FIRED');
    if (effect.type === 'FIRED') {
      expect(effect.zone).toBe('CIMA');
      expect(effect.effectivePeakRsi).toBe(54);
    }
  });

  it('drop acumulado exacto 5pp → FIRED (borde exacto)', () => {
    const anchor = anchorM1A(65);
    const { effect } = sA(62, 61, 60, anchor);
    expect(effect.type).toBe('FIRED');
    if (effect.type === 'FIRED') {
      expect(effect.effectiveDrop).toBeCloseTo(5);
    }
  });

  it('drop 4.99pp en tick 2 → INCREMENTED (no llega al threshold)', () => {
    const anchor = anchorM1A(65);
    const { effect } = sA(62, 61, 60.01, anchor);
    expect(effect.type).toBe('INCREMENTED');
  });

  it('caso real backtest: peak=58.7 → rsiNow=38.4 drop=20.2pp → FIRED', () => {
    const anchor = anchorCima(58.7);
    const { effect } = sA(41, 40, 38.4, anchor);
    expect(effect.type).toBe('FIRED');
    if (effect.type === 'FIRED') {
      expect(effect.effectiveDrop).toBeCloseTo(20.3, 0);
    }
  });

  it('caso real backtest: peak=54.3 → rsiNow=45.4 drop=8.9pp → FIRED', () => {
    const anchor = anchorCima(54.3);
    const { effect } = sA(47, 46, 45.4, anchor);
    expect(effect.type).toBe('FIRED');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — C) Incremento sin firing', () => {
  it('anchor tick 1, drop 3pp → INCREMENTED con ticksActive=2', () => {
    const anchor = anchorM1A(65, 1);
    const { effect, nextAnchor } = sA(63, 62, 62, anchor);
    expect(effect.type).toBe('INCREMENTED');
    expect(nextAnchor?.ticksActive).toBe(2);
  });

  it('anchor tick 2, drop 3pp → INCREMENTED con ticksActive=3', () => {
    const anchor = anchorM1A(65, 2);
    const { effect, nextAnchor } = sA(63, 62, 62, anchor);
    expect(effect.type).toBe('INCREMENTED');
    expect(nextAnchor?.ticksActive).toBe(3);
  });

  it('RSI no está declinando en tick de firing → no dispara', () => {
    // drop acumulado 6pp pero RSI sube en este tick (currentRsi > prevRsi)
    const anchor = anchorM1A(65);
    const { effect } = sA(57, 60, 59, anchor); // currentRsi(59) < prevRsi(60) ✓ declina
    expect(effect.type).toBe('FIRED');
    // Ahora con RSI subiendo:
    const { effect: e2 } = sA(57, 58, 59, anchor); // currentRsi(59) > prevRsi(58) → no declina
    expect(e2.type).toBe('INCREMENTED');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — D) Invalidación: RSI supera peak', () => {
  it('SHORT: currentRsi > peakRsi → RSI_EXCEEDED', () => {
    const anchor = anchorM1A(65);
    const { effect, nextAnchor } = sA(64, 66, 66, anchor); // currentRsi 66 > peak 65
    expect(effect.type).toBe('INVALIDATED');
    if (effect.type === 'INVALIDATED') expect(effect.reason).toBe('RSI_EXCEEDED');
    expect(nextAnchor).toBeUndefined();
  });

  it('SHORT: currentRsi == peakRsi → no invalida (solo > invalida)', () => {
    const anchor = anchorM1A(65);
    const { effect } = sA(64, 65, 65, anchor);
    // No excedido, pero drop = 0 → INCREMENTED
    expect(effect.type).toBe('INCREMENTED');
  });

  it('CIMA: currentRsi supera peak → RSI_EXCEEDED', () => {
    const anchor = anchorCima(54);
    const { effect } = sA(53, 55, 55, anchor); // currentRsi 55 > peak 54
    expect(effect.type).toBe('INVALIDATED');
    if (effect.type === 'INVALIDATED') expect(effect.reason).toBe('RSI_EXCEEDED');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — E) Invalidación: cap expirado', () => {
  it('ticksActive = 3 (> cap=2) → EXPIRED', () => {
    const anchor = anchorM1A(65, 3);
    const { effect, nextAnchor } = sA(62, 61, 59, anchor);
    expect(effect.type).toBe('INVALIDATED');
    if (effect.type === 'INVALIDATED') expect(effect.reason).toBe('EXPIRED');
    expect(nextAnchor).toBeUndefined();
  });

  it('ticksActive = 2 (== cap) → NO expira todavía, puede disparar', () => {
    const anchor = anchorM1A(65, 2);
    const { effect } = sA(62, 61, 59, anchor); // drop 6pp
    // ticksActive=2 no es > cap=2, no expira
    expect(effect.type).toBe('FIRED');
  });

  it('ticksActive = 2, drop insuficiente → INCREMENTED a 3 (expirará el próximo tick)', () => {
    const anchor = anchorM1A(65, 2);
    const { effect, nextAnchor } = sA(63, 62, 62, anchor);
    expect(effect.type).toBe('INCREMENTED');
    expect(nextAnchor?.ticksActive).toBe(3);
  });

  it('cap personalizado = 3: ticksActive=3 → no expira aún', () => {
    const anchor = anchorM1A(65, 3);
    const { effect } = evalDropAnchor(62, 61, 59, 'SHORT', true, anchor, 3);
    expect(effect.type).toBe('FIRED'); // drop 6pp, no expirado
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — F) Invalidación: S1 gate falla al firing CIMA', () => {
  it('CIMA anchor, drop ≥ 5pp, pero S1 ya no BEAR → S1_FAILED', () => {
    const anchor = anchorCima(54);
    // cimaS1Gate = false (S1 cambió en los 30min que duró el anchor)
    const { effect, nextAnchor } = sA(51, 50, 48, anchor, false);
    expect(effect.type).toBe('INVALIDATED');
    if (effect.type === 'INVALIDATED') expect(effect.reason).toBe('S1_FAILED');
    expect(nextAnchor).toBeUndefined();
  });

  it('M1A anchor, drop ≥ 5pp, S1 no importa (M1A no tiene gate S1) → FIRED', () => {
    const anchor = anchorM1A(65);
    // cimaS1Gate = false pero zone=M1A, no debería importar
    const { effect } = sA(62, 61, 59, anchor, false);
    expect(effect.type).toBe('FIRED');
  });

  it('CIMA anchor, S1 BEAR al firing → FIRED (caso normal)', () => {
    const anchor = anchorCima(54);
    const { effect } = sA(51, 50, 48, anchor, true);
    expect(effect.type).toBe('FIRED');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — G) Dirección LONG (simetría)', () => {
  it('LONG M1A: pico ≤40, rebote < 5pp → crea anchor M1A', () => {
    const { effect, nextAnchor } = L(42, 35, 37);
    expect(effect.type).toBe('CREATED');
    if (effect.type === 'CREATED') expect(effect.zone).toBe('M1A');
    expect(nextAnchor?.zone).toBe('M1A');
  });

  it('LONG CIMA: pico (38,52], S1 BULL, rebote < 5pp → crea anchor CIMA', () => {
    const { effect } = L(48, 45, 47);
    expect(effect.type).toBe('CREATED');
    if (effect.type === 'CREATED') expect(effect.zone).toBe('CIMA');
  });

  it('LONG M1A: anchor en 35, tick 2 RSI 41 → drop acumulado 6pp → FIRED M1A', () => {
    const anchor: DropAnchorState = { peakRsi: 35, peakBarIndex: 5, zone: 'M1A', ticksActive: 1 };
    const { effect } = LA(38, 39, 41, anchor);
    expect(effect.type).toBe('FIRED');
    if (effect.type === 'FIRED') {
      expect(effect.zone).toBe('M1A');
      expect(effect.effectiveDrop).toBeCloseTo(6);
    }
  });

  it('LONG: currentRsi < peakRsi → RSI_EXCEEDED', () => {
    const anchor: DropAnchorState = { peakRsi: 35, peakBarIndex: 5, zone: 'M1A', ticksActive: 1 };
    const { effect } = LA(37, 36, 34, anchor); // currentRsi 34 < peak 35
    expect(effect.type).toBe('INVALIDATED');
    if (effect.type === 'INVALIDATED') expect(effect.reason).toBe('RSI_EXCEEDED');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — H) Borde exacto 5pp', () => {
  it('drop acumulado exactamente 5.00pp → FIRED', () => {
    const anchor = anchorM1A(65);
    const { effect } = sA(62, 61, 60, anchor);
    expect(effect.type).toBe('FIRED');
    if (effect.type === 'FIRED') expect(effect.effectiveDrop).toBeCloseTo(5.0);
  });

  it('drop acumulado 4.99pp → INCREMENTED (no llega)', () => {
    const anchor = anchorM1A(65);
    const { effect } = sA(62, 61, 60.01, anchor);
    expect(effect.type).toBe('INCREMENTED');
  });

  it('drop 5.01pp → FIRED', () => {
    const anchor = anchorM1A(65);
    const { effect } = sA(62, 61, 59.99, anchor);
    expect(effect.type).toBe('FIRED');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — I) No crea anchor cuando VAV hubiera detectado', () => {
  it('pico ≥60 con drop1 ≥ 5pp → no crea anchor (VAV lo captura antes)', () => {
    // Caso donde drop1 = 7pp: VAV habría disparado, evalDropAnchor no debe crear anchor
    const { effect, nextAnchor } = s(63, 67, 60);
    expect(effect.type).toBe('NONE'); // drop1=7 ≥ 5 → no crea
    expect(nextAnchor).toBeUndefined();
  });

  it('CIMA pico [48,62) con drop1 = 5pp → no crea anchor', () => {
    const { effect } = s(50, 55, 50);
    expect(effect.type).toBe('NONE'); // drop1=5 ≥ 5 → no crea
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('evalDropAnchor — J) Secuencias multi-tick realistas', () => {
  it('Secuencia: tick1 crea → tick2 incrementa → tick3 dispara (cap=3)', () => {
    // Tick 1: pico 65, drop 2pp → CREATED
    const r1 = evalDropAnchor(63, 65, 63, 'SHORT', true, undefined, 3);
    expect(r1.effect.type).toBe('CREATED');

    // Tick 2: drop acumulado 4pp (aún < 5) → INCREMENTED
    const r2 = evalDropAnchor(63, 63, 61, 'SHORT', true, r1.nextAnchor, 3);
    expect(r2.effect.type).toBe('INCREMENTED');
    expect(r2.nextAnchor?.ticksActive).toBe(2);

    // Tick 3: drop acumulado 6pp (65-59=6) → FIRED
    const r3 = evalDropAnchor(61, 60, 59, 'SHORT', true, r2.nextAnchor, 3);
    expect(r3.effect.type).toBe('FIRED');
    if (r3.effect.type === 'FIRED') {
      expect(r3.effect.effectivePeakRsi).toBe(65);
      expect(r3.effect.effectiveDrop).toBeCloseTo(6);
    }
  });

  it('Secuencia: tick1 crea → tick2 RSI sube → anchor invalidado → tick3 crea nuevo', () => {
    // Tick 1: crea anchor en 65
    const r1 = s(63, 65, 63);
    expect(r1.effect.type).toBe('CREATED');
    expect(r1.nextAnchor?.peakRsi).toBe(65);

    // Tick 2: RSI rebotó a 66 (supera peak 65) → INVALIDATED
    const r2 = sA(63, 65, 66, r1.nextAnchor!);
    expect(r2.effect.type).toBe('INVALIDATED');
    expect(r2.nextAnchor).toBeUndefined();

    // Tick 3: nuevo pico a 68, drop 2pp → nuevo anchor
    const r3 = s(65, 68, 66);
    expect(r3.effect.type).toBe('CREATED');
    if (r3.effect.type === 'CREATED') expect(r3.effect.peakRsi).toBe(68);
  });

  it('cap=2 default: tick1 crea → tick2 incrementa (ticks=2) → tick3 incrementa (ticks=3) → tick4 EXPIRED', () => {
    const r1 = s(63, 65, 63);
    expect(r1.nextAnchor?.ticksActive).toBe(1);

    const r2 = sA(64, 63, 62, r1.nextAnchor!); // drop 3pp → INCREMENTED
    expect(r2.effect.type).toBe('INCREMENTED');
    expect(r2.nextAnchor?.ticksActive).toBe(2);

    // ticksActive=2, condición es > 2 → false → aún no expira
    const r3 = sA(63, 62, 62, r2.nextAnchor!);
    expect(r3.effect.type).toBe('INCREMENTED');
    expect(r3.nextAnchor?.ticksActive).toBe(3);

    // ticksActive=3 > 2 → EXPIRED
    const r4 = sA(63, 62, 62, r3.nextAnchor!);
    expect(r4.effect.type).toBe('INVALIDATED');
    if (r4.effect.type === 'INVALIDATED') expect(r4.effect.reason).toBe('EXPIRED');
  });
});
