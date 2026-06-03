import { Controller, Get, Param, Query } from '@nestjs/common';
import { MacdService } from './macd.service';
import type { MacdDirectionState, MacdInterval, MacdSeriesResult } from './macd.types';

@Controller('macd')
export class MacdController {
  constructor(private readonly macdService: MacdService) {}

  /**
   * GET /macd/:symbol
   * Returns full MACD series result for the symbol.
   * Query params: interval (default 1h), limit (default 60)
   */
  @Get(':symbol')
  async getSeries(
    @Param('symbol') symbol: string,
    @Query('interval') interval?: MacdInterval,
    @Query('limit') limit?: string,
  ): Promise<MacdSeriesResult> {
    return this.macdService.getSeries({
      symbol: symbol.toUpperCase(),
      interval,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  /**
   * GET /macd/:symbol/direction
   * Returns simplified isBull/isBear state — used by the scanner.
   */
  @Get(':symbol/direction')
  async getDirection(
    @Param('symbol') symbol: string,
    @Query('interval') interval?: MacdInterval,
  ): Promise<MacdDirectionState> {
    return this.macdService.getDirection(symbol.toUpperCase(), interval);
  }
}
