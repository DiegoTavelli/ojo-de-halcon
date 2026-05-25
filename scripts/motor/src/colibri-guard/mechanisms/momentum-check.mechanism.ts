import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import { SmcService } from '../../smc/smc.service';
import type { WatcherState } from '../colibri-guard.service';
import { computeRsiWilder } from './be-entry.mechanism';

const MOMENTUM_TRIGGER_PCT = 0.8;

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

export interface MomentumTrace {
  smcBias: string | undefined;
  rsiCurrent: number;
  rsiPrev2: number;
  rsiWeakening: boolean;
}

export type MomentumAction =
  | { action: 'NONE' }
  | { action: 'HOLD'; trace: MomentumTrace }
  | { action: 'CLOSE_MARKET'; reason: string; trace: MomentumTrace }
  | { action: 'MOVE_SL'; price: number; reason: string; trace: MomentumTrace };

@Injectable()
export class MomentumCheckMechanism {
  private readonly logger = new Logger('MomentumCheck');

  constructor(private readonly smcService: SmcService) {}

  async evaluate(
    symbol: string,
    state: WatcherState,
    priceGainPct: number,
  ): Promise<MomentumAction> {
    const { cfg } = state;

    if (state.momentumChecked) return { action: 'NONE' };
    if (!state.beEntrySent) return { action: 'NONE' };
    if (priceGainPct < MOMENTUM_TRIGGER_PCT) return { action: 'NONE' };

    // Mark immediately to prevent double-fire
    state.momentumChecked = true;

    let smcBias: string | undefined;
    let rsiCurrent = 50;
    let rsiPrev2 = 50;

    try {
      const [smc, rsi] = await Promise.all([
        this.smcService.getSmc({
          symbol,
          interval: '15m',
          limit: 200,
          swingSize: 50,
          internalSize: 5,
        }),
        fetchRsi15m(symbol),
      ]);
      smcBias = smc.internalBias;
      rsiCurrent = rsi.current;
      rsiPrev2 = rsi.prev2;
    } catch (e: unknown) {
      this.logger.warn(
        `[${symbol}] MomentumCheck fetch error: ${(e as Error).message}`,
      );
      return { action: 'NONE' };
    }

    // Determine if internalBias is against the trade direction
    const biasAgainst =
      cfg.side === 'LONG' ? smcBias === 'bearish' : smcBias === 'bullish';

    // RSI weakening: current < prev2 by ≥3 points
    const rsiWeakening = rsiCurrent < rsiPrev2 - 3;

    const _R = '\x1b[0m',
      _B = '\x1b[1m',
      _DIM = '\x1b[2m';

    const trace: MomentumTrace = {
      smcBias,
      rsiCurrent,
      rsiPrev2,
      rsiWeakening,
    };

    if (biasAgainst) {
      const G = '\x1b[31m'; // red for EXHAUSTED
      const reason = `internalBias=${smcBias} contra ${cfg.side} — CHoCH implícito`;
      process.stdout.write(
        `${G}┌─ 💀 MOMENTUM EXHAUSTED ────────────────────────────┐${_R}\n` +
          `${G}|${_R}  ${_B}${symbol}${_R}  ${cfg.side}  smcBias=${smcBias}  rsi=${rsiCurrent.toFixed(1)}\n` +
          `${G}|${_R}  ${_DIM}${reason}${_R}\n` +
          `${G}└──────────────────────────────────────────────────┘${_R}\n` +
          `${_DIM}  ALERT:COLIBRI_GUARD:MOMENTUM_EXHAUSTED sym=${symbol} smcBias=${smcBias} rsi=${rsiCurrent.toFixed(1)}${_R}\n`,
      );
      return { action: 'CLOSE_MARKET', reason, trace };
    }

    if (rsiWeakening) {
      const Y = '\x1b[33m';
      const entryStr = cfg.entry.toString();
      const decimals = entryStr.includes('.')
        ? entryStr.split('.')[1].length
        : 0;
      const rawSlPrice =
        cfg.side === 'LONG' ? cfg.entry * (1 + 0.006) : cfg.entry * (1 - 0.006);
      const slPrice = parseFloat(rawSlPrice.toFixed(decimals));
      const reason = `smcBias=${smcBias} alineado pero RSI debilitando (${rsiCurrent.toFixed(1)} < ${rsiPrev2.toFixed(1)}-3)`;
      process.stdout.write(
        `${Y}┌─ ⚠ MOMENTUM WEAK ──────────────────────────────────┐${_R}\n` +
          `${Y}|${_R}  ${_B}${symbol}${_R}  ${cfg.side}  smcBias=${smcBias}  rsi=${rsiCurrent.toFixed(1)} prev2=${rsiPrev2.toFixed(1)}\n` +
          `${Y}|${_R}  ${_DIM}RSI debilitando ≥3pts — moviendo SL a entry±0.6%${_R}\n` +
          `${Y}└──────────────────────────────────────────────────┘${_R}\n` +
          `${_DIM}  ALERT:COLIBRI_GUARD:MOMENTUM_WEAK sym=${symbol} smcBias=${smcBias} rsi=${rsiCurrent.toFixed(1)} sl_target=${slPrice}${_R}\n`,
      );
      return { action: 'MOVE_SL', price: slPrice, reason, trace };
    }

    const G2 = '\x1b[32m';
    process.stdout.write(
      `${G2}┌─ 💪 MOMENTUM STRONG ────────────────────────────────┐${_R}\n` +
        `${G2}|${_R}  ${_B}${symbol}${_R}  ${cfg.side}  smcBias=${smcBias}  rsi=${rsiCurrent.toFixed(1)}\n` +
        `${G2}|${_R}  ${_DIM}internalBias alineado + RSI estable — mantener${_R}\n` +
        `${G2}└──────────────────────────────────────────────────┘${_R}\n` +
        `${_DIM}  ALERT:COLIBRI_GUARD:MOMENTUM_STRONG sym=${symbol} smcBias=${smcBias} rsi=${rsiCurrent.toFixed(1)}${_R}\n`,
    );
    return { action: 'HOLD', trace };
  }
}

// ─── RSI fetch (local copy — evitar coupling entre mecanismos) ───────────────

async function fetchRsi15m(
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
