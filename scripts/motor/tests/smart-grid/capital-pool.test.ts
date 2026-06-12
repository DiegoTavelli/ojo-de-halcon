/**
 * tests/smart-grid/capital-pool.test.ts
 *
 * Pool de capital: reglas de allocate/release, límites, edge cases.
 *
 * El pool es la capa que controla cuánto capital está desplegado.
 * Si falla, podemos sobredesplegar capital que no tenemos.
 *
 * Config actual: totalUSD $1000, maxDeployedPct 90%, minReserveUSD $100
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock del filesystem antes de importar el service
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
      const pool = makePool();
      expect(pool.getAvailable()).toBe(1000);
    });

    it('arranca sin capital asignado', () => {
      const pool = makePool();
      expect(Object.keys(pool.getAllocated())).toHaveLength(0);
    });

    it('total = $1000', () => {
      const pool = makePool();
      expect(pool.getTotal()).toBe(1000);
    });
  });

  describe('allocate — flujo normal', () => {
    it('allocate $150 para DOT → disponible baja a $850', () => {
      const pool = makePool();
      const ok = pool.allocate('DOTUSDT', 150);
      expect(ok).toBe(true);
      expect(pool.getAvailable()).toBe(850);
    });

    it('allocated refleja el símbolo y monto', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 150);
      expect(pool.getAllocated()['DOTUSDT']).toBe(150);
    });

    it('múltiples símbolos se acumulan', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 150);
      pool.allocate('ATOMUSDT', 150);
      pool.allocate('NEARUSDT', 150);
      expect(pool.getAvailable()).toBe(550);
      expect(Object.keys(pool.getAllocated())).toHaveLength(3);
    });
  });

  describe('allocate — límites y rechazos', () => {
    it('mismo símbolo dos veces → segundo falla (ya asignado)', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 150);
      const second = pool.allocate('DOTUSDT', 150);
      expect(second).toBe(false);
      expect(pool.getAvailable()).toBe(850); // no cambió
    });

    it('no puede exceder maxDeployedPct 90% ($900 desplegados)', () => {
      const pool = makePool();
      // Desplegar $900 en 6 símbolos de $150
      pool.allocate('SYM1', 150);
      pool.allocate('SYM2', 150);
      pool.allocate('SYM3', 150);
      pool.allocate('SYM4', 150);
      pool.allocate('SYM5', 150);
      pool.allocate('SYM6', 150); // $900 desplegados = 90%
      // El 7mo debe fallar
      const result = pool.allocate('SYM7', 100);
      expect(result).toBe(false);
    });

    it('respetar minReserveUSD $100 — no puede quedar menos', () => {
      const pool = makePool();
      // $1000 disponibles, quiero asignar $950 → dejaría $50 < $100 mínimo
      const result = pool.allocate('BIGUSDT', 950);
      expect(result).toBe(false);
    });

    it('$800 asignados → queda $200 disponibles → puede asignar $100 más (queda exactamente $100)', () => {
      const pool = makePool();
      pool.allocate('SYM1', 400);
      pool.allocate('SYM2', 400);
      // Quedan $200. Asignar $100 deja $100 = exactamente el mínimo
      const result = pool.allocate('SYM3', 100);
      expect(result).toBe(true);
      expect(pool.getAvailable()).toBe(100);
    });

    it('$800 asignados → intentar asignar $101 → falla (dejaría $99 < $100)', () => {
      const pool = makePool();
      pool.allocate('SYM1', 400);
      pool.allocate('SYM2', 400);
      const result = pool.allocate('SYM3', 101);
      expect(result).toBe(false);
    });
  });

  describe('release — flujo normal', () => {
    it('release devuelve capital al pool', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 150);
      pool.release('DOTUSDT');
      expect(pool.getAvailable()).toBe(1000);
    });

    it('release elimina el símbolo del mapa allocated', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 150);
      pool.release('DOTUSDT');
      expect(pool.getAllocated()['DOTUSDT']).toBeUndefined();
    });

    it('release de símbolo no asignado no rompe el pool', () => {
      const pool = makePool();
      expect(() => pool.release('NOTEXIST')).not.toThrow();
      expect(pool.getAvailable()).toBe(1000); // sin cambios
    });
  });

  describe('ciclos allocate → release', () => {
    it('ciclo completo: asignar 4 símbolos, liberar todos, pool restaurado', () => {
      const pool = makePool();
      const symbols = ['DOTUSDT', 'ATOMUSDT', 'NEARUSDT', 'SUIUSDT'];
      for (const sym of symbols) pool.allocate(sym, 150);
      expect(pool.getAvailable()).toBe(400);
      for (const sym of symbols) pool.release(sym);
      expect(pool.getAvailable()).toBe(1000);
      expect(Object.keys(pool.getAllocated())).toHaveLength(0);
    });

    it('liberar uno permite re-asignar otro', () => {
      const pool = makePool();
      pool.allocate('SYM1', 400);
      pool.allocate('SYM2', 400); // $200 disponibles
      pool.release('SYM1');       // vuelven $400 → $600 disponibles
      const ok = pool.allocate('SYM3', 400);
      expect(ok).toBe(true);
      expect(pool.getAvailable()).toBe(200);
    });
  });

  describe('getSnapshot — inmutabilidad', () => {
    it('modificar el snapshot no cambia el estado del pool', () => {
      const pool = makePool();
      pool.allocate('DOTUSDT', 150);
      const snapshot = pool.getSnapshot();
      snapshot.allocated['FAKEUSDT'] = 999;
      snapshot.availableUSD = 0;
      // El pool no fue afectado
      expect(pool.getAvailable()).toBe(850);
      expect(pool.getAllocated()['FAKEUSDT']).toBeUndefined();
    });
  });
});
