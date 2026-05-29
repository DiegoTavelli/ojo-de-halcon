import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import { ExecutorService } from '../../executor/executor.service';
import type { WatcherState } from '../colibri-guard.service';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const BE_ENTRY_TRIGGER_PCT_DEFAULT = 0.5;
const BE_ENTRY_SL_OFFSET_PCT_DEFAULT = 0.1;

export type BeEntryAction =
  | { action: 'NONE' }
  | { action: 'MOVE_SL'; newSlId: number; bePrice: number; oldSlId: number };

@Injectable()
export class BeEntryMechanism {
  readonly logger = new Logger('BeEntryMechanism');

  constructor(private readonly executor: ExecutorService) {}

  async evaluate(
    symbol: string,
    state: WatcherState,
    price: number,
  ): Promise<BeEntryAction> {
    const { cfg } = state;

    if (state.beEntrySent) return { action: 'NONE' };
    if (cfg.slAlgoId <= 0) return { action: 'NONE' };

    // null = no configurado | ≥999 = sentinel "desactivado" desde JSON → mecanismo off
    if (cfg.beLockTriggerPct == null || cfg.beLockTriggerPct >= 999) return { action: 'NONE' };

    const triggerPct = cfg.beLockTriggerPct;
    const floorPct = cfg.beLockFloorPct ?? BE_ENTRY_SL_OFFSET_PCT_DEFAULT;

    const priceGainPct = (Math.abs(price - cfg.entry) / cfg.entry) * 100;
    const priceIsAdverse =
      cfg.side === 'SHORT' ? price >= cfg.entry : price <= cfg.entry;

    if (priceGainPct < triggerPct || priceIsAdverse) {
      return { action: 'NONE' };
    }

    const entryStr = cfg.entry.toString();
    const decimals = entryStr.includes('.') ? entryStr.split('.')[1].length : 0;
    const rawBePrice =
      cfg.side === 'LONG'
        ? cfg.entry * (1 + floorPct / 100)
        : cfg.entry * (1 - floorPct / 100);
    const bePrice = parseFloat(rawBePrice.toFixed(decimals));

    const newSlId = await this.executor.placeAlgoSL(
      symbol,
      cfg.side,
      cfg.qty,
      bePrice,
      cfg.tpAlgoId > 0,
    );

    if (newSlId <= 0) return { action: 'NONE' };

    const oldSlId = cfg.slAlgoId;

    const _R = '\x1b[0m',
      _B = '\x1b[1m',
      _CYAN = '\x1b[36m',
      _DIM = '\x1b[2m';
    process.stdout.write(
      `${_CYAN}┌─ 🔒 SL → BREAK-EVEN +0.1% ───────────────────────┐${_R}\n` +
        `${_CYAN}|${_R}  ${_B}${symbol}${_R}  sl_price=${_B}${bePrice.toFixed(decimals)}${_R}  precio_ganado=${_CYAN}${_B}+${priceGainPct.toFixed(2)}%${_R}\n` +
        `${_CYAN}|${_R}  ${_DIM}trigger=${triggerPct}% precio → SL a entry+${floorPct}% (fees cubiertos)${_R}\n` +
        `${_CYAN}└──────────────────────────────────────────────────┘${_R}\n` +
        `${_DIM}  ALERT:TP_WATCHER:SL_MOVED_TO_BE_ENTRY symbol=${symbol} sl_price=${bePrice.toFixed(decimals)} new_sl_algo=${newSlId} old_sl_algo=${oldSlId} price_gain=${priceGainPct.toFixed(2)}% trigger=${triggerPct}% floor=${floorPct}%${_R}\n`,
    );

    return { action: 'MOVE_SL', newSlId, bePrice, oldSlId };
  }
}

// ─── RSI fetch helper (standalone, no coupling) ──────────────────────────────

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

export async function fetchRsi15m(
  symbol: string,
): Promise<{ current: number; prev2: number }> {
  const closes = await fetchCloses15m(symbol, 40);
  if (closes.length < 16) return { current: 50, prev2: 50 };
  const series = computeRsiWilder(closes, 14);
  const n = series.length;
  return {
    current: series[n - 1],
    prev2: series[n - 3] ?? series[n - 1],
  };
}

function fetchCloses15m(symbol: string, limit: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${limit}`;
    https
      .get(url, (res) => {
        let raw = '';
        res.on('data', (d: Buffer) => (raw += d.toString()));
        res.on('end', () => {
          try {
            const rows = JSON.parse(raw) as (string | number)[][];
            const closed = rows.slice(0, -1);
            resolve(closed.map((r) => parseFloat(r[4] as string)));
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        });
      })
      .on('error', reject);
  });
}

export function computeRsiWilder(closes: number[], period: number): number[] {
  const result = new Array<number>(closes.length).fill(50);
  if (closes.length < period + 1) return result;
  let ag = 0,
    al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d;
    else al -= d;
  }
  ag /= period;
  al /= period;
  result[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
    result[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return result;
}
