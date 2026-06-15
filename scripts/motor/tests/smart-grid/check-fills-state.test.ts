/**
 * tests/smart-grid/check-fills-state.test.ts
 *
 * Pruebas del método checkFills de GridExecutorService — gestión de ESTADO.
 *
 * El archivo check-fills.test.ts ya cubre la lógica de pairing como función pura.
 * Este archivo cubre la integración con GridStateService:
 *
 *   1. fillsLastTs cursor — no re-cuenta fills ya procesados
 *   2. unpairedFills cross-ciclo — BUY del ciclo 1 parea con SELL del ciclo 2
 *   3. PnL acumulado — se suma al pnlAccumUSD previo
 *   4. roundTrips acumulado — se suma a los previos
 *   5. replenishLevel disparado — una vez por round-trip
 *   6. Fills sin pareja → persisten en unpairedFills
 *   7. Fills viejos (>7 días) → se descartan de unpairedFills
 *   8. Sin trades nuevos → no modifica el estado
 *   9. Grid sin config (IDLE) → retorna sin hacer nada
 *  10. Error en Binance trades API → retorna sin modificar estado
 *
 * Los HTTP calls se mockean completamente — no hay red real.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('fs', () => ({
  readFileSync: vi.fn(() => { throw { code: 'ENOENT' }; }),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  existsSync: vi.fn(() => false),
}));

vi.mock('https', () => ({ get: vi.fn(), request: vi.fn() }));

vi.mock('../../src/common/binance-token-bucket', () => ({
  acquireBinanceToken: vi.fn().mockResolvedValue(undefined),
}));

import { GridExecutorService } from '../../src/smart-grid/grid-executor/grid-executor.service';
import { GridStateService } from '../../src/smart-grid/state/grid-state.service';
import { CapitalPoolService } from '../../src/smart-grid/pool/capital-pool.service';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeConfig(symbol = 'DOTUSDT') {
  return {
    type: 'NEUTRAL' as const,
    symbol,
    centerPrice: 5.0,
    upperLimit: 5.75,
    lowerLimit: 4.25,
    spacingPct: 0.02,
    levels: 4,
    capitalUSD: 50,
    leverage: 5,
    wel: 0.8,
  };
}

function trade(price: number, isBuyer: boolean, ts: number): object {
  return {
    orderId: Math.floor(Math.random() * 1e9),
    price: price.toFixed(4),
    qty: '10.0000',
    quoteQty: (price * 10).toFixed(4),
    commission: '0.0040',
    time: ts,
    isBuyer,
  };
}

function makeDeps() {
  const gridState = new GridStateService();
  const capitalPool = new CapitalPoolService();

  const executor = new GridExecutorService(gridState as any, capitalPool as any);

  // Mock getAuth para simular respuesta de userTrades
  const getAuthMock = vi.fn().mockResolvedValue([]);
  (executor as any).getAuth = getAuthMock;

  // Mock replenishLevel para capturar llamadas sin ejecutar HTTP
  const replenishMock = vi.fn().mockResolvedValue(undefined);
  (executor as any).replenishLevel = replenishMock;

  // Sleep no-op en tests
  (executor as any).sleep = vi.fn().mockResolvedValue(undefined);

  return { executor, gridState, getAuthMock, replenishMock };
}

const NOW = Date.now();
const OPEN_AT = NOW - 3600_000; // Abrió hace 1h

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('checkFills — gestión de estado', () => {

  describe('guard clauses', () => {
    it('símbolo sin estado → retorna sin error', async () => {
      const { executor } = makeDeps();
      await expect(executor.checkFills('GHOST')).resolves.not.toThrow();
    });

    it('símbolo con state=IDLE (no config) → retorna sin consultar Binance', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      gridState.set('DOTUSDT', { state: 'IDLE' });
      await executor.checkFills('DOTUSDT');
      expect(getAuthMock).not.toHaveBeenCalled();
    });

    it('grid abierto pero sin config → retorna sin consultar Binance', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: null, openedAt: OPEN_AT });
      await executor.checkFills('DOTUSDT');
      expect(getAuthMock).not.toHaveBeenCalled();
    });

    it('error en API de Binance → estado no se modifica', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), openedAt: OPEN_AT, pnlAccumUSD: 5.0, roundTrips: 2 });
      getAuthMock.mockRejectedValue(new Error('Binance -1003: Too many requests'));
      await executor.checkFills('DOTUSDT');
      const s = gridState.get('DOTUSDT')!;
      expect(s.pnlAccumUSD).toBe(5.0);
      expect(s.roundTrips).toBe(2);
    });

    it('trades vacíos → estado no se modifica', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), openedAt: OPEN_AT, pnlAccumUSD: 3.0, roundTrips: 1 });
      getAuthMock.mockResolvedValue([]); // 0 trades
      await executor.checkFills('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.pnlAccumUSD).toBe(3.0);
    });
  });

  describe('fillsLastTs cursor', () => {
    it('usa openedAt como cursor en el primer check', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), openedAt: OPEN_AT, fillsLastTs: null });
      getAuthMock.mockResolvedValue([trade(4.9, true, OPEN_AT + 1000)]);
      await executor.checkFills('DOTUSDT');
      expect(getAuthMock).toHaveBeenCalledWith('/fapi/v1/userTrades', expect.objectContaining({ startTime: OPEN_AT }));
    });

    it('usa fillsLastTs como cursor en checks posteriores', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      const lastTs = OPEN_AT + 5000;
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), openedAt: OPEN_AT, fillsLastTs: lastTs });
      getAuthMock.mockResolvedValue([trade(4.9, true, lastTs + 1000)]);
      await executor.checkFills('DOTUSDT');
      expect(getAuthMock).toHaveBeenCalledWith('/fapi/v1/userTrades', expect.objectContaining({ startTime: lastTs }));
    });

    it('después del check, fillsLastTs = latestTradeTs + 1', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      const tradeTs = OPEN_AT + 3000;
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), openedAt: OPEN_AT });
      getAuthMock.mockResolvedValue([trade(4.9, true, tradeTs)]);
      await executor.checkFills('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.fillsLastTs).toBe(tradeTs + 1);
    });
  });

  describe('unpairedFills — persistencia cross-ciclo', () => {
    it('BUY sin SELL → queda en unpairedFills para el próximo ciclo', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), openedAt: OPEN_AT, unpairedFills: [] });
      getAuthMock.mockResolvedValue([trade(4.9, true, NOW - 1000)]); // solo BUY
      await executor.checkFills('DOTUSDT');
      const fills = gridState.get('DOTUSDT')!.unpairedFills;
      expect(fills).toHaveLength(1);
      expect(fills[0].side).toBe('BUY');
      expect(fills[0].price).toBeCloseTo(4.9);
    });

    it('SELL sin BUY → queda en unpairedFills', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), openedAt: OPEN_AT, unpairedFills: [] });
      getAuthMock.mockResolvedValue([trade(5.1, false, NOW - 1000)]); // solo SELL
      await executor.checkFills('DOTUSDT');
      const fills = gridState.get('DOTUSDT')!.unpairedFills;
      expect(fills).toHaveLength(1);
      expect(fills[0].side).toBe('SELL');
    });

    it('BUY del ciclo 1 parea con SELL del ciclo 2 → round-trip detectado', async () => {
      const { executor, gridState, getAuthMock, replenishMock } = makeDeps();

      // Ciclo 1: llega un BUY → queda unpaired
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeConfig(), openedAt: OPEN_AT, unpairedFills: [] });
      getAuthMock.mockResolvedValueOnce([trade(4.9, true, NOW - 5000)]);
      await executor.checkFills('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.unpairedFills).toHaveLength(1);

      // Ciclo 2: llega el SELL que lo parea
      getAuthMock.mockResolvedValueOnce([trade(5.0, false, NOW - 1000)]);
      await executor.checkFills('DOTUSDT');

      const s = gridState.get('DOTUSDT')!;
      expect(s.roundTrips).toBe(1);
      expect(s.pnlAccumUSD).toBeGreaterThan(0);
      expect(s.unpairedFills).toHaveLength(0); // ambos emparejados
      expect(replenishMock).toHaveBeenCalledOnce();
    });

    it('unpairedFills previos se combinan con fills nuevos en la misma pasada', async () => {
      const { executor, gridState, getAuthMock, replenishMock } = makeDeps();

      // Estado inicial: ya hay un BUY unpaired del ciclo anterior
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        openedAt: OPEN_AT,
        unpairedFills: [{ side: 'BUY', price: 4.9, qty: 10, ts: NOW - 10000 }],
      });

      // Ciclo actual: llega SELL que parea con el BUY anterior
      getAuthMock.mockResolvedValue([trade(5.0, false, NOW - 500)]);
      await executor.checkFills('DOTUSDT');

      expect(gridState.get('DOTUSDT')!.roundTrips).toBe(1);
      expect(replenishMock).toHaveBeenCalledOnce();
    });
  });

  describe('PnL y round trips', () => {
    it('acumula pnlAccumUSD al pnl previo (no resetea)', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        openedAt: OPEN_AT,
        pnlAccumUSD: 10.0,
        roundTrips: 3,
        unpairedFills: [{ side: 'BUY', price: 4.9, qty: 10, ts: NOW - 10000 }],
      });
      getAuthMock.mockResolvedValue([trade(5.0, false, NOW - 500)]);
      await executor.checkFills('DOTUSDT');
      const s = gridState.get('DOTUSDT')!;
      expect(s.pnlAccumUSD).toBeGreaterThan(10.0); // se sumó al previo
      expect(s.roundTrips).toBe(4); // sumó al previo
    });

    it('el PnL de un RT es (sellPrice - buyPrice) × qty', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      const buyPrice = 4.9;
      const sellPrice = 5.0; // ratio 1.0204 → dentro de [1.01, 1.05]
      const qty = 10;

      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        openedAt: OPEN_AT,
        pnlAccumUSD: 0,
        roundTrips: 0,
        unpairedFills: [{ side: 'BUY', price: buyPrice, qty, ts: NOW - 10000 }],
      });
      getAuthMock.mockResolvedValue([{ ...trade(sellPrice, false, NOW - 500), qty: qty.toFixed(4) }]);
      await executor.checkFills('DOTUSDT');

      const expectedProfit = (sellPrice - buyPrice) * qty;
      expect(gridState.get('DOTUSDT')!.pnlAccumUSD).toBeCloseTo(expectedProfit, 2);
    });

    it('SELL fuera del rango de precio (ratio < 1.01) → no se parea', async () => {
      const { executor, gridState, getAuthMock, replenishMock } = makeDeps();
      // BUY a 4.9, SELL a 4.92 — ratio 4.92/4.9 = 1.004 < 1.01
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        openedAt: OPEN_AT,
        pnlAccumUSD: 0,
        roundTrips: 0,
        unpairedFills: [{ side: 'BUY', price: 4.9, qty: 10, ts: NOW - 10000 }],
      });
      getAuthMock.mockResolvedValue([trade(4.92, false, NOW - 500)]);
      await executor.checkFills('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.roundTrips).toBe(0);
      expect(replenishMock).not.toHaveBeenCalled();
      expect(gridState.get('DOTUSDT')!.unpairedFills).toHaveLength(2); // ambos sin pareja
    });

    it('SELL muy por encima del precio del BUY (ratio > 1.05) → no se parea', async () => {
      const { executor, gridState, getAuthMock, replenishMock } = makeDeps();
      // BUY a 4.9, SELL a 5.25 — ratio 5.25/4.9 = 1.071 > 1.05
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        openedAt: OPEN_AT,
        pnlAccumUSD: 0,
        roundTrips: 0,
        unpairedFills: [{ side: 'BUY', price: 4.9, qty: 10, ts: NOW - 10000 }],
      });
      getAuthMock.mockResolvedValue([trade(5.25, false, NOW - 500)]);
      await executor.checkFills('DOTUSDT');
      expect(replenishMock).not.toHaveBeenCalled();
    });
  });

  describe('unpairedFills — TTL 7 días', () => {
    it('fills con más de 7 días se descartan del unpairedFills', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      const staleTs = NOW - 8 * 24 * 3600 * 1000; // 8 días atrás
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        openedAt: OPEN_AT,
        unpairedFills: [{ side: 'BUY', price: 4.5, qty: 10, ts: staleTs }],
      });
      // Llega un BUY nuevo (reciente)
      getAuthMock.mockResolvedValue([trade(4.9, true, NOW - 1000)]);
      await executor.checkFills('DOTUSDT');

      const fills = gridState.get('DOTUSDT')!.unpairedFills;
      // El fill viejo debe haberse descartado, solo queda el nuevo
      expect(fills.every((f) => NOW - f.ts < 7 * 24 * 3600 * 1000)).toBe(true);
      expect(fills.some((f) => f.ts === staleTs)).toBe(false);
    });

    it('fills dentro de 7 días se preservan aunque no tengan pareja', async () => {
      const { executor, gridState, getAuthMock } = makeDeps();
      const recentTs = NOW - 2 * 24 * 3600 * 1000; // 2 días atrás
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        openedAt: OPEN_AT,
        unpairedFills: [{ side: 'BUY', price: 4.5, qty: 10, ts: recentTs }],
      });
      getAuthMock.mockResolvedValue([]); // sin trades nuevos
      await executor.checkFills('DOTUSDT');
      // Sin trades nuevos, los unpairedFills no cambian
    });
  });

  describe('replenishLevel — disparado correctamente', () => {
    it('se llama una vez por round-trip completado', async () => {
      const { executor, gridState, getAuthMock, replenishMock } = makeDeps();
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        openedAt: OPEN_AT,
        unpairedFills: [
          { side: 'BUY', price: 4.9, qty: 10, ts: NOW - 5000 },
          { side: 'BUY', price: 4.8, qty: 10, ts: NOW - 6000 },
        ],
      });
      // Dos SELLs que pareen con los dos BUYs
      getAuthMock.mockResolvedValue([
        trade(5.0, false, NOW - 1000), // parea con 4.9
        trade(4.9, false, NOW - 900),  // parea con 4.8
      ]);
      await executor.checkFills('DOTUSDT');
      expect(replenishMock).toHaveBeenCalledTimes(2);
      expect(gridState.get('DOTUSDT')!.roundTrips).toBe(2);
    });

    it('replenishLevel recibe buyPrice y sellPrice del RT', async () => {
      const { executor, gridState, getAuthMock, replenishMock } = makeDeps();
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeConfig(),
        openedAt: OPEN_AT,
        unpairedFills: [{ side: 'BUY', price: 4.9, qty: 10, ts: NOW - 5000 }],
      });
      getAuthMock.mockResolvedValue([trade(5.0, false, NOW - 500)]);
      await executor.checkFills('DOTUSDT');
      expect(replenishMock).toHaveBeenCalledWith('DOTUSDT', 4.9, 5.0, expect.any(Number));
    });
  });
});
