/**
 * tests/smart-grid/capital-pool.test.ts
 *
 * Pool de capital: reglas de allocate/release, límites, edge cases.
 *
 * Config productiva actual (smart-grid.config.ts):
 *   totalUSD: $1000 | minReserveUSD: $20 | maxDeployedPct: 97%
 *   capitalUSD: $50/símbolo
 *   minReserveUSD ($20) es la restricción activa — maxDeployedPct (97%)
 *   no puede alcanzarse sin antes violar minReserveUSD.
 */

import { describe, it, expect } from 'vitest';
import { vi } from 'vitest';

vi.mock('fs', () => ({
  readFileSync: vi.fn(() => { throw new Error('ENOENT'); }),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  existsSync: vi.fn(() => false),
}));

import { CapitalPoolService } from '../../src/smart-grid/pool/capital-pool.service';

function makePool(): CapitalPoolService {
  return new CapitalPoolService();
}

describe('CapitalPoolService', () => {

  describe('estado inicial', () => {
    it('arranca con $1000 disponibles', () => {
      expect(makePool().getAvailable()).toBe(1000);
    });

    it('arranca sin capital asignado', () => {
      expect(Object.keys(makePool().getAllocated())).toHaveLength(0);
    });

    it('total = $1000', () => {
      expect(makePool().getTotal()).toBe(1000);
    });
  });

  describe('allocate — flujo normal', () => {
    it('allocate $50 para DOT → disponible baja a $950', () => {
      const pool = makePool();
      expect(pool.allocate('DOTUSDT', 50)).toBe(true);
      expect(pool.getAvailable()).toBe(950);
    });

    it('allocated refleja el símbolo y monto', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 50);
      expect(pool.getAllocated()['DOTUSDT']).toBe(50);
    });

    it('múltiples símbolos se acumulan', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 50);
      pool.allocate('NEARUSDT', 50);
      pool.allocate('SOLUSDT', 50);
      expect(pool.getAvailable()).toBe(850);
      expect(Object.keys(pool.getAllocated())).toHaveLength(3);
    });
  });

  describe('allocate — límites y rechazos', () => {
    it('mismo símbolo dos veces → segundo falla (ya asignado)', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 50);
      expect(pool.allocate('DOTUSDT', 50)).toBe(false);
      expect(pool.getAvailable()).toBe(950);
    });

    it('minReserveUSD $20 — asignar $985 dejaría $15 < $20 → rechazado', () => {
      expect(makePool().allocate('BIGUSDT', 985)).toBe(false);
    });

    it('asignar $980 deja exactamente $20 = mínimo → aprobado', () => {
      const pool = makePool();
      expect(pool.allocate('BIGUSDT', 980)).toBe(true);
      expect(pool.getAvailable()).toBe(20);
    });

    it('con $20 disponibles → cualquier asignación viola minReserveUSD → rechazado', () => {
      const pool = makePool();
      pool.allocate('SYM1', 980);
      expect(pool.allocate('SYM2', 20)).toBe(false);
      expect(pool.allocate('SYM2', 1)).toBe(false);
    });
  });

  describe('release — flujo normal', () => {
    it('release devuelve capital al pool', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 50);
      pool.release('DOTUSDT');
      expect(pool.getAvailable()).toBe(1000);
    });

    it('release elimina el símbolo del mapa allocated', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 50);
      pool.release('DOTUSDT');
      expect(pool.getAllocated()['DOTUSDT']).toBeUndefined();
    });

    it('release de símbolo no asignado no rompe el pool', () => {
      const pool = makePool();
      expect(() => pool.release('NOTEXIST')).not.toThrow();
      expect(pool.getAvailable()).toBe(1000);
    });
  });

  describe('ciclos allocate → release', () => {
    it('ciclo completo: 4 símbolos ($50 c/u), liberar todos, pool restaurado', () => {
      const pool = makePool();
      const symbols = ['DOTUSDT', 'NEARUSDT', 'SOLUSDT', 'RUNEUSDT'];
      for (const sym of symbols) pool.allocate(sym, 50);
      expect(pool.getAvailable()).toBe(800);
      for (const sym of symbols) pool.release(sym);
      expect(pool.getAvailable()).toBe(1000);
      expect(Object.keys(pool.getAllocated())).toHaveLength(0);
    });

    it('liberar uno permite re-asignar otro', () => {
      const pool = makePool();
      pool.allocate('SYM1', 490);
      pool.allocate('SYM2', 490); // $20 disponibles — en el límite
      pool.release('SYM1');       // vuelven $490 → $510 disponibles
      expect(pool.allocate('SYM3', 490)).toBe(true);
      expect(pool.getAvailable()).toBe(20);
    });
  });

  describe('getSnapshot — inmutabilidad', () => {
    it('modificar el snapshot no cambia el estado del pool', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 50);
      const snapshot = pool.getSnapshot();
      snapshot.allocated['FAKEUSDT'] = 999;
      snapshot.availableUSD = 0;
      expect(pool.getAvailable()).toBe(950);
      expect(pool.getAllocated()['FAKEUSDT']).toBeUndefined();
    });
  });
});
