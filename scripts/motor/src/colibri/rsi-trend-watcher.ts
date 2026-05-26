import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { RsiService } from '../rsi/rsi.service';

// ─── Constantes ───────────────────────────────────────────────────────────────

const TICK_MS = 60_000;

// Delta RSI adverso desde rsiEntry → dispara salida (backstop numérico)
const HARD_DELTA = 5;
// Delta RSI moderado → loguear advertencia
const SOFT_DELTA = 3;

// Zona OB: si el failure swing pasa a NONE y RSI vuelve a esta zona
// significa que el peak anterior fue superado → reversión abortada
const PEAK_THRESHOLD_SHORT = 60;
const PEAK_THRESHOLD_LONG = 40;

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface RsiWatcherConfig {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  /** RSI al momento de la entrada — baseline para detección de reversión adversa */
  rsiEntry: number;
  onExit: (reason: string) => void;
}

interface WatcherState {
  cfg: RsiWatcherConfig;
  exitFired: boolean;
  lastLoggedRsi: number | null;
}

// ─── Servicio ─────────────────────────────────────────────────────────────────

@Injectable()
export class RsiTrendWatcher implements OnModuleDestroy {
  private readonly logger = new Logger(RsiTrendWatcher.name);
  private readonly states = new Map<string, WatcherState>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly rsiService: RsiService) {}

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  start(cfg: RsiWatcherConfig): void {
    if (this.states.has(cfg.symbol)) {
      // Restart tras recovery — actualizar callback
      this.logger.warn(
        `[${cfg.symbol}] RsiTrendWatcher ya activo — callback actualizado`,
      );
      const state = this.states.get(cfg.symbol)!;
      state.cfg = cfg;
      return;
    }

    if (!cfg.rsiEntry || isNaN(cfg.rsiEntry)) {
      this.logger.warn(
        `[${cfg.symbol}] rsiEntry no disponible — RsiTrendWatcher desactivado para este trade`,
      );
      return;
    }

    this.states.set(cfg.symbol, { cfg, exitFired: false, lastLoggedRsi: null });
    this.logger.log(
      `[${cfg.symbol}] RsiTrendWatcher iniciado — dir=${cfg.direction} rsiEntry=${cfg.rsiEntry.toFixed(1)} hardDelta=${HARD_DELTA}`,
    );

    if (!this.timer) {
      // Desplazar 20s respecto al PressureMonitor para no saturar la API
      setTimeout(() => {
        this.timer = setInterval(() => void this.tick(), TICK_MS);
      }, 20_000);
    }
  }

  stop(symbol: string): void {
    if (!this.states.has(symbol)) return;
    this.states.delete(symbol);
    this.logger.log(`[${symbol}] RsiTrendWatcher detenido`);

    if (this.states.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // ─── Loop principal ───────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    for (const [symbol, state] of this.states) {
      if (state.exitFired) continue;
      try {
        await this.processSymbol(symbol, state);
      } catch (e) {
        this.logger.warn(
          `[${symbol}] RsiTrendWatcher tick error: ${(e as Error).message}`,
        );
      }
    }
  }

  private async processSymbol(
    symbol: string,
    state: WatcherState,
  ): Promise<void> {
    const { cfg } = state;
    const { direction, rsiEntry } = cfg;

    const rsiResult = await this.rsiService.getRsiSeries({
      symbol,
      interval: '15m',
      period: 14,
      limit: 60,
    });

    const swing =
      direction === 'SHORT'
        ? rsiResult.failureSwingShort
        : rsiResult.failureSwingLong;

    const rsiCurrent = swing.currentRsi;

    // Delta adverso vs rsiEntry (backstop numérico — no depende de failure swing)
    const delta =
      direction === 'SHORT'
        ? rsiCurrent - rsiEntry // positivo = RSI sube = adverso para SHORT
        : rsiEntry - rsiCurrent; // positivo = RSI baja = adverso para LONG

    // Failure swing invalidado: RSI volvió a zona OB sin estructura de peak
    // → el setup de agotamiento fue cancelado por el mercado → salir
    const peakThreshold =
      direction === 'SHORT' ? PEAK_THRESHOLD_SHORT : PEAK_THRESHOLD_LONG;
    const failureInvalidated =
      swing.phase === 'NONE' &&
      (direction === 'SHORT'
        ? rsiCurrent >= peakThreshold
        : rsiCurrent <= peakThreshold);

    const G = '\x1b[32m',
      Y = '\x1b[33m',
      R = '\x1b[31m',
      B = '\x1b[1m',
      DIM = '\x1b[2m',
      RST = '\x1b[0m';

    if (failureInvalidated || delta >= HARD_DELTA) {
      state.exitFired = true;
      const reason = failureInvalidated
        ? `failure swing invalidado — rsiNow=${rsiCurrent.toFixed(1)} volvió a zona OB (phase=NONE)`
        : `rsiDelta=+${delta.toFixed(1)} (entry=${rsiEntry.toFixed(1)} actual=${rsiCurrent.toFixed(1)}) ≥ hardDelta=${HARD_DELTA}`;

      process.stdout.write(
        `${R}┌─ 🚨 RSI TREND EXIT ────────────────────────────────┐${RST}\n` +
          `${R}|${RST}  ${B}${symbol}${RST}  ${direction}  rsiEntry=${rsiEntry.toFixed(1)}  rsiNow=${R}${B}${rsiCurrent.toFixed(1)}${RST}  phase=${swing.phase}\n` +
          `${R}|${RST}  ${DIM}${reason}${RST}\n` +
          `${R}└───────────────────────────────────────────────────┘${RST}\n`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:RSI_TREND_EXIT sym=${symbol} dir=${direction} ${reason}\n`,
      );
      cfg.onExit(reason);
      return;
    }

    if (delta >= SOFT_DELTA) {
      process.stdout.write(
        `${Y}┌─ ⚠ RSI TREND WARN ─────────────────────────────────┐${RST}\n` +
          `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  rsiEntry=${rsiEntry.toFixed(1)}  rsiNow=${Y}${B}${rsiCurrent.toFixed(1)}${RST}  delta=${Y}${B}+${delta.toFixed(1)}${RST}  phase=${swing.phase}\n` +
          `${Y}|${RST}  ${DIM}RSI moviendo en contra (softDelta=${SOFT_DELTA}) — monitoreando${RST}\n` +
          `${Y}└───────────────────────────────────────────────────┘${RST}\n`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:RSI_TREND_WARN sym=${symbol} dir=${direction} rsiEntry=${rsiEntry.toFixed(1)} rsiNow=${rsiCurrent.toFixed(1)} delta=${delta.toFixed(1)} phase=${swing.phase}\n`,
      );
      return;
    }

    // RSI a favor o estable — log solo cuando cambia ≥0.5pts
    if (delta < 0) {
      const changed =
        state.lastLoggedRsi === null ||
        Math.abs(rsiCurrent - state.lastLoggedRsi) >= 0.5;
      if (changed) {
        state.lastLoggedRsi = rsiCurrent;
        process.stdout.write(
          `${G}┌─ ✅ RSI TREND OK ───────────────────────────────────┐${RST}\n` +
            `${G}|${RST}  ${B}${symbol}${RST}  ${direction}  rsiEntry=${rsiEntry.toFixed(1)}  rsiNow=${G}${B}${rsiCurrent.toFixed(1)}${RST}  delta=${G}${delta.toFixed(1)}${RST}  phase=${swing.phase}  ← RSI a favor\n` +
            `${G}└───────────────────────────────────────────────────┘${RST}\n`,
        );
      }
    }
  }
}
