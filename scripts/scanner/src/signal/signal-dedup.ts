import type { SignalSource } from './signal.types';

/**
 * Prevents re-emitting the same signal for a symbol within the same squeeze.
 * Resets automatically when the squeeze ends (sqzOn becomes false).
 */
export class SignalDedup {
  // key: `${symbol}:${source}:${direction}` → last sqzDur at emission
  private readonly emitted = new Map<string, number>();

  private key(symbol: string, source: SignalSource, direction: string): string {
    return `${symbol}:${source}:${direction}`;
  }

  /**
   * Returns true if this signal combination has already been emitted
   * within the current squeeze (same sqzDur window).
   */
  isDuplicate(
    symbol:    string,
    source:    SignalSource,
    direction: string,
    sqzDur:    number,
    sqzOn:     boolean,
  ): boolean {
    // Squeeze ended → clear all entries for this symbol
    if (!sqzOn) {
      for (const k of this.emitted.keys()) {
        if (k.startsWith(`${symbol}:`)) this.emitted.delete(k);
      }
      return false;
    }

    const k    = this.key(symbol, source, direction);
    const prev = this.emitted.get(k);

    // Allow re-emission only if sqzDur advanced by at least 4 bars
    if (prev !== undefined && sqzDur - prev < 4) return true;

    return false;
  }

  /** Mark this signal as emitted at the current sqzDur. */
  mark(symbol: string, source: SignalSource, direction: string, sqzDur: number): void {
    this.emitted.set(this.key(symbol, source, direction), sqzDur);
  }
}
