import { Injectable, Logger } from '@nestjs/common';
import { IndicatorsService } from './indicators.service';
import { KLine } from 'src/interfaces';

@Injectable()
export class DivergenceService {
  private readonly logger = new Logger(DivergenceService.name);

  constructor(private readonly indicatorsService: IndicatorsService) {}

  // Basic implementation, will be improved
  checkForBearishDivergence(klines: KLine[]): boolean {
    if (klines.length < 2) return false;

    const prices = klines.map((k) => k.close);
    const rsi = this.indicatorsService.calculateRSI(prices);

    if (rsi.length < 2) return false;

    const lastPrice = prices[prices.length - 1];
    const prevPrice = prices[prices.length - 2];
    const lastRsi = rsi[rsi.length - 1];
    const prevRsi = rsi[rsi.length - 2];

    const hasDivergence = lastPrice > prevPrice && lastRsi < prevRsi;
    if (hasDivergence) {
      this.logger.debug('Bearish divergence detected.');
    }
    return hasDivergence;
  }
}
