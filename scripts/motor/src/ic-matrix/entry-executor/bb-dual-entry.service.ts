/**
 * bb-dual-entry.service.ts
 *
 * Mecanismo A — Entry Executor para señales TYPE_A (alta frecuencia).
 * Trackea el precio en 15m. Cuando el precio toca la banda exterior BB(20,2)
 * en la dirección de la señal → notifica al EntryExecutorService.
 *
 * No genera la señal original — solo encuentra el precio de entrada
 * dentro de la ventana que abrió el IC Matrix Scanner.
 *
 * Activo mientras haya una ventana TYPE_A abierta en el símbolo.
 * Se detiene cuando EntryExecutorService.onEntryFound() es llamado
 * o cuando la ventana se invalida.
 */

import { Injectable, Logger } from '@nestjs/common';
import { FetcherService } from '../../fetcher/fetcher.service';
import { EntryExecutorService } from './entry-executor.service';
import type { EntryReadySignal, IcSignal } from '../ic-matrix.types';

// ─── BB simple sobre cierres ──────────────────────────────────────────────────

function calcBB(
  closes: number[],
  period = 20,
  mult = 2,
): { upper: number; lower: number; mid: number } | null {
  if (closes.length < period) return null;
  const slice = closes.slice(-period);
  const mid = slice.reduce((s, v) => s + v, 0) / period;
  const std = Math.sqrt(slice.reduce((s, v) => s + (v - mid) ** 2, 0) / period);
  return { upper: mid + mult * std, lower: mid - mult * std, mid };
}

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class BbDualEntryService {
  private readonly logger = new Logger(BbDualEntryService.name);

  /** Timers activos por símbolo — un poll cada 60s */
  private readonly activePolls = new Map<
    string,
    ReturnType<typeof setInterval>
  >();

  constructor(
    private readonly fetcher: FetcherService,
    private readonly entryExecutor: EntryExecutorService,
  ) {}

  /**
   * Llamado por EntryExecutorService cuando hay una señal TYPE_A activa.
   * Inicia el polling de 15m para encontrar el BB touch.
   */
  startTracking(signal: IcSignal): void {
    if (this.activePolls.has(signal.symbol)) return; // ya trackeando

    this.logger.log(
      `[BB_DUAL] ${signal.symbol}: iniciando tracking ${signal.direction}`,
    );

    const handle = setInterval(() => void this.checkBbTouch(signal), 60_000);
    this.activePolls.set(signal.symbol, handle);

    // Check inmediato al activar
    void this.checkBbTouch(signal);
  }

  stopTracking(symbol: string): void {
    const handle = this.activePolls.get(symbol);
    if (handle) {
      clearInterval(handle);
      this.activePolls.delete(symbol);
      this.logger.log(`[BB_DUAL] ${symbol}: tracking detenido`);
    }
  }

  private async checkBbTouch(signal: IcSignal): Promise<void> {
    try {
      const candles = await this.fetcher.symKlines(signal.symbol, '15m', 30);
      if (candles.length < 22) return;

      const closes = candles.map((c) => c.c);
      const bb = calcBB(closes);
      if (!bb) return;

      const lastCandle = candles[candles.length - 2]; // última cerrada
      const price = lastCandle.c;
      const high = lastCandle.h;
      const low = lastCandle.l;

      const touched =
        signal.direction === 'SHORT'
          ? high >= bb.upper // precio tocó banda superior → SHORT
          : low <= bb.lower; // precio tocó banda inferior → LONG

      if (!touched) return;

      this.logger.log(
        `[BB_DUAL] ${signal.symbol}: BB touch detectado @ ${price} | banda=${signal.direction === 'SHORT' ? bb.upper.toFixed(4) : bb.lower.toFixed(4)}`,
      );

      this.stopTracking(signal.symbol);

      const entry: EntryReadySignal = {
        tradeId: this.entryExecutor.getTradeId(signal.symbol),
        symbol: signal.symbol,
        direction: signal.direction,
        entryPrice: price,
        sl_pct: signal.lookup.sl_pct,
        tp_pct: signal.lookup.tp_pct,
        capitalRatio: signal.lookup.kelly_fraction,
        lupaScore: 0,
        ic4h: signal.lookup.ic4h,
        icir: signal.lookup.icir,
        n: signal.lookup.n,
        leverage: signal.lookup.leverage,
        signalType: signal.lookup.entryMechanism,
        mechanism: signal.lookup.entryMechanism,
        icContext: signal.context,
        signalTs: signal.generatedAt,
        entryTs: Date.now(),
      };

      this.entryExecutor.onEntryFound(entry);
    } catch (err) {
      this.logger.error(
        `[BB_DUAL] ${signal.symbol}: error en checkBbTouch — ${(err as Error).message}`,
      );
    }
  }
}
