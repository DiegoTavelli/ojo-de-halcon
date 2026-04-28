import { Injectable, Logger } from '@nestjs/common';
import { KLine } from '../../interfaces';
import { detectPivots } from './smart-money-concepts/smartMoneyConcepts/pivots';
import { detectOrderBlocks } from './smart-money-concepts/smartMoneyConcepts/orderBlocks';
import { TrendContext } from './smart-money-concepts/smartMoneyConcepts/types';

export type Candle = {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  time?: number;
};

export enum Bias {
  BULLISH = 'BULLISH',
  BEARISH = 'BEARISH',
}

export type Pivot = {
  currentLevel: number;
  lastLevel: number;
  crossed: boolean;
  barTime?: number;
  barIndex: number;
  type: 'high' | 'low';
  label?: 'HH' | 'LH' | 'LL' | 'HL';
  trendContext?: TrendContext;
};

export type OrderBlock = {
  barHigh: number;
  barLow: number;
  barTime: number;
  bias: Bias;
};

export interface StructureBreak {
  type: 'BOS' | 'CHoCH';
  direction: Bias;
  price: number;
  timestamp: number;
}

export interface SMCSignals {
  pivots: Pivot[];
  orderBlocks: OrderBlock[];
  currentBias: Bias | null;
  strongSignal: boolean;
  lastStructureBreak?: StructureBreak;
  // Full history of structure breaks for multi-timeframe analysis
  structureBreaks: StructureBreak[];
}

export interface SMCConfig {
  enabled: boolean;
  pivotSize: number;
  filterSignals: boolean;
  // Tolerance for "near order block" — 1% default works well for crypto
  orderBlockTolerance?: number;
}

@Injectable()
export class SmartMoneyConceptsService {
  private readonly logger = new Logger(SmartMoneyConceptsService.name);

  private convertKLinesToCandles(klines: KLine[]) {
    return klines.map((kline, index) => ({
      open: kline.open,
      high: kline.high,
      low: kline.low,
      close: kline.close,
      volume: kline.volume,
      time: kline.openTime,
      index,
    }));
  }

  calculateSMCSignals(klines: KLine[], config: SMCConfig): SMCSignals {
    if (!config.enabled) {
      return { pivots: [], orderBlocks: [], currentBias: null, strongSignal: false, structureBreaks: [] };
    }

    if (klines.length < config.pivotSize * 2 + 1) {
      this.logger.warn(`Insufficient data for SMC. Need ${config.pivotSize * 2 + 1}, got ${klines.length}`);
      return { pivots: [], orderBlocks: [], currentBias: null, strongSignal: false, structureBreaks: [] };
    }

    const candles = this.convertKLinesToCandles(klines);
    const pivots  = detectPivots(candles, config.pivotSize);
    const orderBlocks = detectOrderBlocks(candles, pivots);

    const structureBreaks  = this.detectAllStructureBreaks(pivots);
    const lastStructureBreak = structureBreaks.at(-1);
    const currentBias      = this.determineCurrentBias(pivots, structureBreaks);
    const strongSignal     = this.evaluateSignalStrength(pivots, orderBlocks, currentBias, structureBreaks);

    this.logger.debug(
      `SMC: ${pivots.length} pivots | ${orderBlocks.length} OBs | bias: ${currentBias} | ` +
      `last: ${lastStructureBreak?.type ?? 'none'} ${lastStructureBreak?.direction ?? ''}`
    );

    return { pivots, orderBlocks, currentBias, strongSignal, lastStructureBreak, structureBreaks };
  }

  /**
   * Detects ALL structure breaks in the pivot sequence and correctly classifies each as
   * BOS (continuation) or CHoCH (trend change).
   *
   * Rules:
   *   BOS BULLISH  — in a BULLISH trend, price makes a new HH  (trend continues up)
   *   BOS BEARISH  — in a BEARISH trend, price makes a new LL   (trend continues down)
   *   CHoCH BULLISH — in a BEARISH trend, price breaks above a LH (first sign of reversal UP)
   *   CHoCH BEARISH — in a BULLISH trend, price breaks below a HL (first sign of reversal DOWN)
   */
  private detectAllStructureBreaks(pivots: Pivot[]): StructureBreak[] {
    const breaks: StructureBreak[] = [];
    if (pivots.length < 3) return breaks;

    for (let i = 2; i < pivots.length; i++) {
      const curr = pivots[i];
      const trend = curr.trendContext ?? TrendContext.NEUTRAL;
      if (trend === TrendContext.NEUTRAL || !curr.label) continue;

      let breakType: 'BOS' | 'CHoCH' | null = null;
      let direction: Bias | null = null;

      if (curr.type === 'high') {
        if (curr.label === 'HH') {
          // Price broke above previous swing high
          if (trend === TrendContext.BULLISH) {
            breakType = 'BOS';
            direction = Bias.BULLISH;
          } else if (trend === TrendContext.BEARISH) {
            // Price broke above a LH in a downtrend → CHoCH, potential reversal
            breakType = 'CHoCH';
            direction = Bias.BULLISH;
          }
        }
        // LH in bullish trend = CHoCH warning (momentum loss), but price hasn't broken down yet → not a break
      }

      if (curr.type === 'low') {
        if (curr.label === 'LL') {
          if (trend === TrendContext.BEARISH) {
            breakType = 'BOS';
            direction = Bias.BEARISH;
          } else if (trend === TrendContext.BULLISH) {
            // Price broke below a HL in an uptrend → CHoCH, potential reversal
            breakType = 'CHoCH';
            direction = Bias.BEARISH;
          }
        }
      }

      if (breakType && direction) {
        breaks.push({
          type: breakType,
          direction,
          price: curr.currentLevel,
          timestamp: curr.barTime ?? 0,
        });
      }
    }

    return breaks;
  }

