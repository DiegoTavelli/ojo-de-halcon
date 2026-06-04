/**
 * entry-executor.service.ts
 *
 * Director del Entry Executor. Recibe IcSignal del IC Matrix Scanner.
 * Determina el mecanismo de entrada (BB_DUAL o FAILURE_SWING) y lo activa.
 * Monitorea condiciones de invalidación en cada cierre 1h y 4h.
 * Cuando encuentra entrada → llama a ColibriService.receiveIcEntry().
 *
 * Una señal activa por símbolo a la vez.
 * Si llega nueva señal del mismo símbolo → reemplaza la anterior si no hay posición abierta.
 */

import { Injectable, Logger, Inject, forwardRef } from '@nestjs/common';
import { FetcherService } from '../../fetcher/fetcher.service';
import { ColibriService } from '../../colibri/colibri.service';
import { LpsyEntryService } from './lpsy-entry.service';
import { FailureSwingEntryService } from './failure-swing-entry.service';
import type {
  EntryReadySignal,
  IcImpulse,
  IcSignal,
  InvalidationReason,
} from '../ic-matrix.types';

interface ActiveWindow {
  signal: IcSignal;
  startedAt: number;
  /** El S1 que tenía cuando se generó la señal — comparar en cada cierre 4h */
  s1AtSignal: IcImpulse;
}

@Injectable()
export class EntryExecutorService {
  private readonly logger = new Logger(EntryExecutorService.name);

  /** Una ventana activa por símbolo */
  private readonly activeWindows = new Map<string, ActiveWindow>();

  constructor(
    private readonly fetcher: FetcherService,
    private readonly colibri: ColibriService,
    @Inject(forwardRef(() => LpsyEntryService))
    private readonly lpsy: LpsyEntryService,
    @Inject(forwardRef(() => FailureSwingEntryService))
    private readonly failureSwing: FailureSwingEntryService,
  ) {}

  /** Llamado por IcMatrixService cuando detecta una combinación IC válida */
  onIcSignal(signal: IcSignal): void {
    const existing = this.activeWindows.get(signal.symbol);

    if (existing) {
      // Si la dirección cambió → cancelar la ventana anterior y abrir nueva
      if (existing.signal.direction !== signal.direction) {
        this.invalidate(signal.symbol, 'OPPOSITE_SIGNAL');
      } else {
        // Misma dirección → actualizar la ventana (señal más reciente)
        this.logger.log(
          `[${signal.symbol}] Ventana actualizada con nueva señal ${signal.lookup.key}`,
        );
        existing.signal = signal;
        existing.startedAt = Date.now();
        return;
      }
    }

    this.activeWindows.set(signal.symbol, {
      signal,
      startedAt: Date.now(),
      s1AtSignal: signal.context.s1,
    });

    this.logger.log(
      `[${signal.symbol}] Ventana IC abierta: ${signal.lookup.key} → ${signal.direction} | mecanismo: ${signal.lookup.entryMechanism}`,
    );

    // Activar el mecanismo de entrada correspondiente
    if (signal.lookup.entryMechanism === 'LPSY') {
      this.lpsy.startTracking(signal);
    } else {
      this.failureSwing.startTracking(signal);
    }
  }

  /**
   * Llamado por IcMatrixService en cada scan 1h.
   * Chequea invalidaciones y delega al mecanismo de entrada activo.
   */
  async checkEntry(
    symbol: string,
    currentS1: IcImpulse,
    currentRsi1h: number,
    currentPrice: number,
  ): Promise<void> {
    const window = this.activeWindows.get(symbol);
    if (!window) return;

    const { signal } = window;

    // ── Invalidación por S1 flip ──────────────────────────────────────────────
    if (currentS1 !== window.s1AtSignal) {
      this.logger.warn(
        `[${symbol}] S1 FLIP: ${window.s1AtSignal} → ${currentS1}. Señal invalidada.`,
      );
      this.invalidate(symbol, 'S1_FLIP');
      return;
    }

    // ── Invalidación por RSI zone exit en señales de plateau extremo ─────────
    // Solo aplicar si la señal era TYPE_B con EXTREME_OB/OS
    if (signal.lookup.entryMechanism === 'FAILURE_SWING') {
      const rsiZone = signal.context.rsiZone;
      if (rsiZone === 'EXTREME_OB' && currentRsi1h < 70) {
        // RSI salió de extreme overbought y el precio ya no está en el techo
        // Esto NO invalida si el precio está bajando (es el short actuando)
        // Solo invalida si RSI sube de nuevo por encima de 75 sin short activo
        // → por ahora no invalidamos aquí, dejamos que el failure swing lo maneje
      }
    }

    // ── Extensión de ventana: si el 4h cierra y S1 no cambió → extender ──────
    const now = Date.now();
    if (now >= signal.expiresAt) {
      // S1 sigue igual → extender al próximo cierre 4h
      signal.expiresAt = signal.expiresAt + 4 * 3600 * 1000;
      this.logger.log(
        `[${symbol}] Ventana extendida al próximo cierre 4h (S1 sin cambio: ${currentS1})`,
      );
    }

    // ── Delegación al mecanismo ───────────────────────────────────────────────
    // El mecanismo corre su lógica de búsqueda de entrada y cuando está listo
    // llama a this.onEntryFound(). Por ahora el BB_DUAL se integra en la siguiente
    // iteración — este check da el hook.
    this.logger.debug(
      `[${symbol}] Ventana activa: ${signal.lookup.key} | S1=${currentS1} | RSI=${currentRsi1h.toFixed(1)} | precio=${currentPrice}`,
    );
  }

  /** Llamado por BbDualEntryService o FailureSwingEntryService cuando encontraron entrada */
  onEntryFound(entry: EntryReadySignal): void {
    this.logger.log(
      `[${entry.symbol}] ENTRADA ENCONTRADA: ${entry.direction} @ ${entry.entryPrice} | SL=${entry.sl_pct}% TP=${entry.tp_pct}% | mecanismo=${entry.mechanism}`,
    );

    // Cerrar la ventana — ya no seguir buscando
    this.activeWindows.delete(entry.symbol);

    // Pasar la entrada a ColibriService para ejecución
    this.colibri.receiveIcEntry(entry);
  }

  private invalidate(symbol: string, reason: InvalidationReason): void {
    this.logger.warn(`[${symbol}] Ventana IC cerrada: ${reason}`);
    this.lpsy.stopTracking(symbol);
    this.failureSwing.stopTracking(symbol);
    this.activeWindows.delete(symbol);
  }

  /** Exponer estado de ventanas activas — para debug/monitor */
  getActiveWindows(): Record<
    string,
    { symbol: string; key: string; direction: string; since: string }
  > {
    const result: Record<
      string,
      { symbol: string; key: string; direction: string; since: string }
    > = {};
    for (const [symbol, w] of this.activeWindows) {
      result[symbol] = {
        symbol,
        key: w.signal.lookup.key,
        direction: w.signal.direction,
        since: new Date(w.startedAt).toISOString(),
      };
    }
    return result;
  }
}
