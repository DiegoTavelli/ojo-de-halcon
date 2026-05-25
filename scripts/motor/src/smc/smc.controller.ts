import { Controller, Get, Param, Query, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { SmcService, SmcInterval } from './smc.service';

@Controller('smc')
export class SmcController {
  private readonly logger = new Logger(SmcController.name);

  constructor(private readonly smc: SmcService) {}

  /**
   * GET /smc/:symbol
   *
   * Returns SMC structure for a symbol.
   *
   * Query params:
   *   interval    — candle interval (default: 15m)
   *   limit       — number of candles to fetch (default: 500, max: 1000)
   *   swingSize   — macro pivot lookback bars (default: 50)
   *   internalSize — micro pivot lookback bars (default: 5)
   *
   * Example:
   *   GET /smc/LINKUSDT?interval=15m
   *   GET /smc/SOLUSDT?interval=1h&swingSize=50
   */
  @Get(':symbol')
  async getSmc(
    @Param('symbol') symbol: string,
    @Query('interval') interval?: string,
    @Query('limit') limit?: string,
    @Query('swingSize') swingSize?: string,
    @Query('internalSize') internalSize?: string,
  ) {
    try {
      const result = await this.smc.getSmc({
        symbol,
        interval: (interval ?? '15m') as SmcInterval,
        limit: limit ? parseInt(limit, 10) : 500,
        swingSize: swingSize ? parseInt(swingSize, 10) : 50,
        internalSize: internalSize ? parseInt(internalSize, 10) : 5,
      });

      this.logger.debug(
        `${symbol} ${interval ?? '15m'}: swing=${result.swingBias} internal=${result.internalBias} ` +
        `H=${result.trailingHigh.price}(${result.trailingHigh.label}) L=${result.trailingLow.price}(${result.trailingLow.label})`,
      );

      return result;
    } catch (e: unknown) {
      const msg = (e as Error).message;
      this.logger.error(`SMC error for ${symbol}: ${msg}`);
      throw new HttpException(`SMC error: ${msg}`, HttpStatus.BAD_GATEWAY);
    }
  }
}
