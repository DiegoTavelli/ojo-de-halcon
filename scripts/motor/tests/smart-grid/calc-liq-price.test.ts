/**
 * tests/smart-grid/calc-liq-price.test.ts
 *
 * Unit tests para la fórmula de liquidación de Binance Isolated Margin (LONG).
 *
 * Fórmula:
 *   Liq = (totalQty × avgEntry − capitalUSD) / (totalQty × (1 − MMR))
 *
 * Casos validados manualmente contra la tabla del documento
 * docs/arquitectura/leverage-liquidacion/README.md:
 *   Capital $150 | Leverage 5x | Centro DOT $5.00 | MMR 0.40%
 */

import { describe, it, expect } from 'vitest';
import { GridExecutorService } from '../../src/smart-grid/grid-executor/grid-executor.service';

// Solo necesitamos el método calcLiqPrice — es puro, sin deps de NestJS
const calcLiqPrice = GridExecutorService.prototype.calcLiqPrice;

const MMR = 0.004;
const CAPITAL = 150;

describe('calcLiqPrice — Binance Isolated Margin LONG', () => {
  it('sin fills (totalQty = 0) → retorna 0', () => {
    expect(calcLiqPrice(0, 5.0, CAPITAL, MMR)).toBe(0);
  });

  it('1 fill pequeño — liqPrice negativo (posición sub-margined)', () => {
    // qty 15.63 × $4.80 = $75 notional, capital $150 → sobre-garantizado
    const liq = calcLiqPrice(15.63, 4.8, CAPITAL, MMR);
    expect(liq).toBeLessThan(0);
  });

  // Sizing producción: capital $150, leverage 5, WEL 0.80, 4 niveles → $150 notional/nivel
  // Level -2% ($4.90): qty = 150/4.90 ≈ 30.61 | Level -4% ($4.80): qty ≈ 31.25
  it('2 fills producción — liqPrice ≈ $2.43 (ya hay riesgo real)', () => {
    const qtyL1 = 150 / 4.9;
    const qtyL2 = 150 / 4.8;
    const totalQty = qtyL1 + qtyL2;
    const avgEntry = (qtyL1 * 4.9 + qtyL2 * 4.8) / totalQty;
    const liq = calcLiqPrice(totalQty, avgEntry, CAPITAL, MMR);
    expect(liq).toBeGreaterThan(2.0);
    expect(liq).toBeLessThan(3.0);
  });

  it('5 fills (piso del grid) — liqPrice ≈ $2.64, buffer 34% bajo piso $4.00', () => {
    // Valores del README: 5 fills acumulados, avgEntry $4.38
    const liq = calcLiqPrice(85.59, 4.38, CAPITAL, MMR);
    expect(liq).toBeGreaterThan(2.5);
    expect(liq).toBeLessThan(2.8);
  });

  it('stop a liqPrice × 1.10 queda por encima de liq y por debajo del piso', () => {
    const liq = calcLiqPrice(85.59, 4.38, CAPITAL, MMR);
    const stop = liq * 1.1;
    expect(stop).toBeGreaterThan(liq);
    expect(stop).toBeLessThan(4.0); // piso del grid en el ejemplo
  });

  it('capital muy alto → liqPrice negativo (posición muy segura)', () => {
    expect(calcLiqPrice(10, 5.0, 10000, MMR)).toBeLessThan(0);
  });
});
