/* eslint-disable @typescript-eslint/no-unused-vars */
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

// Velas 15m a mantener en buffer (14 RSI warm-up + 6 lookback)
const BUFFER_SIZE = 22;
const REFRESH_MS = 60_000; // refrescar cada 60s — velas 15m cambian cada 15min
const RSI_PERIOD = 14;

// Cuántas velas 15m mirar hacia atrás para buscar el peak/trough
const LOOKBACK = 4;

// Puntaje que agrega al score del filtro per-símbolo (positivo o negativo)
const SCORE_ADJ = 2;

// ─── Tipos internos ───────────────────────────────────────────────────────────

interface RsiSnapshot {
  rsi: number;
  // índice 0 = más antiguo, último = más reciente
}

// ─── Filtro ───────────────────────────────────────────────────────────────────

@Injectable()
export class RsiPatternFilter
  implements IEntryFilter, OnModuleInit, OnModuleDestroy
{
  readonly name = 'RsiPattern15m';
  private readonly logger = new Logger(RsiPatternFilter.name);

  // symbol → últimas BUFFER_SIZE velas 15m (cierre)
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
    ctx?: { score?: number; threshold?: number },
  ): Promise<EntryFilterResult> {
    if (!this.buffer.has(symbol)) {
      await this.refreshSymbol(symbol);
    }

    const closes = this.buffer.get(symbol) ?? [];

    // Necesitamos: RSI_PERIOD + 1 para computar RSI + LOOKBACK velas extra
    const minRequired = RSI_PERIOD + 1 + LOOKBACK;
    if (closes.length < minRequired) {
      this.logger.warn(
        `[${symbol}] Buffer insuficiente (${closes.length}/${minRequired}) — PASS sin filtro`,
      );
      return { pass: true, tag: 'PASS', reason: 'buffer_insuficiente' };
    }

    // Computar RSI para las últimas (LOOKBACK+1) velas — índice 0 = más antiguo
    const rsiSeries = this.buildRsiSeries(closes, LOOKBACK + 1);
    if (rsiSeries.length < LOOKBACK + 1) {
      return { pass: true, tag: 'PASS', reason: 'rsi_no_calculable' };
    }

    const pattern = this.detectPattern(direction, rsiSeries);
    return this.buildResult(symbol, direction, pattern, rsiSeries, ctx);
  }

  // ─── Detección de patrón ──────────────────────────────────────────────────

  /**
   * Detecta si el RSI 15m muestra el patrón deseado.
   *
   * SHORT: RSI alcanzó peak en la ventana lookback Y ahora está declinando
   *   → indica agotamiento del momentum alcista → buena señal para corto
   *
   * LONG: RSI alcanzó trough en la ventana lookback Y ahora está subiendo
   *   → indica agotamiento del momentum bajista → buena señal para largo
   *
   * Retorna: 'peakedDecline' | 'troughedRising' | 'stillAccelerating' | 'neutral'
   */
  private detectPattern(
    direction: 'SHORT' | 'LONG',
    // [oldest ... newest] — todos computados sobre la misma base de closes
    series: RsiSnapshot[],
  ): 'confirms' | 'contradicts' | 'neutral' {
    const last = series[series.length - 1].rsi;
    const prev = series[series.length - 2].rsi;

    // Peak = máximo RSI en la ventana (excluye el último)
    const windowExcludingLast = series.slice(0, -1).map((s) => s.rsi);
    const peak = Math.max(...windowExcludingLast);
    const trough = Math.min(...windowExcludingLast);

    if (direction === 'SHORT') {
      // "Peaked + declining": hubo un peak en la ventana Y ahora RSI está bajando
      const peaked = peak >= 60; // peak relevante (zona alta)
      const declining = last < prev && last < peak; // bajando desde el peak
      if (peaked && declining) return 'confirms';

      // "Still accelerating": RSI sube y está por encima de todo en la ventana
      if (last > peak && last >= prev) return 'contradicts';
    }

    if (direction === 'LONG') {
      // "Troughed + rising": hubo un trough en la ventana Y ahora RSI está subiendo
      const troughed = trough <= 40; // trough relevante (zona baja)
      const rising = last > prev && last > trough; // subiendo desde el trough
      if (troughed && rising) return 'confirms';

      // "Still decelerating": RSI baja y está por debajo de todo en la ventana
      if (last < trough && last <= prev) return 'contradicts';
    }

    return 'neutral';
  }

  // ─── Construcción del resultado ───────────────────────────────────────────

  private buildResult(
    symbol: string,
    direction: string,
    pattern: 'confirms' | 'contradicts' | 'neutral',
    series: RsiSnapshot[],
    ctx?: { score?: number; threshold?: number },
  ): EntryFilterResult {
    const last = series[series.length - 1].rsi;
    const prev = series[series.length - 2].rsi;
    const windowRsis = series.slice(0, -1).map((s) => s.rsi);
    const peak = Math.max(...windowRsis);
    const trough = Math.min(...windowRsis);

    const adj =
      pattern === 'confirms'
        ? +SCORE_ADJ
        : pattern === 'contradicts'
          ? -SCORE_ADJ
          : 0;

    // Modo SCORE: ajustar el score del filtro per-símbolo y verificar threshold
    if (ctx?.score !== undefined && ctx.threshold !== undefined) {
      const effectiveScore = ctx.score + adj;

      if (pattern === 'contradicts' && effectiveScore < ctx.threshold) {
        const G = '\x1b[32m',
          Y = '\x1b[33m',
          R = '\x1b[31m',
          B = '\x1b[1m',
          DIM = '\x1b[2m',
          RST = '\x1b[0m';
        process.stdout.write(
          `${R}┌─ ⚡ RSI PATTERN ABORT ───────────────────────────────┐${RST}\n` +
            `${R}|${RST}  ${B}${symbol}${RST}  ${direction}  RSI aún acelerando — no agotado\n` +
            `${R}|${RST}  ${DIM}rsiNow=${last.toFixed(1)}  prev=${prev.toFixed(1)}  peak=${peak.toFixed(1)}  trough=${trough.toFixed(1)}${RST}\n` +
            `${R}|${RST}  ${DIM}score efectivo ${effectiveScore} < threshold ${ctx.threshold}${RST}\n` +
            `${R}└───────────────────────────────────────────────────────┘${RST}\n`,
        );
        return {
          pass: false,
          tag: 'ABORT',
          reason: `rsiPattern: acelerando — score efectivo ${effectiveScore} < ${ctx.threshold} (rsi=${last.toFixed(1)} prev=${prev.toFixed(1)})`,
          meta: { last, prev, peak, trough, pattern, effectiveScore },
        };
      }

      const G = '\x1b[32m',
        Y = '\x1b[33m',
        R = '\x1b[31m',
        B = '\x1b[1m',
        DIM = '\x1b[2m',
        RST = '\x1b[0m';
      const patternLabel =
        pattern === 'confirms' ? `${G}agotado${RST}` : `${Y}neutral${RST}`;
      process.stdout.write(
        `${G}┌─ ✅ RSI PATTERN OK ─────────────────────────────────┐${RST}\n` +
          `${G}|${RST}  ${B}${symbol}${RST}  ${direction}  RSI ${patternLabel}\n` +
          `${G}|${RST}  ${DIM}rsiNow=${last.toFixed(1)}  prev=${prev.toFixed(1)}  peak=${peak.toFixed(1)}  trough=${trough.toFixed(1)}  adj=${adj >= 0 ? '+' : ''}${adj}${RST}\n` +
          `${G}└───────────────────────────────────────────────────────┘${RST}\n`,
      );
      return {
        pass: true,
        tag: 'PASS',
        reason: `rsiPattern: ${pattern} — efectivo ${effectiveScore} OK (rsi=${last.toFixed(1)})`,
        meta: { last, prev, peak, trough, pattern, effectiveScore, adj },
      };
    }

    // Sin contexto de score — pass-through con metadata
    return {
      pass: true,
      tag: 'PASS',
      reason: `rsiPattern: ${pattern} (rsi=${last.toFixed(1)} prev=${prev.toFixed(1)} peak=${peak.toFixed(1)})`,
      meta: { last, prev, peak, trough, pattern, adj },
    };
  }

  // ─── Cómputo de RSI Wilder en serie ──────────────────────────────────────

  /**
   * Computa RSI(14) Wilder para las últimas `count` velas, devolviendo
   * `count` snapshots consecutivos del más antiguo al más reciente.
   * Cada snapshot usa las mismas 14+ velas de warm-up para ser comparable.
   */
  private buildRsiSeries(closes: number[], count: number): RsiSnapshot[] {
    const result: RsiSnapshot[] = [];
    // Necesitamos al menos RSI_PERIOD+1 cierres para cada punto
    // El primer punto usa closes[0..RSI_PERIOD], el último usa closes[n-count..n]
    const neededBase = closes.length - count;
    if (neededBase < RSI_PERIOD) return result;

    for (let i = 0; i < count; i++) {
      // Slice que termina en el cierre i+neededBase (inclusive)
      const slice = closes.slice(0, neededBase + i + 1);
      const rsi = this.calcRsiWilder(slice);
      if (rsi !== null) result.push({ rsi });
    }

    return result;
  }

  private calcRsiWilder(closes: number[]): number | null {
    if (closes.length < RSI_PERIOD + 1) return null;

    let ag = 0,
      al = 0;
    for (let i = 1; i <= RSI_PERIOD; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) ag += d;
      else al -= d;
    }
    ag /= RSI_PERIOD;
    al /= RSI_PERIOD;

    for (let i = RSI_PERIOD + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      ag = (ag * (RSI_PERIOD - 1) + Math.max(d, 0)) / RSI_PERIOD;
      al = (al * (RSI_PERIOD - 1) + Math.max(-d, 0)) / RSI_PERIOD;
    }

    return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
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
        `[${symbol}] Error refrescando buffer RSI 15m: ${(err as Error).message}`,
      );
    }
  }

  private fetchCloses(symbol: string): Promise<number[]> {
    return new Promise((resolve, reject) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${BUFFER_SIZE}`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const rows = JSON.parse(raw) as (string | number)[][];
              // excluir la última vela (puede estar formando)
              resolve(rows.slice(0, -1).map((r) => parseFloat(r[4] as string)));
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          });
        })
        .on('error', reject);
    });
  }
}
