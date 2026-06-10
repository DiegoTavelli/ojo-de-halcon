/**
 * tests/unit/mec-c-detection.test.ts
 *
 * Cobertura de la lógica de detección Mec C (Cardwell Negative Reversal).
 *
 * Mec C dispara cuando:
 *   1. Hay un Peak1 ≥60 registrado en PeakMemory (M1-A disparado)
 *   2. El RSI cayó ≤48 después del Peak1
 *   3. Se detecta un máximo local en [52, 60) que es MENOR que Peak1
 *   4. Todo dentro de la ventana de 4h
 *
 * Testeamos aquí:
 *   A. La condición isLocalPeak (máximo/mínimo local)
 *   B. Composición: isLocalPeak + isWeakRecovery = señal válida
 *   C. Gates específicos de Mec C (sin M1-A → no peak → no dispara)
 *   D. M1-A tiene prioridad: si M1-A se detecta, Mec C no dispara en el mismo tick
 *   E. Simetría SHORT / LONG
 *   F. Secuencias realistas de RSI con varios escenarios
 *   G. Aislamiento entre símbolos
 *   H. checkM1A y Mec C son mutuamente excluyentes por diseño
 */

import { describe, it, expect, vi } from 'vitest';
import { checkM1A } from '../../src/ic-matrix/entry-executor/failure-swing-entry.service';

// vi.mock es hoisted por vitest antes de los imports de módulos con side effects
vi.mock('fs', () => ({
  default: {
    mkdirSync: vi.fn(),
    writeFileSync: vi.fn(),
    appendFileSync: vi.fn(),
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => '{}'),
  },
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  existsSync: vi.fn(() => false),
  readFileSync: vi.fn(() => '{}'),
}));

// Usamos importOriginal para preservar @Inject, forwardRef y todo lo demás —
// failure-swing-entry los usa transitivamente y necesitan la implementación real.
vi.mock('@nestjs/common', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nestjs/common')>();
  return {
    ...actual,
    Logger: class {
      log = vi.fn();
      debug = vi.fn();
      error = vi.fn();
    },
  };
});

import { PeakMemoryService } from '../../src/ic-matrix/peak-memory/peak-memory.service';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeSvc() {
  const svc = new PeakMemoryService();
  svc.onModuleInit();
  return svc;
}

/**
 * Replica exacta de la condición isLocalPeak en failure-swing-entry.service.ts:
 *
 *   const isLocalPeak = direction === 'SHORT'
 *     ? prevRsi > prevPrevRsi && prevRsi > currentRsi
 *     : prevRsi < prevPrevRsi && prevRsi < currentRsi;
 */
function isLocalPeak(
  pp: number,
  p: number,
  c: number,
  dir: 'SHORT' | 'LONG',
): boolean {
  return dir === 'SHORT' ? p > pp && p > c : p < pp && p < c;
}

/**
 * Lógica completa de detección Mec C para un tick dado.
 * Replica el código del bloque WAITING_M1 → !isM1 en failure-swing-entry.
 */
function mecCSignal(
  svc: InstanceType<typeof PeakMemoryService>,
  sym: string,
  dir: 'SHORT' | 'LONG',
  prevPrev: number,
  prev: number,
  current: number,
): boolean {
  const isM1A = checkM1A({
    prevPrevRsi: prevPrev,
    prevRsi: prev,
    currentRsi: current,
    direction: dir,
  });
  if (isM1A) return false; // M1-A toma prioridad

  svc.updateDrop(sym, dir, current);

  const localPeak = isLocalPeak(prevPrev, prev, current, dir);
  if (!localPeak) return false;

  return svc.isWeakRecovery(sym, dir, prev);
}

// ─────────────────────────────────────────────────────────────────────────────

