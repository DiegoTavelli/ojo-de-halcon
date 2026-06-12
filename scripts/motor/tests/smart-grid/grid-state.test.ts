/**
 * tests/smart-grid/grid-state.test.ts
 *
 * GridStateService: estado en memoria, merge parcial, blank, episodios.
 *
 * El service escribe a disco (grids.json). Se mockea fs para no tocar
 * el filesystem real durante los tests.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('fs', () => ({
  readFileSync: vi.fn(() => { throw { code: 'ENOENT' }; }),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  existsSync: vi.fn(() => false),
}));

import { GridStateService } from '../../src/smart-grid/state/grid-state.service';

function makeService(): GridStateService {
  return new GridStateService();
}

describe('GridStateService', () => {

  describe('estado inicial', () => {
    it('símbolo nuevo → getOrCreate devuelve estado IDLE', () => {
      const svc = makeService();
      const s = svc.getOrCreate('DOTUSDT');
      expect(s.state).toBe('IDLE');
      expect(s.symbol).toBe('DOTUSDT');
    });

    it('blank: todos los campos opcionales son null o 0', () => {
      const svc = makeService();
      const s = svc.getOrCreate('ATOMUSDT');
      expect(s.config).toBeNull();
      expect(s.levels).toHaveLength(0);
      expect(s.openedAt).toBeNull();
      expect(s.waitingSince).toBeNull();
      expect(s.reanchors).toBe(0);
      expect(s.pnlAccumUSD).toBe(0);
      expect(s.roundTrips).toBe(0);
      expect(s.lastRegime).toBeNull();
      expect(s.stopOrderId).toBeNull();
      expect(s.liqPrice).toBeNull();
      expect(s.stopPrice).toBeNull();
    });

    it('getAll vacío al inicio', () => {
      const svc = makeService();
      expect(Object.keys(svc.getAll())).toHaveLength(0);
    });
  });

  describe('set — merge parcial', () => {
    it('set actualiza solo los campos especificados', () => {
      const svc = makeService();
      svc.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', pnlAccumUSD: 5.5 });
      const s = svc.get('DOTUSDT')!;
      expect(s.state).toBe('NEUTRAL_ACTIVE');
      expect(s.pnlAccumUSD).toBe(5.5);
      expect(s.roundTrips).toBe(0); // sin tocar
    });

    it('set no borra campos previos', () => {
      const svc = makeService();
      svc.set('DOTUSDT', { roundTrips: 3 });
      svc.set('DOTUSDT', { pnlAccumUSD: 10 });
      const s = svc.get('DOTUSDT')!;
      expect(s.roundTrips).toBe(3);  // conservado
      expect(s.pnlAccumUSD).toBe(10);
    });

    it('set actualiza updatedAt', () => {
      const svc = makeService();
      const before = Date.now();
      svc.set('DOTUSDT', { roundTrips: 1 });
      const after = Date.now();
      const s = svc.get('DOTUSDT')!;
      expect(s.updatedAt).toBeGreaterThanOrEqual(before);
      expect(s.updatedAt).toBeLessThanOrEqual(after);
    });

    it('acumular round-trips sucesivos', () => {
      const svc = makeService();
      svc.set('DOTUSDT', { roundTrips: 0, pnlAccumUSD: 0 });
      const s0 = svc.get('DOTUSDT')!;
      svc.set('DOTUSDT', { roundTrips: s0.roundTrips + 2, pnlAccumUSD: s0.pnlAccumUSD + 3.5 });
      const s1 = svc.get('DOTUSDT')!;
      expect(s1.roundTrips).toBe(2);
      expect(s1.pnlAccumUSD).toBeCloseTo(3.5);
    });
  });

  describe('get vs getOrCreate', () => {
    it('get de símbolo inexistente → null', () => {
      const svc = makeService();
      expect(svc.get('NEARUSDT')).toBeNull();
    });

    it('getOrCreate de símbolo inexistente → crea y retorna IDLE', () => {
      const svc = makeService();
      const s = svc.getOrCreate('NEARUSDT');
      expect(s).not.toBeNull();
      expect(s.state).toBe('IDLE');
    });

    it('getOrCreate de símbolo existente → retorna el mismo estado', () => {
      const svc = makeService();
      svc.set('NEARUSDT', { state: 'NEUTRAL_ACTIVE', roundTrips: 5 });
      const s = svc.getOrCreate('NEARUSDT');
      expect(s.state).toBe('NEUTRAL_ACTIVE');
      expect(s.roundTrips).toBe(5);
    });
  });

  describe('reset', () => {
    it('reset vuelve al estado IDLE', () => {
      const svc = makeService();
      svc.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', roundTrips: 10, pnlAccumUSD: 50 });
      svc.reset('DOTUSDT');
      const s = svc.get('DOTUSDT')!;
      expect(s.state).toBe('IDLE');
      expect(s.roundTrips).toBe(0);
      expect(s.pnlAccumUSD).toBe(0);
    });
  });

  describe('getAll — inmutabilidad', () => {
    it('modificar el snapshot de getAll no afecta el estado interno', () => {
      const svc = makeService();
      svc.set('DOTUSDT', { roundTrips: 3 });
      const all = svc.getAll();
      all['DOTUSDT'].roundTrips = 999;
      expect(svc.get('DOTUSDT')!.roundTrips).toBe(3);
    });
  });

  describe('múltiples símbolos independientes', () => {
    it('estados de distintos símbolos no se mezclan', () => {
      const svc = makeService();
      svc.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', roundTrips: 5 });
      svc.set('ATOMUSDT', { state: 'PAUSED', roundTrips: 1 });
      expect(svc.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
      expect(svc.get('ATOMUSDT')!.state).toBe('PAUSED');
      expect(svc.get('DOTUSDT')!.roundTrips).toBe(5);
      expect(svc.get('ATOMUSDT')!.roundTrips).toBe(1);
    });

    it('set en un símbolo no toca el otro', () => {
      const svc = makeService();
      svc.set('DOTUSDT', { roundTrips: 3 });
      svc.set('ATOMUSDT', { roundTrips: 7 });
      svc.set('DOTUSDT', { pnlAccumUSD: 15 });
      expect(svc.get('ATOMUSDT')!.roundTrips).toBe(7); // sin cambios
    });
  });

  describe('appendEpisode — no lanza si fs falla', () => {
    it('appendEpisode no lanza aunque el path no exista (manejo interno)', () => {
      const svc = makeService();
      expect(() => svc.appendEpisode({
        tradeId: 'SG-20260601-DOTUSDT-NEUTRAL-120000',
        symbol: 'DOTUSDT',
        type: 'NEUTRAL',
        openedAt: Date.now() - 86400000,
        closedAt: Date.now(),
        daysActive: 1,
        capitalUSD: 150,
        pnlUSD: 3.5,
        roundTrips: 2,
        reanchors: 0,
        closeReason: 'REGIME_CHANGED',
        regimeAtOpen: 'LATERAL',
        trendDirAtOpen: null,
        centerPrice: 5.0,
        closePrice: 5.1,
      })).not.toThrow();
    });
  });
});
