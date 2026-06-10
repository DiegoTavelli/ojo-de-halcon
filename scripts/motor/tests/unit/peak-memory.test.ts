/**
 * tests/unit/peak-memory.test.ts
 *
 * Cobertura de PeakMemoryService — lógica del ciclo de vida de picos RSI.
 *
 * Casos cubiertos:
 *   1. recordPeak — registro correcto de Peak1 SHORT y LONG
 *   2. updateDrop — tracking dropMin / dropMax por dirección
 *   3. getMemory — null si no hay peak / expirado / drop insuficiente / ok
 *   4. isWeakRecovery — todas las condiciones (rango, subtecho, drop previo)
 *   5. consumePeak — peak no reutilizable después de Mec C
 *   6. clearPeak — limpieza manual (Mec A entra antes que Mec C)
 *   7. Expiración por ventana de 4h
 *   8. Interacción multi-símbolo (símbolos aislados entre sí)
 *   9. Ciclo completo: Peak1 → drop → Peak2 → Mec C → consume → no dispara de nuevo
 *  10. Barrido de borderlines en isWeakRecovery
 */

import { describe, it, expect, vi } from 'vitest';

// vi.mock es hoisted por vitest antes de cualquier import — los mocks
// están activos cuando PeakMemoryService se importa y ejecuta sus decoradores.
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

vi.mock('@nestjs/common', () => ({
  Injectable: () => (target: unknown) => target,
  Logger: class {
    log = vi.fn();
    debug = vi.fn();
    error = vi.fn();
  },
}));

import { PeakMemoryService } from '../../src/ic-matrix/peak-memory/peak-memory.service';

// ─── Constantes alineadas con el servicio ────────────────────────────────────

const PEAK_WINDOW_MS = 4 * 3_600_000;

// ─── Helper: instanciar sin módulo NestJS ────────────────────────────────────

function makeSvc() {
  const svc = new PeakMemoryService();
  svc.onModuleInit();
  return svc;
}

const NOW = Date.now();
const TS = (offsetMs = 0) => NOW + offsetMs;

// ─────────────────────────────────────────────────────────────────────────────

