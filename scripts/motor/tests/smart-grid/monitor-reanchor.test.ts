/**
 * tests/smart-grid/monitor-reanchor.test.ts
 *
 * GridMonitorService: re-anchor al tocar límites del grid.
 *
 * Lógica de re-anchor:
 *   - precio >= upperLimit → REANCHOR_UP, estado → NEUTRAL_WAITING
 *   - precio <= lowerLimit → REANCHOR_DOWN, estado → NEUTRAL_WAITING
 *   - precio dentro del rango → sin acción
 *
 * También cubre:
 *   - detección del stop dinámico en updateDynamicStop
 *   - trailing up (stop solo sube)
 *   - floors sin fills (sin BUYs activos → no coloca stop)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('fs', () => ({
  readFileSync: vi.fn(() => { throw { code: 'ENOENT' }; }),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  existsSync: vi.fn(() => false),
}));

import { GridStateService } from '../../src/smart-grid/state/grid-state.service';
import { GridMonitorService } from '../../src/smart-grid/grid-monitor/grid-monitor.service';
import type { SgOrderLevel } from '../../src/smart-grid.types';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeConfig(centerPrice = 5.0) {
  return {
    type: 'NEUTRAL' as const,
    symbol: 'DOTUSDT',
    centerPrice,
    upperLimit: 5.75,   // +15%
    lowerLimit: 4.25,   // -15%
    spacingPct: 0.02,
    levels: 4,
    capitalUSD: 150,
    leverage: 5,
    wel: 0.8,
  };
}

function makeDeps(currentPrice: number, upperLimit = 5.75, lowerLimit = 4.25) {
  const gridState = new GridStateService();

  const fetcher = {
    symKlines: vi.fn().mockResolvedValue([
      { ts: Date.now() - 3600000, o: currentPrice, h: currentPrice * 1.005, l: currentPrice * 0.995, c: currentPrice, vol: 1000 },
    ]),
  };

  const executor = {
    openGrid: vi.fn().mockResolvedValue(undefined),
    closeGrid: vi.fn().mockResolvedValue(undefined),
    cancelStop: vi.fn().mockResolvedValue(undefined),
    checkFills: vi.fn().mockResolvedValue(undefined),
    setDynamicStop: vi.fn().mockResolvedValue('new-stop-id'),
    calcLiqPrice: vi.fn().mockReturnValue(2.5),
  };

  const svc = new GridMonitorService(
    fetcher as any,
    gridState,
    executor as any,
  );

  return { svc, gridState, fetcher, executor };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('GridMonitorService — re-anchor', () => {

  describe('precio dentro del rango → sin acción', () => {
    it('precio en el centro → NEUTRAL_ACTIVE se mantiene', async () => {
      const price = 5.0;
      const { svc, gridState } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });

    it('precio justo por debajo del upperLimit → sin re-anchor', async () => {
      const price = 5.74; // < 5.75
      const { svc, gridState } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });

    it('precio justo por encima del lowerLimit → sin re-anchor', async () => {
      const price = 4.26; // > 4.25
      const { svc, gridState } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });
  });

  describe('precio toca upperLimit → REANCHOR_UP', () => {
    it('precio = upperLimit exacto → re-anchor (≥ activa)', async () => {
      const price = 5.75;
      const { svc, gridState, executor } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_WAITING');
      expect(executor.closeGrid).toHaveBeenCalledWith('DOTUSDT');
    });

    it('precio > upperLimit → re-anchor', async () => {
      const price = 6.0;
      const { svc, gridState } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_WAITING');
    });

    it('re-anchor resetea waitingSince con timestamp actual', async () => {
      const price = 5.75;
      const { svc, gridState } = makeDeps(price);
      const before = Date.now();
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: before - 86400000,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      const s = gridState.get('DOTUSDT')!;
      expect(s.waitingSince).not.toBeNull();
      expect(s.waitingSince!).toBeGreaterThanOrEqual(before);
    });

    it('re-anchor incrementa el contador de reanchors', async () => {
      const price = 5.75;
      const { svc, gridState } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
        reanchors: 2,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.reanchors).toBe(3);
    });

    it('re-anchor cancela stop dinámico si existía', async () => {
      const price = 5.75;
      const { svc, gridState, executor } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
        stopOrderId: 'stop-abc',
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(executor.cancelStop).toHaveBeenCalledWith('DOTUSDT', 'stop-abc');
    });

    it('re-anchor sin stop activo → cancelStop no se llama', async () => {
      const price = 5.75;
      const { svc, gridState, executor } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
        stopOrderId: null,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(executor.cancelStop).not.toHaveBeenCalled();
    });
  });

  describe('precio toca lowerLimit → REANCHOR_DOWN', () => {
    it('precio = lowerLimit exacto → re-anchor', async () => {
      const price = 4.25;
      const { svc, gridState, executor } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_WAITING');
      expect(executor.closeGrid).toHaveBeenCalledWith('DOTUSDT');
    });

    it('precio < lowerLimit → re-anchor', async () => {
      const price = 4.0;
      const { svc, gridState } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
      });

      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_WAITING');
    });
  });

  describe('stop dinámico — updateDynamicStop', () => {

    it('sin BUY fills activos → no coloca stop', async () => {
      const { svc, gridState, executor } = makeDeps(5.0);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [
          { price: 4.9, side: 'BUY', orderId: '1', filled: false, filledAt: null, qty: 30.6 },
        ],
        openedAt: Date.now() - 3600000,
      });

      await (svc as any).updateDynamicStop('DOTUSDT');
      expect(executor.setDynamicStop).not.toHaveBeenCalled();
    });

    it('con BUY fills activos → calcula liqPrice y coloca stop', async () => {
      const { svc, gridState, executor } = makeDeps(5.0);
      const levels: SgOrderLevel[] = [
        { price: 4.9, side: 'BUY', orderId: '1', filled: true, filledAt: Date.now(), qty: 30.6 },
        { price: 5.1, side: 'SELL', orderId: '2', filled: false, filledAt: null, qty: 29.4 },
      ];
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels,
        openedAt: Date.now() - 3600000,
        stopOrderId: null,
        stopPrice: null,
      });

      await (svc as any).updateDynamicStop('DOTUSDT');
      expect(executor.setDynamicStop).toHaveBeenCalled();
      // El stopId del estado se actualiza
      expect(gridState.get('DOTUSDT')!.stopOrderId).toBe('new-stop-id');
    });

    it('stop solo sube — si nuevo stop ≤ actual, no actualiza', async () => {
      const { svc, gridState, executor } = makeDeps(5.0);
      const levels: SgOrderLevel[] = [
        { price: 4.9, side: 'BUY', orderId: '1', filled: true, filledAt: Date.now(), qty: 30.6 },
      ];
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels,
        openedAt: Date.now() - 3600000,
        stopOrderId: 'old-stop',
        stopPrice: 9999, // stop muy alto — el nuevo calculado será < este
      });

      await (svc as any).updateDynamicStop('DOTUSDT');
      expect(executor.setDynamicStop).not.toHaveBeenCalled();
    });

    it('liqPrice ≤ 0 → no coloca stop (posición sin riesgo real)', async () => {
      const { svc, gridState, executor } = makeDeps(5.0);
      executor.calcLiqPrice.mockReturnValue(-1); // posición muy segura

      const levels: SgOrderLevel[] = [
        { price: 4.9, side: 'BUY', orderId: '1', filled: true, filledAt: Date.now(), qty: 30.6 },
      ];
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels,
        openedAt: Date.now() - 3600000,
      });

      await (svc as any).updateDynamicStop('DOTUSDT');
      expect(executor.setDynamicStop).not.toHaveBeenCalled();
    });
  });

  describe('checkSymbol — despacho correcto por estado', () => {
    it('estado NEUTRAL_ACTIVE → llama checkFills y updateDynamicStop', async () => {
      const price = 5.0;
      const { svc, gridState, executor } = makeDeps(price);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(5.0),
        levels: [],
        openedAt: Date.now() - 86400000,
      });

      await (svc as any).checkSymbol('DOTUSDT');
      expect(executor.checkFills).toHaveBeenCalledWith('DOTUSDT');
    });

    it('estado IDLE → no llama checkFills ni checkActiveLimits', async () => {
      const { svc, gridState, fetcher } = makeDeps(5.0);
      gridState.set('DOTUSDT', { state: 'IDLE' });

      await (svc as any).checkSymbol('DOTUSDT');
      expect(fetcher.symKlines).not.toHaveBeenCalled();
    });

    it('estado NEUTRAL_WAITING → no llama checkActiveLimits', async () => {
      const { svc, gridState, fetcher } = makeDeps(5.0);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_WAITING',
        waitingSince: Date.now() - 86400000,
      });

      await (svc as any).checkSymbol('DOTUSDT');
      expect(fetcher.symKlines).not.toHaveBeenCalled();
    });
  });
});
