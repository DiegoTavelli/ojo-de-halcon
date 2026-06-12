/**
 * tests/unit/m1-properties.test.ts
 *
 * Propiedades transversales de M1: frontera A/B, invariantes, fixtures reales,
 * input degradado y limitación conocida del pico lento.
 *
 *   1. Frontera zona A/B — solapamiento y mutua exclusión
 *   2. Invariantes de propiedad — verdades que siempre deben cumplirse
 *   3. Fixtures reales SOLUSDT — datos de producción offline
 *   4. Input degradado — valores extremos e imposibles
 *   5. Limitación conocida — pico 2+ barras atrás (documentada, no bug activo)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  checkM1A,
  checkM1B,
  type M1Input,
  type M1BInput,
} from '../../src/ic-matrix/entry-executor/failure-swing-entry.service';

// ─── Factories ────────────────────────────────────────────────────────────────

const sA = (pp: number, p: number, c: number): M1Input => ({
  prevPrevRsi: pp, prevRsi: p, currentRsi: c, direction: 'SHORT',
});
const lA = (pp: number, p: number, c: number): M1Input => ({
  prevPrevRsi: pp, prevRsi: p, currentRsi: c, direction: 'LONG',
});
const sB = (pp: number, p: number, c: number, rsi1h: number, s1: M1BInput['s1AtSignal']): M1BInput => ({
  prevPrevRsi: pp, prevRsi: p, currentRsi: c, direction: 'SHORT', rsi1hAtSignal: rsi1h, s1AtSignal: s1,
});
const lB = (pp: number, p: number, c: number, rsi1h: number, s1: M1BInput['s1AtSignal']): M1BInput => ({
  prevPrevRsi: pp, prevRsi: p, currentRsi: c, direction: 'LONG', rsi1hAtSignal: rsi1h, s1AtSignal: s1,
});

// ─── Fixtures ─────────────────────────────────────────────────────────────────

interface RsiWindow {
  symbol: string;
  ts: string;
  mechanism: 'A' | 'B';
  direction: 'SHORT' | 'LONG';
  prevPrevRsi: number;
  prevRsi: number;
  currentRsi: number;
  drop: number;
}

const fixturePath = resolve(__dirname, '../fixtures/rsi-windows/SOLUSDT-2026-06-09.json');
const fixtureWindows = (
  JSON.parse(readFileSync(fixturePath, 'utf-8')) as { windows: RsiWindow[] }
).windows;

// ─────────────────────────────────────────────────────────────────────────────

describe('checkM1 — propiedades e invariantes', () => {
  // ── 1. Frontera zona A/B ──────────────────────────────────────────────────

  describe('Frontera A/B — SHORT', () => {
    it('prevRsi=60: A detecta, B rechaza explícitamente', () => {
      const x = sB(58, 60, 55, 50, 'BEAR');
      expect(checkM1A(x)).toBe(true);
      expect(checkM1B(x)).toBe(false);
    });

    it('prevRsi=59.9: A no detecta, B sí detecta', () => {
      const x = sB(57, 59.9, 54, 50, 'BEAR');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(true);
    });

    it('prevRsi=55: interior zona B — A no, B sí', () => {
      const x = sB(53, 55, 50, 48, 'BEAR');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(true);
    });

    it('prevRsi=52: nuevo borde inferior B — A no, B sí', () => {
      const x = sB(49, 52, 46, 48, 'BEAR');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(true);
    });

    it('prevRsi=51.9: bajo zona B (nueva frontera en 52) — ni A ni B', () => {
      const x = sB(49, 51.9, 46, 48, 'BEAR');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(false);
    });

    it('pico en zona B pero gate rsi1h cerrado (rsi1h=51): ni A ni B', () => {
      const x = sB(54, 57, 51, 51, 'BEAR');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(false);
    });

    it('pico en zona B pero gate S1 cerrado (S1=BULL): ni A ni B', () => {
      const x = sB(54, 57, 51, 50, 'BULL');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(false);
    });
  });

  describe('Frontera A/B — LONG', () => {
    it('prevRsi=40: A detecta, B rechaza', () => {
      const x = lB(42, 40, 46, 50, 'BULL');
      expect(checkM1A(x)).toBe(true);
      expect(checkM1B(x)).toBe(false);
    });

    it('prevRsi=40.1: A no detecta, B sí detecta', () => {
      const x = lB(43, 40.1, 46, 50, 'BULL');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(true);
    });

    it('prevRsi=45: interior zona B — A no, B sí', () => {
      const x = lB(47, 45, 50, 52, 'BULL');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(true);
    });

    it('prevRsi=48: nuevo borde superior B — A no, B sí', () => {
      const x = lB(51, 48, 54, 52, 'BULL');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(true);
    });

    it('prevRsi=48.1: sobre zona B (nueva frontera en 48) — ni A ni B', () => {
      const x = lB(51, 48.1, 54, 52, 'BULL');
      expect(checkM1A(x)).toBe(false);
      expect(checkM1B(x)).toBe(false);
    });
  });

  // ── 2. Invariantes de propiedad ───────────────────────────────────────────

  describe('Invariante — A y B nunca verdaderos simultáneamente', () => {
    it('SHORT: barrido prevRsi [40, 80] cada 0.5pp con drop=6pp y gates B activos', () => {
      for (let p = 40; p <= 80; p += 0.5) {
        const x = sB(p - 2, p, p - 6, 50, 'BEAR');
        const a = checkM1A(x);
        const b = checkM1B(x);
        expect(a && b, `prevRsi=${p}: ambos true`).toBe(false);
      }
    });

    it('LONG: barrido prevRsi [20, 60] cada 0.5pp con rebote=6pp y gates B activos', () => {
      for (let p = 20; p <= 60; p += 0.5) {
        const x = lB(p + 2, p, p + 6, 50, 'BULL');
        const a = checkM1A(x);
        const b = checkM1B(x);
        expect(a && b, `prevRsi=${p}: ambos true`).toBe(false);
      }
    });
  });

  describe('Invariante — funciones puras (deterministas)', () => {
    it('checkM1A: misma entrada siempre produce misma salida', () => {
      const x = sA(68, 72, 64);
      expect(checkM1A(x)).toBe(checkM1A({ ...x }));
    });

    it('checkM1B: misma entrada siempre produce misma salida', () => {
      const x = sB(54, 57, 51, 50, 'BEAR');
      expect(checkM1B(x)).toBe(checkM1B({ ...x }));
    });
  });

  describe('Invariante — simetría SHORT↔LONG zona A', () => {
    const pairs: [number, number][] = [[60, 40], [65, 35], [72, 28], [80, 20]];
    it.each(pairs)(
      'pico SHORT=%f ↔ LONG=%f — mismo resultado',
      (ps, pl) => {
        const short = checkM1A(sA(ps - 3, ps, ps - 6));
        const long  = checkM1A(lA(pl + 3, pl, pl + 6));
        expect(short).toBe(long);
      },
    );
  });

  describe('Invariante — simetría SHORT↔LONG zona B', () => {
    const pairs: [number, number][] = [[55, 45], [57, 43], [59, 41], [59.9, 40.1]];
    it.each(pairs)(
      'pico SHORT=%f ↔ LONG=%f — mismo resultado',
      (ps, pl) => {
        const short = checkM1B(sB(ps - 2, ps, ps - 6, 50, 'BEAR'));
        const long  = checkM1B(lB(pl + 2, pl, pl + 6, 50, 'BULL'));
        expect(short).toBe(long);
      },
    );
  });

  // ── 3. Fixtures reales SOLUSDT ────────────────────────────────────────────

  describe('Fixtures reales — M1-A detectados correctamente', () => {
    const mechanismA = fixtureWindows.filter(w => w.mechanism === 'A');

    it('fixture contiene al menos 5 casos A para testear', () =>
      expect(mechanismA.length).toBeGreaterThanOrEqual(5));

    it.each(
      mechanismA.map(w => [w.ts, w.direction, w.prevPrevRsi, w.prevRsi, w.currentRsi] as const),
    )(
      '%s %s pp=%f p=%f c=%f → checkM1A=true',
      (ts, dir, pp, p, c) => {
        const input: M1Input = { prevPrevRsi: pp, prevRsi: p, currentRsi: c, direction: dir };
        expect(checkM1A(input), ts).toBe(true);
      },
    );
  });

  describe('Fixtures reales — M1-B forma de pico correcta', () => {
    const mechanismB = fixtureWindows.filter(w => w.mechanism === 'B');

    it('fixture contiene al menos 3 casos B para testear', () =>
      expect(mechanismB.length).toBeGreaterThanOrEqual(3));

    it.each(
      mechanismB.map(w => [w.ts, w.direction, w.prevPrevRsi, w.prevRsi, w.currentRsi] as const),
    )(
      '%s %s pp=%f p=%f c=%f → checkM1B=true (gates permisivos)',
      (ts, dir, pp, p, c) => {
        // rsi1h y s1 no están en el fixture — usamos valores que abren los gates
        const gates = dir === 'SHORT'
          ? { rsi1hAtSignal: 50, s1AtSignal: 'BEAR' as const }
          : { rsi1hAtSignal: 50, s1AtSignal: 'BULL' as const };
        const input: M1BInput = { prevPrevRsi: pp, prevRsi: p, currentRsi: c, direction: dir, ...gates };
        expect(checkM1B(input), ts).toBe(true);
      },
    );
  });

  describe('Fixtures reales — mutua exclusión en datos de producción', () => {
    const mechanismA = fixtureWindows.filter(w => w.mechanism === 'A');

    it.each(
      mechanismA.map(w => [w.ts, w.direction, w.prevPrevRsi, w.prevRsi, w.currentRsi] as const),
    )(
      '%s %s — A detectado, B rechaza (nunca ambos en datos reales)',
      (ts, dir, pp, p, c) => {
        const gates = dir === 'SHORT'
          ? { rsi1hAtSignal: 50, s1AtSignal: 'BEAR' as const }
          : { rsi1hAtSignal: 50, s1AtSignal: 'BULL' as const };
        const input: M1BInput = { prevPrevRsi: pp, prevRsi: p, currentRsi: c, direction: dir, ...gates };
        expect(checkM1B(input), ts).toBe(false);
      },
    );
  });

  // ── 4. Input degradado ────────────────────────────────────────────────────

  describe('Input degradado', () => {
    it('RSI = 0 (sin datos / warmup) → false', () =>
      expect(checkM1A(sA(0, 0, 0))).toBe(false));

    it('todos en 50 (neutro absoluto) → false', () =>
      expect(checkM1A(sA(50, 50, 50))).toBe(false));

    it('valores iguales SHORT (mercado plano) → false', () =>
      expect(checkM1A(sA(65, 65, 65))).toBe(false));

    it('valores iguales LONG (mercado plano) → false', () =>
      expect(checkM1A(lA(35, 35, 35))).toBe(false));

    it('RSI negativo — no lanza excepción, devuelve false limpio', () => {
      expect(() => checkM1A(sA(-5, -2, -8))).not.toThrow();
      expect(checkM1A(sA(-5, -2, -8))).toBe(false);
    });

    it('RSI > 100 — no lanza excepción', () =>
      expect(() => checkM1A(sA(98, 105, 99))).not.toThrow());

    it('mercado plano en zona neutral — ni A ni B detectan', () => {
      expect(checkM1A(sA(50, 52, 49))).toBe(false);
      expect(checkM1B(sB(50, 52, 49, 50, 'BEAR'))).toBe(false);
      expect(checkM1A(lA(50, 48, 51))).toBe(false);
      expect(checkM1B(lB(50, 48, 51, 50, 'BULL'))).toBe(false);
    });
  });

  // ── 5. Limitación conocida — pico lento ──────────────────────────────────

  describe('Limitación — pico 2+ barras atrás (documentada, no bug activo)', () => {
    /**
     * La lógica de 3 barras no captura picos que tardan más de 1 vela en formarse.
     * Puede ser un filtro de calidad implícito: RSI Wilder period=14 es muy suavizado,
     * y un pico que tarda 2+ velas implica un impulso más débil.
     *
     * Si se implementa ventana deslizante de N barras en el futuro,
     * los tests marcados con "LIMITACIÓN" deben cambiar a true.
     */

    it('pico lento 72→67→62: NO detectado (LIMITACIÓN — cambiar a true si se mejora)', () => {
      // Pico real en 72 (prevPrevRsi), pero prevRsi=67 < 72 → falla guard prevRsi > prevPrevRsi
      expect(checkM1A(sA(72, 67, 62))).toBe(false); // LIMITACIÓN
    });

    it('pico lento con drop total suficiente 72→68→64: NO detectado (LIMITACIÓN)', () => {
      // Drop total 8pp, pero la ventana solo ve 68→64=4pp (< 5pp)
      expect(checkM1A(sA(72, 68, 64))).toBe(false); // LIMITACIÓN
    });

    it('pico lento en zona B 58→56→50: NO detectado como B (LIMITACIÓN)', () => {
      expect(checkM1B(sB(58, 56, 50, 50, 'BEAR'))).toBe(false); // LIMITACIÓN
    });

    it('pico nítido 62→72→64: SÍ detectado (caso que el modelo captura bien)', () => {
      // 1 sola vela alcanzó 72, siguiente confirma caída — este es el edge
      expect(checkM1A(sA(62, 72, 64))).toBe(true);
    });

    it('pico nítido en zona B 52→57→51: SÍ detectado', () => {
      expect(checkM1B(sB(52, 57, 51, 50, 'BEAR'))).toBe(true);
    });

    it('contraste explícito — mismo drop total (8pp), distinto perfil de pico', () => {
      // Pico lento: 72→68→64 (prevRsi=68 no supera prevPrevRsi=72) → MISS
      // Pico nítido: 62→72→64 (prevRsi=72 supera prevPrevRsi=62)  → HIT
      expect(checkM1A(sA(72, 68, 64))).toBe(false); // LIMITACIÓN
      expect(checkM1A(sA(62, 72, 64))).toBe(true);
    });
  });
});
