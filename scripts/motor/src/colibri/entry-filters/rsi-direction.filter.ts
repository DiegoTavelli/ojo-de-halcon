import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as https from 'https';
import type {
  IEntryFilter,
  EntryFilterResult,
  EntryFilterContext,
} from './entry-filter.interface';

// ─── Constantes ───────────────────────────────────────────────────────────────

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

// Cuántas velas 1h mantener en buffer (14 RSI warm-up + lookback + margen)
const BUFFER_SIZE = 30;
const REFRESH_MS = 60_000; // refrescar cada 60s (velas 1h cambian lento)

// Lookback en horas validado en backtest (lb=2h)
const LOOKBACK_HOURS = 2;

// Ajuste de score en modo SCORE (±pts validado = ±2)
const SCORE_ADJ = 2;

// ─── Filtro ───────────────────────────────────────────────────────────────────

@Injectable()
export class RsiDirectionFilter
  implements IEntryFilter, OnModuleInit, OnModuleDestroy
{
  readonly name = 'RsiDirection1h';
  private readonly logger = new Logger(RsiDirectionFilter.name);

  // symbol → array de cierres 1h (los más recientes al final)
  private buffer = new Map<string, number[]>();
  private timer: NodeJS.Timeout | null = null;

  onModuleInit(): void {
    this.timer = setInterval(() => void this.refreshAll(), REFRESH_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  async evaluate(
    symbol: string,
    direction: 'SHORT' | 'LONG',
    ctx?: EntryFilterContext,
  ): Promise<EntryFilterResult> {
    if (!this.buffer.has(symbol)) {
      await this.refreshSymbol(symbol);
    }

    const closes = this.buffer.get(symbol) ?? [];

    // Necesitamos: 14 (RSI warm-up) + LOOKBACK_HOURS velas para la comparación
    const minRequired = 14 + LOOKBACK_HOURS + 1;
    if (closes.length < minRequired) {
      this.logger.warn(
        `[${symbol}] Buffer insuficiente (${closes.length}/${minRequired}) — PASS sin filtro`,
      );
      return { pass: true, tag: 'PASS', reason: 'buffer_insuficiente' };
    }

    // RSI actual (sobre los últimos 15 cierres)
    const rsiNow = this.calcRsi(closes.slice(-15));
    // RSI hace LOOKBACK_HOURS horas (desplazado)
    const rsiPrev = this.calcRsi(
      closes.slice(-(15 + LOOKBACK_HOURS), -LOOKBACK_HOURS),
    );

    if (rsiNow === null || rsiPrev === null) {
      return { pass: true, tag: 'PASS', reason: 'rsi_no_calculable' };
    }

    const confirms =
      direction === 'SHORT' ? rsiNow < rsiPrev : rsiNow > rsiPrev;

    const adj = confirms ? +SCORE_ADJ : -SCORE_ADJ;
    const rsiDelta = (rsiNow - rsiPrev).toFixed(2);

    // Modo SCORE: si tenemos score + threshold del contexto, calcular effectiveScore
    if (ctx?.score !== undefined && ctx.threshold !== undefined) {
      const effectiveScore = ctx.score + adj;
      if (effectiveScore < ctx.threshold) {
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiDir: score efectivo ${effectiveScore} < threshold ${ctx.threshold} (rsi ${rsiNow.toFixed(1)} vs ${rsiPrev.toFixed(1)}, delta=${rsiDelta})`,
          meta: { rsiNow, rsiPrev, adj, effectiveScore, confirms },
        };
      }
      return {
        pass: true,
        tag: 'PASS',
        reason: `rsiDir: efectivo ${effectiveScore} OK (delta=${rsiDelta})`,
        meta: { rsiNow, rsiPrev, adj, effectiveScore, confirms },
      };
    }

    // Sin contexto de score: modo PASS-through con metadata (otro filtro o log lo usa)
    return {
      pass: true,
      tag: 'PASS',
      reason: `rsiDir: ${confirms ? 'confirma' : 'contradice'} ${direction} (delta=${rsiDelta})`,
      meta: { rsiNow, rsiPrev, adj, confirms },
    };
  }

  // ─── RSI Wilder (14 períodos) ─────────────────────────────────────────────

  private calcRsi(closes: number[]): number | null {
    if (closes.length < 15) return null;
    const last15 = closes.slice(-15);
    let gains = 0;
    let losses = 0;
    for (let i = 1; i < last15.length; i++) {
      const diff = last15[i] - last15[i - 1];
      if (diff >= 0) gains += diff;
      else losses -= diff;
    }
    const avgGain = gains / 14;
    const avgLoss = losses / 14;
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
  }

  // ─── Buffer management ────────────────────────────────────────────────────

  private async refreshAll(): Promise<void> {
    const symbols = Array.from(this.buffer.keys());
    await Promise.allSettled(symbols.map((s) => this.refreshSymbol(s)));
  }

  async refreshSymbol(symbol: string): Promise<void> {
    try {
      const closes = await this.fetchCloses(symbol);
      this.buffer.set(symbol, closes);
    } catch (err) {
      this.logger.warn(
        `[${symbol}] Error refrescando buffer RSI 1h: ${(err as Error).message}`,
      );
    }
  }

  private fetchCloses(symbol: string): Promise<number[]> {
    return new Promise((resolve, reject) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=1h&limit=${BUFFER_SIZE}`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const rows = JSON.parse(raw) as [
                number,
                string,
                string,
                string,
                string,
                ...unknown[],
              ][];
              resolve(rows.map((r) => parseFloat(r[4])));
            } catch (e) {
              reject(e);
            }
          });
        })
        .on('error', reject);
    });
  }
}
