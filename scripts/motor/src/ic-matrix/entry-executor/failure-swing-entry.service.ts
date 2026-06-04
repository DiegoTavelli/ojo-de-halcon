/**
 * failure-swing-entry.service.ts
 *
 * Mecanismo B — Entry Executor para señales TYPE_B (eventos de alto impacto).
 * Trackea el RSI 15m buscando el patrón de failure swing (Wilder):
 *   SHORT: RSI forma M1 (pico) → pullback → M2 < M1 → precio rompe bajo el pullback
 *   LONG:  RSI forma M1 (piso) → rebote → M2 > M1 → precio rompe sobre el pullback
 *
 * Comportamiento clave: si el precio sigue haciendo nuevos extremos (M2 > M1 en SHORT),
 * actualiza M1 = M2 y sigue esperando. No abandona — la señal IC sigue activa.
 *
 * Se detiene cuando encuentra entrada o cuando EntryExecutorService invalida la ventana.
 */

import { Injectable, Logger, Inject, forwardRef } from '@nestjs/common';
import { FetcherService } from '../../fetcher/fetcher.service';
import { EntryExecutorService } from './entry-executor.service';
import { logMechanismTick } from '../ic-matrix.logger';
import type { EntryReadySignal, IcSignal } from '../ic-matrix.types';

// ─── Estado del failure swing por símbolo ────────────────────────────────────

interface SwingState {
  signal: IcSignal;
  /** RSI del pico M1 (SHORT) o piso M1 (LONG) */
  m1Rsi: number;
  /** Precio en M1 */
  m1Price: number;
  /** RSI del pullback entre M1 y M2 */
  pullbackRsi: number;
  /** Precio del pullback */
  pullbackPrice: number;
  /** Estado actual del patrón */
  phase: 'WAITING_M1' | 'WAITING_PULLBACK' | 'WAITING_M2' | 'WAITING_BREAK';
}

// ─── RSI simple ───────────────────────────────────────────────────────────────

