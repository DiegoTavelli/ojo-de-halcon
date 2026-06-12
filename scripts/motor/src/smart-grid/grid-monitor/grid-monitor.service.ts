/**
 * grid-monitor.service.ts
 *
 * Monitor horario del Smart Grid.
 * Corre cada hora (minuto 2 de cada hora) y chequea:
 *
 *   1. Precio vs límites (upperLimit / lowerLimit) → re-anchor si se toca
 *   2. Fills nuevos → detecta round-trips completados
 *   3. Estado NEUTRAL_WAITING → detecta floor (2 barras estables consecutivas)
 *   4. Timeout de floor (floorMaxWaitDays) → reabrir sin esperar más
 *
 * El re-anchor cierra el grid, espera floorConfirmBars velas diarias
 * de estabilidad, y luego el dailyScan lo reabre en el nuevo centro.
 */

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { FetcherService } from '../../fetcher/fetcher.service';
import { GridStateService } from '../state/grid-state.service';
import { GridExecutorService } from '../grid-executor/grid-executor.service';
import { SG_ACTIVE_SYMBOLS, SG_ENGINE_CONFIG } from '../smart-grid.config';
import { logReanchor, logWaitingFloor } from '../smart-grid-user-logger';
import type { SgCloseReason } from '../smart-grid.types';

@Injectable()
export class GridMonitorService implements OnModuleInit {
  private readonly logger = new Logger(GridMonitorService.name);

  // Candles estables consecutivas por símbolo (para detección de floor)
  private stableBars: Record<string, number> = {};

  constructor(
    private readonly fetcher: FetcherService,
    private readonly gridState: GridStateService,
    private readonly executor: GridExecutorService,
  ) {}

  onModuleInit(): void {
    this.scheduleNext();
  }

  // ─── Scheduler horario: minuto 2 de cada hora ────────────────────────────────

  private scheduleNext(): void {
    const now  = new Date();
    const next = new Date();
    next.setMinutes(2, 0, 0);
    if (next <= now) next.setHours(next.getHours() + 1);
    const delay = next.getTime() - now.getTime();
    setTimeout(() => {
      this.hourlyCheck().then(() => this.scheduleNext());
    }, delay);
  }

  // ─── Check horario ───────────────────────────────────────────────────────────

  async hourlyCheck(): Promise<void> {
    for (const symbol of SG_ACTIVE_SYMBOLS) {
      try {
        await this.checkSymbol(symbol);
      } catch (e) {
        this.logger.error(`${symbol}: error en hourlyCheck — ${(e as Error).message}`);
      }
    }
  }

  private async checkSymbol(symbol: string): Promise<void> {
    const state = this.gridState.get(symbol);
    if (!state) return;

    const { state: gridState } = state;

    if (gridState === 'NEUTRAL_ACTIVE' || gridState === 'TRENDING_ACTIVE') {
      await this.checkActiveLimits(symbol);
      await this.executor.checkFills(symbol);
    }

    if (gridState === 'NEUTRAL_WAITING') {
      this.checkWaitingFloor(symbol);
    }
  }

  // ─── Chequeo de límites en grids activos ─────────────────────────────────────

  private async checkActiveLimits(symbol: string): Promise<void> {
    const state = this.gridState.get(symbol);
    if (!state?.config) return;

    const { config } = state;
    const candles = await this.fetcher.symKlines(symbol, '1h', 2);
    if (!candles.length) return;

    const currentPrice = candles[candles.length - 1].c;
    const { upperLimit, lowerLimit, centerPrice } = config;

    const hitUpper = currentPrice >= upperLimit;
    const hitLower = currentPrice <= lowerLimit;

    if (!hitUpper && !hitLower) return;

    const dir = hitUpper ? 'UP' : 'DOWN';
    const reason: SgCloseReason = hitUpper ? 'REANCHOR_UP' : 'REANCHOR_DOWN';

    this.logger.log(
      `${symbol}: re-anchor ${dir} — precio $${currentPrice.toFixed(4)} tocó límite ${dir === 'UP' ? upperLimit.toFixed(4) : lowerLimit.toFixed(4)}`,
    );

    logReanchor({
      symbol,
      dir,
      oldCenter:  centerPrice,
      newCenter:  currentPrice,
      waitBars:   SG_ENGINE_CONFIG.floorConfirmBars,
    });

    // Cerrar todas las órdenes en Binance
    await this.executor.closeGrid(symbol);

    // Registrar episodio y pasar a NEUTRAL_WAITING
    const now    = Date.now();
    const openedAt = state.openedAt ?? now;
    const daysActive = (now - openedAt) / 86400000;

    this.gridState.appendEpisode({
      tradeId:        `SG-${new Date(openedAt).toISOString().slice(0, 10).replace(/-/g, '')}-${symbol}-${config.type}-${new Date(openedAt).toISOString().slice(11, 19).replace(/:/g, '')}`,
      symbol,
      type:           config.type,
      openedAt,
      closedAt:       now,
      daysActive,
      capitalUSD:     config.capitalUSD,
      pnlUSD:         state.pnlAccumUSD,
      roundTrips:     state.roundTrips,
      reanchors:      state.reanchors + 1,
      closeReason:    reason,
      regimeAtOpen:   state.lastRegime ?? 'LATERAL',
      trendDirAtOpen: config.type === 'LONG' ? 'LONG' : config.type === 'SHORT' ? 'SHORT' : null,
      centerPrice:    config.centerPrice,
      closePrice:     currentPrice,
    });

    this.gridState.set(symbol, {
      state:        'NEUTRAL_WAITING',
      config:       null,
      levels:       [],
      openedAt:     null,
      waitingSince: now,
      reanchors:    state.reanchors + 1,
      pnlAccumUSD:  0,
      roundTrips:   0,
    });

    this.stableBars[symbol] = 0;
  }

  // ─── Detección de floor (NEUTRAL_WAITING) ────────────────────────────────────

  private checkWaitingFloor(symbol: string): void {
    const state = this.gridState.get(symbol);
    if (!state?.waitingSince) return;

    const waitDays = (Date.now() - state.waitingSince) / 86400000;

    // Log periódico de espera
    logWaitingFloor({
      symbol,
      dir:       'DOWN',
      since:     state.waitingSince,
      currentPx: 0, // se actualiza en dailyScan
    });

    if (waitDays >= SG_ENGINE_CONFIG.floorMaxWaitDays) {
      // El dailyScan manejará el timeout — aquí solo logeamos
      this.logger.log(`${symbol}: ${waitDays.toFixed(1)}d esperando floor — dailyScan reabrirá`);
      return;
    }

    this.logger.debug(`${symbol}: esperando floor — ${waitDays.toFixed(1)}d / ${SG_ENGINE_CONFIG.floorMaxWaitDays}d`);
  }
}
