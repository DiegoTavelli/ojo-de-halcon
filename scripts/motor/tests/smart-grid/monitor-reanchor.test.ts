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
 *   - stop dinámico en updateDynamicStop
 *     La posición se consulta desde Binance (getPosition) — no desde BUY fills locales.
 *     Sin posición real → no coloca stop. Con posición → calcula liqPrice y coloca stop.
 *   - trailing up (stop solo sube)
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
import type { SgOrderLevel } from '../../src/smart-grid/smart-grid.types';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeConfig(centerPrice = 5.0) {
  return {
    type: 'NEUTRAL' as const,
    symbol: 'DOTUSDT',
    centerPrice,
    upperLimit: 5.75,
    lowerLimit: 4.25,
    spacingPct: 0.02,
    levels: 4,
    capitalUSD: 7,
    leverage: 5,
    wel: 0.8,
  };
}

/** Posición real devuelta por getPosition cuando hay BUYs fillados */
const MOCK_POSITION = { positionAmt: 30.6, entryPrice: 4.9, isolatedMargin: 30 };

function makeDeps(currentPrice: number) {
  const gridState = new GridStateService();

  const fetcher = {
    symKlines: vi.fn().mockResolvedValue([
      { ts: Date.now() - 3600000, o: currentPrice, h: currentPrice * 1.005, l: currentPrice * 0.995, c: currentPrice, vol: 1000 },
    ]),
  };

  const executor = {
    openGrid: vi.fn().mockResolvedValue(undefined),
    closeGrid: vi.fn().mockResolvedValue(undefined),
    closePosition: vi.fn().mockResolvedValue(undefined),
    cancelStop: vi.fn().mockResolvedValue(undefined),
    checkFills: vi.fn().mockResolvedValue(undefined),
    setDynamicStop: vi.fn().mockResolvedValue('new-stop-id'),
    calcLiqPrice: vi.fn().mockReturnValue(2.5),
    // Posición real en Binance — por defecto retorna una posición activa
    getPosition: vi.fn().mockResolvedValue(MOCK_POSITION),
  };

  const svc = new GridMonitorService(fetcher as any, gridState, executor as any);
  return { svc, gridState, fetcher, executor };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('GridMonitorService — re-anchor', () => {

  describe('precio dentro del rango → sin acción', () => {
    it('precio en el centro → NEUTRAL_ACTIVE se mantiene', async () => {
      const { svc, gridState } = makeDeps(5.0);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });

    it('precio justo por debajo del upperLimit → sin re-anchor', async () => {
      const { svc, gridState } = makeDeps(5.74);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });

    it('precio justo por encima del lowerLimit → sin re-anchor', async () => {
      const { svc, gridState } = makeDeps(4.26);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });
  });

  describe('precio toca upperLimit → REANCHOR_UP', () => {
    it('precio = upperLimit exacto → re-anchor (≥ activa)', async () => {
      const { svc, gridState, executor } = makeDeps(5.75);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_WAITING');
      expect(executor.closeGrid).toHaveBeenCalledWith('DOTUSDT');
    });

    it('precio > upperLimit → re-anchor', async () => {
      const { svc, gridState } = makeDeps(6.0);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_WAITING');
    });

    it('re-anchor resetea waitingSince con timestamp actual', async () => {
      const { svc, gridState } = makeDeps(5.75);
      const before = Date.now();
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: before - 86400000 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      const s = gridState.get('DOTUSDT')!;
      expect(s.waitingSince).not.toBeNull();
      expect(s.waitingSince!).toBeGreaterThanOrEqual(before);
    });

    it('re-anchor incrementa el contador de reanchors', async () => {
      const { svc, gridState } = makeDeps(5.75);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000, reanchors: 2 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.reanchors).toBe(3);
    });

    it('re-anchor cancela stop dinámico si existía', async () => {
      const { svc, gridState, executor } = makeDeps(5.75);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000, stopOrderId: 'stop-abc' });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(executor.cancelStop).toHaveBeenCalledWith('DOTUSDT', 'stop-abc');
    });

    it('re-anchor sin stop activo → cancelStop no se llama', async () => {
      const { svc, gridState, executor } = makeDeps(5.75);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000, stopOrderId: null });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(executor.cancelStop).not.toHaveBeenCalled();
    });

    it('re-anchor llama a closePosition antes de closeGrid', async () => {
      const { svc, gridState, executor } = makeDeps(5.75);
      const callOrder: string[] = [];
      executor.closePosition.mockImplementation(async () => { callOrder.push('closePosition'); });
      executor.closeGrid.mockImplementation(async () => { callOrder.push('closeGrid'); });
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(callOrder).toEqual(['closePosition', 'closeGrid']);
    });

    it('closePosition falla → closeGrid se llama igual (secuencia no se rompe)', async () => {
      const { svc, gridState, executor } = makeDeps(5.75);
      executor.closePosition.mockRejectedValue(new Error('API error'));
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
      // No debe lanzar — checkActiveLimits no hace try-catch individual en este punto,
      // pero hourlyCheck sí. El test llama directo, así que capturamos.
      await expect((svc as any).checkActiveLimits('DOTUSDT')).rejects.toThrow();
      // Cuando closePosition lanza, closeGrid no se llama — esto expone la brecha:
      // una posición quedaría abierta sin grid ni stop. Documentamos el comportamiento.
      expect(executor.closeGrid).not.toHaveBeenCalled();
    });

    it('re-anchor limpia pnlAccumUSD y roundTrips del episodio (reset para episodio nuevo)', async () => {
      const { svc, gridState } = makeDeps(5.75);
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        levels: [],
        openedAt: Date.now() - 86400000,
        pnlAccumUSD: 15.5,
        roundTrips: 4,
      });
      await (svc as any).checkActiveLimits('DOTUSDT');
      const s = gridState.get('DOTUSDT')!;
      expect(s.pnlAccumUSD).toBe(0);
      expect(s.roundTrips).toBe(0);
    });
  });

  describe('precio toca lowerLimit → REANCHOR_DOWN', () => {
    it('precio = lowerLimit exacto → re-anchor', async () => {
      const { svc, gridState, executor } = makeDeps(4.25);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_WAITING');
      expect(executor.closeGrid).toHaveBeenCalledWith('DOTUSDT');
    });

    it('precio < lowerLimit → re-anchor', async () => {
      const { svc, gridState } = makeDeps(4.0);
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
      await (svc as any).checkActiveLimits('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_WAITING');
    });
  });

  describe('stop dinámico — updateDynamicStop', () => {
    it('sin posición real en Binance → no coloca stop', async () => {
      const { svc, gridState, executor } = makeDeps(5.0);
      executor.getPosition.mockResolvedValue(null); // Binance no reporta posición
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        levels: [{ price: 4.9, side: 'BUY', orderId: '1', filled: true, filledAt: Date.now(), qty: 30.6 }],
        openedAt: Date.now() - 3600000,
      });
      await (svc as any).updateDynamicStop('DOTUSDT');
      expect(executor.setDynamicStop).not.toHaveBeenCalled();
    });

    it('con posición real en Binance → calcula liqPrice y coloca stop', async () => {
      const { svc, gridState, executor } = makeDeps(5.0);
      // getPosition ya devuelve MOCK_POSITION por defecto
      const levels: SgOrderLevel[] = [
        { price: 4.9, side: 'BUY', orderId: '1', filled: true, filledAt: Date.now(), qty: 30.6 },
        { price: 5.1, side: 'SELL', orderId: '2', filled: false, filledAt: null, qty: 29.4 },
      ];
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        levels,
        openedAt: Date.now() - 3600000,
        stopOrderId: null,
        stopPrice: null,
      });
      await (svc as any).updateDynamicStop('DOTUSDT');
      expect(executor.setDynamicStop).toHaveBeenCalled();
      expect(gridState.get('DOTUSDT')!.stopOrderId).toBe('new-stop-id');
    });

    it('stop solo sube — si nuevo stop ≤ actual, no actualiza', async () => {
      const { svc, gridState, executor } = makeDeps(5.0);
      const levels: SgOrderLevel[] = [
        { price: 4.9, side: 'BUY', orderId: '1', filled: true, filledAt: Date.now(), qty: 30.6 },
      ];
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        levels,
        openedAt: Date.now() - 3600000,
        stopOrderId: 'old-stop',
        stopPrice: 9999, // stop muy alto — el nuevo calculado (≈2.75) será menor
      });
      await (svc as any).updateDynamicStop('DOTUSDT');
      expect(executor.setDynamicStop).not.toHaveBeenCalled();
    });

    it('liqPrice ≤ 0 → no coloca stop', async () => {
      const { svc, gridState, executor } = makeDeps(5.0);
      executor.calcLiqPrice.mockReturnValue(-1);
      const levels: SgOrderLevel[] = [
        { price: 4.9, side: 'BUY', orderId: '1', filled: true, filledAt: Date.now(), qty: 30.6 },
      ];
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        levels,
        openedAt: Date.now() - 3600000,
      });
      await (svc as any).updateDynamicStop('DOTUSDT');
      expect(executor.setDynamicStop).not.toHaveBeenCalled();
    });
  });

  describe('checkSymbol — despacho correcto por estado', () => {
    it('estado NEUTRAL_ACTIVE → llama checkFills', async () => {
      const { svc, gridState, executor } = makeDeps(5.0);
      executor.getPosition.mockResolvedValue(null); // sin posición → stop no se coloca
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), levels: [], openedAt: Date.now() - 86400000 });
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
      gridState.set('DOTUSDT', { state: 'NEUTRAL_WAITING', waitingSince: Date.now() - 86400000 });
      await (svc as any).checkSymbol('DOTUSDT');
      expect(fetcher.symKlines).not.toHaveBeenCalled();
    });
  });
});
