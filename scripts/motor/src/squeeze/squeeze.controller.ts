import { Controller, Get, Param, Query } from '@nestjs/common';
import { SqueezeService } from './squeeze.service';
import type { SqueezeSeriesResult } from './squeeze.types';

@Controller('squeeze')
export class SqueezeController {
  constructor(private readonly squeezeService: SqueezeService) {}

  /**
   * GET /squeeze/:symbol
   * Returns TTM Squeeze state for the symbol.
   * sqzDur is persisted in SqueezeService across calls.
   * Query params: limit (default 60)
   */
  @Get(':symbol')
  async getSeries(
    @Param('symbol') symbol: string,
    @Query('limit') limit?: string,
  ): Promise<SqueezeSeriesResult> {
    return this.squeezeService.getSeries({
      symbol: symbol.toUpperCase(),
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }
}
