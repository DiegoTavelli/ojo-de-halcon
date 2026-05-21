import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as https from 'https';
import type { IEntryFilter, EntryFilterResult } from './entry-filter.interface';

// ─── Constantes ───────────────────────────────────────────────────────────────

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

// BTC RSI 1h > este umbral → mercado alcista intradía → SHORT vetado
const BTC_RSI_THRESHOLD = 57;

// Cuántas velas 1h pedir para calcular RSI 14 con calentamiento
const RSI_PERIOD = 14;
const KLINES_LIMIT = RSI_PERIOD + 16; // 30 velas = suficiente warmup

// Cache válido por 55s — el scanner corre cada 60s, evita llamadas duplicadas
const CACHE_TTL_MS = 55_000;

// ─── Filtro ───────────────────────────────────────────────────────────────────

@Injectable()
export class BtcMomentumFilter
  implements IEntryFilter, OnModuleInit, OnModuleDestroy
{
  readonly name = 'BtcMomentum1h';
  private readonly logger = new Logger(BtcMomentumFilter.name);

  private cachedRsi: number | null = null;
  private cacheTs = 0;
  private timer: NodeJS.Timeout | null = null;

  onModuleInit(): void {
    // Pre-calentar el cache al arrancar para que el primer evaluate() no espere
    void this.refreshCache().catch((e: Error) =>
      this.logger.warn(`BtcMomentum init prefetch error: ${e.message}`),
    );
    // Refrescar cada 55s en background — sincronizado con el tick del scanner
    this.timer = setInterval(() => void this.refreshCache(), CACHE_TTL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  async evaluate(
    symbol: string,
    direction: 'SHORT' | 'LONG',
  ): Promise<EntryFilterResult> {
    // Solo aplica a shorts
    if (direction === 'LONG') {
      return { pass: true, tag: 'PASS', reason: 'LONG_no_filtrado' };
    }

    // Refrescar si el cache expiró (fallback ante timer lento)
    if (this.cachedRsi === null || Date.now() - this.cacheTs > CACHE_TTL_MS) {
      await this.refreshCache();
    }

    const rsi = this.cachedRsi;

    // Sin datos → no bloquear, loguear y pasar
    if (rsi === null) {
      this.logger.warn(
        `[${symbol}] BtcMomentum: sin datos BTC RSI 1h — PASS sin filtro`,
      );
      return { pass: true, tag: 'PASS', reason: 'btc_rsi_unavailable' };
    }

    const R = '\x1b[0m', B = '\x1b[1m', RED = '\x1b[31m', GRN = '\x1b[32m', DIM = '\x1b[2m';

    if (rsi > BTC_RSI_THRESHOLD) {
      process.stdout.write(
        `${RED}┌─ 🚫 BTC MOMENTUM VETO ───────────────────────────┐${R}\n` +
        `${RED}|${R}  ${B}${symbol}${R}  btcRsi1h=${B}${rsi.toFixed(1)}${R} > ${BTC_RSI_THRESHOLD}  ${DIM}BTC alcista — SHORT bloqueado${R}\n` +
        `${RED}└───────────────────────────────────────────────────┘${R}\n`,
      );
      return {
        pass: false,
        tag: 'ABORT',
        reason: `btcRsi1h=${rsi.toFixed(1)} > ${BTC_RSI_THRESHOLD} — SHORT vetado en BTC alcista`,
        meta: { btcRsi1h: rsi, threshold: BTC_RSI_THRESHOLD },
      };
    }

    process.stdout.write(
      `${GRN}┌─ ✅ BTC MOMENTUM OK ─────────────────────────────┐${R}\n` +
      `${GRN}|${R}  ${B}${symbol}${R}  btcRsi1h=${GRN}${B}${rsi.toFixed(1)}${R} ≤ ${BTC_RSI_THRESHOLD}  ${DIM}SHORT habilitado${R}\n` +
      `${GRN}└───────────────────────────────────────────────────┘${R}\n`,
    );
    return {
      pass: true,
      tag: 'PASS',
      reason: `btcRsi1h=${rsi.toFixed(1)} OK`,
      meta: { btcRsi1h: rsi },
    };
  }

  // ─── Cache BTC RSI 1h ─────────────────────────────────────────────────────

  private async refreshCache(): Promise<void> {
    try {
      const closes = await this.fetchBtcCloses1h();
      this.cachedRsi = this.calcRSI(closes, RSI_PERIOD);
      this.cacheTs = Date.now();
    } catch (e: unknown) {
      this.logger.warn(
        `BtcMomentum: error refrescando BTC RSI 1h: ${(e as Error).message}`,
      );
    }
  }

  private fetchBtcCloses1h(): Promise<number[]> {
    return new Promise((resolve, reject) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=${KLINES_LIMIT}`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const rows = JSON.parse(raw) as [number, string, ...unknown[]][];
              // Incluir vela en curso: su close = precio actual (se actualiza cada fetch)
              // Backtest 365d: WR 77.1% vs 72.2% con vela cerrada, PnL +$18 mejor
              resolve(rows.map((r) => parseFloat(r[4] as string)));
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          });
        })
        .on('error', reject);
    });
  }

  // RSI Wilder
  private calcRSI(closes: number[], period: number): number {
    if (closes.length < period + 1) return 50;

    let avgGain = 0;
    let avgLoss = 0;

    for (let i = 1; i <= period; i++) {
      const delta = closes[i] - closes[i - 1];
      if (delta > 0) avgGain += delta;
      else avgLoss += Math.abs(delta);
    }
    avgGain /= period;
    avgLoss /= period;

    for (let i = period + 1; i < closes.length; i++) {
      const delta = closes[i] - closes[i - 1];
      avgGain = (avgGain * (period - 1) + Math.max(delta, 0)) / period;
      avgLoss = (avgLoss * (period - 1) + Math.max(-delta, 0)) / period;
    }

    return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
}
