/**
 * tests/smart-grid/capital-pool.test.ts
 *
 * Pool de capital: reglas de allocate/release, límites, edge cases.
 *
 * Config productiva actual (smart-grid.config.ts):
 *   totalUSD: $100 | minReserveUSD: $6 | maxDeployedPct: 97%
 *   Tier 1 → $7/símbolo | Tier 2 → $6/símbolo
 *   minReserveUSD ($6) es la restricción activa — maxDeployedPct (97%)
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
    it('arranca con $100 disponibles', () => {
      expect(makePool().getAvailable()).toBe(100);
    });

    it('arranca sin capital asignado', () => {
      expect(Object.keys(makePool().getAllocated())).toHaveLength(0);
    });

    it('total = $100', () => {
      expect(makePool().getTotal()).toBe(100);
    });
  });

  describe('allocate — flujo normal', () => {
    it('allocate $7 para DOT (Tier 1) → disponible baja a $93', () => {
      const pool = makePool();
      expect(pool.allocate('DOTUSDT', 7)).toBe(true);
      expect(pool.getAvailable()).toBe(93);
    });

    it('allocated refleja el símbolo y monto', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 7);
      expect(pool.getAllocated()['DOTUSDT']).toBe(7);
    });

    it('múltiples símbolos se acumulan', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 7);
      pool.allocate('NEARUSDT', 7);
      pool.allocate('SOLUSDT', 7);
      expect(pool.getAvailable()).toBe(79);
      expect(Object.keys(pool.getAllocated())).toHaveLength(3);
    });
  });

  describe('allocate — límites y rechazos', () => {
    it('mismo símbolo dos veces → segundo falla (ya asignado)', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 7);
      expect(pool.allocate('DOTUSDT', 7)).toBe(false);
      expect(pool.getAvailable()).toBe(93);
    });

    it('minReserveUSD $6 — asignar $95 dejaría $5 < $6 → rechazado', () => {
      expect(makePool().allocate('BIGUSDT', 95)).toBe(false);
    });

    it('asignar $94 deja exactamente $6 = mínimo → aprobado', () => {
      const pool = makePool();
      expect(pool.allocate('BIGUSDT', 94)).toBe(true);
      expect(pool.getAvailable()).toBe(6);
    });

    it('con $6 disponibles → cualquier asignación viola minReserveUSD → rechazado', () => {
      const pool = makePool();
      pool.allocate('SYM1', 94);
      expect(pool.allocate('SYM2', 6)).toBe(false);
      expect(pool.allocate('SYM2', 1)).toBe(false);
    });
  });

  describe('release — flujo normal', () => {
    it('release devuelve capital al pool', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 7);
      pool.release('DOTUSDT');
      expect(pool.getAvailable()).toBe(100);
    });

    it('release elimina el símbolo del mapa allocated', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 7);
      pool.release('DOTUSDT');
      expect(pool.getAllocated()['DOTUSDT']).toBeUndefined();
    });

    it('release de símbolo no asignado no rompe el pool', () => {
      const pool = makePool();
      expect(() => pool.release('NOTEXIST')).not.toThrow();
      expect(pool.getAvailable()).toBe(100);
    });
  });

  describe('ciclos allocate → release', () => {
    it('ciclo completo: 4 símbolos Tier 1 ($7 c/u), liberar todos, pool restaurado', () => {
      const pool = makePool();
      const symbols = ['DOTUSDT', 'NEARUSDT', 'SOLUSDT', 'RUNEUSDT'];
      for (const sym of symbols) pool.allocate(sym, 7);
      expect(pool.getAvailable()).toBe(72);
      for (const sym of symbols) pool.release(sym);
      expect(pool.getAvailable()).toBe(100);
      expect(Object.keys(pool.getAllocated())).toHaveLength(0);
    });

    it('liberar uno permite re-asignar otro', () => {
      const pool = makePool();
      pool.allocate('SYM1', 47);
      pool.allocate('SYM2', 47); // $6 disponibles — en el límite
      pool.release('SYM1');      // vuelven $47 → $53 disponibles
      expect(pool.allocate('SYM3', 47)).toBe(true);
      expect(pool.getAvailable()).toBe(6);
    });
  });

  describe('getSnapshot — inmutabilidad', () => {
    it('modificar el snapshot no cambia el estado del pool', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 7);
      const snapshot = pool.getSnapshot();
      snapshot.allocated['FAKEUSDT'] = 999;
      snapshot.availableUSD = 0;
      expect(pool.getAvailable()).toBe(93);
      expect(pool.getAllocated()['FAKEUSDT']).toBeUndefined();
    });
  });
});
