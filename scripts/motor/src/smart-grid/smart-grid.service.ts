/**
 * smart-grid.service.ts
 *
 * Coordinador del Smart Grid. Corre un scan diario a las 00:05 ART (03:05 UTC)
 * inmediatamente después del cierre de vela diaria.
 *
 * Por cada símbolo activo:
 *   1. Detecta el régimen del día (ADX/CI/S1)
 *   2. Evalúa la transición de estado (máquina de estados)
 *   3. Si hay que abrir: calcula grid y registra en estado
 *   4. Si hay que cerrar: libera capital y registra episodio
 *
 * Semana 2: transiciones de estado completas, sin ejecución real de órdenes.
 * Semana 3: GridExecutorService se encargará de las órdenes en Binance USDC-M.
 */

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { RegimeDetectorService } from './regime-detector/regime-detector.service';
import { GridBuilderService } from './grid-builder/grid-builder.service';
import { GridExecutorService } from './grid-executor/grid-executor.service';
import { GridStateService } from './state/grid-state.service';
import { CapitalPoolService } from './pool/capital-pool.service';
import {
  SG_ACTIVE_SYMBOLS,
  SG_SYMBOL_PARAMS,
  SG_ENGINE_CONFIG,
} from './smart-grid.config';
import {
  logDailyScan,
  logGridOpened,
  logGridClosed,
  logFloorDetected,
  logRegimeChange,
  logPoolStatus,
} from './smart-grid-user-logger';
import type {
  SgSymbolState,
  SgRegimeSnapshot,
  SgEpisodeRecord,
  SgCloseReason,
} from './smart-grid.types';

@Injectable()
export class SmartGridService implements OnModuleInit {
  private readonly logger = new Logger(SmartGridService.name);

  constructor(
    private readonly regimeDetector: RegimeDetectorService,
    private readonly gridBuilder: GridBuilderService,
    private readonly gridExecutor: GridExecutorService,
    private readonly gridState: GridStateService,
    private readonly capitalPool: CapitalPoolService,
  ) {}

  onModuleInit(): void {
    this.scheduleNextScan();
  }

  // ─── Scheduler diario: 00:05 ART = 03:05 UTC ────────────────────────────────

  private scheduleNextScan(): void {
    const now = new Date();
    const next = new Date();
    next.setUTCHours(3, 5, 0, 0);
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    const delay = next.getTime() - now.getTime();
    this.logger.log(`Próximo scan diario en ${Math.round(delay / 60000)}m`);
    setTimeout(() => {
      this.dailyScan().then(() => this.scheduleNextScan());
    }, delay);
  }

  async dailyScan(): Promise<void> {
    this.logger.log('Iniciando scan diario Smart Grid');

    const scanResults: {
      symbol: string;
      regime: string;
      state: string;
      action: string;
    }[] = [];

    for (const symbol of SG_ACTIVE_SYMBOLS) {
      try {
        const result = await this.processSymbol(symbol);
        scanResults.push(result);
      } catch (e) {
        this.logger.error(
          `${symbol}: error en dailyScan — ${(e as Error).message}`,
        );
        scanResults.push({ symbol, regime: '?', state: '?', action: 'ERROR' });
      }
    }

    logDailyScan(scanResults);

    const pool = this.capitalPool.getSnapshot();
    logPoolStatus({
      total: pool.totalUSD,
      available: pool.availableUSD,
      allocated: pool.allocated,
    });
  }

  // ─── Procesamiento por símbolo ───────────────────────────────────────────────

  private async processSymbol(symbol: string): Promise<{
    symbol: string;
    regime: string;
    state: string;
    action: string;
  }> {
    const state = this.gridState.getOrCreate(symbol);
    const snapshot = await this.regimeDetector.detect(symbol);

    if (!snapshot) {
      return { symbol, regime: '?', state: state.state, action: 'NO_DATA' };
    }

    const regime = snapshot.regime;
    let action = 'HOLD';

    // Cambio de régimen registrado para log
    if (state.lastRegime && state.lastRegime !== regime) {
      logRegimeChange({ symbol, from: state.lastRegime, to: regime });
    }

    switch (state.state) {
      case 'IDLE':
        action = await this.handleIdle(symbol, state, snapshot);
        break;

      case 'NEUTRAL_ACTIVE':
        action = await this.handleNeutralActive(symbol, state, snapshot);
        break;

      case 'NEUTRAL_WAITING':
        action = await this.handleNeutralWaiting(symbol, state, snapshot);
        break;

      case 'TRENDING_ACTIVE':
        action = await this.handleTrendingActive(symbol, state, snapshot);
        break;

      case 'PAUSED':
        action = await this.handlePaused(symbol, state, snapshot);
        break;
    }

    this.gridState.set(symbol, { lastRegime: regime });
    return { symbol, regime, state: this.gridState.get(symbol)!.state, action };
  }

  // ─── Transiciones de estado ──────────────────────────────────────────────────

