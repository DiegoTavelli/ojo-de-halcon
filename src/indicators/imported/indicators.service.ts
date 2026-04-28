import { Injectable, Logger } from '@nestjs/common';
import { RSI, BollingerBands, EMA, OBV, ATR } from 'technicalindicators';
import { KLine } from 'src/interfaces';

@Injectable()
export class IndicatorsService {
  private readonly logger = new Logger(IndicatorsService.name);

  calculateRSI(closePrices: number[], period = 14): number[] {
    this.logger.debug(`Calculating RSI with period ${period}`);
    return RSI.calculate({ period, values: closePrices });
  }

  calculateBollingerBands(
    closePrices: number[],
    period = 20,
    stdDev = 2,
  ): any[] {
    this.logger.debug(
      `Calculating Bollinger Bands with period ${period} and stdDev ${stdDev}`,
    );
    return BollingerBands.calculate({
      period,
      values: closePrices,
      stdDev,
    });
  }

  calculateEMA(closePrices: number[], period = 200): number[] {
    this.logger.debug(`Calculating EMA with period ${period}`);
    return EMA.calculate({ period, values: closePrices });
  }

  calculateOBV(klines: { close: number; volume: number }[]): number[] {
    this.logger.debug('Calculating OBV');
    const obvInput = {
      close: klines.map((k) => k.close),
      volume: klines.map((k) => k.volume),
    };
    return OBV.calculate(obvInput);
  }

  calculateATR(klines: KLine[], period = 14): number[] {
    this.logger.debug(`Calculating ATR with period ${period}`);
    const atrInput = {
      high: klines.map((k) => k.high),
      low: klines.map((k) => k.low),
      close: klines.map((k) => k.close),
      period,
    };
    return ATR.calculate(atrInput);
  }
}
