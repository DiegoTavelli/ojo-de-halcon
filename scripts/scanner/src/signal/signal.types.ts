// ─── Signal types — shared between detectors and emitter ─────────────────────

export type Direction = 'LONG' | 'SHORT';
export type SignalSource = 'T1' | 'ET' | 'BB_DUAL_V2';

export interface ScannerSignal {
  symbol:    string;
  direction: Direction;
  source:    SignalSource;

  // Context at signal time
  price:    number;
  ci14:     number;
  sqzDur:   number;
  volRatio: number;

  // Score (T1 only — 0 for ET)
  t1Score:  number;

  // MACD 1h state
  macdHist: number;

  // Proposed TP/SL (motor may override)
  tp: number;
  sl: number;

  ts: number; // unix ms

  // Enriched fields — populated by SnapshotEnricher before POST
  btcBias?:  string;
  funding?:  number;
  obRatio?:  number;
  mechaPct?: number;
  /** (price - bbMid) / (bbUpper - bbMid). SHORT near 1.0, LONG near -1.0. Used by SL gate in motor. */
  bbPct?:    number;
}

/** Shape posted to motor /colibri/signal — extends existing ColibriSignal */
export interface MotorSignalPayload {
  symbol:    string;
  direction: Direction;
  score:     number;     // t1Score for T1, 0 for ET
  entry:     number;
  tp:        number;
  sl:        number;
  volRatio:  number;
  rsi15m:    number;     // 0 if not computed (scanner no longer computes RSI — motor does)
  rsi1h:     number;
  btcBias:   string;
  hourUTC:   number;
  monthUTC:  number;
  funding:   number;
  bb_pct:    number;
  obRatio:   number;
  mechaPct:  number;
  // Extended fields (ignored by motor if not recognised)
  source?:   SignalSource;
  ci14?:     number;
  sqzDur?:   number;
  macdHist?: number;
}