function calcRsi(closes: number[], period = 14): number {
  if (closes.length <= period) return 50;
  let ag = 0,
    al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d;
    else al -= d;
  }
  ag /= period;
  al /= period;
  let rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + Math.max(d, 0)) / period;
    al = (al * 13 + Math.max(-d, 0)) / period;
    rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return rsi;
}

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class FailureSwingEntryService {
  private readonly logger = new Logger(FailureSwingEntryService.name);

  private readonly activePolls = new Map<
    string,
    ReturnType<typeof setInterval>
  >();
  private readonly swingStates = new Map<string, SwingState>();

  constructor(
    private readonly fetcher: FetcherService,
    @Inject(forwardRef(() => EntryExecutorService))
    private readonly entryExecutor: EntryExecutorService,
  ) {}

  startTracking(
    signal: IcSignal,
    restoredState?: {
      phase: SwingState['phase'];
      m1Rsi: number;
      m1Price: number;
      pullbackRsi: number;
      pullbackPrice: number;
    },
  ): void {
    if (this.activePolls.has(signal.symbol)) return;

    const restored = restoredState != null;
    this.logger.log(
      `[FAILURE_SWING] ${signal.symbol}: ${restored ? 'restaurando' : 'iniciando'} tracking ${signal.direction}`,
    );

    this.swingStates.set(signal.symbol, {
      signal,
      m1Rsi: restoredState?.m1Rsi ?? 0,
      m1Price: restoredState?.m1Price ?? 0,
      pullbackRsi: restoredState?.pullbackRsi ?? 0,
      pullbackPrice: restoredState?.pullbackPrice ?? 0,
      phase: restoredState?.phase ?? 'WAITING_M1',
    });

    const handle = setInterval(
      () => void this.checkSwing(signal.symbol),
      60_000,
    );
    this.activePolls.set(signal.symbol, handle);
    void this.checkSwing(signal.symbol);
  }

  /** Expone el estado del swing para persistencia (sin la señal completa) */
  getSwingState(
    symbol: string,
  ):
    | Pick<
        SwingState,
        'phase' | 'm1Rsi' | 'm1Price' | 'pullbackRsi' | 'pullbackPrice'
      >
    | undefined {
    const s = this.swingStates.get(symbol);
    if (!s) return undefined;
    return {
      phase: s.phase,
      m1Rsi: s.m1Rsi,
      m1Price: s.m1Price,
      pullbackRsi: s.pullbackRsi,
      pullbackPrice: s.pullbackPrice,
    };
  }

  stopTracking(symbol: string): void {
    const handle = this.activePolls.get(symbol);
    if (handle) {
      clearInterval(handle);
      this.activePolls.delete(symbol);
      this.swingStates.delete(symbol);
      this.logger.log(`[FAILURE_SWING] ${symbol}: tracking detenido`);
    }
  }

  private async checkSwing(symbol: string): Promise<void> {
    const state = this.swingStates.get(symbol);
    if (!state) return;

    try {
      const candles = await this.fetcher.symKlines(symbol, '15m', 35);
      if (candles.length < 20) return;

      const closes = candles.map((c) => c.c);
      const currentRsi = calcRsi(closes.slice(0, -1)); // última vela cerrada
      const currentPrice = candles[candles.length - 2].c;
      const { direction } = state.signal;

      // ── WAITING_M1 — buscar el primer pico/piso extremo ──────────────────────
      if (state.phase === 'WAITING_M1') {
        const isExtreme =
          direction === 'SHORT'
            ? currentRsi >= 65 // RSI alto — posible techo
            : currentRsi <= 35; // RSI bajo — posible piso

        if (isExtreme) {
          state.m1Rsi = currentRsi;
          state.m1Price = currentPrice;
          state.phase = 'WAITING_PULLBACK';
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `M1 detectado RSI=${currentRsi.toFixed(1)} @ $${currentPrice}`,
            'esperando pullback',
          );
        } else {
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `Esperando extremo RSI… actual=${currentRsi.toFixed(1)}`,
          );
        }
        return;
      }

      // ── WAITING_PULLBACK — esperar que el RSI retroceda del extremo ──────────
      if (state.phase === 'WAITING_PULLBACK') {
        const pulledBack =
          direction === 'SHORT'
            ? currentRsi < state.m1Rsi - 5
            : currentRsi > state.m1Rsi + 5;

        if (pulledBack) {
          state.pullbackRsi = currentRsi;
          state.pullbackPrice = currentPrice;
          state.phase = 'WAITING_M2';
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `Pullback RSI=${currentRsi.toFixed(1)} @ $${currentPrice}`,
            `M1=${state.m1Rsi.toFixed(1)} — esperando M2`,
          );
        } else {
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `Esperando pullback… RSI M1=${state.m1Rsi.toFixed(1)} actual=${currentRsi.toFixed(1)}`,
          );
        }
        return;
      }

      // ── WAITING_M2 — buscar M2 y determinar si es failure swing ──────────────
      if (state.phase === 'WAITING_M2') {
        const isNewExtreme =
          direction === 'SHORT'
            ? currentRsi >= state.m1Rsi
            : currentRsi <= state.m1Rsi;

        if (isNewExtreme) {
          state.m1Rsi = currentRsi;
          state.m1Price = currentPrice;
          state.phase = 'WAITING_PULLBACK';
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `M2 superó M1 — actualizando M1=${currentRsi.toFixed(1)}`,
            'precio sigue subiendo, paciencia',
          );
          return;
        }

        const failureConfirmed =
          direction === 'SHORT'
            ? currentRsi < state.m1Rsi && currentRsi >= state.pullbackRsi
            : currentRsi > state.m1Rsi && currentRsi <= state.pullbackRsi;

        if (failureConfirmed) {
          state.phase = 'WAITING_BREAK';
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `⚡ FAILURE SWING M1=${state.m1Rsi.toFixed(1)} → M2=${currentRsi.toFixed(1)}`,
            `esperando break bajo $${state.pullbackPrice}`,
          );
        }
        return;
      }

      // ── WAITING_BREAK — el precio rompe el nivel del pullback → ENTRADA ──────
      if (state.phase === 'WAITING_BREAK') {
        const broke =
          direction === 'SHORT'
            ? currentPrice < state.pullbackPrice
            : currentPrice > state.pullbackPrice;

        if (!broke) {
          logMechanismTick(
            symbol,
            'FAILURE_SWING',
            `Esperando break… precio=$${currentPrice} pullback=$${state.pullbackPrice}`,
          );
          return;
        }

        logMechanismTick(
          symbol,
          'FAILURE_SWING',
          `✓ BREAK confirmado @ $${currentPrice}`,
          `pullback=$${state.pullbackPrice}`,
        );

        this.stopTracking(symbol);

        const entry: EntryReadySignal = {
          symbol,
          direction,
          entryPrice: currentPrice,
          sl_pct: state.signal.lookup.sl_pct,
          tp_pct: state.signal.lookup.tp_pct,
          capital: state.signal.resolvedCapital,
          ic4h: state.signal.lookup.ic4h,
          icir: state.signal.lookup.icir,
          n: state.signal.lookup.n,
          leverage: state.signal.lookup.leverage,
          signalType: state.signal.lookup.entryMechanism,
          mechanism: 'FAILURE_SWING',
          icContext: state.signal.context,
          signalTs: state.signal.generatedAt,
          entryTs: Date.now(),
        };

        this.entryExecutor.onEntryFound(entry);
      }
    } catch (err) {
      this.logger.error(
        `[FAILURE_SWING] ${symbol}: error — ${(err as Error).message}`,
      );
    }
  }
}
