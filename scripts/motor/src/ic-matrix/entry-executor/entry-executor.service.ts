/**
 * entry-executor.service.ts
 *
 * Director del Entry Executor. Recibe IcSignal del IC Matrix Scanner.
 * Determina el mecanismo de entrada (LPSY o FAILURE_SWING) y lo activa.
 * Monitorea condiciones de invalidación en cada cierre 1h.
 * Persiste ventanas activas en matrix-pending.json — sobrevive a reinicios.
 */

import {
  Injectable,
  Logger,
  Inject,
  forwardRef,
  OnModuleInit,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ColibriService } from '../../colibri/colibri.service';
import { LpsyEntryService } from './lpsy-entry.service';
import { FailureSwingEntryService } from './failure-swing-entry.service';
import type {
  EntryReadySignal,
  IcImpulse,
  IcSignal,
  InvalidationReason,
} from '../ic-matrix.types';
import {
  logWindowOpen,
  logWindowInvalidated,
  logEntryFound as logEntryFoundBox,
} from '../ic-matrix.logger';

// ─── Tipos de persistencia ────────────────────────────────────────────────────

interface PersistedWindow {
  signal: IcSignal;
  startedAt: number;
  s1AtSignal: IcImpulse;
  /** Estado del failure swing — solo presente si mechanism=FAILURE_SWING */
  swingState?: {
    phase: 'WAITING_M1' | 'WAITING_PULLBACK' | 'WAITING_M2' | 'WAITING_BREAK';
    m1Rsi: number;
    m1Price: number;
    pullbackRsi: number;
    pullbackPrice: number;
  };
}

interface ActiveWindow {
  signal: IcSignal;
  startedAt: number;
  s1AtSignal: IcImpulse;
}

// ─── Path ─────────────────────────────────────────────────────────────────────

const PENDING_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/matrix-pending.json',
);

@Injectable()
export class EntryExecutorService implements OnModuleInit {
  private readonly logger = new Logger(EntryExecutorService.name);

  private readonly activeWindows = new Map<string, ActiveWindow>();

  constructor(
    private readonly colibri: ColibriService,
    @Inject(forwardRef(() => LpsyEntryService))
    private readonly lpsy: LpsyEntryService,
    @Inject(forwardRef(() => FailureSwingEntryService))
    private readonly failureSwing: FailureSwingEntryService,
  ) {}

  onModuleInit(): void {
    this.loadPending();
  }

  // ─── Persistencia ─────────────────────────────────────────────────────────

  private loadPending(): void {
    try {
      if (!fs.existsSync(PENDING_PATH)) return;
      const raw = fs.readFileSync(PENDING_PATH, 'utf-8');
      const persisted = JSON.parse(raw) as Record<string, PersistedWindow>;
      const now = Date.now();
      let restored = 0;

      for (const [symbol, w] of Object.entries(persisted)) {
        // Descartar ventanas expiradas (más de 8h)
        if (now - w.startedAt > 8 * 3600 * 1000) continue;

        this.activeWindows.set(symbol, {
          signal: w.signal,
          startedAt: w.startedAt,
          s1AtSignal: w.s1AtSignal,
        });

        // Reactivar el mecanismo de tracking
        if (w.signal.lookup.entryMechanism === 'LPSY') {
          this.lpsy.startTracking(w.signal);
        } else {
          this.failureSwing.startTracking(w.signal, w.swingState);
        }

        restored++;
      }

      if (restored > 0) {
        this.logger.log(`matrix-pending: ${restored} ventana(s) restaurada(s)`);
      }
    } catch {
      // Archivo corrupto o inexistente — empezar vacío
    }
  }

  private savePending(): void {
    try {
      const out: Record<string, PersistedWindow> = {};
      for (const [symbol, w] of this.activeWindows) {
        out[symbol] = {
          signal: w.signal,
          startedAt: w.startedAt,
          s1AtSignal: w.s1AtSignal,
          swingState:
            w.signal.lookup.entryMechanism === 'FAILURE_SWING'
              ? this.failureSwing.getSwingState(symbol)
              : undefined,
        };
      }
      fs.writeFileSync(PENDING_PATH, JSON.stringify(out, null, 2));
    } catch (e) {
      this.logger.error(
        `Error guardando matrix-pending: ${(e as Error).message}`,
      );
    }
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  onIcSignal(signal: IcSignal): void {
    const existing = this.activeWindows.get(signal.symbol);

    if (existing) {
      if (existing.signal.direction !== signal.direction) {
        this.invalidate(signal.symbol, 'OPPOSITE_SIGNAL');
      } else {
        this.logger.log(
          `[${signal.symbol}] Ventana actualizada con nueva señal ${signal.lookup.key}`,
        );
        existing.signal = signal;
        existing.startedAt = Date.now();
        this.savePending();
        return;
      }
    }

    this.activeWindows.set(signal.symbol, {
      signal,
      startedAt: Date.now(),
      s1AtSignal: signal.context.s1,
    });

    this.savePending();
    logWindowOpen(signal);

    if (signal.lookup.entryMechanism === 'LPSY') {
      this.lpsy.startTracking(signal);
    } else {
      this.failureSwing.startTracking(signal);
    }
  }

  async checkEntry(
    symbol: string,
    currentS1: IcImpulse,
    currentRsi1h: number,
    currentPrice: number,
  ): Promise<void> {
    const window = this.activeWindows.get(symbol);
    if (!window) return;

    const { signal } = window;

    if (currentS1 !== window.s1AtSignal) {
      this.logger.warn(
        `[${symbol}] S1 FLIP: ${window.s1AtSignal} → ${currentS1}`,
      );
      this.invalidate(symbol, 'S1_FLIP');
      return;
    }

    const now = Date.now();
    if (now >= signal.expiresAt) {
      signal.expiresAt = signal.expiresAt + 4 * 3600 * 1000;
      this.logger.log(
        `[${symbol}] Ventana extendida al próximo cierre 4h (S1=${currentS1})`,
      );
      this.savePending();
    }

    this.logger.debug(
      `[${symbol}] Ventana activa: ${signal.lookup.key} | S1=${currentS1} | RSI=${currentRsi1h.toFixed(1)} | precio=${currentPrice}`,
    );
  }

  onEntryFound(entry: EntryReadySignal): void {
    logEntryFoundBox(entry);
    this.activeWindows.delete(entry.symbol);
    this.savePending();
    void this.colibri.receiveIcEntry(entry);
  }

  private invalidate(symbol: string, reason: InvalidationReason): void {
    logWindowInvalidated(symbol, reason);
    this.lpsy.stopTracking(symbol);
    this.failureSwing.stopTracking(symbol);
    this.activeWindows.delete(symbol);
    this.savePending();
  }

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
