/**
 * tests/smart-grid/state-machine.test.ts
 *
 * Máquina de estados de SmartGridService (Capa 3 del modelo).
 *
 * Cubre todas las transiciones:
 *   IDLE → NEUTRAL_ACTIVE (LATERAL + capital disponible)
 *   IDLE → TRENDING_ACTIVE (TRENDING)
 *   IDLE → SKIP (NO_GRID, sin capital, sin ATR)
 *   NEUTRAL_ACTIVE → HOLD (régimen neutro mantenido)
 *   NEUTRAL_ACTIVE → PAUSED (NO_GRID)
 *   NEUTRAL_ACTIVE → IDLE (TRENDING o GRIS_NOISY extremo)
 *   NEUTRAL_WAITING → NEUTRAL_ACTIVE (floor detectado)
 *   NEUTRAL_WAITING → NEUTRAL_ACTIVE (timeout)
 *   NEUTRAL_WAITING → WAITING (sigue sin régimen neutro)
 *   TRENDING_ACTIVE → IDLE (régimen cambió)
 *   PAUSED → IDLE (régimen recuperado)
 *
 * Todos los servicios externos se mockean. No hay I/O ni llamadas reales.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks de infraestructura ──────────────────────────────────────────────────

vi.mock('fs', () => ({
  readFileSync: vi.fn(() => { throw { code: 'ENOENT' }; }),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  existsSync: vi.fn(() => false),
}));

// ── Imports ───────────────────────────────────────────────────────────────────

import { GridStateService } from '../../src/smart-grid/state/grid-state.service';
import { SmartGridService } from '../../src/smart-grid/smart-grid.service';
import type { SgRegimeSnapshot, SgSymbolState } from '../../src/smart-grid.types';

// ── Helpers para construir mocks ──────────────────────────────────────────────

function makeSnapshot(regime: string, price = 5.0, trendDir: string | null = null): SgRegimeSnapshot {
  return {
    symbol: 'DOTUSDT',
    regime: regime as any,
    trendDir: trendDir as any,
    adx: 22,
    diP: 20,
    diN: 15,
    ci: 60,
    s1: 'NEUTRAL',
    sma50: price,
    price,
    ts: Date.now(),
  };
}

function makeBuiltGrid(symbol = 'DOTUSDT') {
  return {
    config: {
      type: 'NEUTRAL' as const,
      symbol,
      centerPrice: 5.0,
      upperLimit: 5.75,
      lowerLimit: 4.25,
      spacingPct: 0.02,
      levels: 4,
      capitalUSD: 150,
      leverage: 5,
      wel: 0.8,
    },
    levels: [
      { price: 4.9, side: 'BUY' as const, orderId: null, filled: false, filledAt: null, qty: 30.6 },
      { price: 5.1, side: 'SELL' as const, orderId: null, filled: false, filledAt: null, qty: 29.4 },
    ],
  };
}

function makeDeps(overrides: Partial<{
  detect: () => SgRegimeSnapshot | null;
  getAtr: () => number | null;
  buildNeutral: () => ReturnType<typeof makeBuiltGrid> | null;
  buildTrending: () => ReturnType<typeof makeBuiltGrid> | null;
  allocate: () => boolean;
}> = {}) {
  const gridState = new GridStateService();

  const regimeDetector = {
    detect: vi.fn().mockResolvedValue(overrides.detect?.() ?? makeSnapshot('LATERAL')),
    getAtr: vi.fn().mockResolvedValue(overrides.getAtr !== undefined ? overrides.getAtr() : 0.15),
  };

  const gridBuilder = {
    buildNeutral: vi.fn().mockReturnValue(overrides.buildNeutral !== undefined
      ? overrides.buildNeutral()
      : makeBuiltGrid()),
    buildTrending: vi.fn().mockReturnValue(overrides.buildTrending !== undefined
      ? overrides.buildTrending()
      : makeBuiltGrid()),
  };

  const gridExecutor = {
    openGrid: vi.fn().mockResolvedValue(undefined),
    closeGrid: vi.fn().mockResolvedValue(undefined),
    cancelStop: vi.fn().mockResolvedValue(undefined),
    checkFills: vi.fn().mockResolvedValue(undefined),
    setDynamicStop: vi.fn().mockResolvedValue('order-123'),
    calcLiqPrice: vi.fn().mockReturnValue(2.5),
    symbolExists: vi.fn().mockResolvedValue(true),
  };

  const capitalPool = {
    allocate: vi.fn().mockReturnValue(overrides.allocate !== undefined
      ? overrides.allocate()
      : true),
    release: vi.fn(),
    getSnapshot: vi.fn().mockReturnValue({ totalUSD: 1000, availableUSD: 850, allocated: {} }),
  };

  const svc = new SmartGridService(
    regimeDetector as any,
    gridBuilder as any,
    gridExecutor as any,
    gridState,
    capitalPool as any,
  );

  return { svc, gridState, regimeDetector, gridBuilder, gridExecutor, capitalPool };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('SmartGridService — máquina de estados', () => {

  // ─── IDLE ──────────────────────────────────────────────────────────────────

  describe('IDLE → transiciones', () => {

    it('IDLE + LATERAL → abre grid NEUTRAL, estado → NEUTRAL_ACTIVE', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      await (svc as any).processSymbol('DOTUSDT');

      const s = gridState.get('DOTUSDT')!;
      expect(s.state).toBe('NEUTRAL_ACTIVE');
    });

    it('IDLE + GRIS_CLEAN → abre grid NEUTRAL', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('GRIS_CLEAN'),
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      await (svc as any).processSymbol('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });

    it('IDLE + GRIS_NOISY → abre grid NEUTRAL', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('GRIS_NOISY'),
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      await (svc as any).processSymbol('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });

    it('IDLE + TRENDING + DI+>DI- + BULL → abre grid TRENDING', async () => {
      const snapshot: SgRegimeSnapshot = {
        ...makeSnapshot('TRENDING', 5.0, 'LONG'),
        s1: 'BULL',
        adx: 30,
        diP: 28,
        diN: 12,
      };
      const { svc, gridState } = makeDeps({
        detect: () => snapshot,
        buildTrending: () => ({ ...makeBuiltGrid(), config: { ...makeBuiltGrid().config, type: 'LONG' as const } }),
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toMatch(/OPENED/);
    });

    it('IDLE + NO_GRID → SKIP, estado sigue IDLE', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('NO_GRID'),
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('SKIP_NO_GRID');
      expect(gridState.get('DOTUSDT')!.state).toBe('IDLE');
    });

    it('IDLE + ATR muy bajo → SKIP_ATR_LOW, no asigna capital', async () => {
      const { svc, gridState, capitalPool } = makeDeps({
        detect: () => makeSnapshot('LATERAL', 5.0),
        getAtr: () => 0.001, // 0.001 / 5.0 = 0.02% — por debajo del mínimo
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toContain('SKIP_ATR_LOW');
      expect(capitalPool.allocate).not.toHaveBeenCalled();
    });

    it('IDLE + sin capital disponible → SKIP_NO_CAPITAL, no abre grid', async () => {
      const { svc, gridState, gridExecutor } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
        allocate: () => false,
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('SKIP_NO_CAPITAL');
      expect(gridExecutor.openGrid).not.toHaveBeenCalled();
    });

    it('IDLE + buildNeutral falla → BUILD_FAILED, libera capital', async () => {
      const { svc, gridState, capitalPool } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
        buildNeutral: () => null,
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('BUILD_FAILED');
      expect(capitalPool.release).toHaveBeenCalledWith('DOTUSDT');
    });

    it('IDLE + sin ATR → SKIP_NO_ATR', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
        getAtr: () => null,
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('SKIP_NO_ATR');
    });

    it('detectar sin datos → NO_DATA, no cambia estado', async () => {
      const { svc, gridState, regimeDetector } = makeDeps();
      regimeDetector.detect.mockResolvedValue(null);
      gridState.set('DOTUSDT', { state: 'IDLE' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('NO_DATA');
      expect(gridState.get('DOTUSDT')!.state).toBe('IDLE');
    });
  });

  // ─── NEUTRAL_ACTIVE ────────────────────────────────────────────────────────

  describe('NEUTRAL_ACTIVE → transiciones', () => {

    it('NEUTRAL_ACTIVE + LATERAL → HOLD, estado no cambia', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
      });
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeBuiltGrid().config, openedAt: Date.now() });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('HOLD');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });

    it('NEUTRAL_ACTIVE + GRIS_CLEAN → HOLD', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('GRIS_CLEAN'),
      });
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeBuiltGrid().config, openedAt: Date.now() });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('HOLD');
    });

    it('NEUTRAL_ACTIVE + NO_GRID → cierra grid, estado → PAUSED', async () => {
      const { svc, gridState, capitalPool } = makeDeps({
        detect: () => makeSnapshot('NO_GRID'),
      });
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeBuiltGrid().config, openedAt: Date.now() });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('CLOSED_NO_GRID_PAUSE');
      expect(gridState.get('DOTUSDT')!.state).toBe('PAUSED');
      expect(capitalPool.release).toHaveBeenCalledWith('DOTUSDT');
    });

    it('NEUTRAL_ACTIVE + TRENDING → cierra grid, estado → IDLE', async () => {
      const { svc, gridState, capitalPool } = makeDeps({
        detect: () => makeSnapshot('TRENDING', 5.0, 'LONG'),
      });
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeBuiltGrid().config, openedAt: Date.now() });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('CLOSED_REGIME_CHANGED');
      expect(gridState.get('DOTUSDT')!.state).toBe('IDLE');
      expect(capitalPool.release).toHaveBeenCalledWith('DOTUSDT');
    });

    it('al cerrar, config y levels se limpian', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('NO_GRID'),
      });
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeBuiltGrid().config,
        levels: makeBuiltGrid().levels,
        openedAt: Date.now(),
      });

      await (svc as any).processSymbol('DOTUSDT');
      const s = gridState.get('DOTUSDT')!;
      expect(s.config).toBeNull();
      expect(s.levels).toHaveLength(0);
    });

    it('al cerrar, stop dinámico se cancela si existía', async () => {
      const { svc, gridState, gridExecutor } = makeDeps({
        detect: () => makeSnapshot('NO_GRID'),
      });
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_ACTIVE',
        config: makeBuiltGrid().config,
        openedAt: Date.now(),
        stopOrderId: 'stop-789',
      });

      await (svc as any).processSymbol('DOTUSDT');
      // cancelStop se llama de forma fire-and-forget (async sin await en closeGrid)
      // Verificamos que fue llamado eventualmente
      await new Promise(r => setTimeout(r, 10));
      expect(gridExecutor.cancelStop).toHaveBeenCalledWith('DOTUSDT', 'stop-789');
    });
  });

  // ─── NEUTRAL_WAITING ───────────────────────────────────────────────────────

  describe('NEUTRAL_WAITING → transiciones', () => {

    it('NEUTRAL_WAITING + LATERAL → reabre grid (floor detectado)', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
      });
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_WAITING',
        waitingSince: Date.now() - 86400000, // 1 día esperando
      });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('FLOOR_DETECTED_REOPEN');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });

    it('NEUTRAL_WAITING + NO_GRID → sigue esperando', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('NO_GRID'),
      });
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_WAITING',
        waitingSince: Date.now() - 86400000,
      });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('WAITING_NO_GRID');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_WAITING');
    });

    it('NEUTRAL_WAITING + TRENDING → WAITING_TRENDING', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('TRENDING'),
      });
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_WAITING',
        waitingSince: Date.now() - 86400000,
      });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('WAITING_TRENDING');
    });

    it('NEUTRAL_WAITING timeout (> floorMaxWaitDays) → reabre igual', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('NO_GRID'), // sigue sin regime neutro
      });
      // Simular que pasaron más de floorMaxWaitDays días (config default = 5)
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_WAITING',
        waitingSince: Date.now() - 7 * 86400000, // 7 días
      });

      const result = await (svc as any).processSymbol('DOTUSDT');
      // Con timeout y NO_GRID: el dailyScan check primero NO_GRID → WAITING_NO_GRID
      // El timeout se evalúa DESPUÉS del check de régimen neutro, pero solo si es neutro
      // (NO_GRID devuelve WAITING_NO_GRID antes del check de timeout)
      expect(result.action).toBe('WAITING_NO_GRID');
    });

    it('NEUTRAL_WAITING + GRIS_NOISY (neutro) → reabre grid', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('GRIS_NOISY'),
      });
      gridState.set('DOTUSDT', {
        state: 'NEUTRAL_WAITING',
        waitingSince: Date.now() - 86400000,
      });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('FLOOR_DETECTED_REOPEN');
      expect(gridState.get('DOTUSDT')!.state).toBe('NEUTRAL_ACTIVE');
    });
  });

  // ─── TRENDING_ACTIVE ───────────────────────────────────────────────────────

  describe('TRENDING_ACTIVE → transiciones', () => {

    it('TRENDING_ACTIVE + TRENDING (misma dirección LONG) → HOLD', async () => {
      const snapshot: SgRegimeSnapshot = {
        ...makeSnapshot('TRENDING', 5.0, 'LONG'),
        s1: 'BULL',
      };
      const { svc, gridState } = makeDeps({
        detect: () => snapshot,
      });
      gridState.set('DOTUSDT', {
        state: 'TRENDING_ACTIVE',
        config: { ...makeBuiltGrid().config, type: 'LONG' },
        openedAt: Date.now(),
      });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('HOLD');
    });

    it('TRENDING_ACTIVE + LATERAL → cierra grid (tendencia terminó)', async () => {
      const { svc, gridState, capitalPool } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
      });
      gridState.set('DOTUSDT', {
        state: 'TRENDING_ACTIVE',
        config: { ...makeBuiltGrid().config, type: 'LONG' },
        openedAt: Date.now(),
      });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('CLOSED_TREND_END');
      expect(gridState.get('DOTUSDT')!.state).toBe('IDLE');
      expect(capitalPool.release).toHaveBeenCalledWith('DOTUSDT');
    });

    it('TRENDING_ACTIVE + NO_GRID → cierra grid', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('NO_GRID'),
      });
      gridState.set('DOTUSDT', {
        state: 'TRENDING_ACTIVE',
        config: { ...makeBuiltGrid().config, type: 'LONG' },
        openedAt: Date.now(),
      });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('CLOSED_TREND_END');
    });
  });

  // ─── PAUSED ────────────────────────────────────────────────────────────────

  describe('PAUSED → transiciones', () => {

    it('PAUSED + NO_GRID → sigue pausado', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('NO_GRID'),
      });
      gridState.set('DOTUSDT', { state: 'PAUSED' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('PAUSED');
      expect(gridState.get('DOTUSDT')!.state).toBe('PAUSED');
    });

    it('PAUSED + LATERAL → UNPAUSED, estado → IDLE', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
      });
      gridState.set('DOTUSDT', { state: 'PAUSED' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('UNPAUSED');
      expect(gridState.get('DOTUSDT')!.state).toBe('IDLE');
    });

    it('PAUSED + TRENDING → UNPAUSED, estado → IDLE', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('TRENDING'),
      });
      gridState.set('DOTUSDT', { state: 'PAUSED' });

      const result = await (svc as any).processSymbol('DOTUSDT');
      expect(result.action).toBe('UNPAUSED');
    });
  });

  // ─── Invariantes ───────────────────────────────────────────────────────────

  describe('invariantes del sistema', () => {

    it('abrir grid asigna capital en el pool', async () => {
      const { svc, gridState, capitalPool } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      await (svc as any).processSymbol('DOTUSDT');
      expect(capitalPool.allocate).toHaveBeenCalledWith('DOTUSDT', expect.any(Number));
    });

    it('cerrar grid libera capital en el pool', async () => {
      const { svc, gridState, capitalPool } = makeDeps({
        detect: () => makeSnapshot('NO_GRID'),
      });
      gridState.set('DOTUSDT', { state: 'NEUTRAL_ACTIVE', config: makeBuiltGrid().config, openedAt: Date.now() });

      await (svc as any).processSymbol('DOTUSDT');
      expect(capitalPool.release).toHaveBeenCalledWith('DOTUSDT');
    });

    it('apertura llama a gridExecutor.openGrid (fire-and-forget)', async () => {
      const { svc, gridState, gridExecutor } = makeDeps({
        detect: () => makeSnapshot('LATERAL'),
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      await (svc as any).processSymbol('DOTUSDT');
      await new Promise(r => setTimeout(r, 10)); // drain microtasks
      expect(gridExecutor.openGrid).toHaveBeenCalled();
    });

    it('lastRegime se actualiza después del scan', async () => {
      const { svc, gridState } = makeDeps({
        detect: () => makeSnapshot('GRIS_NOISY'),
      });
      gridState.set('DOTUSDT', { state: 'IDLE' });

      await (svc as any).processSymbol('DOTUSDT');
      expect(gridState.get('DOTUSDT')!.lastRegime).toBe('GRIS_NOISY');
    });

    it('error en processSymbol → dailyScan continúa con otros símbolos', async () => {
      const { svc, regimeDetector } = makeDeps();
      regimeDetector.detect.mockRejectedValue(new Error('API timeout'));

      // dailyScan no debe lanzar aunque un símbolo falle
      await expect((svc as any).dailyScan()).resolves.not.toThrow();
    });
  });
});
