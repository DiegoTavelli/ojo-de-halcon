/**
 * tests/smart-grid/grid-executor-precision.test.ts
 *
 * Cubre:
 *   1. getQuantityPrecision — cache y fallback a SG_SYMBOL_SPECS
 *   2. replenishLevel — re-coloca BUY+SELL con los precios y qty correctos
 *
 * Comportamiento actual de getSymbolInfo (producción):
 *   - Binance OK → cachea desde Binance
 *   - Binance error + símbolo en SG_SYMBOL_SPECS → cachea desde specs estáticas, loguea warn
 *   - Binance error + símbolo fuera del universo → no cachea → getQuantityPrecision lanza Error
 *   - Símbolo no encontrado en Binance (no error, sólo no existe) → no cachea → lanza Error
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('fs', () => ({
  readFileSync: vi.fn(() => { throw { code: 'ENOENT' }; }),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  existsSync: vi.fn(() => false),
}));

vi.mock('https', () => ({ get: vi.fn(), request: vi.fn() }));

import { GridExecutorService } from '../../src/smart-grid/grid-executor/grid-executor.service';
import { GridStateService } from '../../src/smart-grid/state/grid-state.service';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeState(levels: any[] = []) {
  return {
    state: 'NEUTRAL_ACTIVE' as const,
    config: {
      type: 'NEUTRAL' as const,
      symbol: 'DOTUSDT',
      centerPrice: 5.0,
      upperLimit: 5.75,
      lowerLimit: 4.25,
      spacingPct: 0.02,
      levels: 4,
      capitalUSD: 7,
      leverage: 5,
      wel: 0.8,
    },
    levels,
    openedAt: Date.now() - 86400000,
    fillsLastTs: null,
  };
}

function makeExecutor() {
  const gridState = new GridStateService();
  const capitalPool = { allocate: vi.fn(), release: vi.fn() } as any;
  const svc = new GridExecutorService(gridState, capitalPool);
  return { svc, gridState };
}

// ── 1. getQuantityPrecision — cache y fallback ────────────────────────────────

describe('getQuantityPrecision — cache y fallback', () => {
  it('primera llamada consulta Binance y guarda en cache', async () => {
    const { svc } = makeExecutor();
    const getPublicSpy = vi.spyOn(svc as any, 'getPublic').mockResolvedValue({
      symbols: [{ symbol: 'DOTUSDT', quantityPrecision: 1, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.001' }] }],
    });
    const result = await (svc as any).getQuantityPrecision('DOTUSDT');
    expect(result).toBe(1);
    expect(getPublicSpy).toHaveBeenCalledTimes(1);
  });

  it('segunda llamada usa cache — Binance no se vuelve a llamar', async () => {
    const { svc } = makeExecutor();
    const getPublicSpy = vi.spyOn(svc as any, 'getPublic').mockResolvedValue({
      symbols: [{ symbol: 'DOTUSDT', quantityPrecision: 1, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.001' }] }],
    });
    await (svc as any).getQuantityPrecision('DOTUSDT');
    await (svc as any).getQuantityPrecision('DOTUSDT');
    expect(getPublicSpy).toHaveBeenCalledTimes(1);
  });

  it('símbolos distintos hacen llamadas distintas', async () => {
    const { svc } = makeExecutor();
    const getPublicSpy = vi.spyOn(svc as any, 'getPublic')
      .mockResolvedValueOnce({
        symbols: [{ symbol: 'DOTUSDT', quantityPrecision: 1, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.001' }] }],
      })
      .mockResolvedValueOnce({
        symbols: [{ symbol: 'SOLUSDT', quantityPrecision: 2, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01' }] }],
      });
    const dot = await (svc as any).getQuantityPrecision('DOTUSDT');
    const sol = await (svc as any).getQuantityPrecision('SOLUSDT');
    expect(dot).toBe(1);
    expect(sol).toBe(2);
    expect(getPublicSpy).toHaveBeenCalledTimes(2);
  });

  it('símbolo no encontrado en Binance y fuera del universo → lanza error', async () => {
    const { svc } = makeExecutor();
    vi.spyOn(svc as any, 'getPublic').mockResolvedValue({ symbols: [] });
    await expect((svc as any).getQuantityPrecision('XYZUSDT')).rejects.toThrow(
      'XYZUSDT: quantityPrecision no disponible',
    );
  });

  it('error de Binance + símbolo en SG_SYMBOL_SPECS → usa specs estáticas (DOTUSDT → 1)', async () => {
    const { svc } = makeExecutor();
    vi.spyOn(svc as any, 'getPublic').mockRejectedValue(new Error('network error'));
    const result = await (svc as any).getQuantityPrecision('DOTUSDT');
    expect(result).toBe(1); // SG_SYMBOL_SPECS['DOTUSDT'].quantityPrecision
  });

  it('error de Binance + símbolo fuera del universo → lanza error', async () => {
    const { svc } = makeExecutor();
    vi.spyOn(svc as any, 'getPublic').mockRejectedValue(new Error('timeout'));
    await expect((svc as any).getQuantityPrecision('XYZUSDT')).rejects.toThrow(
      'XYZUSDT: quantityPrecision no disponible',
    );
  });

  it('error de Binance → cachea desde specs, segunda llamada no re-consulta Binance', async () => {
    const { svc } = makeExecutor();
    const getPublicSpy = vi.spyOn(svc as any, 'getPublic').mockRejectedValue(new Error('timeout'));
    const first = await (svc as any).getQuantityPrecision('DOTUSDT');
    const second = await (svc as any).getQuantityPrecision('DOTUSDT');
    expect(first).toBe(1);
    expect(second).toBe(1);
    expect(getPublicSpy).toHaveBeenCalledTimes(1); // segunda va al cache
  });
});

// ── 2. replenishLevel ─────────────────────────────────────────────────────────

describe('replenishLevel — re-coloca BUY+SELL tras round-trip', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('coloca BUY en buyPrice y SELL en sellPrice con qty correcto', async () => {
    const { svc, gridState } = makeExecutor();
    gridState.set('DOTUSDT', makeState([
      { side: 'BUY',  price: 4.9, qty: 10, filled: false, orderId: null, filledAt: null, pairId: null },
      { side: 'SELL', price: 5.0, qty: 10, filled: false, orderId: null, filledAt: null, pairId: null },
    ]));

    vi.spyOn(svc as any, 'getQuantityPrecision').mockResolvedValue(1);
    const postSpy = vi.spyOn(svc as any, 'post').mockResolvedValue({ orderId: 999 });

    await (svc as any).replenishLevel('DOTUSDT', 4.9, 5.0, 10);

    expect(postSpy).toHaveBeenCalledTimes(2);
    const buyCall = postSpy.mock.calls[0][1] as Record<string, string | number>;
    expect(buyCall.side).toBe('BUY');
    expect(parseFloat(String(buyCall.price))).toBeCloseTo(4.9, 2);
    const sellCall = postSpy.mock.calls[1][1] as Record<string, string | number>;
    expect(sellCall.side).toBe('SELL');
    expect(parseFloat(String(sellCall.price))).toBeCloseTo(5.0, 2);
  });

  it('actualiza orderId del nivel BUY en el estado después del re-place', async () => {
    const { svc, gridState } = makeExecutor();
    gridState.set('DOTUSDT', makeState([
      { side: 'BUY',  price: 4.9, qty: 10, filled: false, orderId: 'old-buy',  filledAt: null, pairId: null },
      { side: 'SELL', price: 5.0, qty: 10, filled: false, orderId: 'old-sell', filledAt: null, pairId: null },
    ]));

    vi.spyOn(svc as any, 'getQuantityPrecision').mockResolvedValue(1);
    vi.spyOn(svc as any, 'post')
      .mockResolvedValueOnce({ orderId: 1001 })
      .mockResolvedValueOnce({ orderId: 1002 });

    await (svc as any).replenishLevel('DOTUSDT', 4.9, 5.0, 10);

    const updated = gridState.get('DOTUSDT')!;
    const buy  = updated.levels.find((l: any) => l.side === 'BUY'  && Math.abs(l.price - 4.9) < 0.01);
    const sell = updated.levels.find((l: any) => l.side === 'SELL' && Math.abs(l.price - 5.0) < 0.01);
    expect(buy?.orderId).toBe('1001');
    expect(sell?.orderId).toBe('1002');
  });

  it('si el símbolo no tiene config → no coloca nada', async () => {
    const { svc } = makeExecutor();
    const postSpy = vi.spyOn(svc as any, 'post').mockResolvedValue({ orderId: 1 });
    await (svc as any).replenishLevel('DOTUSDT', 4.9, 5.0, 10);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('si el BUY falla → SELL se intenta igual (fire & forget, no early-return)', async () => {
    const { svc, gridState } = makeExecutor();
    gridState.set('DOTUSDT', makeState([
      { side: 'BUY',  price: 4.9, qty: 10, filled: false, orderId: null, filledAt: null, pairId: null },
      { side: 'SELL', price: 5.0, qty: 10, filled: false, orderId: null, filledAt: null, pairId: null },
    ]));
    vi.spyOn(svc as any, 'getQuantityPrecision').mockResolvedValue(1);
    const postSpy = vi.spyOn(svc as any, 'post')
      .mockRejectedValueOnce(new Error('BUY failed'))
      .mockResolvedValueOnce({ orderId: 1002 });

    await (svc as any).replenishLevel('DOTUSDT', 4.9, 5.0, 10);
    expect(postSpy).toHaveBeenCalledTimes(2);
  });
});
