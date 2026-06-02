import type { ScannerSignal } from '../signal/signal.types';

// ─── Motor context DTOs (mirrors motor HTTP response shapes) ──────────────────

export interface SqueezeDto {
  symbol:   string;
  sqzOn:    boolean;
  sqzEnd:   boolean;
  sqzDur:   number;
  bb:       { upper: number; lower: number; mid: number };
  ci14:     number;
  slope:    number;
  close:    number;
  curHigh:  number;
  curLow:   number;
  curOpen:  number;
  curClose: number;
  volRatio: number;
  s_ci:     0 | 1;
  s_sqz:    0 | 1;
  s_vol:    0 | 1;
}

export interface MacdDto {
  isBull:        boolean;
  isBear:        boolean;
  histogram:     number;
  histogramPrev: number;
}

export interface DetectorContext {
  squeeze: SqueezeDto;
  macd:    MacdDto;
}

// ─── Detector interface ───────────────────────────────────────────────────────

export interface IDetector {
  readonly source: 'T1' | 'ET';

  /**
   * Evaluates context for a symbol.
   * Returns a ScannerSignal if conditions are met, null otherwise.
   */
  evaluate(symbol: string, ctx: DetectorContext): ScannerSignal | null;
}
