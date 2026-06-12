/**
 * tests/smart-grid/check-fills.test.ts
 *
 * Lógica de pairing BUY/SELL en checkFills (GridExecutorService).
 *
 * La función checkFills:
 *   - Lee trades de Binance (BUY y SELL)
 *   - Por cada SELL, busca un BUY con sellPrice/buyPrice entre 1.01 y 1.05
 *   - Calcula profit = (sellPrice − buyPrice) × qty − fees
 *   - Acumula PnL y roundTrips en el estado
 *
 * Para testear sin llamadas reales: extraemos la lógica de pairing como
 * función pura (misma implementación que en el service).
 */

import { describe, it, expect } from 'vitest';

// ── Lógica de pairing extraída del service ────────────────────────────────────

interface Trade {
  price: string;
  qty: string;
  commission: string;
  isBuyer: boolean;
}

interface RoundTrip {
  buyPrice: number;
  sellPrice: number;
  qty: number;
  profit: number;
}

function pairRoundTrips(trades: Trade[]): RoundTrip[] {
  const buys = trades.filter((t) => t.isBuyer);
  const sells = trades.filter((t) => !t.isBuyer);
  const result: RoundTrip[] = [];

  for (const sell of sells) {
    const sellPrice = parseFloat(sell.price);
    const sellQty = parseFloat(sell.qty);

    const paired = buys.find((b) => {
      const bp = parseFloat(b.price);
      const ratio = sellPrice / bp;
      return ratio >= 1.01 && ratio <= 1.05;
    });

    if (!paired) continue;

    const buyPrice = parseFloat(paired.price);
    const fee = parseFloat(sell.commission) + parseFloat(paired.commission ?? '0');
    const profit = (sellPrice - buyPrice) * sellQty - fee;

    result.push({ buyPrice, sellPrice, qty: sellQty, profit });

    const idx = buys.indexOf(paired);
    if (idx !== -1) buys.splice(idx, 1);
  }

  return result;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('checkFills — pairing BUY/SELL', () => {

  describe('round-trip básico', () => {
    it('BUY $98 + SELL $100 (ratio 1.0204) → 1 round-trip con profit', () => {
      const trades: Trade[] = [
        { price: '98.00', qty: '1.53', commission: '0.0003', isBuyer: true },
        { price: '100.00', qty: '1.53', commission: '0.0003', isBuyer: false },
      ];
      const rts = pairRoundTrips(trades);
      expect(rts).toHaveLength(1);
      expect(rts[0].profit).toBeGreaterThan(0);
      expect(rts[0].buyPrice).toBe(98);
      expect(rts[0].sellPrice).toBe(100);
    });

    it('profit = (sellPrice − buyPrice) × qty − fees', () => {
      const buyPrice = 4.90;
      const sellPrice = 5.00;
      const qty = 30.61;
      const fee = 0.0006;

      const trades: Trade[] = [
        { price: String(buyPrice), qty: String(qty), commission: String(fee / 2), isBuyer: true },
        { price: String(sellPrice), qty: String(qty), commission: String(fee / 2), isBuyer: false },
      ];
      const rts = pairRoundTrips(trades);
      expect(rts).toHaveLength(1);
      const expectedProfit = (sellPrice - buyPrice) * qty - fee;
      expect(rts[0].profit).toBeCloseTo(expectedProfit, 4);
    });

    it('sin trades → 0 round-trips', () => {
      expect(pairRoundTrips([])).toHaveLength(0);
    });

    it('solo BUYs (sin SELLs) → 0 round-trips', () => {
      const trades: Trade[] = [
        { price: '98.00', qty: '1.53', commission: '0.0003', isBuyer: true },
        { price: '96.00', qty: '1.56', commission: '0.0003', isBuyer: true },
      ];
      expect(pairRoundTrips(trades)).toHaveLength(0);
    });

    it('solo SELLs (sin BUYs) → 0 round-trips', () => {
      const trades: Trade[] = [
        { price: '100.00', qty: '1.53', commission: '0.0003', isBuyer: false },
      ];
      expect(pairRoundTrips(trades)).toHaveLength(0);
    });
  });

  describe('ventana de ratio: 1% a 5%', () => {
    it('ratio exactamente 1.01 → empareja (borde inferior)', () => {
      const trades: Trade[] = [
        { price: '100.00', qty: '1.00', commission: '0', isBuyer: true },
        { price: '101.00', qty: '1.00', commission: '0', isBuyer: false }, // 101/100 = 1.01
      ];
      expect(pairRoundTrips(trades)).toHaveLength(1);
    });

    it('ratio exactamente 1.05 → empareja (borde superior)', () => {
      const trades: Trade[] = [
        { price: '100.00', qty: '1.00', commission: '0', isBuyer: true },
        { price: '105.00', qty: '1.00', commission: '0', isBuyer: false }, // 105/100 = 1.05
      ];
      expect(pairRoundTrips(trades)).toHaveLength(1);
    });

    it('ratio 1.009 (<1.01) → NO empareja (BUY y SELL casi al mismo precio)', () => {
      const trades: Trade[] = [
        { price: '100.00', qty: '1.00', commission: '0', isBuyer: true },
        { price: '100.90', qty: '1.00', commission: '0', isBuyer: false }, // 1.009
      ];
      expect(pairRoundTrips(trades)).toHaveLength(0);
    });

    it('ratio 1.06 (>1.05) → NO empareja (demasiado lejos en precio)', () => {
      const trades: Trade[] = [
        { price: '100.00', qty: '1.00', commission: '0', isBuyer: true },
        { price: '106.00', qty: '1.00', commission: '0', isBuyer: false }, // 1.06
      ];
      expect(pairRoundTrips(trades)).toHaveLength(0);
    });

    it('SELL más barato que BUY → NO empareja (ratio < 1)', () => {
      const trades: Trade[] = [
        { price: '100.00', qty: '1.00', commission: '0', isBuyer: true },
        { price: '95.00', qty: '1.00', commission: '0', isBuyer: false }, // 0.95
      ];
      expect(pairRoundTrips(trades)).toHaveLength(0);
    });
  });

  describe('múltiples round-trips', () => {
    it('2 BUYs + 2 SELLs en rangos distintos → 2 round-trips', () => {
      const trades: Trade[] = [
        { price: '4.90', qty: '30.0', commission: '0.0003', isBuyer: true },
        { price: '4.80', qty: '31.0', commission: '0.0003', isBuyer: true },
        { price: '5.00', qty: '30.0', commission: '0.0003', isBuyer: false }, // 5/4.90 ≈ 1.020
        { price: '4.90', qty: '31.0', commission: '0.0003', isBuyer: false }, // 4.90/4.80 ≈ 1.021
      ];
      const rts = pairRoundTrips(trades);
      expect(rts).toHaveLength(2);
      expect(rts[0].profit).toBeGreaterThan(0);
      expect(rts[1].profit).toBeGreaterThan(0);
    });

    it('el mismo BUY no se reusa para dos SELLs', () => {
      // Un BUY a $98 y dos SELLs a $100 — solo puede haber 1 RT
      const trades: Trade[] = [
        { price: '98.00', qty: '1.53', commission: '0.0003', isBuyer: true },
        { price: '100.00', qty: '1.53', commission: '0.0003', isBuyer: false },
        { price: '100.00', qty: '1.53', commission: '0.0003', isBuyer: false },
      ];
      const rts = pairRoundTrips(trades);
      expect(rts).toHaveLength(1); // el segundo SELL no encuentra BUY
    });

    it('3 BUYs + 1 SELL → 1 RT, los otros 2 BUYs sin SELL quedan abiertos', () => {
      const trades: Trade[] = [
        { price: '4.90', qty: '30.0', commission: '0.0003', isBuyer: true },
        { price: '4.80', qty: '31.0', commission: '0.0003', isBuyer: true },
        { price: '4.70', qty: '32.0', commission: '0.0003', isBuyer: true },
        { price: '5.00', qty: '30.0', commission: '0.0003', isBuyer: false }, // empareja con $4.90
      ];
      const rts = pairRoundTrips(trades);
      expect(rts).toHaveLength(1);
      expect(rts[0].buyPrice).toBeCloseTo(4.90);
    });
  });

  describe('fees impactan correctamente', () => {
    it('fees altas pueden llevar el profit a negativo', () => {
      const trades: Trade[] = [
        { price: '100.00', qty: '1.00', commission: '10', isBuyer: true }, // fee $10
        { price: '101.50', qty: '1.00', commission: '0', isBuyer: false }, // ganancia bruta $1.50
      ];
      const rts = pairRoundTrips(trades);
      expect(rts).toHaveLength(1);
      expect(rts[0].profit).toBeLessThan(0); // net: 1.50 - 10 = -8.50
    });

    it('fees 0.02% por lado (maker) → profit casi igual al spread', () => {
      const buyPrice = 100;
      const sellPrice = 102; // spacing 2%
      const qty = 1.5;
      const feeMaker = 0.0002;
      const feeB = buyPrice * qty * feeMaker;
      const feeS = sellPrice * qty * feeMaker;

      const trades: Trade[] = [
        { price: String(buyPrice), qty: String(qty), commission: String(feeB), isBuyer: true },
        { price: String(sellPrice), qty: String(qty), commission: String(feeS), isBuyer: false },
      ];
      const rts = pairRoundTrips(trades);
      expect(rts).toHaveLength(1);
      const expectedProfit = (sellPrice - buyPrice) * qty - (feeB + feeS);
      expect(rts[0].profit).toBeCloseTo(expectedProfit, 4);
      expect(rts[0].profit).toBeGreaterThan(0);
    });
  });
});
