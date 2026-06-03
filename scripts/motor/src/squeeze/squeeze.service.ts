import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as path from 'path';
import * as fs from 'fs';
import { calcSqueeze } from './squeeze-engine';
import type { Kline } from './squeeze-engine';
import type { SqueezeQuery, SqueezeSeriesResult } from './squeeze.types';

// ─── Env — same pattern as RsiService / MacdService ──────────────────────────
for (const file of [
  '../../../../build/.env',
  `../../../../build/.env.${process.env.BINANCE_ENV ?? 'production'}`,
]) {
  const p = path.resolve(__dirname, file);
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, 'utf-8').split('\n')) {
      const [k, ...v] = line.split('=');
      if (k?.trim() && v.length) process.env[k.trim()] = v.join('=').trim();
    }
  }
}

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

// ─── Squeeze state persistence ────────────────────────────────────────────────
const STATE_FILE = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/live-operations/colibri/squeeze/squeeze-state.json',
);

interface SqueezeStateEntry {
  sqzDur: number;
  sqzOn:  boolean;
}

function loadSqueezeState(): Map<string, SqueezeStateEntry> {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as Record<string, SqueezeStateEntry>;
    return new Map(Object.entries(raw));
  } catch {
    return new Map();
  }
}

function saveSqueezeState(
  durMap: Map<string, number>,
  sqzMap: Map<string, boolean>,
): void {
  const out: Record<string, SqueezeStateEntry> = {};
  for (const [sym, dur] of durMap) {
    out[sym] = { sqzDur: dur, sqzOn: sqzMap.get(sym) ?? false };
  }
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(out, null, 2));
  } catch {
    // non-fatal — state will be rebuilt from klines on next restart
  }
}

// ─── Defaults ────────────────────────────────────────────────────────────────
const DEFAULT_BB_PERIOD = 20;
const DEFAULT_BB_MULT = 2.0;
const DEFAULT_KC_PERIOD = 20;
const DEFAULT_KC_MULT = 1.5;
const DEFAULT_CI_PERIOD = 14;
const DEFAULT_LIMIT = 60;
const CI_STRONG = 35;
const SQZ_MIN_T1 = 5;
const VOL_THR = 1.2;

@Injectable()
export class SqueezeService {
  private readonly logger = new Logger(SqueezeService.name);

  /** Persisted squeeze duration per symbol — survives PM2 restarts via JSON file */
  private readonly sqzDurMap = new Map<string, number>();
  private readonly prevSqzMap = new Map<string, boolean>();

  constructor() {
    const saved = loadSqueezeState();
    for (const [sym, entry] of saved) {
      this.sqzDurMap.set(sym, entry.sqzDur);
      this.prevSqzMap.set(sym, entry.sqzOn);
    }
    if (saved.size > 0) {
      this.logger.log(`sqzDur state restaurado para ${saved.size} símbolo(s)`);
    }
  }

  // ── Fetch klines 15m ───────────────────────────────────────────────────────
  private fetchKlines(symbol: string, limit: number): Promise<Kline[]> {
    return new Promise((resolve, reject) => {
      // +1 to include the forming (current) candle — we'll split it off
      const urlPath = `/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${limit + 1}`;
      const url = new URL(urlPath, BASE_FAPI);

      https
        .get(
          {
            hostname: url.hostname,
            path: url.pathname + url.search,
            headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY ?? '' },
          },
          (res) => {
            let data = '';
            res.on('data', (chunk: string) => (data += chunk));
            res.on('end', () => {
              try {
                const raw = JSON.parse(data) as unknown[][];
                if (!Array.isArray(raw)) {
                  reject(
                    new Error(`Unexpected response: ${data.slice(0, 80)}`),
                  );
                  return;
                }
                const klines: Kline[] = raw.map((k) => ({
                  o: parseFloat(k[1] as string),
                  h: parseFloat(k[2] as string),
                  l: parseFloat(k[3] as string),
                  c: parseFloat(k[4] as string),
                  v: parseFloat(k[5] as string),
                }));
                resolve(klines);
              } catch (e) {
                reject(e instanceof Error ? e : new Error(String(e)));
              }
            });
          },
        )
        .on('error', reject);
    });
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /**
   * Returns the TTM Squeeze state for a symbol.
   * sqzDur persists across calls within the same process lifetime.
   */
  async getSeries(query: SqueezeQuery): Promise<SqueezeSeriesResult> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const all = await this.fetchKlines(query.symbol, limit);

    if (all.length < 5) {
      throw new Error(
        `SqueezeService: insufficient klines for ${query.symbol}`,
      );
    }

    // Split: closed klines | forming candle
    const forming = all[all.length - 1];
    const closed = all.slice(0, -1);

    // Update sqzDur with persisted state
    const prevOn = this.prevSqzMap.get(query.symbol) ?? false;
    const prevDur = this.sqzDurMap.get(query.symbol) ?? 0;

    const result = calcSqueeze(
      closed,
      query.bbPeriod ?? DEFAULT_BB_PERIOD,
      query.bbMult ?? DEFAULT_BB_MULT,
      query.kcPeriod ?? DEFAULT_KC_PERIOD,
      query.kcMult ?? DEFAULT_KC_MULT,
      query.ciPeriod ?? DEFAULT_CI_PERIOD,
      CI_STRONG,
      SQZ_MIN_T1,
      VOL_THR,
      prevDur,
    );

    if (!result) {
      throw new Error(
        `SqueezeService: calcSqueeze returned null for ${query.symbol}`,
      );
    }

    // Persist squeeze state — survives PM2 restarts
    const newDur = result.sqzOn ? prevDur + 1 : 0;
    this.sqzDurMap.set(query.symbol, newDur);
    this.prevSqzMap.set(query.symbol, result.sqzOn);
    saveSqueezeState(this.sqzDurMap, this.prevSqzMap);

    const sqzEnd = !result.sqzOn && prevOn;

    return {
      symbol: query.symbol,
      sqzOn: result.sqzOn,
      sqzEnd,
      sqzDur: newDur,
      bb: result.bb,
      ci14: result.ci14,
      slope: result.slope,
      close: closed[closed.length - 1].c,
      curHigh:  forming.h,
      curLow:   forming.l,
      curOpen:  forming.o,
      curClose: forming.c,
      volRatio: result.volRatio,
      s_ci: result.s_ci,
      s_sqz: result.s_sqz,
      s_vol: result.s_vol,
    };
  }
}
