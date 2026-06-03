import * as fs from 'fs';
import * as path from 'path';
import type { SignalSource } from './signal.types';

// dist/signal/ → ../../../../ = repo root → scripts/motor/data/...
const STATE_FILE = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/live-operations/scanner-dedup-state.json',
);

type DedupState = Record<string, number>; // key → sqzDur

function loadState(): Map<string, number> {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as DedupState;
    return new Map(Object.entries(raw));
  } catch {
    return new Map();
  }
}

function saveState(map: Map<string, number>): void {
  try {
    const out: DedupState = Object.fromEntries(map);
    fs.writeFileSync(STATE_FILE, JSON.stringify(out, null, 2));
  } catch {
    // non-fatal
  }
}

/**
 * Prevents re-emitting the same signal for a symbol within the same squeeze.
 * State is persisted to JSON so scanner restarts don't lose dedup context.
 */
export class SignalDedup {
  // key: `${symbol}:${source}:${direction}` → last sqzDur at emission
  private readonly emitted: Map<string, number>;

  constructor() {
    this.emitted = loadState();
  }

  private key(symbol: string, source: SignalSource, direction: string): string {
    return `${symbol}:${source}:${direction}`;
  }

  isDuplicate(
    symbol:    string,
    source:    SignalSource,
    direction: string,
    sqzDur:    number,
    sqzOn:     boolean,
  ): boolean {
    if (!sqzOn) {
      for (const k of this.emitted.keys()) {
        if (k.startsWith(`${symbol}:`)) this.emitted.delete(k);
      }
      saveState(this.emitted);
      return false;
    }

    const k    = this.key(symbol, source, direction);
    const prev = this.emitted.get(k);

    if (prev !== undefined && sqzDur - prev < 4) return true;

    return false;
  }

  mark(symbol: string, source: SignalSource, direction: string, sqzDur: number): void {
    this.emitted.set(this.key(symbol, source, direction), sqzDur);
    saveState(this.emitted);
  }
}
