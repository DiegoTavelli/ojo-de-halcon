import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { KLine, Tick } from 'src/interfaces';
import { DivergenceService } from './divergence.service';
import { IndicatorsService } from './indicators.service';
import { TrendFilterService } from './trend-filter.service';

const KLINE_INTERVAL = 15 * 60 * 1000; // 15 minutes

@Injectable()
export class ScreenerService {
  private klines: { [symbol: string]: KLine[] } = {};
  private partialKlines: { [symbol: string]: Partial<KLine> } = {};
  private lastPrices: { [symbol: string]: number } = {};
  private readonly logger = new Logger(ScreenerService.name);

  constructor(
    private readonly indicatorsService: IndicatorsService,
    private readonly divergenceService: DivergenceService,
    private readonly trendFilterService: TrendFilterService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  public getKlines(symbol: string): KLine[] {
    return this.klines[symbol] || [];
  }

  public getLastPrice(symbol: string): number | undefined {
    return this.lastPrices[symbol];
  }

  @OnEvent('tick.updated', { async: true })
  handleTickUpdate(tick: Tick & { symbol: string; interval: string }) {
    const { symbol, price, qty, time } = tick;
    this.lastPrices[symbol] = price;

    if (!this.klines[symbol]) {
      this.klines[symbol] = [];
    }

    const partialKline = this.partialKlines[symbol];

    if (!partialKline || time >= partialKline.closeTime!) {
      // Finalize the previous kline if it exists
      if (partialKline) {
        const completeKline = partialKline as KLine;
        this.klines[symbol].push(completeKline);
        this.eventEmitter
          .emitAsync('kline.updated', { ...completeKline, symbol })
          .catch((err) => this.logger.error(err));

        if (this.klines[symbol].length > 200) {
          this.klines[symbol].shift();
        }
      }

      // Start a new kline
      const openTime = Math.floor(time / KLINE_INTERVAL) * KLINE_INTERVAL;
      this.partialKlines[symbol] = {
        openTime,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: qty,
        closeTime: openTime + KLINE_INTERVAL,
        trades: 1,
      };
    } else {
      // Update the current partial kline
      partialKline.high = Math.max(partialKline.high!, price);
      partialKline.low = Math.min(partialKline.low!, price);
      partialKline.close = price;
      partialKline.volume = (partialKline.volume || 0) + qty;
      partialKline.trades = (partialKline.trades || 0) + 1;
    }
  }

  @OnEvent('kline.updated', { async: true })
  handleKlineUpdate(kLine: KLine & { symbol: string }) {
    if (!this.klines[kLine.symbol]) {
      this.klines[kLine.symbol] = [];
    }
    this.klines[kLine.symbol].push(kLine);

    // Keep a reasonable buffer of kLines
    if (this.klines[kLine.symbol].length > 200) {
      this.klines[kLine.symbol].shift();
    }

    this.checkForSignal(kLine.symbol);
    this.eventEmitter
      .emitAsync('kline.processed', kLine)
      .catch((err) => this.logger.error(err));
  }

  private checkForSignal(symbol: string) {
    const symbolKlines = this.klines[symbol];
    if (symbolKlines.length < 20) return; // Not enough data

    const closePrices = symbolKlines.map((k) => k.close);
    const rsi = this.indicatorsService.calculateRSI(closePrices);
    const lastRsi = rsi[rsi.length - 1];

    const bb = this.indicatorsService.calculateBollingerBands(closePrices);
    const lastBB = bb[bb.length - 1];
    const lastClose = closePrices[closePrices.length - 1];

    const isBearishDivergence =
      this.divergenceService.checkForBearishDivergence(symbolKlines);

    if (lastRsi > 70 && lastClose > lastBB.upper && isBearishDivergence) {
      this.eventEmitter
        .emitAsync('signal.found', { symbol })
        .catch((err) => this.logger.error(err));
    }
  }
}