  /**
   * Determines current market bias.
   * CHoCH carries more weight than BOS — it signals a trend change.
   * Uses the last 6 structure breaks; a recent CHoCH resets the bias.
   */
  private determineCurrentBias(pivots: Pivot[], structureBreaks: StructureBreak[]): Bias | null {
    if (structureBreaks.length === 0) {
      // Fallback: vote on last 4 pivots if no structure breaks yet
      if (pivots.length < 2) return null;
      const recent = pivots.slice(-4);
      let bull = 0, bear = 0;
      for (const p of recent) {
        if (p.label === 'HH' || p.label === 'HL') bull++;
        if (p.label === 'LL' || p.label === 'LH') bear++;
      }
      if (bull > bear) return Bias.BULLISH;
      if (bear > bull) return Bias.BEARISH;
      return null;
    }

    // Walk recent breaks backwards; CHoCH is a hard reset
    const recent = structureBreaks.slice(-6);
    let bullScore = 0;
    let bearScore = 0;

    for (let i = 0; i < recent.length; i++) {
      const weight = i + 1; // more recent = higher weight
      const sb = recent[i];
      const points = sb.type === 'CHoCH' ? weight * 2 : weight; // CHoCH counts double

      if (sb.direction === Bias.BULLISH) bullScore += points;
      else bearScore += points;
    }

    if (bullScore > bearScore) return Bias.BULLISH;
    if (bearScore > bullScore) return Bias.BEARISH;
    return null;
  }

  /**
   * A signal is "strong" when:
   * 1. Bias is defined
   * 2. At least one order block aligned with bias exists
   * 3. Recent structure shows at least one CHoCH or two BOS in bias direction
   */
  private evaluateSignalStrength(
    pivots: Pivot[],
    orderBlocks: OrderBlock[],
    bias: Bias | null,
    structureBreaks: StructureBreak[],
  ): boolean {
    if (!bias || pivots.length < 3) return false;

    const alignedBlocks = orderBlocks.filter(ob => ob.bias === bias);
    if (alignedBlocks.length === 0) return false;

    const recent = structureBreaks.slice(-4);
    const alignedBreaks = recent.filter(sb => sb.direction === bias);
    const hasCHoCH = alignedBreaks.some(sb => sb.type === 'CHoCH');
    const bosCount  = alignedBreaks.filter(sb => sb.type === 'BOS').length;

    return hasCHoCH || bosCount >= 2;
  }

  /**
   * Checks if current price is within the range of an order block.
   * Default tolerance 1% — appropriate for crypto's intraday volatility.
   * Tolerance is measured from the order block midpoint.
   */
  isNearOrderBlock(
    currentPrice: number,
    orderBlocks: OrderBlock[],
    tolerance = 0.01,
  ): OrderBlock | null {
    for (const block of orderBlocks) {
      // Price inside the block zone
      if (currentPrice >= block.barLow && currentPrice <= block.barHigh) {
        return block;
      }
      // Price within tolerance% of the block midpoint
      const mid = (block.barHigh + block.barLow) / 2;
      if (Math.abs(currentPrice - mid) / currentPrice <= tolerance) {
        return block;
      }
    }
    return null;
  }

  /**
   * Final gate: should we take this trade signal?
   * Requires bias alignment + strong signal + near a relevant order block.
   */
  shouldTakeSignal(signals: SMCSignals, side: 'LONG' | 'SHORT', currentPrice: number): boolean {
    if (!signals.strongSignal || !signals.currentBias) return false;

    const biasAligned =
      (side === 'LONG'  && signals.currentBias === Bias.BULLISH) ||
      (side === 'SHORT' && signals.currentBias === Bias.BEARISH);

    if (!biasAligned) return false;

    const nearBlock = this.isNearOrderBlock(currentPrice, signals.orderBlocks);
    if (nearBlock && nearBlock.bias === signals.currentBias) return true;

    // Also accept if there was a recent CHoCH in the signal direction (high conviction)
    const recentCHoCH = signals.structureBreaks
      .slice(-3)
      .some(sb => sb.type === 'CHoCH' && sb.direction === signals.currentBias);

    return recentCHoCH && signals.strongSignal;
  }
}
