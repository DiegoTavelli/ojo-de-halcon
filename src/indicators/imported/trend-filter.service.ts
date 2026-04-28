import { Injectable, Logger } from '@nestjs/common';
import { IndicatorsService } from './indicators.service';
import { KLine } from 'src/interfaces';

@Injectable()
export class TrendFilterService {
  private readonly logger = new Logger(TrendFilterService.name);

  constructor(private readonly indicatorsService: IndicatorsService) {}

  isUptrend(klines4h: KLine[]): boolean {
    this.logger.debug('Checking for uptrend...');
    if (klines4h.length < 200) {
      this.logger.debug('Not enough data for trend analysis.');
      return false; // Not enough data
    }

    const prices = klines4h.map((k) => k.close);
    const ema200 = this.indicatorsService.calculateEMA(prices, 200);
    const lastPrice = prices[prices.length - 1];
    const lastEma = ema200[ema200.length - 1];

    const uptrend = lastPrice > lastEma;
    this.logger.debug(
      `Is uptrend? ${uptrend} (Last Price: ${lastPrice}, EMA200: ${lastEma})`,
    );
    return uptrend;
  }
}
