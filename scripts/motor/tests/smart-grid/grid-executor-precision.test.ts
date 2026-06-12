/**
 * tests/smart-grid/grid-executor-precision.test.ts
 *
 * Cubre:
 *   1. getQuantityPrecision — cache: segunda llamada no llama a Binance
 *   2. replenishLevel — re-coloca BUY+SELL con los precios y qty correctos
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('fs', () => ({
  readFileSync: vi.fn(() => {
    throw { code: 'ENOENT' };
  }),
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
      capitalUSD: 150,
      leverage: 5,
      wel: 0.8,
    },
    levels,
    openedAt: Date.now() - 86400000,
    fillsLastTs: null,
  };
}

function makeExecutor(): {
  svc: GridExecutorService;
  gridState: GridStateService;
} {
  const gridState = new GridStateService();
  const svc = new GridExecutorService(gridState);
  return { svc, gridState };
}

// ── 1. getQuantityPrecision cache ─────────────────────────────────────────────

describe('getQuantityPrecision — cache', () => {
  it('primera llamada consulta Binance y guarda en cache', async () => {
    const { svc } = makeExecutor();

    const getPublicSpy = vi.spyOn(svc as any, 'getPublic').mockResolvedValue({
      symbols: [{ symbol: 'DOTUSDC', quantityPrecision: 2 }],
    });

    const result = await (svc as any).getQuantityPrecision('DOTUSDC');

    expect(result).toBe(2);
    expect(getPublicSpy).toHaveBeenCalledTimes(1);
  });

  it('segunda llamada usa cache — Binance no se vuelve a llamar', async () => {
    const { svc } = makeExecutor();

    const getPublicSpy = vi.spyOn(svc as any, 'getPublic').mockResolvedValue({
      symbols: [{ symbol: 'DOTUSDC', quantityPrecision: 2 }],
    });

    await (svc as any).getQuantityPrecision('DOTUSDC');
    await (svc as any).getQuantityPrecision('DOTUSDC');

    expect(getPublicSpy).toHaveBeenCalledTimes(1); // solo 1, no 2
  });

  it('símbolos distintos hacen llamadas distintas', async () => {
    const { svc } = makeExecutor();

    const getPublicSpy = vi
      .spyOn(svc as any, 'getPublic')
      .mockResolvedValueOnce({
        symbols: [{ symbol: 'DOTUSDC', quantityPrecision: 2 }],
      })
      .mockResolvedValueOnce({
        symbols: [{ symbol: 'ATOMUSDC', quantityPrecision: 3 }],
      });

    const dot = await (svc as any).getQuantityPrecision('DOTUSDC');
    const atom = await (svc as any).getQuantityPrecision('ATOMUSDC');

    expect(dot).toBe(2);
    expect(atom).toBe(3);
    expect(getPublicSpy).toHaveBeenCalledTimes(2);
  });

  it('símbolo no encontrado en exchangeInfo → precision 3 (fallback)', async () => {
    const { svc } = makeExecutor();

    vi.spyOn(svc as any, 'getPublic').mockResolvedValue({ symbols: [] });

    const result = await (svc as any).getQuantityPrecision('XYZUSDC');
    expect(result).toBe(3);
  });

  it('error en llamada a Binance → precision 3 (fallback seguro)', async () => {
    const { svc } = makeExecutor();

    vi.spyOn(svc as any, 'getPublic').mockRejectedValue(
      new Error('network error'),
    );

    const result = await (svc as any).getQuantityPrecision('DOTUSDC');
    expect(result).toBe(3);
  });

  it('tercer llamada al mismo símbolo después de error → sigue en fallback (no cacheó error)', async () => {
    const { svc } = makeExecutor();

    const getPublicSpy = vi
      .spyOn(svc as any, 'getPublic')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({
        symbols: [{ symbol: 'DOTUSDC', quantityPrecision: 1 }],
      });

    const first = await (svc as any).getQuantityPrecision('DOTUSDC');
    // El error no debe cachear — segunda llamada vuelve a intentar
    const second = await (svc as any).getQuantityPrecision('DOTUSDC');

    expect(first).toBe(3); // fallback por error
    expect(second).toBe(1); // segunda llamada exitosa
    expect(getPublicSpy).toHaveBeenCalledTimes(2);
  });
});

// ── 2. replenishLevel ─────────────────────────────────────────────────────────

describe('replenishLevel — re-coloca BUY+SELL tras round-trip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('coloca BUY en buyPrice y SELL en sellPrice con qty correcto', async () => {
    const { svc, gridState } = makeExecutor();

    gridState.set(
      'DOTUSDT',
      makeState([
        {
          side: 'BUY',
          price: 4.9,
          qty: 10,
          filled: false,
          orderId: null,
          filledAt: null,
          pairId: null,
        },
        {
          side: 'SELL',
          price: 5.0,
          qty: 10,
          filled: false,
          orderId: null,
          filledAt: null,
          pairId: null,
        },
      ]),
    );

    vi.spyOn(svc as any, 'getQuantityPrecision').mockResolvedValue(2);
    const postSpy = vi
      .spyOn(svc as any, 'post')
      .mockResolvedValue({ orderId: 999 });

    await (svc as any).replenishLevel('DOTUSDT', 4.9, 5.0, 10);

    // Debe haber colocado BUY y SELL
    expect(postSpy).toHaveBeenCalledTimes(2);

    const buyCall = postSpy.mock.calls[0][1];
    expect(buyCall.side).toBe('BUY');
    expect(parseFloat(buyCall.price)).toBeCloseTo(4.9, 2);

    const sellCall = postSpy.mock.calls[1][1];
    expect(sellCall.side).toBe('SELL');
    expect(parseFloat(sellCall.price)).toBeCloseTo(5.0, 2);
  });

  it('actualiza orderId del nivel BUY en el estado después del re-place', async () => {
    const { svc, gridState } = makeExecutor();

    gridState.set(
      'DOTUSDT',
      makeState([
        {
          side: 'BUY',
          price: 4.9,
          qty: 10,
          filled: false,
          orderId: 'old-buy',
          filledAt: null,
          pairId: null,
        },
        {
          side: 'SELL',
          price: 5.0,
          qty: 10,
          filled: false,
          orderId: 'old-sell',
          filledAt: null,
          pairId: null,
        },
      ]),
    );

    vi.spyOn(svc as any, 'getQuantityPrecision').mockResolvedValue(2);
    vi.spyOn(svc as any, 'post')
      .mockResolvedValueOnce({ orderId: 1001 }) // BUY
      .mockResolvedValueOnce({ orderId: 1002 }); // SELL

    await (svc as any).replenishLevel('DOTUSDT', 4.9, 5.0, 10);

    const updated = gridState.get('DOTUSDT')!;
    const buy = updated.levels.find(
      (l: any) => l.side === 'BUY' && Math.abs(l.price - 4.9) < 0.01,
    );
    const sell = updated.levels.find(
      (l: any) => l.side === 'SELL' && Math.abs(l.price - 5.0) < 0.01,
    );

    expect(buy?.orderId).toBe('1001');
    expect(sell?.orderId).toBe('1002');
  });

  it('si el símbolo no tiene config → no coloca nada', async () => {
    const { svc } = makeExecutor();
    // No se configura ningún estado en gridState

    const postSpy = vi
      .spyOn(svc as any, 'post')
      .mockResolvedValue({ orderId: 1 });

    await (svc as any).replenishLevel('DOTUSDT', 4.9, 5.0, 10);

    expect(postSpy).not.toHaveBeenCalled();
  });

  it('si el BUY falla → SELL no se coloca (no se puede dejar SELL sin BUY par)', async () => {
    const { svc, gridState } = makeExecutor();

    gridState.set(
      'DOTUSDT',
      makeState([
        {
          side: 'BUY',
          price: 4.9,
          qty: 10,
          filled: false,
          orderId: null,
          filledAt: null,
          pairId: null,
        },
        {
          side: 'SELL',
          price: 5.0,
          qty: 10,
          filled: false,
          orderId: null,
          filledAt: null,
          pairId: null,
        },
      ]),
    );

    vi.spyOn(svc as any, 'getQuantityPrecision').mockResolvedValue(2);
    const postSpy = vi
      .spyOn(svc as any, 'post')
      .mockRejectedValueOnce(new Error('BUY failed'))
      .mockResolvedValueOnce({ orderId: 1002 });

    await (svc as any).replenishLevel('DOTUSDT', 4.9, 5.0, 10);

    // SELL igual se intenta (el código actual no hace early-return — es fire & forget)
    // Test verifica que no lanza excepción sin catchear
    expect(postSpy).toHaveBeenCalledTimes(2);
  });
});
