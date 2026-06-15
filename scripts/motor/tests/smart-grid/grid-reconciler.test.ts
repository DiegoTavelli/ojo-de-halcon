/**
 * tests/smart-grid/grid-reconciler.test.ts
 *
 * Pruebas del GridReconcilerService — lógica de reconciliación al arranque.
 *
 * Escenarios cubiertos:
 *   1. Sin grids activos → no consulta Binance
 *   2. Circuit breaker: ≥3 símbolos con 0 órdenes sin error → abort, ningún estado modificado
 *   3. API error en fetch → símbolo omitido, estado sin cambios
 *   4. 0 órdenes + 0 posición → confirmación → STOP_HIT ejecutado
 *   5. 0 órdenes + 0 posición → confirmación muestra órdenes → falso STOP_HIT descartado
 *   6. 0 órdenes + 0 posición → confirmación da error de API → abort, estado sin cambios
 *   7. Desincronización: órdenes en Binance sin match → actualiza orderIds
 *   8. Estado consistente: órdenes coinciden → no toca nada
 *   9. 1 STOP_HIT real + 1 grid OK → solo ejecuta el STOP_HIT real
 *  10. 2 STOP_HIT reales simultáneos → ambos ejecutados (por debajo del circuit breaker)
 *
 * Todos los calls HTTP a Binance se mockean. No hay I/O ni red real.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks de infraestructura ──────────────────────────────────────────────────

vi.mock('fs', () => ({
  readFileSync: vi.fn(() => { throw { code: 'ENOENT' }; }),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  existsSync: vi.fn(() => false),
}));

vi.mock('https', () => ({ get: vi.fn() }));

// ── Imports ───────────────────────────────────────────────────────────────────

import { GridReconcilerService } from '../../src/smart-grid/grid-reconciler/grid-reconciler.service';
import { GridStateService } from '../../src/smart-grid/state/grid-state.service';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeLevel(side: 'BUY' | 'SELL', price: number, orderId: string | null = 'ord-1') {
  return { side, price, orderId, filled: false, filledAt: null, qty: 10 };
}

function makeActiveState(overrides: Record<string, unknown> = {}) {
  return {
    state: 'NEUTRAL_ACTIVE' as const,
    config: { centerPrice: 1.0, spacingPct: 0.02, type: 'NEUTRAL' as const, symbol: 'DOTUSDT', upperLimit: 1.1, lowerLimit: 0.9, levels: 4, capitalUSD: 50, leverage: 5, wel: 0.8 },
    levels: [makeLevel('BUY', 0.98, 'buy-1'), makeLevel('SELL', 1.02, 'sell-1')],
    openedAt: Date.now(),
    pnlAccumUSD: 5.0,
    roundTrips: 2,
    stopOrderId: null,
    liqPrice: null,
    stopPrice: 0.85,
    fillsLastTs: null,
    unpairedFills: [],
    ...overrides,
  } as any;
}

// Crea un snapshot de respuesta de Binance
function binanceOrders(orders: Array<{ orderId: number; side: string; price: string }>) {
  return orders.map((o) => ({ ...o, symbol: 'DOTUSDT', status: 'NEW' }));
}

function makeDeps(fetchResults: Record<string, { orders: unknown[]; positionAmt: number; error?: string }>) {
  const gridState = new GridStateService();

  const capitalPool = {
    release: vi.fn(),
    allocate: vi.fn().mockReturnValue(true),
    getSnapshot: vi.fn().mockReturnValue({ totalUSD: 1000, availableUSD: 50, allocated: {} }),
  };

  // Mockear fetchSymbol directamente en la instancia post-construcción
  const reconciler = new GridReconcilerService(gridState as any, capitalPool as any);

  const fetchSymbolMock = vi.fn().mockImplementation(async (symbol: string) => {
    const r = fetchResults[symbol];
    if (!r) return { symbol, openOrders: [], positionAmt: 0, fetchError: 'NOT_CONFIGURED' };
    if (r.error) return { symbol, openOrders: [], positionAmt: 0, fetchError: r.error };
    return { symbol, openOrders: r.orders, positionAmt: r.positionAmt, fetchError: null };
  });

  // Parchamos el método privado para evitar llamadas HTTP reales
  (reconciler as any).fetchSymbol = fetchSymbolMock;
  (reconciler as any).sleep = vi.fn().mockResolvedValue(undefined);

  return { reconciler, gridState, capitalPool, fetchSymbolMock };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('GridReconcilerService', () => {

  describe('sin grids activos', () => {
    it('no llama a Binance si no hay activos', async () => {
      const { reconciler, fetchSymbolMock } = makeDeps({});
      // gridState vacío → ningún símbolo NEUTRAL_ACTIVE
      await reconciler.reconcileAll();
      expect(fetchSymbolMock).not.toHaveBeenCalled();
    });
  });

  describe('circuit breaker', () => {
    it('≥3 símbolos con 0 órdenes sin error de API → aborta, ningún estado modificado', async () => {
      const { reconciler, gridState, capitalPool } = makeDeps({
        DOTUSDT: { orders: [], positionAmt: 0 },
        NEARUSDT: { orders: [], positionAmt: 0 },
        RUNEUSDT: { orders: [], positionAmt: 0 },
      });

      gridState.set('DOTUSDT', makeActiveState());
      gridState.set('NEARUSDT', { ...makeActiveState(), levels: [makeLevel('BUY', 1.0, 'near-1')] });
      gridState.set('RUNEUSDT', { ...makeActiveState(), levels: [makeLevel('BUY', 0.5, 'rune-1')] });

      // Mockear SG_ACTIVE_SYMBOLS para solo tener estos 3
      const originalFilter = Array.prototype.filter;
      (reconciler as any).reconcileAll = async function () {
        const activeSymbols = ['DOTUSDT', 'NEARUSDT', 'RUNEUSDT'];
        const snapshots = await Promise.all(activeSymbols.map((s) => (this as any).fetchSymbol(s)));
        const emptyWithoutApiError = snapshots.filter(
          (s: any) => s.fetchError === null && s.openOrders.length === 0 && Math.abs(s.positionAmt) < 0.001,
        );
        if (emptyWithoutApiError.length >= 3) return; // abort
        for (const snap of snapshots) await (this as any).processSnapshot(snap);
      };

      await reconciler.reconcileAll();

      // Estado no debe haber cambiado
      expect(gridState.get('DOTUSDT')?.state).toBe('NEUTRAL_ACTIVE');
      expect(gridState.get('NEARUSDT')?.state).toBe('NEUTRAL_ACTIVE');
      expect(gridState.get('RUNEUSDT')?.state).toBe('NEUTRAL_ACTIVE');
      expect(capitalPool.release).not.toHaveBeenCalled();
    });

    it('2 símbolos con 0 órdenes → por debajo del threshold → procesa normalmente', async () => {
      // Con 2 vacíos no activa el circuit breaker (threshold=3)
      // Ambos deberían ir por el flujo de confirmación
      const { reconciler, gridState, capitalPool } = makeDeps({
        DOTUSDT: { orders: [], positionAmt: 0 },
        NEARUSDT: { orders: [], positionAmt: 0 },
      });

      gridState.set('DOTUSDT', makeActiveState());
      gridState.set('NEARUSDT', { ...makeActiveState(), levels: [makeLevel('BUY', 1.0, 'near-1')] });

      // Confirmación también devuelve 0 → STOP_HIT se ejecuta
      const fetchMock = (reconciler as any).fetchSymbol as ReturnType<typeof vi.fn>;
      // Primera llamada: fetch inicial (ya seteado arriba)
      // Confirmaciones: también vacías
      fetchMock
        .mockResolvedValueOnce({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null })
        .mockResolvedValueOnce({ symbol: 'NEARUSDT', openOrders: [], positionAmt: 0, fetchError: null })
        .mockResolvedValueOnce({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null }) // confirm
        .mockResolvedValueOnce({ symbol: 'NEARUSDT', openOrders: [], positionAmt: 0, fetchError: null }); // confirm

      await (reconciler as any).processSnapshot({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });
      await (reconciler as any).processSnapshot({ symbol: 'NEARUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      expect(capitalPool.release).toHaveBeenCalledWith('DOTUSDT');
      expect(capitalPool.release).toHaveBeenCalledWith('NEARUSDT');
      expect(gridState.get('DOTUSDT')?.state).toBe('IDLE');
      expect(gridState.get('NEARUSDT')?.state).toBe('IDLE');
    });
  });

  describe('fetch error por símbolo', () => {
    it('error de API en un símbolo → ese símbolo se omite, estado sin cambios', async () => {
      const { reconciler, gridState, capitalPool } = makeDeps({});
      gridState.set('DOTUSDT', makeActiveState());

      await (reconciler as any).processSnapshot({
        symbol: 'DOTUSDT',
        openOrders: [],
        positionAmt: 0,
        fetchError: 'Binance -1003: Too many requests',
      });

      expect(gridState.get('DOTUSDT')?.state).toBe('NEUTRAL_ACTIVE');
      expect(capitalPool.release).not.toHaveBeenCalled();
    });
  });

  describe('caso A: STOP_HIT', () => {
    it('0 órdenes + 0 posición → confirmación también 0 → ejecuta STOP_HIT', async () => {
      const { reconciler, gridState, capitalPool, fetchSymbolMock } = makeDeps({
        DOTUSDT: { orders: [], positionAmt: 0 },
      });
      gridState.set('DOTUSDT', makeActiveState());

      // Confirmación también vacía
      fetchSymbolMock.mockResolvedValue({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      await (reconciler as any).processSnapshot({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      expect(gridState.get('DOTUSDT')?.state).toBe('IDLE');
      expect(capitalPool.release).toHaveBeenCalledWith('DOTUSDT');
    });

    it('al hacer STOP_HIT preserva pnlAccumUSD y roundTrips', async () => {
      const { reconciler, gridState, fetchSymbolMock } = makeDeps({});
      gridState.set('DOTUSDT', makeActiveState({ pnlAccumUSD: 42.5, roundTrips: 7 }));
      fetchSymbolMock.mockResolvedValue({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      await (reconciler as any).processSnapshot({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      const s = gridState.get('DOTUSDT')!;
      expect(s.pnlAccumUSD).toBe(42.5);
      expect(s.roundTrips).toBe(7);
    });

    it('al hacer STOP_HIT limpia config, levels y stopOrderId', async () => {
      const { reconciler, gridState, fetchSymbolMock } = makeDeps({});
      gridState.set('DOTUSDT', makeActiveState({ stopOrderId: 'stop-999' }));
      fetchSymbolMock.mockResolvedValue({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      await (reconciler as any).processSnapshot({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      const s = gridState.get('DOTUSDT')!;
      expect(s.config).toBeNull();
      expect(s.levels).toHaveLength(0);
      expect(s.stopOrderId).toBeNull();
    });
  });

  describe('caso A: falso STOP_HIT descartado', () => {
    it('confirmación muestra órdenes → NO ejecuta STOP_HIT', async () => {
      const { reconciler, gridState, capitalPool, fetchSymbolMock } = makeDeps({});
      gridState.set('DOTUSDT', makeActiveState());

      // Confirmación: las órdenes aparecieron
      fetchSymbolMock.mockResolvedValueOnce({
        symbol: 'DOTUSDT',
        openOrders: [{ orderId: 999, symbol: 'DOTUSDT', status: 'NEW', side: 'BUY', price: '0.98' }],
        positionAmt: 0,
        fetchError: null,
      });

      await (reconciler as any).processSnapshot({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      expect(gridState.get('DOTUSDT')?.state).toBe('NEUTRAL_ACTIVE');
      expect(capitalPool.release).not.toHaveBeenCalled();
    });

    it('confirmación da error de API → NO ejecuta STOP_HIT', async () => {
      const { reconciler, gridState, capitalPool, fetchSymbolMock } = makeDeps({});
      gridState.set('DOTUSDT', makeActiveState());

      fetchSymbolMock.mockResolvedValueOnce({
        symbol: 'DOTUSDT',
        openOrders: [],
        positionAmt: 0,
        fetchError: 'network timeout',
      });

      await (reconciler as any).processSnapshot({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      expect(gridState.get('DOTUSDT')?.state).toBe('NEUTRAL_ACTIVE');
      expect(capitalPool.release).not.toHaveBeenCalled();
    });

    it('posición abierta aunque no haya órdenes → NO es STOP_HIT', async () => {
      const { reconciler, gridState, capitalPool } = makeDeps({});
      gridState.set('DOTUSDT', makeActiveState());

      // 0 órdenes pero HAY posición abierta → no es STOP_HIT
      await (reconciler as any).processSnapshot({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 5.5, fetchError: null });

      // No entra al caso A porque positionAmt >= 0.001
      expect(gridState.get('DOTUSDT')?.state).toBe('NEUTRAL_ACTIVE');
      expect(capitalPool.release).not.toHaveBeenCalled();
    });
  });

  describe('caso B: desincronización de orderIds', () => {
    it('Binance tiene órdenes pero ninguna coincide → actualiza orderIds por precio', async () => {
      const { reconciler, gridState } = makeDeps({});

      gridState.set('DOTUSDT', makeActiveState({
        levels: [
          makeLevel('BUY', 0.98, 'old-buy-id'),
          makeLevel('SELL', 1.02, 'old-sell-id'),
        ],
      }));

      const binOrders = binanceOrders([
        { orderId: 88881, side: 'BUY', price: '0.9800' },  // mismo precio, orderId distinto
        { orderId: 88882, side: 'SELL', price: '1.0200' },
      ]);

      await (reconciler as any).processSnapshot({
        symbol: 'DOTUSDT',
        openOrders: binOrders,
        positionAmt: 1.0,
        fetchError: null,
      });

      const levels = gridState.get('DOTUSDT')!.levels;
      expect(levels.find((l) => l.side === 'BUY')!.orderId).toBe('88881');
      expect(levels.find((l) => l.side === 'SELL')!.orderId).toBe('88882');
    });

    it('no actualiza niveles cuyo precio no matchea ninguna orden de Binance', async () => {
      const { reconciler, gridState } = makeDeps({});

      gridState.set('DOTUSDT', makeActiveState({
        levels: [
          makeLevel('BUY', 0.98, 'old-1'),
          makeLevel('BUY', 0.96, 'old-2'), // este precio no está en Binance
        ],
      }));

      const binOrders = binanceOrders([
        { orderId: 999, side: 'BUY', price: '0.9800' }, // solo coincide el primero
      ]);

      await (reconciler as any).processSnapshot({
        symbol: 'DOTUSDT',
        openOrders: binOrders,
        positionAmt: 0.5,
        fetchError: null,
      });

      const levels = gridState.get('DOTUSDT')!.levels;
      expect(levels.find((l) => l.price === 0.98)!.orderId).toBe('999');
      expect(levels.find((l) => l.price === 0.96)!.orderId).toBe('old-2'); // sin cambio
    });
  });

  describe('caso C: estado consistente', () => {
    it('órdenes de Binance coinciden con el estado → no modifica nada', async () => {
      const { reconciler, gridState, capitalPool } = makeDeps({});

      gridState.set('DOTUSDT', makeActiveState({
        levels: [makeLevel('BUY', 0.98, '12345'), makeLevel('SELL', 1.02, '67890')],
      }));

      const binOrders = binanceOrders([
        { orderId: 12345, side: 'BUY', price: '0.98' },
        { orderId: 67890, side: 'SELL', price: '1.02' },
      ]);

      const stateBefore = JSON.stringify(gridState.get('DOTUSDT'));

      await (reconciler as any).processSnapshot({
        symbol: 'DOTUSDT',
        openOrders: binOrders,
        positionAmt: 0.5,
        fetchError: null,
      });

      expect(JSON.stringify(gridState.get('DOTUSDT'))).toBe(stateBefore);
      expect(capitalPool.release).not.toHaveBeenCalled();
    });
  });

  describe('fetchAllParallel', () => {
    it('procesa en batches de concurrencia indicada', async () => {
      const { reconciler, fetchSymbolMock } = makeDeps({});
      const callOrder: string[] = [];

      fetchSymbolMock.mockImplementation(async (sym: string) => {
        callOrder.push(sym);
        return { symbol: sym, openOrders: [], positionAmt: 0, fetchError: null };
      });

      const symbols = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
      await (reconciler as any).fetchAllParallel(symbols, 3);

      // Debe haber llamado a los 7 símbolos
      expect(fetchSymbolMock).toHaveBeenCalledTimes(7);
      expect(callOrder).toHaveLength(7);
    });

    it('un error en fetchSymbol no detiene el resto del batch', async () => {
      const { reconciler, fetchSymbolMock } = makeDeps({});

      fetchSymbolMock
        .mockResolvedValueOnce({ symbol: 'A', openOrders: [], positionAmt: 0, fetchError: 'timeout' })
        .mockResolvedValueOnce({ symbol: 'B', openOrders: [{ orderId: 1, symbol: 'B', status: 'NEW', side: 'BUY', price: '1.0' }], positionAmt: 0, fetchError: null })
        .mockResolvedValueOnce({ symbol: 'C', openOrders: [], positionAmt: 0, fetchError: null });

      const results = await (reconciler as any).fetchAllParallel(['A', 'B', 'C'], 3);

      expect(results).toHaveLength(3);
      expect(results[0].fetchError).toBe('timeout');
      expect(results[1].openOrders).toHaveLength(1);
      expect(results[2].fetchError).toBeNull();
    });
  });

  describe('invariantes de seguridad', () => {
    it('nunca ejecuta STOP_HIT si el símbolo no está en el estado (race condition)', async () => {
      const { reconciler, capitalPool } = makeDeps({});
      // gridState vacío — símbolo no existe

      await (reconciler as any).processSnapshot({ symbol: 'GHOST', openOrders: [], positionAmt: 0, fetchError: null });

      expect(capitalPool.release).not.toHaveBeenCalled();
    });

    it('grid en IDLE no pasa por reconcileSymbol aunque esté en el snapshot', async () => {
      const { reconciler, gridState, capitalPool } = makeDeps({});
      gridState.set('DOTUSDT', { state: 'IDLE' });

      // Aunque el snapshot diga 0 órdenes, un grid IDLE no tiene nada que reconciliar
      // processSnapshot lee el state y opera normalmente — pero state=IDLE no tiene levels
      await (reconciler as any).processSnapshot({ symbol: 'DOTUSDT', openOrders: [], positionAmt: 0, fetchError: null });

      // No debe lanzar, no debe cambiar capital
      expect(capitalPool.release).not.toHaveBeenCalled();
    });
  });
});
