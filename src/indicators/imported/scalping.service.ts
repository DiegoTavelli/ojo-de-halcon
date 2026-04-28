import { Injectable, Logger } from '@nestjs/common';
import { Tick } from 'src/interfaces';

export interface ScalpingSignal {
  symbol: string;
  side: 'BUY' | 'SELL';
  price: number;
  confidence: number;
}

interface ScalpingConfig {
  windowSize: number;
  imbalanceThreshold: number;
  priceConfirmation: boolean;
  minTotalVolume: number;
}

@Injectable()
export class ScalpingService {
  private readonly logger = new Logger(ScalpingService.name);
  private readonly recentTicks = new Map<string, Tick[]>();
  private readonly config: ScalpingConfig = {
    windowSize: 100,
    imbalanceThreshold: 2.5,
    priceConfirmation: true,
    minTotalVolume: 1,
  };

  public analyzeTick(tick: Tick & { symbol: string }): ScalpingSignal | null {
    const { symbol } = tick;

    if (!this.recentTicks.has(symbol)) {
      this.recentTicks.set(symbol, []);
    }

    const ticks = this.recentTicks.get(symbol)!;
    ticks.push(tick);

    if (ticks.length > this.config.windowSize) {
      ticks.shift();
    }

    if (ticks.length < this.config.windowSize) {
      return null;
    }

    let buyVolume = 0;
    let sellVolume = 0;
    let totalPrice = 0;

    for (const t of ticks) {
      if (t.isBuyerMaker) {
        sellVolume += t.qty;
      } else {
        buyVolume += t.qty;
      }
      totalPrice += t.price;
    }

    const totalVolume = buyVolume + sellVolume;
    if (totalVolume < this.config.minTotalVolume) {
      return null;
    }

    const averagePrice = totalPrice / ticks.length;
    const buyToSellRatio =
      sellVolume > 0 ? buyVolume / sellVolume : buyVolume > 0 ? Infinity : 1;
    const sellToBuyRatio =
      buyVolume > 0 ? sellVolume / buyVolume : sellVolume > 0 ? Infinity : 1;

    if (buyToSellRatio > this.config.imbalanceThreshold) {
      if (this.config.priceConfirmation && tick.price < averagePrice) {
        return null;
      }
      this.logger.debug(
        `Scalping BUY signal for ${symbol} - Ratio: ${buyToSellRatio.toFixed(
          2,
        )}`,
      );
      return {
        symbol,
        side: 'BUY',
        price: tick.price,
        confidence: buyToSellRatio / this.config.imbalanceThreshold,
      };
    }

    if (sellToBuyRatio > this.config.imbalanceThreshold) {
      if (this.config.priceConfirmation && tick.price > averagePrice) {
        return null;
      }
      this.logger.debug(
        `Scalping SELL signal for ${symbol} - Ratio: ${sellToBuyRatio.toFixed(
          2,
        )}`,
      );
      return {
        symbol,
        side: 'SELL',
        price: tick.price,
        confidence: sellToBuyRatio / this.config.imbalanceThreshold,
      };
    }

    return null;
  }
}
