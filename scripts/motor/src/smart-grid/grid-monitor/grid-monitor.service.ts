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
import {
  SG_ACTIVE_SYMBOLS,
  SG_ENGINE_CONFIG,
  SG_STOP_CONFIG,
} from '../smart-grid.config';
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

  // ─── Scheduler cada 15 minutos (minutos :02, :17, :32, :47) ─────────────────
  // Frecuencia aumentada desde 1h para reducir la ventana de gap overnight:
  // si el precio salta un límite de madrugada, lo detectamos en máximo 15min.

  private scheduleNext(): void {
    const now = new Date();
    const minutes = now.getMinutes();
    const next = new Date(now);
    // Próximo múltiplo de 15 + 2 minutos de offset (para dar tiempo al close de vela)
    const nextBase = Math.ceil((minutes - 2) / 15) * 15 + 2;
    next.setMinutes(nextBase, 0, 0);
    if (next <= now) next.setMinutes(next.getMinutes() + 15);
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
        this.logger.error(
          `${symbol}: error en hourlyCheck — ${(e as Error).message}`,
        );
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
      await this.updateDynamicStop(symbol);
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
      oldCenter: centerPrice,
      newCenter: currentPrice,
      waitBars: SG_ENGINE_CONFIG.floorConfirmBars,
    });

    // Cancelar stop dinámico antes de cerrar el grid
    if (state.stopOrderId) {
      await this.executor.cancelStop(symbol, state.stopOrderId);
    }

    // Cerrar posición abierta (LONG o SHORT) antes de cancelar las limit orders.
    // Alinea producción con el simulador: en DGT_UPSIDE/DOWNSIDE el grid se resetea
    // y la posición desaparece. En producción closeGrid() solo cancela limit orders
    // pendientes — sin este paso la posición quedaría abierta sin protección.
    await this.executor.closePosition(symbol);

    // Cerrar todas las órdenes en Binance
    await this.executor.closeGrid(symbol);

    // Registrar episodio y pasar a NEUTRAL_WAITING
    const now = Date.now();
    const openedAt = state.openedAt ?? now;
    const daysActive = (now - openedAt) / 86400000;

    this.gridState.appendEpisode({
      tradeId: `SG-${new Date(openedAt).toISOString().slice(0, 10).replace(/-/g, '')}-${symbol}-${config.type}-${new Date(openedAt).toISOString().slice(11, 19).replace(/:/g, '')}`,
      symbol,
      type: config.type,
      openedAt,
      closedAt: now,
      daysActive,
      capitalUSD: config.capitalUSD,
      pnlUSD: state.pnlAccumUSD,
      roundTrips: state.roundTrips,
      reanchors: state.reanchors + 1,
      closeReason: reason,
      regimeAtOpen: state.lastRegime ?? 'LATERAL',
      trendDirAtOpen:
        config.type === 'LONG'
          ? 'LONG'
          : config.type === 'SHORT'
            ? 'SHORT'
            : null,
      centerPrice: config.centerPrice,
      closePrice: currentPrice,
    });

    this.gridState.set(symbol, {
      state: 'NEUTRAL_WAITING',
      config: null,
      levels: [],
      openedAt: null,
      waitingSince: now,
      reanchors: state.reanchors + 1,
      pnlAccumUSD: 0,
      roundTrips: 0,
    });

    this.stableBars[symbol] = 0;
  }

  // ─── Stop dinámico ───────────────────────────────────────────────────────────

  /**
   * Calcula el precio de liquidación de la posición LONG acumulada a partir
   * de los BUY fills registrados en el estado, y coloca/actualiza el stop
   * a liqPrice × SG_STOP_CONFIG.buffer (10% sobre liquidación, validado en sg-15).
   *
   * Solo para grids NEUTRAL (los LONG/SHORT tienen otro perfil de riesgo).
   * Solo mueve el stop hacia arriba (onlyMoveUp = true) — no se baja nunca.
   */
  private async updateDynamicStop(symbol: string): Promise<void> {
    const state = this.gridState.get(symbol);
    if (!state?.config || state.state !== 'NEUTRAL_ACTIVE') return;

    const { config } = state;

    // Consultar posición real en Binance — fuente de verdad
    const position = await this.executor.getPosition(symbol);
    if (!position || position.positionAmt <= 0) return;

    const { positionAmt, entryPrice, isolatedMargin } = position;

    // Precio de liquidación (Binance Isolated Margin, LONG)
    const liqPrice = this.executor.calcLiqPrice(
      positionAmt,
      entryPrice,
      isolatedMargin,
      SG_STOP_CONFIG.mmr,
    );

    if (liqPrice <= 0) return;

    const newStop = parseFloat((liqPrice * SG_STOP_CONFIG.buffer).toFixed(4));

    // No bajar el stop (solo trailing up) — pero si stopOrderId es null, siempre colocar
    if (
      SG_STOP_CONFIG.onlyMoveUp &&
      state.stopPrice !== null &&
      state.stopOrderId !== null &&
      newStop <= state.stopPrice
    ) {
      return;
    }

    // Colocar/actualizar stop en Binance (closePosition:true — cierra toda la posición)
    const newStopId = await this.executor.setDynamicStop(
      symbol,
      newStop,
      state.stopOrderId ?? null,
    );

    this.gridState.set(symbol, {
      stopOrderId: newStopId,
      liqPrice,
      stopPrice: newStop,
    });

    this.logger.log(
      `${symbol}: stop dinámico → liq $${liqPrice.toFixed(4)} → stop $${newStop.toFixed(4)} (posAmt=${positionAmt.toFixed(4)}, entry $${entryPrice.toFixed(4)})`,
    );
  }

  // ─── Detección de floor (NEUTRAL_WAITING) ────────────────────────────────────

  private checkWaitingFloor(symbol: string): void {
    const state = this.gridState.get(symbol);
    if (!state?.waitingSince) return;

    const waitDays = (Date.now() - state.waitingSince) / 86400000;

    // Log periódico de espera
    logWaitingFloor({
      symbol,
      dir: 'DOWN',
      since: state.waitingSince,
      currentPx: 0, // se actualiza en dailyScan
    });

    if (waitDays >= SG_ENGINE_CONFIG.floorMaxWaitDays) {
      // El dailyScan manejará el timeout — aquí solo logeamos
      this.logger.log(
        `${symbol}: ${waitDays.toFixed(1)}d esperando floor — dailyScan reabrirá`,
      );
      return;
    }

    this.logger.debug(
      `${symbol}: esperando floor — ${waitDays.toFixed(1)}d / ${SG_ENGINE_CONFIG.floorMaxWaitDays}d`,
    );
  }
}
