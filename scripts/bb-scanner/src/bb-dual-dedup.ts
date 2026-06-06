import * as fs from 'fs';
import * as path from 'path';
import { BB_PARAMS } from './bb-scanner.config';

// Persiste en live-operations junto al scanner-dedup-state.json del ema-scanner
const STATE_FILE = path.resolve(
  __dirname,
  '../../../scripts/motor/data/live-operations/scanner-bb-dedup-state.json',
);

type DedupState = Record<string, number>; // key → timestamp de última emisión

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
    fs.writeFileSync(STATE_FILE, JSON.stringify(Object.fromEntries(map), null, 2));
  } catch {
    // non-fatal
  }
}

/**
 * Dedup por tiempo (90min) para BB_DUAL_V2.
 * A diferencia del ema-scanner (dedup por sqzDur), BB_DUAL opera en lateral
 * donde sqzOn=false siempre — el criterio debe ser temporal.
 */
export class BbDualDedup {
  private readonly emitted: Map<string, number>;

  constructor() {
    this.emitted = loadState();
    this.purgeExpired();
  }

  private key(symbol: string, direction: string): string {
    return `${symbol}:${direction}`;
  }

  isDuplicate(symbol: string, direction: string): boolean {
    const k    = this.key(symbol, direction);
    const last = this.emitted.get(k);
    if (last === undefined) return false;
    return Date.now() - last < BB_PARAMS.DEDUP_COOLDOWN_MS;
  }

  mark(symbol: string, direction: string): void {
    this.emitted.set(this.key(symbol, direction), Date.now());
    saveState(this.emitted);
  }

  /** Limpia entradas expiradas al arrancar para no acumular estado indefinidamente. */
  private purgeExpired(): void {
    let changed = false;
    for (const [k, ts] of this.emitted.entries()) {
      if (Date.now() - ts > BB_PARAMS.DEDUP_COOLDOWN_MS) {
        this.emitted.delete(k);
        changed = true;
      }
    }
    if (changed) saveState(this.emitted);
  }
}
