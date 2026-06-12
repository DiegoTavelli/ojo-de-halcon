import { Controller, Get } from '@nestjs/common';
import { GridStateService } from './state/grid-state.service';
import { CapitalPoolService } from './pool/capital-pool.service';
import { SG_SYMBOL_PARAMS } from './smart-grid.config';

@Controller('smart-grid')
export class SmartGridController {
  constructor(
    private readonly gridState: GridStateService,
    private readonly pool: CapitalPoolService,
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

  /** Historia de episodios cerrados (últimos 30 días). */
  @Get('history')
  getHistory() {
    return this.gridState.getRecentEpisodes(30);
  }
}
