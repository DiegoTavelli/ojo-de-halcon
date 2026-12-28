import { Controller, Get, Post, Query } from '@nestjs/common';
import { GridStateService } from './state/grid-state.service';
import { CapitalPoolService } from './pool/capital-pool.service';
import { SmartGridService } from './smart-grid.service';
import { GridExecutorService } from './grid-executor/grid-executor.service';
import { SG_SYMBOL_PARAMS } from './smart-grid.config';

@Controller('smart-grid')
export class SmartGridController {
  constructor(
    private readonly gridState: GridStateService,
    private readonly pool: CapitalPoolService,
    private readonly smartGrid: SmartGridService,
    private readonly executor: GridExecutorService,
  ) {}

  /**
   * Estado completo: todos los símbolos + pool.
   * Consumido por la UI /smart-grids.
   */
  @Get('state')
  getState() {
    const states = this.gridState.getAll();
    const poolState = this.pool.getSnapshot();

    // Incluir también los símbolos configurados pero sin estado aún (IDLE implícito)
    const symbols: Record<string, unknown> = {};
    for (const sym of Object.keys(SG_SYMBOL_PARAMS)) {
      symbols[sym] = states[sym] ?? {
        symbol: sym,
        state: 'IDLE',
        config: null,
        levels: [],
        openedAt: null,
        waitingSince: null,
        reanchors: 0,
        pnlAccumUSD: 0,
        roundTrips: 0,
        lastRegime: null,
        stopOrderId: null,
        liqPrice: null,
        stopPrice: null,
        fillsLastTs: null,
        updatedAt: 0,
      };
    }

    return { symbols, pool: poolState };
  }

  /** Balance USDT disponible en la sub-cuenta de Binance. */
  @Get('balance')
  async getBalance() {
    const usdt = await this.executor.getUsdtBalance();
    return { usdtBalance: usdt };
  }

  /** Historia de episodios cerrados (últimos 30 días). */
  @Get('history')
  getHistory() {
    return this.gridState.getRecentEpisodes(30);
  }

  /**
   * Eventos del día (FILL, ROUND_TRIP, REPLENISH, REANCHOR, STOP_HIT).
   * ?date=YYYY-MM-DD — por defecto hoy en ART (UTC-3).
   */
  @Get('events')
  getEvents(@Query('date') date?: string) {
    const target =
      date ?? new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
    return this.gridState.getGridEvents(target);
  }

  /**
   * Fuerza un scan inmediato sin esperar el cron diario.
   * ADVERTENCIA: si se llama mid-day, usa la vela diaria aún abierta (incompleta).
   * Usar solo para: primera puesta en marcha o recuperación tras caída del motor.
   * En producción continua, dejar que corra el cron 00:05 ART.
   */
  @Post('scan')
  async triggerScan() {
    const horaArt = new Date(Date.now() - 3 * 3600000);
    const esMidDay =
      horaArt.getUTCHours() !== 3 || horaArt.getUTCMinutes() > 10;
    if (esMidDay) {
      process.stdout.write(
        `[SG] ⚠️  SCAN MANUAL mid-day (${horaArt.toISOString().slice(11, 16)} ART) — vela diaria incompleta\n`,
      );
    }
    await this.smartGrid.dailyScan();
    return {
      ok: true,
      ts: Date.now(),
      warning: esMidDay ? 'mid-day scan: incomplete daily candle' : null,
    };
  }
}