  private async handleIdle(
    symbol: string,
    _state: SgSymbolState,
    snapshot: SgRegimeSnapshot,
  ): Promise<string> {
    const regime = snapshot.regime;
    const params = SG_SYMBOL_PARAMS[symbol];

    if (regime === 'NO_GRID') return 'SKIP_NO_GRID';

    // Verificar ATR mínimo
    const atr = await this.regimeDetector.getAtr(symbol);
    if (!atr) return 'SKIP_NO_ATR';
    const atrPct = atr / snapshot.price;
    if (atrPct < params.minAtrPct) {
      return `SKIP_ATR_LOW(${(atrPct * 100).toFixed(2)}%)`;
    }

    const isNeutralRegime = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'].includes(
      regime,
    );
    const isTrendingRegime = regime === 'TRENDING';

    if (!isNeutralRegime && !isTrendingRegime) return 'SKIP';

    // Validar que el símbolo tiene contrato USDC-M antes de allocate
    const exists = await this.gridExecutor.symbolExists(symbol);
    if (!exists) return `SKIP_NO_USDC_CONTRACT`;

    const allocated = this.capitalPool.allocate(symbol, params.capitalUSD);
    if (!allocated) return 'SKIP_NO_CAPITAL';

    if (isNeutralRegime) {
      const built = this.gridBuilder.buildNeutral(snapshot, atr);
      if (!built) {
        this.capitalPool.release(symbol);
        return 'BUILD_FAILED';
      }

      // Set estado provisional — openGrid lo confirma o hace rollback
      this.gridState.set(symbol, {
        state: 'NEUTRAL_ACTIVE',
        config: built.config,
        levels: built.levels,
        openedAt: Date.now(),
      });

      const placed = await this.gridExecutor.openGrid(symbol, built.config, built.levels);
      if (placed === 0) {
        this.capitalPool.release(symbol);
        this.gridState.set(symbol, { state: 'IDLE', config: null, levels: [], openedAt: null });
        return 'OPEN_FAILED_NO_ORDERS';
      }

      logGridOpened({
        symbol,
        type: 'NEUTRAL',
        center: built.config.centerPrice,
        upper: built.config.upperLimit,
        lower: built.config.lowerLimit,
        spacing: built.config.spacingPct,
        levels: built.config.levels,
        capital: built.config.capitalUSD,
        leverage: built.config.leverage,
        regime,
      });
      return 'OPENED_NEUTRAL';
    }

    // TRENDING
    const builtT = this.gridBuilder.buildTrending(snapshot, atr);
    if (!builtT) {
      this.capitalPool.release(symbol);
      return 'BUILD_FAILED';
    }

    this.gridState.set(symbol, {
      state: 'TRENDING_ACTIVE',
      config: builtT.config,
      levels: builtT.levels,
      openedAt: Date.now(),
    });

    const placedT = await this.gridExecutor.openGrid(symbol, builtT.config, builtT.levels);
    if (placedT === 0) {
      this.capitalPool.release(symbol);
      this.gridState.set(symbol, { state: 'IDLE', config: null, levels: [], openedAt: null });
      return 'OPEN_FAILED_NO_ORDERS';
    }

