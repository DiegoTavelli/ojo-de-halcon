import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import { SmcService } from '../../smc/smc.service';
import type { WatcherState } from '../colibri-guard.service';
import { computeRsiWilder } from './be-entry.mechanism';

const DANGER_TRIGGER_PCT = 0.3; // Phase 1
const PRESSURE_FAILSAFE_PCT = 0.4; // Phase 2

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

export interface DangerTrace {
  phase: 1 | 2;
  priceLossPct: number;
  parSmcBias: string | undefined;
  btcSmcBias: string | undefined;
  rsiCurrent: number;
  rsiPatternConfirms: boolean;
}

export type DangerAction =
  | { action: 'NONE' }
  | { action: 'SAFE'; trace: DangerTrace }
  | { action: 'CLOSE_MARKET'; reason: string; trace: DangerTrace }
  | { action: 'ACTIVATE_PRESSURE'; trace: DangerTrace };

@Injectable()
export class DangerCheckMechanism {
  private readonly logger = new Logger('DangerCheck');

  constructor(private readonly smcService: SmcService) {}

  async evaluate(
    symbol: string,
    state: WatcherState,
    priceLossPct: number,
  ): Promise<DangerAction> {
    const { cfg } = state;

    // Phase 2 failsafe — activar pressure sin análisis
    if (priceLossPct >= PRESSURE_FAILSAFE_PCT && !state.pressureActive) {
      const _DIM = '\x1b[2m',
        _R = '\x1b[0m';
      process.stdout.write(
        `${_DIM}  ALERT:COLIBRI_GUARD:DANGER_FAILSAFE sym=${symbol} priceLoss=${priceLossPct.toFixed(2)}% — activando pressure${_R}\n`,
      );
      return {
        action: 'ACTIVATE_PRESSURE',
        trace: {
          phase: 2,
          priceLossPct,
          parSmcBias: undefined,
          btcSmcBias: undefined,
          rsiCurrent: 50,
          rsiPatternConfirms: false,
        },
      };
    }

    // Phase 1 — one-shot danger analysis
    if (priceLossPct < DANGER_TRIGGER_PCT || state.dangerChecked) {
      return { action: 'NONE' };
    }

    // Mark immediately to prevent double-fire
    state.dangerChecked = true;

    let parSmcBias: string | undefined;
    let btcSmcBias: string | undefined;
    let rsiCurrent = 50;
    let rsiPrev = 50;
    let rsiPeak = 50;
    let rsiTrough = 50;

    try {
      const [parSmc, btcSmc, closes] = await Promise.all([
        this.smcService.getSmc({
          symbol,
          interval: '15m',
          limit: 200,
          swingSize: 50,
          internalSize: 5,
        }),
        this.smcService.getSmc({
          symbol: 'BTCUSDT',
          interval: '15m',
          limit: 200,
          swingSize: 50,
          internalSize: 5,
        }),
        fetchCloses15m(symbol, 40),
      ]);

      parSmcBias = parSmc.internalBias;
      btcSmcBias = btcSmc.internalBias;

      if (closes.length >= 16) {
        const series = computeRsiWilder(closes, 14);
        const n = series.length;
        rsiCurrent = series[n - 1];
        rsiPrev = series[n - 2] ?? rsiCurrent;
        // Find peak/trough in last 4 closed values
        const window = series.slice(Math.max(0, n - 4));
        rsiPeak = Math.max(...window);
        rsiTrough = Math.min(...window);
      }
    } catch (e: unknown) {
      this.logger.warn(
        `[${symbol}] DangerCheck fetch error: ${(e as Error).message}`,
      );
      return { action: 'NONE' };
    }

    // RSI Pattern confirmation (inline — evita coupling circular con RsiPatternFilter)
    const rsiPatternConfirms = checkRsiPatternInline(
      cfg.side,
      rsiCurrent,
      rsiPrev,
      rsiPeak,
      rsiTrough,
    );

    const parAgainst =
      cfg.side === 'LONG' ? parSmcBias === 'bearish' : parSmcBias === 'bullish';
    const btcAgainst =
      cfg.side === 'LONG' ? btcSmcBias === 'bearish' : btcSmcBias === 'bullish';

    const _R = '\x1b[0m',
      _B = '\x1b[1m',
      _DIM = '\x1b[2m';

    const trace: DangerTrace = {
      phase: 1,
      priceLossPct,
      parSmcBias,
      btcSmcBias,
      rsiCurrent,
      rsiPatternConfirms,
    };

    // STRONG: ambos contra, o par contra + RSI pattern confirma
    if ((parAgainst && btcAgainst) || (parAgainst && rsiPatternConfirms)) {
      const RED = '\x1b[31m';
      const reason =
        parAgainst && btcAgainst
          ? `doble DANGER — par=${parSmcBias} BTC=${btcSmcBias} ambos contra ${cfg.side}`
          : `DANGER par contra + RSI confirma — par=${parSmcBias} rsi=${rsiCurrent.toFixed(1)}`;
      process.stdout.write(
        `${RED}┌─ 🚨 DANGER FUERTE ─────────────────────────────────┐${_R}\n` +
          `${RED}|${_R}  ${_B}${symbol}${_R}  ${cfg.side}  par=${parSmcBias}  btc=${btcSmcBias}  rsi=${rsiCurrent.toFixed(1)}\n` +
          `${RED}|${_R}  ${_DIM}${reason}${_R}\n` +
          `${RED}└──────────────────────────────────────────────────┘${_R}\n` +
          `${_DIM}  ALERT:COLIBRI_GUARD:DANGER_FUERTE sym=${symbol} par=${parSmcBias} btc=${btcSmcBias} rsi=${rsiCurrent.toFixed(1)}${_R}\n`,
      );
      return { action: 'CLOSE_MARKET', reason, trace };
    }

    // MEDIUM: uno de los dos contra
    if (parAgainst || btcAgainst) {
      const Y = '\x1b[33m';
      process.stdout.write(
        `${Y}┌─ ⚠ DANGER MEDIO ───────────────────────────────────┐${_R}\n` +
          `${Y}|${_R}  ${_B}${symbol}${_R}  ${cfg.side}  par=${parSmcBias}  btc=${btcSmcBias}  rsi=${rsiCurrent.toFixed(1)}\n` +
          `${Y}|${_R}  ${_DIM}un lado contra — activando pressure monitor${_R}\n` +
          `${Y}└──────────────────────────────────────────────────┘${_R}\n` +
          `${_DIM}  ALERT:COLIBRI_GUARD:DANGER_MEDIO sym=${symbol} par=${parSmcBias} btc=${btcSmcBias}${_R}\n`,
      );
      return { action: 'ACTIVATE_PRESSURE', trace };
    }

    // NEUTRAL
    const G = '\x1b[32m';
    process.stdout.write(
      `${G}┌─ ✅ DANGER NEUTRAL ─────────────────────────────────┐${_R}\n` +
        `${G}|${_R}  ${_B}${symbol}${_R}  ${cfg.side}  par=${parSmcBias}  btc=${btcSmcBias}  rsi=${rsiCurrent.toFixed(1)}\n` +
        `${G}|${_R}  ${_DIM}ambos alineados — sin acción${_R}\n` +
        `${G}└──────────────────────────────────────────────────┘${_R}\n` +
        `${_DIM}  ALERT:COLIBRI_GUARD:DANGER_NEUTRAL sym=${symbol} par=${parSmcBias} btc=${btcSmcBias}${_R}\n`,
    );
    return { action: 'SAFE', trace };
  }
}

// ─── RSI Pattern inline (evita coupling circular) ────────────────────────────

function checkRsiPatternInline(
  side: 'SHORT' | 'LONG',
  rsiCurrent: number,
  rsiPrev: number,
  rsiPeak: number,
  rsiTrough: number,
): boolean {
  if (side === 'SHORT') {
    // Peaked ≥65 y declinando ≥5pts
    const peaked = rsiPeak >= 65;
    const declining = rsiCurrent < rsiPrev && rsiPeak - rsiCurrent >= 5;
    return peaked && declining;
  } else {
    // Troughed ≤45 y subiendo ≥5pts
    const troughed = rsiTrough <= 45;
    const rising = rsiCurrent > rsiPrev && rsiCurrent - rsiTrough >= 5;
    return troughed && rising;
  }
}

// ─── Fetch helpers ────────────────────────────────────────────────────────────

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
