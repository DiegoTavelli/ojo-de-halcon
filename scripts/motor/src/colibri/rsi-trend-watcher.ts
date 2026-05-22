import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import * as https from 'https';

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

// Intervalo de check: cada 60s (mismo cadencia que PressureMonitor)
const TICK_MS = 60_000;
const RSI_PERIOD = 14;
const KLINES_LIMIT = 40; // 14 seed + 14 rolling estabilización + 12 útil

// Delta RSI adverso que dispara salida directa
const HARD_DELTA = 5; // SHORT: rsi_actual - rsi_entry > +5 → salir
// LONG:  rsi_entry - rsi_actual > +5 → salir

// Delta RSI moderado — loguear como advertencia, no salir solo
const SOFT_DELTA = 3;

// ─── Tipos ───────────────────────────────────────────────────────────────────

export interface RsiWatcherConfig {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  rsiEntry: number; // rsi_entry guardado en ColibriPosition
  /** Callback para cerrar la posición (misma firma que onExit de PressureMonitor) */
  onExit: (reason: string) => void;
}

interface WatcherState {
  cfg: RsiWatcherConfig;
  exitFired: boolean;
  lastLoggedRsi: number | null; // evita spam del log OK cuando RSI no cambia
}

// ─── Servicio ─────────────────────────────────────────────────────────────────

@Injectable()
export class RsiTrendWatcher implements OnModuleDestroy {
  private readonly logger = new Logger(RsiTrendWatcher.name);
  private readonly states = new Map<string, WatcherState>();
  private timer: NodeJS.Timeout | null = null;

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  start(cfg: RsiWatcherConfig): void {
    if (this.states.has(cfg.symbol)) {
      this.logger.warn(`[${cfg.symbol}] RsiTrendWatcher ya activo — ignorando`);
      return;
    }

    // Sin rsiEntry válido no hay baseline para comparar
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
      // Desplazar 20s respecto al PressureMonitor (que arranca en t=0)
      // para no saturar la API en el mismo instante.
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
    const closes = await this.fetchCloses15m(symbol);
    if (closes.length < RSI_PERIOD + 1) return;

    const rsiCurrent = calcRsi(closes, RSI_PERIOD);
    const { direction, rsiEntry } = cfg;

    // Delta adverso: para SHORT el RSI subiendo es malo; para LONG bajando es malo
    const delta =
      direction === 'SHORT'
        ? rsiCurrent - rsiEntry // positivo = RSI sube = adverso
        : rsiEntry - rsiCurrent; // positivo = RSI baja = adverso

    const G = '\x1b[32m',
      Y = '\x1b[33m',
      R = '\x1b[31m',
      B = '\x1b[1m',
      DIM = '\x1b[2m',
      RST = '\x1b[0m';

    if (delta >= HARD_DELTA) {
      // Disparo directo — RSI movió fuertemente en contra
      state.exitFired = true;
      const reason = `rsiDelta=${delta.toFixed(1)} (entry=${rsiEntry.toFixed(1)} actual=${rsiCurrent.toFixed(1)}) ≥ hardDelta=${HARD_DELTA}`;
      process.stdout.write(
        `${R}┌─ 🚨 RSI TREND EXIT ────────────────────────────────┐${RST}\n` +
          `${R}|${RST}  ${B}${symbol}${RST}  ${direction}  rsiEntry=${rsiEntry.toFixed(1)}  rsiNow=${R}${B}${rsiCurrent.toFixed(1)}${RST}  delta=${R}${B}+${delta.toFixed(1)}${RST}\n` +
          `${R}|${RST}  ${DIM}RSI giró ${delta.toFixed(1)} pts en contra — salida anticipada${RST}\n` +
          `${R}└───────────────────────────────────────────────────┘${RST}\n`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:RSI_TREND_EXIT sym=${symbol} dir=${direction} ${reason}\n`,
      );
      cfg.onExit(reason);
    } else if (delta >= SOFT_DELTA) {
      // Advertencia — aún no dispara, pero loguear como señal de alerta
      process.stdout.write(
        `${Y}┌─ ⚠ RSI TREND WARN ─────────────────────────────────┐${RST}\n` +
          `${Y}|${RST}  ${B}${symbol}${RST}  ${direction}  rsiEntry=${rsiEntry.toFixed(1)}  rsiNow=${Y}${B}${rsiCurrent.toFixed(1)}${RST}  delta=${Y}${B}+${delta.toFixed(1)}${RST}\n` +
          `${Y}|${RST}  ${DIM}RSI moviendo en contra (softDelta=${SOFT_DELTA}) — monitoreando${RST}\n` +
          `${Y}└───────────────────────────────────────────────────┘${RST}\n`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:RSI_TREND_WARN sym=${symbol} dir=${direction} rsiEntry=${rsiEntry.toFixed(1)} rsiNow=${rsiCurrent.toFixed(1)} delta=${delta.toFixed(1)}\n`,
      );
    } else {
      // RSI estable o a favor — log silencioso (solo DEBUG)
      this.logger.debug(
        `[${symbol}] RSI ok — entry=${rsiEntry.toFixed(1)} actual=${rsiCurrent.toFixed(1)} delta=${delta >= 0 ? '+' : ''}${delta.toFixed(1)}`,
      );
      if (delta < 0) {
        const changed =
          state.lastLoggedRsi === null ||
          Math.abs(rsiCurrent - state.lastLoggedRsi) >= 0.5;
        if (changed) {
          state.lastLoggedRsi = rsiCurrent;
          process.stdout.write(
            `${G}┌─ ✅ RSI TREND OK ───────────────────────────────────┐${RST}\n` +
              `${G}|${RST}  ${B}${symbol}${RST}  ${direction}  rsiEntry=${rsiEntry.toFixed(1)}  rsiNow=${G}${B}${rsiCurrent.toFixed(1)}${RST}  delta=${G}${delta.toFixed(1)}${RST}  ← RSI a favor\n` +
              `${G}└───────────────────────────────────────────────────┘${RST}\n`,
          );
        }
      }
    }
  }

  // ─── Binance: últimas velas 15m ───────────────────────────────────────────

  private fetchCloses15m(symbol: string): Promise<number[]> {
    return new Promise((resolve, reject) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${KLINES_LIMIT}`;
      https
        .get(url, (res) => {
          let raw = '';
          res.on('data', (d: Buffer) => (raw += d.toString()));
          res.on('end', () => {
            try {
              const rows = JSON.parse(raw) as (string | number)[][];
              // excluir la última vela (puede estar formando)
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
}

// ─── RSI Wilder (mismo algoritmo que el resto del sistema) ──────────────────

function calcRsi(closes: number[], period: number): number {
  if (closes.length < period + 1) return 50;

  let ag = 0,
    al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d;
    else al -= d;
  }
  ag /= period;
  al /= period;

  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }

  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}
