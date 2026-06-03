import { PARAMS } from '../scanner.config';
import type { IDetector, DetectorContext } from './detector.interface';
import type { ScannerSignal } from '../signal/signal.types';

/**
 * Early Touch (ET) detector.
 *
 * Trigger: during active squeeze (sqzOn) with enough duration.
 *   SHORT: forming candle high crosses above BB upper (exact cross, like BB dual production).
 *   LONG:  forming candle low approaches BB lower within ET_LONG_PCT (3% by default).
 *
 * MACD 1h aligned is mandatory in both directions.
 * CI must be in trending regime.
 */
export class EtDetector implements IDetector {
  readonly source = 'ET' as const;

  evaluate(symbol: string, ctx: DetectorContext): ScannerSignal | null {
    const { squeeze: sq, macd } = ctx;
    const { CI_THRESHOLD, SQZ_MIN_ET, ET_LONG_PCT, TP_PCT, SL_PCT } = PARAMS;

    // Prerequisites
    if (!sq.sqzOn)               return null;
    if (sq.ci14 >= CI_THRESHOLD) return null;
    if (sq.sqzDur < SQZ_MIN_ET) return null;

    // SHORT — price crosses above BB upper (forming candle high)
    const shortTouch = sq.curHigh >= sq.bb.upper;
    if (shortTouch && macd.isBear) {
      const price = sq.close;
      return {
        symbol,
        direction: 'SHORT',
        source:    'ET',
        price,
        ci14:     sq.ci14,
        sqzDur:   sq.sqzDur,
        volRatio: sq.volRatio,
        t1Score:  0,
        macdHist: macd.histogram,
        tp: +(price * (1 - TP_PCT / 100)).toFixed(6),
        sl: +(price * (1 + SL_PCT / 100)).toFixed(6),
        ts: Date.now(),
      };
    }

    // LONG — price approaches BB lower within ET_LONG_PCT
    const longTouch = sq.curLow <= sq.bb.lower * (1 + ET_LONG_PCT);
    if (longTouch && macd.isBull) {
      const price = sq.close;
      return {
        symbol,
        direction: 'LONG',
        source:    'ET',
        price,
        ci14:     sq.ci14,
        sqzDur:   sq.sqzDur,
        volRatio: sq.volRatio,
        t1Score:  0,
        macdHist: macd.histogram,
        tp: +(price * (1 + TP_PCT / 100)).toFixed(6),
        sl: +(price * (1 - SL_PCT / 100)).toFixed(6),
        ts: Date.now(),
      };
    }

    return null;
  }
}