describe('Mec C — Cardwell Negative Reversal detection', () => {
  // ── A. isLocalPeak ─────────────────────────────────────────────────────────

  describe('isLocalPeak', () => {
    describe('SHORT — máximo local', () => {
      it('true: prev > prevPrev && prev > current (caso típico)', () =>
        expect(isLocalPeak(54, 57, 53, 'SHORT')).toBe(true));

      it('true: borde — prev = prevPrev + 0.1 y prev > current', () =>
        expect(isLocalPeak(56.9, 57, 53, 'SHORT')).toBe(true));

      it('false: prev == prevPrev (meseta, no hay pico)', () =>
        expect(isLocalPeak(57, 57, 53, 'SHORT')).toBe(false));

      it('false: prev < prevPrev (ya venía bajando)', () =>
        expect(isLocalPeak(60, 57, 53, 'SHORT')).toBe(false));

      it('false: prev == current (plano, sin decline)', () =>
        expect(isLocalPeak(54, 57, 57, 'SHORT')).toBe(false));

      it('false: prev < current (RSI sigue subiendo)', () =>
        expect(isLocalPeak(54, 57, 59, 'SHORT')).toBe(false));
    });

    describe('LONG — mínimo local', () => {
      it('true: prev < prevPrev && prev < current (caso típico)', () =>
        expect(isLocalPeak(46, 43, 47, 'LONG')).toBe(true));

      it('false: prev > prevPrev (venía subiendo)', () =>
        expect(isLocalPeak(40, 43, 47, 'LONG')).toBe(false));

      it('false: prev > current (sigue bajando)', () =>
        expect(isLocalPeak(46, 43, 41, 'LONG')).toBe(false));

      it('false: prev == current (plano)', () =>
        expect(isLocalPeak(46, 43, 43, 'LONG')).toBe(false));
    });
  });

  // ── B. Señal Mec C completa SHORT ─────────────────────────────────────────

  describe('Señal Mec C completa SHORT', () => {
    it('dispara con Peak1=68, drop=44, Peak2=56', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, Date.now());
      svc.updateDrop('SOLUSDT', 'SHORT', 44);
      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 54, 56, 53)).toBe(true);
    });

    it('dispara con Peak1=72, drop=41, Peak2=58', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 72, Date.now());
      svc.updateDrop('SOLUSDT', 'SHORT', 41);
      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 55, 58, 54)).toBe(true);
    });

    it('NO dispara si no hay peak en memoria', () => {
      const svc = makeSvc();
      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 54, 56, 53)).toBe(false);
    });

    it('NO dispara si drop insuficiente (dropMin=49 > 48)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, Date.now());
      svc.updateDrop('SOLUSDT', 'SHORT', 49);
      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 54, 56, 53)).toBe(false);
    });

    it('NO dispara si Peak2=60 (límite superior exclusivo)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 72, Date.now());
      svc.updateDrop('SOLUSDT', 'SHORT', 41);
      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 58, 60, 55)).toBe(false);
    });

    it('NO dispara si Peak2 < 52 (demasiado débil)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, Date.now());
      svc.updateDrop('SOLUSDT', 'SHORT', 41);
      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 49, 51.9, 48)).toBe(false);
    });

    it('NO dispara si Peak2 >= Peak1 (nueva fuerza, no recuperación débil)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, Date.now());
      svc.updateDrop('SOLUSDT', 'SHORT', 41);
      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 65, 68, 64)).toBe(false);
    });
  });

  // ── C. Señal Mec C completa LONG ──────────────────────────────────────────

  describe('Señal Mec C completa LONG', () => {
    it('dispara con Peak1=32, drop=56, Peak2=44', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 32, Date.now());
      svc.updateDrop('SOLUSDT', 'LONG', 56);
      expect(mecCSignal(svc, 'SOLUSDT', 'LONG', 46, 44, 47)).toBe(true);
    });

    it('NO dispara si Peak2=40 (límite inferior exclusivo)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 32, Date.now());
      svc.updateDrop('SOLUSDT', 'LONG', 56);
      expect(mecCSignal(svc, 'SOLUSDT', 'LONG', 42, 40, 44)).toBe(false);
    });

    it('NO dispara si Peak2=48.1 (sobre límite superior)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 32, Date.now());
      svc.updateDrop('SOLUSDT', 'LONG', 56);
      expect(mecCSignal(svc, 'SOLUSDT', 'LONG', 47, 48.1, 50)).toBe(false);
    });

    it('NO dispara si Peak2 <= Peak1 (nueva debilidad)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 32, Date.now());
      svc.updateDrop('SOLUSDT', 'LONG', 56);
      expect(mecCSignal(svc, 'SOLUSDT', 'LONG', 34, 32, 35)).toBe(false);
    });
  });

  // ── D. M1-A tiene prioridad sobre Mec C ───────────────────────────────────

  describe('M1-A toma prioridad sobre Mec C en el mismo tick', () => {
    it('SHORT: prevRsi ≥60 con drop ≥5pp → M1-A, mecCSignal=false', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 75, Date.now() - 3_600_000);
      svc.updateDrop('SOLUSDT', 'SHORT', 41);
      const isM1 = checkM1A({
        prevPrevRsi: 59,
        prevRsi: 62,
        currentRsi: 56,
        direction: 'SHORT',
      });
      expect(isM1).toBe(true);
      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 59, 62, 56)).toBe(false);
    });

    it('LONG: prevRsi ≤40 con rebote ≥5pp → M1-A, mecCSignal=false', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 25, Date.now() - 3_600_000);
      svc.updateDrop('SOLUSDT', 'LONG', 59);
      const isM1 = checkM1A({
        prevPrevRsi: 41,
        prevRsi: 38,
        currentRsi: 44,
        direction: 'LONG',
      });
      expect(isM1).toBe(true);
      expect(mecCSignal(svc, 'SOLUSDT', 'LONG', 41, 38, 44)).toBe(false);
    });
  });

  // ── E. Un Peak1 genera como máximo un Mec C ───────────────────────────────

  describe('Un Peak1 genera como máximo un Mec C', () => {
    it('segundo pico débil no dispara después de consumir', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, Date.now());
      svc.updateDrop('SOLUSDT', 'SHORT', 44);

      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 54, 56, 53)).toBe(true);
      svc.consumePeak('SOLUSDT', 'SHORT', 56);

      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 53, 55, 51)).toBe(false);
    });
  });

  // ── F. Secuencias RSI realistas ────────────────────────────────────────────

  describe('Secuencias RSI realistas', () => {
    it('SHORT nominal: Peak1=70 → drop a 43 → rebota a 57 → Mec C dispara', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 70, Date.now());
      // Secuencia post-Peak1: drop, recuperación, Peak2=57, declive
      const rsiSeq = [68, 63, 57, 51, 46, 43, 44, 47, 51, 55, 57, 53];

      let mecCFired = false;
      let peak2Val = 0;
      for (let i = 2; i < rsiSeq.length; i++) {
        if (
          mecCSignal(
            svc,
            'SOLUSDT',
            'SHORT',
            rsiSeq[i - 2],
            rsiSeq[i - 1],
            rsiSeq[i],
          )
        ) {
          mecCFired = true;
          peak2Val = rsiSeq[i - 1];
          svc.consumePeak('SOLUSDT', 'SHORT', peak2Val);
          break;
        }
      }
      expect(mecCFired).toBe(true);
      expect(peak2Val).toBe(57);
    });

    it('SHORT: rebote ≥60 NO dispara Mec C (sería M1-A nuevo)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 70, Date.now());
      const rsiSeq = [68, 60, 50, 44, 47, 55, 62, 58]; // llega a 62

      let mecCFired = false;
      for (let i = 2; i < rsiSeq.length; i++) {
        if (
          mecCSignal(
            svc,
            'SOLUSDT',
            'SHORT',
            rsiSeq[i - 2],
            rsiSeq[i - 1],
            rsiSeq[i],
          )
        ) {
          mecCFired = true;
          break;
        }
      }
      expect(mecCFired).toBe(false);
    });

    it('SHORT: drop insuficiente (mínimo = 49) → Mec C no dispara', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, Date.now());
      const rsiSeq = [66, 62, 56, 52, 49, 50, 53, 56, 54]; // mínimo = 49 > 48

      let mecCFired = false;
      for (let i = 2; i < rsiSeq.length; i++) {
        if (
          mecCSignal(
            svc,
            'SOLUSDT',
            'SHORT',
            rsiSeq[i - 2],
            rsiSeq[i - 1],
            rsiSeq[i],
          )
        ) {
          mecCFired = true;
          break;
        }
      }
      expect(mecCFired).toBe(false);
    });

    it('LONG nominal: Peak1=30 → sube a 57 → vuelve a 44 → Mec C dispara', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 30, Date.now());
      const rsiSeq = [32, 38, 46, 53, 57, 56, 52, 47, 44, 46];

      let mecCFired = false;
      let peak2Val = 0;
      for (let i = 2; i < rsiSeq.length; i++) {
        if (
          mecCSignal(
            svc,
            'SOLUSDT',
            'LONG',
            rsiSeq[i - 2],
            rsiSeq[i - 1],
            rsiSeq[i],
          )
        ) {
          mecCFired = true;
          peak2Val = rsiSeq[i - 1];
          svc.consumePeak('SOLUSDT', 'LONG', peak2Val);
          break;
        }
      }
      expect(mecCFired).toBe(true);
      expect(peak2Val).toBe(44);
    });
  });

  // ── G. Aislamiento entre símbolos ──────────────────────────────────────────

  describe('Aislamiento entre símbolos', () => {
    it('Mec C dispara en DOTUSDT pero no en SOLUSDT (sin peak)', () => {
      const svc = makeSvc();
      svc.recordPeak('DOTUSDT', 'SHORT', 68, Date.now());
      svc.updateDrop('DOTUSDT', 'SHORT', 44);

      expect(mecCSignal(svc, 'DOTUSDT', 'SHORT', 54, 56, 53)).toBe(true);
      expect(mecCSignal(svc, 'SOLUSDT', 'SHORT', 54, 56, 53)).toBe(false);
    });
  });

  // ── H. checkM1A y Mec C son mutuamente excluyentes ────────────────────────

  describe('checkM1A y Mec C son mutuamente excluyentes por diseño', () => {
    it('prevRsi ≥60 → M1-A=true → Mec C zone [52,60) no aplica', () => {
      const cases: Array<{
        pp: number;
        p: number;
        c: number;
        m1a: boolean;
        inRange: boolean;
      }> = [
        { pp: 58, p: 60, c: 55, m1a: true, inRange: false },
        { pp: 56, p: 59, c: 54, m1a: false, inRange: true },
        { pp: 54, p: 55, c: 50, m1a: false, inRange: true },
        { pp: 61, p: 63, c: 57, m1a: true, inRange: false },
      ];
      for (const { pp, p, c, m1a, inRange } of cases) {
        const got = checkM1A({
          prevPrevRsi: pp,
          prevRsi: p,
          currentRsi: c,
          direction: 'SHORT',
        });
        expect(got).toBe(m1a);
        expect(p >= 52 && p < 60).toBe(inRange);
        // Invariante: cuando M1-A es true, el pico NO está en el rango de Mec C
        if (m1a) expect(p >= 52 && p < 60).toBe(false);
      }
    });
  });
});
