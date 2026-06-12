/**
 * tests/smart-grid/grid-builder.test.ts
 *
 * Unit tests para GridBuilderService.
 * Valida: sizing WEL correcto (con leverage), límites, niveles simétricos.
 *
 * Bug histórico: la fórmula usaba capitalUSD × wel (sin leverage),
 * lo que bloqueaba fills después de ~3 BUYs en lugar de permitir 8+.
 * Corregido: capitalUSD × leverage × wel.
 */

import { describe, it, expect } from 'vitest';
import { GridBuilderService } from '../../src/smart-grid/grid-builder/grid-builder.service';
import type { SgRegimeSnapshot } from '../../src/smart-grid/smart-grid.types';

function makeSnapshot(price: number): SgRegimeSnapshot {
  return {
    symbol: 'DOTUSDT',
    regime: 'LATERAL',
    trendDir: null,
    adx: 15,
    diP: 20,
    diN: 15,
    ci: 65,
    s1: 'NEUTRAL',
    sma50: price * 0.95,
    price,
    ts: Date.now(),
  };
}

describe('GridBuilderService — buildNeutral', () => {
  const builder = new GridBuilderService();
  const price = 5.0;
  const atr = 0.2; // ATR 4% = $0.20 sobre $5.00
  const result = builder.buildNeutral(makeSnapshot(price), atr);

  it('retorna resultado válido', () => {
    expect(result).not.toBeNull();
  });

  it('config.type = NEUTRAL', () => {
    expect(result!.config.type).toBe('NEUTRAL');
  });

  it('upperLimit > centerPrice > lowerLimit', () => {
    const { centerPrice, upperLimit, lowerLimit } = result!.config;
    expect(upperLimit).toBeGreaterThan(centerPrice);
    expect(lowerLimit).toBeLessThan(centerPrice);
  });

  it('rango simétrico: ±ATR×5×0.80/2', () => {
    const { centerPrice, upperLimit, lowerLimit } = result!.config;
    const halfRange = (atr * 5 * 0.8) / 2;
    expect(upperLimit).toBeCloseTo(centerPrice + halfRange, 4);
    expect(lowerLimit).toBeCloseTo(centerPrice - halfRange, 4);
  });

  it('número de BUYs = número de SELLs (simétrico)', () => {
    const buys  = result!.levels.filter((l) => l.side === 'BUY');
    const sells = result!.levels.filter((l) => l.side === 'SELL');
    expect(buys.length).toBeGreaterThan(0);
    expect(sells.length).toBe(buys.length);
  });

  it('notional total BUYs = capitalUSD × leverage × wel (no sin leverage)', () => {
    // Corrección del bug: debe usar leverage en el sizing
    // Sin bug: $150 × 0.80 = $120 (demasiado poco, bloquea a los 3 fills)
    // Con fix:  $150 × 5 × 0.80 = $600 (correcto, permite 8+ fills)
    const { levels, config } = result!;
    const totalNotional = levels
      .filter((l) => l.side === 'BUY')
      .reduce((s, l) => s + l.qty * l.price, 0);
    const expected = config.capitalUSD * config.leverage * config.wel;
    expect(totalNotional).toBeCloseTo(expected, 0);
  });

  it('todos los BUYs por debajo del centro', () => {
    const { levels, config } = result!;
    for (const lv of levels.filter((l) => l.side === 'BUY')) {
      expect(lv.price).toBeLessThan(config.centerPrice);
    }
  });

  it('todos los SELLs por encima del centro', () => {
    const { levels, config } = result!;
    for (const lv of levels.filter((l) => l.side === 'SELL')) {
      expect(lv.price).toBeGreaterThan(config.centerPrice);
    }
  });

  it('todos los niveles tienen orderId null (no enviados aún)', () => {
    for (const lv of result!.levels) {
      expect(lv.orderId).toBeNull();
      expect(lv.filled).toBe(false);
    }
  });
});

describe('GridBuilderService — buildTrending LONG', () => {
  const builder = new GridBuilderService();
  const snapshot: SgRegimeSnapshot = {
    ...makeSnapshot(5.0),
    regime: 'TRENDING',
    trendDir: 'LONG',
  };
  const result = builder.buildTrending(snapshot, 0.2);

  it('retorna resultado válido', () => {
    expect(result).not.toBeNull();
  });

  it('config.type = LONG', () => {
    expect(result!.config.type).toBe('LONG');
  });

  it('solo BUYs — sin SELLs iniciales en grid LONG', () => {
    const sells = result!.levels.filter((l) => l.side === 'SELL');
    expect(sells.length).toBe(0);
  });

  it('todos los BUYs por debajo del centro (comprar en el pull-back)', () => {
    for (const lv of result!.levels) {
      expect(lv.price).toBeLessThan(result!.config.centerPrice);
    }
  });
});

describe('GridBuilderService — buildTrending sin trendDir', () => {
  it('retorna null si snapshot no tiene trendDir', () => {
    const builder = new GridBuilderService();
    const snapshot = makeSnapshot(5.0); // trendDir: null
    expect(builder.buildTrending(snapshot, 0.2)).toBeNull();
  });
});
