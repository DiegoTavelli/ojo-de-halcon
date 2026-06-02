import { PARAMS } from '../scanner.config';
import type { IDetector, DetectorContext } from './detector.interface';
import type { ScannerSignal } from '../signal/signal.types';

/**
 * T1 Confirmed detector.
 *
 * Trigger: squeeze just released (sqzEnd) + CI trending + EMA slope defined + score ≥ SCORE_MIN.
 * Score (0-4): CI strong (+1) | sqz duration (+1) | vol expansion (+1) | MACD 1h aligned (+1).
 * MACD 1h aligned is mandatory — signal is vetoed if not aligned.
 */
export class T1Detector implements IDetector {
  readonly source = 'T1' as const;

  evaluate(symbol: string, ctx: DetectorContext): ScannerSignal | null {
    const { squeeze: sq, macd } = ctx;
    const { CI_THRESHOLD, SLOPE_MIN, SCORE_MIN, TP_PCT, SL_PCT } = PARAMS;

    // Prerequisites
    if (!sq.sqzEnd)          return null;
    if (sq.ci14 >= CI_THRESHOLD) return null;

    const slopeUp = sq.slope >  SLOPE_MIN;
    const slopeDn = sq.slope < -SLOPE_MIN;
    if (!slopeUp && !slopeDn) return null;

    // Direction
    const isLong  = slopeUp;
    const macdOk  = isLong ? macd.isBull : macd.isBear;
    if (!macdOk) return null; // MACD 1h not aligned → veto

    // Score
    const sMacd = 1; // already gated above
    const score = sq.s_ci + sq.s_sqz + sq.s_vol + sMacd;
    if (score < SCORE_MIN) return null;

    const direction = isLong ? 'LONG' : 'SHORT';
    const price     = sq.close;

    return {
      symbol,
      direction,
      source:   'T1',
      price,
      ci14:     sq.ci14,
      sqzDur:   sq.sqzDur,
      volRatio: sq.volRatio,
      t1Score:  score,
      macdHist: macd.histogram,
      tp: direction === 'LONG'
        ? +(price * (1 + TP_PCT / 100)).toFixed(6)
        : +(price * (1 - TP_PCT / 100)).toFixed(6),
      sl: direction === 'LONG'
        ? +(price * (1 - SL_PCT / 100)).toFixed(6)
        : +(price * (1 + SL_PCT / 100)).toFixed(6),
      ts: Date.now(),
    };
  }
}
