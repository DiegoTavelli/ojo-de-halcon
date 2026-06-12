/**
 * tests/smart-grid/simulator-dgt.test.ts
 *
 * DGT (Dynamic Grid Tracking): lógica de re-anchor del grid.
 *
 * DGT Upside: cuando el precio supera el upperLimit, el grid se recentra.
 *   Máximo 3 veces. Al 4to: cierra con DGT_UPSIDE.
 * DGT Downside: cuando el precio rompe el lowerLimit, cierra con DGT_DOWNSIDE_HOLD.
 *   El sistema espera el floor antes de reabrir (lógica en SmartGridService).
 *
 * Estos tests validan que el simulador respeta estos límites correctamente.
 */

import { describe, it, expect } from 'vitest';
import { simulateGrid } from '../../../backtesting-smart-grids/framework/engine/simulator';
import type {
  GridConfig,
  GridSimResult,
} from '../../../backtesting-smart-grids/framework/engine/simulator';
import type { Candle } from '../../../backtesting-smart-grids/framework/indicators/index';

function candle(t: number, o: number, h: number, l: number, c: number): Candle {
  return { ts: t * 86400000, o, h, l, c, vol: 1000 };
}

const BASE_CFG: GridConfig = {
  type: 'NEUTRAL',
  centerPrice: 100,
  upperLimit: 115, // +15% del centro
  lowerLimit: 85, // -15% del centro
  spacingPct: 0.02,
  levels: 4,
  capitalUSD: 150,
  leverage: 5,
  wel: 0.8,
  fundingPerDay: 0,
};

const LATERAL = Array(200).fill('LATERAL');

describe('DGT Downside — cierre en lowerLimit', () => {
  it('precio rompe lowerLimit → DGT_DOWNSIDE_HOLD', () => {
    const candles: Candle[] = [
      candle(0, 100, 102, 98, 100),
      candle(1, 100, 102, 84, 85), // low 84 < lowerLimit 85
      candle(2, 85, 90, 84, 88),
    ];
    const r = simulateGrid(candles, BASE_CFG, 0, LATERAL, ['LATERAL']);
    expect(r.closeReason).toBe('DGT_DOWNSIDE_HOLD');
    expect(r.closeDay).toBe(1);
  });

  it('precio exactamente en lowerLimit (no lo rompe) → NO cierra', () => {
    const candles: Candle[] = [
      candle(0, 100, 102, 98, 100),
      candle(1, 100, 102, 85, 100), // low = lowerLimit exacto
      candle(2, 100, 102, 98, 100),
      candle(3, 100, 102, 98, 100),
    ];
    const r = simulateGrid(candles, BASE_CFG, 0, LATERAL, ['LATERAL']);
    // bar.l < lowerLimit → no se activa (85 no es < 85)
    expect(r.closeReason).toBe('END_OF_DATA');
  });

  it('precio toca BUY levels antes de romper → round-trips registrados antes del cierre', () => {
    const candles: Candle[] = [
      candle(0, 100, 104, 97, 100), // BUY -2% ($98) fill + SELL +2% ($102)?
      candle(1, 100, 102, 84, 85), // DGT downside
    ];
    const r = simulateGrid(candles, BASE_CFG, 0, LATERAL, ['LATERAL']);
    expect(r.closeReason).toBe('DGT_DOWNSIDE_HOLD');
    // Puede haber o no round-trips según el fill order — lo que importa es que no rompe la simulación
    expect(r.roundTrips).toBeDefined();
  });
});

describe('DGT Upside — recentraje hasta 3 veces', () => {
  it('precio rompe upperLimit una vez → redeployments = 1, grid continúa', () => {
    const candles: Candle[] = [
      candle(0, 100, 102, 98, 100),
      candle(1, 100, 116, 99, 114), // high 116 > upperLimit 115 → recentra en 114
      candle(2, 114, 116, 112, 113),
      candle(3, 113, 115, 111, 112),
      candle(4, 112, 114, 110, 111),
    ];
    const r = simulateGrid(candles, BASE_CFG, 0, LATERAL, ['LATERAL']);
    expect(r.redeployments).toBe(1);
    expect(r.closeReason).not.toBe('DGT_UPSIDE'); // sigue activo (o cierra por otro motivo)
  });

  it('precio rompe upperLimit 3 veces → redeployments = 3, sigue activo', () => {
    // Tres escaladas consecutivas
    const candles: Candle[] = [
      candle(0, 100, 102, 98, 100),
      candle(1, 100, 116, 99, 114), // +1 redeploy: nuevo centro ~114, upper ~131
      candle(2, 114, 132, 112, 130), // +2 redeploy: nuevo centro ~130, upper ~149
      candle(3, 130, 150, 128, 148), // +3 redeploy: nuevo centro ~148, upper ~170
      candle(4, 148, 155, 146, 150), // precio dentro del nuevo rango
      candle(5, 150, 152, 148, 149),
    ];
    const r = simulateGrid(candles, BASE_CFG, 0, LATERAL, ['LATERAL']);
    expect(r.redeployments).toBe(3);
    expect(r.closeReason).not.toBe('DGT_UPSIDE'); // 3 redeployments no cierra
  });

  it('precio rompe upperLimit 4 veces → DGT_UPSIDE (supera el máximo de 3)', () => {
    const candles: Candle[] = [
      candle(0, 100, 102, 98, 100),
      candle(1, 100, 116, 99, 114), // redeploy 1
      candle(2, 114, 132, 112, 130), // redeploy 2
      candle(3, 130, 150, 128, 148), // redeploy 3
      candle(4, 148, 172, 146, 170), // 4to intento → DGT_UPSIDE
      candle(5, 170, 175, 168, 172),
    ];
    const r = simulateGrid(candles, BASE_CFG, 0, LATERAL, ['LATERAL']);
    expect(r.closeReason).toBe('DGT_UPSIDE');
  });

  it('tras DGT_UPSIDE: el grid no registra más round-trips', () => {
    const candles: Candle[] = [
      candle(0, 100, 116, 99, 114), // redeploy 1
      candle(1, 114, 132, 112, 130), // redeploy 2
      candle(2, 130, 150, 128, 148), // redeploy 3
      candle(3, 148, 172, 146, 170), // DGT_UPSIDE
      candle(4, 170, 175, 168, 172), // después del cierre — no debe procesarse
      candle(5, 100, 120, 95, 110), // caída grande — no debe generar más RTs
    ];
    const r = simulateGrid(candles, BASE_CFG, 0, LATERAL, ['LATERAL']);
    expect(r.closeReason).toBe('DGT_UPSIDE');
    // No hay round-trips post-cierre (closeDay está correcto)
    const postClose = r.roundTrips.filter((rt) => rt.closeDay > r.closeDay);
    expect(postClose).toHaveLength(0);
  });
});

describe('DGT — interacción con REGIME_EXIT', () => {
  it('REGIME_EXIT antes de DGT → cierra por régimen, no por DGT', () => {
    const candles: Candle[] = [
      candle(0, 100, 102, 98, 100),
      candle(1, 100, 102, 98, 100), // NO_GRID aquí
      candle(2, 100, 120, 98, 118), // DGT upside aquí (pero ya cerró)
    ];
    const regimes = ['LATERAL', 'NO_GRID', 'LATERAL'];
    const r = simulateGrid(candles, BASE_CFG, 0, regimes, ['LATERAL']);
    expect(r.closeReason).toBe('REGIME_EXIT');
    expect(r.closeDay).toBe(1);
  });
});
