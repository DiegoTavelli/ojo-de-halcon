/**
 * lpsy-entry.service.ts
 *
 * Mecanismo LPSY — Entry Executor para señales de continuación de tendencia.
 * Detecta rebotes menores contra la tendencia que fallan por falta de compradores
 * (Last Point of Supply / Wyckoff VSA). No requiere RSI extremo ni peak M1/M2.
 *
 * Activo en señales con entryMechanism = 'LPSY':
 *   Ej: BEAR+NEUTRAL, BEAR+GRIS_CLEAN+NEUTRAL (continuación bajista en zona media)
 *
 * Los 3 ejes VSA (volumen, resultado, contexto OB) se evalúan sobre las últimas
 * 2-3 velas 15m cerradas. Con 2/3 confirmados → entrada válida.
 *
 * Usa el lpsy.evaluator.ts existente — sin duplicar lógica.
 */

import { Injectable, Logger, Inject, forwardRef } from '@nestjs/common';
import { FetcherService } from '../../fetcher/fetcher.service';
import { EntryExecutorService } from './entry-executor.service';
import { evaluateLpsy } from '../../colibri/entry-filters/lpsy/lpsy.evaluator';
import { logMechanismTick } from '../ic-matrix.logger';
import type { LpsyCandle } from '../../colibri/entry-filters/lpsy/lpsy-quality.types';
import type { EntryReadySignal, IcSignal } from '../ic-matrix.types';

@Injectable()
export class LpsyEntryService {
  private readonly logger = new Logger(LpsyEntryService.name);

  private readonly activePolls = new Map<
    string,
    ReturnType<typeof setInterval>
  >();

  constructor(
    private readonly fetcher: FetcherService,
    @Inject(forwardRef(() => EntryExecutorService))
    private readonly entryExecutor: EntryExecutorService,
  ) {}

  startTracking(signal: IcSignal): void {
    if (this.activePolls.has(signal.symbol)) return;

    this.logger.log(
      `[LPSY] ${signal.symbol}: iniciando tracking ${signal.direction}`,
    );

    const handle = setInterval(() => void this.checkLpsy(signal), 60_000);
    this.activePolls.set(signal.symbol, handle);
    void this.checkLpsy(signal);
  }

  stopTracking(symbol: string): void {
    const handle = this.activePolls.get(symbol);
    if (handle) {
      clearInterval(handle);
      this.activePolls.delete(symbol);
      this.logger.log(`[LPSY] ${symbol}: tracking detenido`);
    }
  }

  private async checkLpsy(signal: IcSignal): Promise<void> {
    try {
      // Fetch 35 velas 15m: 20 para baseline de volumen + velas de evaluación + RSI 14p
      const candles = await this.fetcher.symKlines(signal.symbol, '15m', 35);
      if (candles.length < 23) return;

      // Baseline vol: promedio de las primeras 20 velas
      const baselineCandles = candles.slice(0, 20);
      const vol20avg = baselineCandles.reduce((s, c) => s + c.vol, 0) / 20;
      if (vol20avg <= 0) return;

      // Velas de evaluación: últimas 3 cerradas (excluir la que está formando)
      const evalCandles = candles.slice(-4, -1);

      const recentCandles: LpsyCandle[] = evalCandles.map((c) => ({
        high: c.h,
        low: c.l,
        close: c.c,
        volume: c.vol,
        takerBuyVol: c.takerBuyVol, // dato real de Binance (índice 9 del array klines)
      }));

      const currentPrice = candles[candles.length - 2].c;

      // RSI drop desde el precio de referencia de la señal — proxy simple
      const refPrice = signal.refPrice;
      const priceChangePct = ((currentPrice - refPrice) / refPrice) * 100;
      // Para SHORT: si precio subió desde la señal, hay un rebote activo
      const rsiDropProxy =
        signal.direction === 'SHORT'
          ? Math.max(0, priceChangePct) // cuánto subió desde la señal = "pico"
          : Math.max(0, -priceChangePct); // cuánto bajó desde la señal = "piso"

      const result = evaluateLpsy({
        direction: signal.direction,
        recentCandles,
        vol20avg,
        avgSpread: 0,
        rsiDropFromPeak1: rsiDropProxy,
        obRatio: 0.7, // valor neutral si no hay OB disponible — el evaluador usa Eje 1+2 igual
        peak1CandlesAgo: 0, // sin peak formal previo — fresh = exige 2/3
        peak1QualityScore: 1, // peak neutral — no penaliza
      });

      const rsi1h = signal.context.rsi1h;

      if (!result.confirmed) {
        logMechanismTick(
          signal.symbol,
          'LPSY',
          `Esperando rebote fallido… ${result.vsaAxesCount}/3 ejes VSA  RSI1h=${rsi1h.toFixed(1)}`,
          result.reason,
        );
        return;
      }

      logMechanismTick(
        signal.symbol,
        'LPSY',
        `✓ CONFIRMADO @ $${currentPrice}  RSI1h=${rsi1h.toFixed(1)}`,
        result.reason,
      );

      this.stopTracking(signal.symbol);

      const entry: EntryReadySignal = {
        symbol: signal.symbol,
        direction: signal.direction,
        entryPrice: currentPrice,
        sl_pct: signal.lookup.sl_pct,
        tp_pct: signal.lookup.tp_pct,
        capital: signal.resolvedCapital,
        ic4h: signal.lookup.ic4h,
        icir: signal.lookup.icir,
        n: signal.lookup.n,
        leverage: signal.lookup.leverage,
        signalType: 'LPSY',
        mechanism: 'LPSY',
        icContext: signal.context,
        signalTs: signal.generatedAt,
        entryTs: Date.now(),
      };

      this.entryExecutor.onEntryFound(entry);
    } catch (err) {
      this.logger.error(
        `[LPSY] ${signal.symbol}: error — ${(err as Error).message}`,
      );
    }
  }
}