describe('PeakMemoryService', () => {
  // ── 1. recordPeak ─────────────────────────────────────────────────────────

  describe('recordPeak', () => {
    // Nota: getMemory requiere drop suficiente (dropMin ≤48 SHORT / ≥52 LONG).
    // Para verificar estado raw inmediatamente después de recordPeak → getFullState().

    it('registra Peak1 SHORT con dropMin inicial = peakRsi', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 65, TS());
      const raw = svc.getFullState()['SOLUSDT'];
      expect(raw).toBeDefined();
      expect(raw.SHORT).not.toBeNull();
      expect(raw.SHORT!.peakRsi).toBe(65);
      expect(raw.SHORT!.dropMin).toBe(65);
    });

    it('registra Peak1 LONG con dropMin inicial = peakRsi', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 35, TS());
      const raw = svc.getFullState()['SOLUSDT'];
      expect(raw.LONG).not.toBeNull();
      expect(raw.LONG!.peakRsi).toBe(35);
      expect(raw.LONG!.dropMin).toBe(35);
    });

    it('sobreescribe un peak previo del mismo símbolo/dirección', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 65, TS(-1000));
      svc.recordPeak('SOLUSDT', 'SHORT', 72, TS());
      expect(svc.getFullState()['SOLUSDT'].SHORT!.peakRsi).toBe(72);
    });

    it('SHORT y LONG del mismo símbolo son independientes', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.recordPeak('SOLUSDT', 'LONG', 32, TS());
      const raw = svc.getFullState()['SOLUSDT'];
      expect(raw.SHORT!.peakRsi).toBe(68);
      expect(raw.LONG!.peakRsi).toBe(32);
    });

    it('símbolos distintos son independientes', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.recordPeak('DOTUSDT', 'SHORT', 71, TS());
      expect(svc.getFullState()['SOLUSDT'].SHORT!.peakRsi).toBe(68);
      expect(svc.getFullState()['DOTUSDT'].SHORT!.peakRsi).toBe(71);
    });

    it('getMemory retorna null justo después de recordPeak (drop no ocurrió aún)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 65, TS());
      // dropMin=65 > 48 → insuficiente por diseño
      expect(svc.getMemory('SOLUSDT', 'SHORT')).toBeNull();
    });
  });

  // ── 2. updateDrop ─────────────────────────────────────────────────────────

  describe('updateDrop', () => {
    it('SHORT: actualiza dropMin cuando RSI cae', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 65, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 55);
      svc.updateDrop('SOLUSDT', 'SHORT', 47);
      svc.updateDrop('SOLUSDT', 'SHORT', 50); // sube, no actualiza
      expect(svc.getFullState()['SOLUSDT'].SHORT!.dropMin).toBe(47);
    });

    it('LONG: actualiza dropMin (máximo) cuando RSI sube', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 35, TS());
      svc.updateDrop('SOLUSDT', 'LONG', 45);
      svc.updateDrop('SOLUSDT', 'LONG', 53);
      svc.updateDrop('SOLUSDT', 'LONG', 50); // baja, no actualiza
      expect(svc.getFullState()['SOLUSDT'].LONG!.dropMin).toBe(53);
    });

    it('retorna false si no hay peak activo', () => {
      const svc = makeSvc();
      expect(svc.updateDrop('SOLUSDT', 'SHORT', 55)).toBe(false);
    });

    it('retorna true mientras el peak está vivo', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 65, TS());
      expect(svc.updateDrop('SOLUSDT', 'SHORT', 55)).toBe(true);
    });
  });

  // ── 3. getMemory ──────────────────────────────────────────────────────────

  describe('getMemory', () => {
    it('null si no hay peak registrado', () => {
      const svc = makeSvc();
      expect(svc.getMemory('SOLUSDT', 'SHORT')).toBeNull();
    });

    it('null si drop insuficiente (dropMin=49 > 48 para SHORT)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 65, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 49);
      expect(svc.getMemory('SOLUSDT', 'SHORT')).toBeNull();
    });

    it('no null cuando drop = exactamente 48', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 65, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 48);
      expect(svc.getMemory('SOLUSDT', 'SHORT')).not.toBeNull();
    });

    it('no null cuando drop está bajo el umbral (SHORT)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 65, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 40);
      expect(svc.getMemory('SOLUSDT', 'SHORT')).not.toBeNull();
    });

    it('LONG: no null cuando dropMin (max) = exactamente 52', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 35, TS());
      svc.updateDrop('SOLUSDT', 'LONG', 52);
      expect(svc.getMemory('SOLUSDT', 'LONG')).not.toBeNull();
    });

    it('LONG: null si max sólo llegó a 51', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 35, TS());
      svc.updateDrop('SOLUSDT', 'LONG', 51);
      expect(svc.getMemory('SOLUSDT', 'LONG')).toBeNull();
    });

    it('null si el peak expiró (peakTs + 4h < now)', () => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 65, 1_000_000);
      svc.updateDrop('SOLUSDT', 'SHORT', 44);
      // Avanzar más de 4h
      vi.setSystemTime(1_000_000 + PEAK_WINDOW_MS + 1000);
      expect(svc.getMemory('SOLUSDT', 'SHORT')).toBeNull();
      vi.useRealTimers();
    });
  });

  // ── 4. isWeakRecovery ─────────────────────────────────────────────────────

  describe('isWeakRecovery', () => {
    function droppedShort(
      svc: InstanceType<typeof PeakMemoryService>,
      peak1 = 68,
    ) {
      svc.recordPeak('SOLUSDT', 'SHORT', peak1, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 44);
    }
    function droppedLong(
      svc: InstanceType<typeof PeakMemoryService>,
      peak1 = 32,
    ) {
      svc.recordPeak('SOLUSDT', 'LONG', peak1, TS());
      svc.updateDrop('SOLUSDT', 'LONG', 56);
    }

    describe('SHORT', () => {
      it('true: Peak2=56 en rango [52,60) y < Peak1=68', () => {
        const svc = makeSvc();
        droppedShort(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 56)).toBe(true);
      });
      it('true: borde inferior Peak2=52', () => {
        const svc = makeSvc();
        droppedShort(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 52)).toBe(true);
      });
      it('false: Peak2=60 (límite superior exclusivo)', () => {
        const svc = makeSvc();
        droppedShort(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 60)).toBe(false);
      });
      it('false: Peak2=51.9 (bajo WEAK_PEAK_MIN=52)', () => {
        const svc = makeSvc();
        droppedShort(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 51.9)).toBe(false);
      });
      it('false: sin peak activo', () => {
        const svc = makeSvc();
        expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 56)).toBe(false);
      });
      it('false: drop insuficiente (dropMin=49 > 48)', () => {
        const svc = makeSvc();
        svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
        svc.updateDrop('SOLUSDT', 'SHORT', 49);
        expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 56)).toBe(false);
      });
      it('false: Peak2 >= Peak1 (nueva fuerza)', () => {
        const svc = makeSvc();
        droppedShort(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 68)).toBe(false);
        expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 70)).toBe(false);
      });
    });

    describe('LONG', () => {
      it('true: Peak2=44 en rango (40,48] y > Peak1=32', () => {
        const svc = makeSvc();
        droppedLong(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 44)).toBe(true);
      });
      it('true: borde superior Peak2=48', () => {
        const svc = makeSvc();
        droppedLong(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 48)).toBe(true);
      });
      it('false: Peak2=40 (límite inferior exclusivo)', () => {
        const svc = makeSvc();
        droppedLong(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 40)).toBe(false);
      });
      it('false: Peak2=48.1 (sobre el límite superior)', () => {
        const svc = makeSvc();
        droppedLong(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 48.1)).toBe(false);
      });
      it('false: sin peak activo', () => {
        const svc = makeSvc();
        expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 44)).toBe(false);
      });
      it('false: rebote insuficiente (max=51 < 52)', () => {
        const svc = makeSvc();
        svc.recordPeak('SOLUSDT', 'LONG', 32, TS());
        svc.updateDrop('SOLUSDT', 'LONG', 51);
        expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 44)).toBe(false);
      });
      it('false: Peak2 <= Peak1 (nueva debilidad)', () => {
        const svc = makeSvc();
        droppedLong(svc);
        expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 32)).toBe(false);
        expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 30)).toBe(false);
      });
    });
  });

  // ── 5. consumePeak ────────────────────────────────────────────────────────

  describe('consumePeak', () => {
    it('limpia el peak — getMemory retorna null después', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 44);
      svc.consumePeak('SOLUSDT', 'SHORT', 56);
      expect(svc.getMemory('SOLUSDT', 'SHORT')).toBeNull();
    });

    it('isWeakRecovery retorna false después de consumir', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 44);
      expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 56)).toBe(true);
      svc.consumePeak('SOLUSDT', 'SHORT', 56);
      expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 56)).toBe(false);
    });

    it('consumePeak en dirección opuesta no afecta la original', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 44);
      svc.consumePeak('SOLUSDT', 'LONG', 44);
      expect(svc.getMemory('SOLUSDT', 'SHORT')).not.toBeNull();
    });

    it('consumePeak es idempotente en null', () => {
      const svc = makeSvc();
      expect(() => svc.consumePeak('SOLUSDT', 'SHORT', 56)).not.toThrow();
    });
  });

  // ── 6. clearPeak ──────────────────────────────────────────────────────────

  describe('clearPeak', () => {
    it('limpia el peak (Mec A entra antes que Mec C)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 44);
      svc.clearPeak('SOLUSDT', 'SHORT');
      expect(svc.getMemory('SOLUSDT', 'SHORT')).toBeNull();
    });

    it('clearPeak en símbolo sin peak no lanza', () => {
      const svc = makeSvc();
      expect(() => svc.clearPeak('NOEXISTE', 'SHORT')).not.toThrow();
    });

    it('clearPeak SHORT no afecta LONG del mismo símbolo', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.recordPeak('SOLUSDT', 'LONG', 32, TS());
      svc.updateDrop('SOLUSDT', 'LONG', 56);
      svc.clearPeak('SOLUSDT', 'SHORT');
      expect(svc.getMemory('SOLUSDT', 'SHORT')).toBeNull();
      expect(svc.getMemory('SOLUSDT', 'LONG')).not.toBeNull();
    });
  });

  // ── 7. Expiración por ventana de 4h ───────────────────────────────────────

  describe('Expiración (4h window)', () => {
    it('getMemory ok justo antes de expirar, null justo después', () => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, 1_000_000);
      svc.updateDrop('SOLUSDT', 'SHORT', 44);

      vi.setSystemTime(1_000_000 + PEAK_WINDOW_MS - 1);
      expect(svc.getMemory('SOLUSDT', 'SHORT')).not.toBeNull();

      vi.setSystemTime(1_000_000 + PEAK_WINDOW_MS + 1);
      expect(svc.getMemory('SOLUSDT', 'SHORT')).toBeNull();
      vi.useRealTimers();
    });

    it('updateDrop retorna false después de expirar', () => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, 1_000_000);
      vi.setSystemTime(1_000_000 + PEAK_WINDOW_MS + 1000);
      expect(svc.updateDrop('SOLUSDT', 'SHORT', 44)).toBe(false);
      vi.useRealTimers();
    });
  });

  // ── 8. Multi-símbolo ──────────────────────────────────────────────────────

  describe('Aislamiento multi-símbolo', () => {
    it('peaks de distintos símbolos no se cruzan', () => {
      const svc = makeSvc();
      const syms = ['SOLUSDT', 'DOTUSDT', 'AVAXUSDT', 'APTUSDT'];
      syms.forEach((s, i) => {
        svc.recordPeak(s, 'SHORT', 60 + i * 3, TS());
        svc.updateDrop(s, 'SHORT', 40 + i);
      });
      svc.clearPeak('DOTUSDT', 'SHORT');

      expect(svc.getMemory('SOLUSDT', 'SHORT')).not.toBeNull();
      expect(svc.getMemory('DOTUSDT', 'SHORT')).toBeNull();
      expect(svc.getMemory('AVAXUSDT', 'SHORT')).not.toBeNull();
      expect(svc.getMemory('APTUSDT', 'SHORT')).not.toBeNull();
    });
  });

  // ── 9. Ciclo completo Mec C ───────────────────────────────────────────────

  describe('Ciclo completo Peak1 → drop → Peak2 → consume → no redispara', () => {
    it('flujo nominal SHORT', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      [65, 60, 55, 50, 46, 44].forEach((rsi) =>
        svc.updateDrop('SOLUSDT', 'SHORT', rsi),
      );
      [46, 49, 53, 56].forEach((rsi) =>
        svc.updateDrop('SOLUSDT', 'SHORT', rsi),
      );
      expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 56)).toBe(true);
      svc.consumePeak('SOLUSDT', 'SHORT', 56);
      expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 57)).toBe(false);
      expect(svc.getMemory('SOLUSDT', 'SHORT')).toBeNull();
    });

    it('flujo nominal LONG', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'LONG', 32, TS());
      [34, 38, 43, 49, 53, 55].forEach((rsi) =>
        svc.updateDrop('SOLUSDT', 'LONG', rsi),
      );
      [55, 53, 50, 47, 44].forEach((rsi) =>
        svc.updateDrop('SOLUSDT', 'LONG', rsi),
      );
      expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 44)).toBe(true);
      svc.consumePeak('SOLUSDT', 'LONG', 44);
      expect(svc.isWeakRecovery('SOLUSDT', 'LONG', 44)).toBe(false);
    });

    it('Mec A entra antes que Mec C (clearPeak bloquea la oportunidad)', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 44);
      svc.clearPeak('SOLUSDT', 'SHORT');
      expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 56)).toBe(false);
    });
  });

  // ── 10. Barridos borderline ───────────────────────────────────────────────

  describe('Barrido borderline SHORT — isWeakRecovery', () => {
    function droppedSvc(peak1: number) {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', peak1, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 44);
      return svc;
    }

    const validPeak2 = [52, 53, 55, 57, 59, 59.9];
    it.each(validPeak2)('Peak2=%f en rango válido → true', (p2) =>
      expect(droppedSvc(68).isWeakRecovery('SOLUSDT', 'SHORT', p2)).toBe(true),
    );

    const invalidPeak2 = [51.9, 51, 50, 45, 40, 60, 61, 65, 68, 70];
    it.each(invalidPeak2)('Peak2=%f fuera de rango → false', (p2) =>
      expect(droppedSvc(68).isWeakRecovery('SOLUSDT', 'SHORT', p2)).toBe(false),
    );

    it('dropMin=48 (exacto) → isWeakRecovery true', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 48);
      expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 56)).toBe(true);
    });

    it('dropMin=48.1 (justo sobre el umbral) → isWeakRecovery false', () => {
      const svc = makeSvc();
      svc.recordPeak('SOLUSDT', 'SHORT', 68, TS());
      svc.updateDrop('SOLUSDT', 'SHORT', 48.1);
      expect(svc.isWeakRecovery('SOLUSDT', 'SHORT', 56)).toBe(false);
    });
  });
});