    logGridOpened({
      symbol,
      type: builtT.config.type,
      center: builtT.config.centerPrice,
      upper: builtT.config.upperLimit,
      lower: builtT.config.lowerLimit,
      spacing: builtT.config.spacingPct,
      levels: builtT.config.levels,
      capital: builtT.config.capitalUSD,
      leverage: builtT.config.leverage,
      regime,
    });
    return `OPENED_${builtT.config.type}`;
  }

  private async handleNeutralActive(
    symbol: string,
    state: SgSymbolState,
    snapshot: SgRegimeSnapshot,
  ): Promise<string> {
    const regime = snapshot.regime;
    const isNeutralRegime = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'].includes(
      regime,
    );

    if (isNeutralRegime) return 'HOLD';

    // Salir del grid neutro
    const reason: SgCloseReason =
      regime === 'TRENDING'
        ? 'REGIME_CHANGED'
        : regime === 'NO_GRID'
          ? 'NO_GRID_PAUSE'
          : 'REGIME_CHANGED';

    const newState = regime === 'NO_GRID' ? 'PAUSED' : 'IDLE';
    this.closeGrid(symbol, state, reason, newState, snapshot.price);

    return `CLOSED_${reason}`;
  }

  private async handleNeutralWaiting(
    symbol: string,
    state: SgSymbolState,
    snapshot: SgRegimeSnapshot,
  ): Promise<string> {
    const regime = snapshot.regime;

    // Si sigue siendo tendencia/no-grid, seguir esperando
    if (regime === 'NO_GRID') return 'WAITING_NO_GRID';
    if (regime === 'TRENDING') {
      // Aprovechar la tendencia mientras esperamos
      return 'WAITING_TRENDING';
    }

    // Verificar timeout
    const waitDays = state.waitingSince
      ? (Date.now() - state.waitingSince) / 86400000
      : 0;

    if (waitDays >= SG_ENGINE_CONFIG.floorMaxWaitDays) {
      // Timeout — reabrir igual en el precio actual
      const atr = await this.regimeDetector.getAtr(symbol);
      if (atr) {
        const built = this.gridBuilder.buildNeutral(snapshot, atr);
        if (built) {
          logFloorDetected({ symbol, waitDays, newCenter: snapshot.price });
          this.gridState.set(symbol, {
            state: 'NEUTRAL_ACTIVE',
            config: built.config,
            levels: built.levels,
            openedAt: Date.now(),
            waitingSince: null,
          });
          this.gridExecutor
            .openGrid(symbol, built.config, built.levels)
            .catch((e) =>
              this.logger.error(
                `${symbol}: openGrid TIMEOUT failed — ${(e as Error).message}`,
              ),
            );
          return 'FLOOR_TIMEOUT_REOPEN';
        }
      }
    }

    // Régimen neutral recuperado — reabrir
    const isNeutralRegime = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'].includes(
      regime,
    );
    if (isNeutralRegime) {
      const atr = await this.regimeDetector.getAtr(symbol);
      if (!atr) return 'WAITING_NO_ATR';
      const built = this.gridBuilder.buildNeutral(snapshot, atr);
      if (!built) return 'WAITING_BUILD_FAILED';

      logFloorDetected({ symbol, waitDays, newCenter: snapshot.price });
      this.gridState.set(symbol, {
        state: 'NEUTRAL_ACTIVE',
        config: built.config,
        levels: built.levels,
        openedAt: Date.now(),
        waitingSince: null,
      });
      this.gridExecutor
        .openGrid(symbol, built.config, built.levels)
        .catch((e) =>
          this.logger.error(
            `${symbol}: openGrid FLOOR_DETECTED failed — ${(e as Error).message}`,
          ),
        );
      return 'FLOOR_DETECTED_REOPEN';
    }

    return 'WAITING';
  }

  private async handleTrendingActive(
    symbol: string,
    state: SgSymbolState,
    snapshot: SgRegimeSnapshot,
  ): Promise<string> {
    const regime = snapshot.regime;

    // Dirección cambió o ya no es trending
    const sameDirection =
      regime === 'TRENDING' &&
      snapshot.trendDir === state.config?.type;

    if (regime === 'TRENDING' && sameDirection) return 'HOLD';

    this.closeGrid(symbol, state, 'REGIME_CHANGED', 'IDLE', snapshot.price);
    return 'CLOSED_TREND_END';
  }

  private async handlePaused(
    symbol: string,
    _state: SgSymbolState,
    snapshot: SgRegimeSnapshot,
  ): Promise<string> {
    const regime = snapshot.regime;
    if (regime === 'NO_GRID') return 'PAUSED';

    // Mercado recuperado — volver a IDLE para que en el próximo scan se abra
    this.gridState.set(symbol, { state: 'IDLE', waitingSince: null });
    return 'UNPAUSED';
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  private closeGrid(
    symbol: string,
    state: SgSymbolState,
    reason: SgCloseReason,
    nextState: SgSymbolState['state'],
    closePrice: number,
  ): void {
    const now = Date.now();
    const openedAt = state.openedAt ?? now;
    const daysActive = (now - openedAt) / 86400000;

    // Cancelar órdenes en Binance antes de actualizar el estado
    this.gridExecutor
      .closeGrid(symbol)
      .catch((e) =>
        this.logger.error(
          `${symbol}: closeGrid failed — ${(e as Error).message}`,
        ),
      );

    logGridClosed({
      symbol,
      reason,
      pnl: state.pnlAccumUSD,
      rts: state.roundTrips,
      days: Math.round(daysActive),
    });

    if (state.config) {
      const episode: SgEpisodeRecord = {
        tradeId: `SG-${new Date(openedAt).toISOString().slice(0, 10).replace(/-/g, '')}-${symbol}-${state.config.type}-${new Date(openedAt).toISOString().slice(11, 19).replace(/:/g, '')}`,
        symbol,
        type: state.config.type,
        openedAt,
        closedAt: now,
        daysActive,
        capitalUSD: state.config.capitalUSD,
        pnlUSD: state.pnlAccumUSD,
        roundTrips: state.roundTrips,
        reanchors: state.reanchors,
        closeReason: reason,
        regimeAtOpen: state.lastRegime ?? 'LATERAL',
        trendDirAtOpen:
          state.config.type === 'LONG'
            ? 'LONG'
            : state.config.type === 'SHORT'
              ? 'SHORT'
              : null,
        centerPrice: state.config.centerPrice,
        closePrice,
      };
      this.gridState.appendEpisode(episode);
    }

    // Cancelar stop dinámico si existe antes de liberar capital
    if (state.stopOrderId) {
      this.gridExecutor
        .cancelStop(symbol, state.stopOrderId)
        .catch((e) =>
          this.logger.error(
            `${symbol}: cancelStop on close failed — ${(e as Error).message}`,
          ),
        );
    }

    this.capitalPool.release(symbol);
    this.gridState.set(symbol, {
      state: nextState,
      config: null,
      levels: [],
      openedAt: null,
      pnlAccumUSD: 0,
      roundTrips: 0,
      reanchors: 0,
      stopOrderId: null,
      liqPrice: null,
      stopPrice: null,
      ...(nextState === 'NEUTRAL_WAITING'
        ? { waitingSince: now }
        : { waitingSince: null }),
    });
  }
}
