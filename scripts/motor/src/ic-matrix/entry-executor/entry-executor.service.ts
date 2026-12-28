/**
 * entry-executor.service.ts
 *
 * Director del Entry Executor. Recibe IcSignal del IC Matrix Scanner.
 * Activa el mecanismo de entrada FAILURE_SWING (M1 → Lupa → Trigger).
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
import { FailureSwingEntryService } from './failure-swing-entry.service';
import { IcMatrixTriggerService } from '../trigger/ic-matrix-trigger.service';
import { IcMatrixExecutorService } from '../executor/ic-matrix-executor.service';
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
import { writeHistory } from '../matrix-history';
import type { MatrixHistoryRecord } from '../matrix-history';

// ─── Tipos de persistencia ────────────────────────────────────────────────────

interface PersistedWindow {
  tradeId: string;
  signal: IcSignal;
  startedAt: number;
  s1AtSignal: IcImpulse;
  /** Estado del failure swing — solo presente si mechanism=FAILURE_SWING */
  swingState?: {
    phase:
      | 'WAITING_M1'
      | 'WATCHING_FRESH_DROP'
      | 'WAITING_M1_CONFIRMATION'
      | 'WAITING_PULLBACK'
      | 'WAITING_M2'
      | 'WAITING_BREAK';
    m1Rsi: number;
    m1Price: number;
    m1High: number;
    m1Ts?: number;
    pullbackRsi: number;
    pullbackPrice: number;
    lupaScore: number;
    enterOnM1: boolean;
    lupaCapitalRatio: number;
    lastEvaluatedPeakRsi?: number;
  };
}

interface ActiveWindow {
  tradeId: string;
  signal: IcSignal;
  startedAt: number;
  s1AtSignal: IcImpulse;
}

// ─── Generador de ID ──────────────────────────────────────────────────────────

function generateTradeId(symbol: string, direction: string): string {
  const now = new Date();
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rand = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
  return `MTX-${date}-${symbol.replace('USDT', '')}-${direction}-${time}-${rand}`;
}

// ─── Path ─────────────────────────────────────────────────────────────────────

const MATRIX_STATE_DIR = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/live-operations/matrix/state',
);

const PENDING_PATH = path.join(MATRIX_STATE_DIR, 'pending.json');
const COOLDOWN_PATH = path.join(MATRIX_STATE_DIR, 'cooldowns.json');
const INVALIDATED_PATH = path.join(MATRIX_STATE_DIR, 'invalidated.json');

// Cooldown anti-colisión tras una entrada: 30min para evitar órdenes simultáneas.
// El sistema re-arma el loop 15m inmediatamente para seguir escuchando Mec C y nuevos M1.
// Los gates reales (S1, rsi1h, lastEvaluatedPeakRsi) manejan la calidad de la re-entrada.
const ENTRY_COOLDOWN_MS = 30 * 60 * 1000;
// Tombstone de invalidación visible en UI por 60s
const INVALIDATED_TTL_MS = 60 * 1000;

@Injectable()
export class EntryExecutorService implements OnModuleInit {
  private readonly logger = new Logger(EntryExecutorService.name);

  private readonly activeWindows = new Map<string, ActiveWindow>();
  /** Registra cuándo se ejecutó la última entrada por símbolo — persiste en memoria */
  private readonly recentEntries = new Map<string, number>();
  /** Tombstones de invalidación reciente — visibles en UI por INVALIDATED_TTL_MS */
  private readonly recentlyInvalidated = new Map<
    string,
    {
      tradeId: string;
      reason: InvalidationReason;
      direction: string;
      key: string;
      invalidatedAt: number;
    }
  >();

  constructor(
    private readonly icExecutor: IcMatrixExecutorService,
    @Inject(forwardRef(() => FailureSwingEntryService))
    private readonly failureSwing: FailureSwingEntryService,
    @Inject(forwardRef(() => IcMatrixTriggerService))
    private readonly trigger: IcMatrixTriggerService,
  ) {}

  onModuleInit(): void {
    this.loadCooldowns();
    this.loadPending();
  }

  // ─── Cooldowns ────────────────────────────────────────────────────────────

  private loadCooldowns(): void {
    try {
      if (!fs.existsSync(COOLDOWN_PATH)) return;
      const raw = fs.readFileSync(COOLDOWN_PATH, 'utf-8');
      const data = JSON.parse(raw) as Record<string, number>;
      const now = Date.now();
      for (const [symbol, ts] of Object.entries(data)) {
        if (now - ts < ENTRY_COOLDOWN_MS) {
          this.recentEntries.set(symbol, ts);
        }
      }
      if (this.recentEntries.size > 0) {
        this.logger.log(
          `Cooldowns restaurados: ${[...this.recentEntries.keys()].join(', ')}`,
        );
      }
    } catch {
      /* ignorar archivo corrupto */
    }
  }

  private saveCooldowns(): void {
    try {
      const now = Date.now();
      const data: Record<string, number> = {};
      for (const [symbol, ts] of this.recentEntries) {
        if (now - ts < ENTRY_COOLDOWN_MS) data[symbol] = ts; // solo los vigentes
      }
      fs.writeFileSync(COOLDOWN_PATH, JSON.stringify(data, null, 2));
    } catch (e) {
      this.logger.error(`Error guardando cooldowns: ${(e as Error).message}`);
    }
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
        // Descartar ventanas expiradas (más de 12h — igual que TIMEOUT en checkEntry)
        if (now - w.startedAt > 12 * 3600 * 1000) continue;

        // Descartar si el símbolo está en cooldown — ya hubo entrada en esta ventana
        const lastEntry = this.recentEntries.get(symbol);
        if (lastEntry && now - lastEntry < ENTRY_COOLDOWN_MS) {
          this.logger.log(
            `[${symbol}] Cooldown activo al restaurar — ventana descartada`,
          );
          continue;
        }

        this.activeWindows.set(symbol, {
          tradeId:
            w.tradeId ?? generateTradeId(w.signal.symbol, w.signal.direction),
          signal: w.signal,
          startedAt: w.startedAt,
          s1AtSignal: w.s1AtSignal,
        });

        this.failureSwing.startTracking(w.signal, w.swingState);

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
      const out: Record<string, PersistedWindow & { _schema: string }> = {};
      for (const [symbol, w] of this.activeWindows) {
        out[symbol] = {
          _schema: 'matrix_window_v1',
          tradeId: w.tradeId,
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
    // Cooldown: si ya hubo entrada en las últimas 4h, ignorar la señal
    const lastEntry = this.recentEntries.get(signal.symbol);
    if (lastEntry && Date.now() - lastEntry < ENTRY_COOLDOWN_MS) {
      const minLeft = Math.round(
        (ENTRY_COOLDOWN_MS - (Date.now() - lastEntry)) / 60000,
      );
      this.logger.log(
        `[${signal.symbol}] Cooldown activo — próxima ventana en ${minLeft}min`,
      );
      return;
    }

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
      tradeId: generateTradeId(signal.symbol, signal.direction),
      signal,
      startedAt: Date.now(),
      s1AtSignal: signal.context.s1,
    });

    this.savePending();
    logWindowOpen(signal);

    this.failureSwing.startTracking(signal);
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

    // Veto por símbolo: si el propio símbolo viró en dirección opuesta a la señal, invalidar.
    if (signal.direction === 'SHORT' && currentS1 === 'BULL') {
      this.logger.log(`[${symbol}] Ventana SHORT invalidada — símbolo S1 viró a BULL`);
      this.invalidate(symbol, 'S1_FLIP');
      return;
    }
    if (signal.direction === 'LONG' && currentS1 === 'BEAR') {
      this.logger.log(`[${symbol}] Ventana LONG invalidada — símbolo S1 viró a BEAR`);
      this.invalidate(symbol, 'S1_FLIP');
      return;
    }

    const now = Date.now();
    // Cap duro: máximo 3 velas 4h (12h) desde la señal original
    if (now - window.startedAt > 12 * 3600 * 1000) {
      this.invalidate(symbol, 'TIMEOUT');
      return;
    }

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

    // Guardia anti-colisión: si estamos dentro del cooldown de 30min, el Trigger
    // disparó antes de que se cumpliera el período mínimo. Bloquear la orden
    // pero NO cerrar la ventana — el loop sigue escuchando.
    const lastEntry = this.recentEntries.get(entry.symbol);
    if (lastEntry && Date.now() - lastEntry < ENTRY_COOLDOWN_MS) {
      const minLeft = Math.round(
        (ENTRY_COOLDOWN_MS - (Date.now() - lastEntry)) / 60000,
      );
      this.logger.warn(
        `[${entry.symbol}] Cooldown activo (${minLeft}min) — orden bloqueada, ventana sigue activa`,
      );
      return;
    }

    const window = this.activeWindows.get(entry.symbol);

    // Registrar cooldown y escribir historial
    this.recentEntries.set(entry.symbol, Date.now());
    this.saveCooldowns();

    if (window) {
      const now = new Date();
      const dateArt = new Date(now.getTime() - 3 * 3600 * 1000)
        .toISOString()
        .slice(0, 10);
      const rec: MatrixHistoryRecord = {
        _schema: 'matrix_history_v1',
        trade_id: window.tradeId,
        date: dateArt,
        symbol: entry.symbol,
        direction: entry.direction,
        status: 'ENTERED',
        signal: window.signal,
        lupa_score: entry.lupaScore,
        lupa_mechanism:
          entry.lupaMechanism === 'CIMA'
            ? 'CIMA'
            : entry.lupaMechanism === 'A'
              ? 'M1A'
              : null,
        lupa_capital_ratio: entry.lupaCapitalRatio ?? entry.capitalRatio,
        lupa_rsi1h: entry.icContext.rsi1h,
        m1_rsi: entry.m1Rsi ?? undefined,
        m1_ts: entry.m1Ts ? new Date(entry.m1Ts).toISOString() : undefined,
        opened_at: new Date(window.startedAt).toISOString(),
        sealed_at: now.toISOString(),
      };
      writeHistory(rec);

      // Re-armar ventana: reset timeout 12h desde esta entrada.
      // El loop 15m sigue vivo para detectar T2 (nuevo M1-A/B o Mec C).
      window.startedAt = Date.now();
      // Nuevo trade_id para la próxima re-entrada — evita duplicados en history.
      window.tradeId = generateTradeId(entry.symbol, entry.direction);
    }

    this.failureSwing.rearmAfterEntry(entry.symbol);
    this.savePending();

    void this.icExecutor.execute(entry);
  }

  /**
   * Llamado por FailureSwingEntryService cuando 2h sin RSI llegar a zona media.
   * No mata la ventana — resetea el swing a WAITING_M1 para re-armarse si el RSI
   * vuelve a zona extrema dentro de la misma vela 4h (o la siguiente si S1 aguanta).
   */
  onRsiZoneReset(symbol: string): void {
    if (!this.activeWindows.has(symbol)) return;
    this.logger.log(
      `[${symbol}] RSI_ZONE_RESET → FailureSwing re-armado en WAITING_M1`,
    );
    this.failureSwing.resumeFrom(symbol, 'WAITING_M1');
  }

  /** Llamado por IcMatrixService cuando la vela 4h entra en H3 — ventana consumida */
  onH3Expired(symbol: string): void {
    if (!this.activeWindows.has(symbol)) return;
    this.invalidate(symbol, 'H3_EXPIRED');
  }

  /** Llamado por IcMatrixTriggerService cuando RSI 15m cerrado superó m1Rsi (invalidación dura) */
  onTriggerM1Invalidated(symbol: string): void {
    this.logger.log(
      `[${symbol}] Trigger: M1 invalidado (RSI cerrado) → FailureSwing busca nuevo pico`,
    );
    this.failureSwing.resumeFrom(symbol, 'WAITING_M1');
  }

  /**
   * Llamado por IcMatrixTriggerService cuando precio tocó m1High estructural (Option B).
   * Soft reset: vuelve a WAITING_M1 con barrera RSI = m1Rsi del pico que falló.
   * El próximo M1A/CIMA debe tener RSI más extremo que el nivel incumplido.
   */
  onTriggerPriceBreach(symbol: string, m1Rsi: number): void {
    this.logger.log(
      `[${symbol}] Trigger: precio tocó m1High → soft reset con barrera RSI=${m1Rsi.toFixed(1)}`,
    );
    this.failureSwing.resumeFromWithBarrier(symbol, 'WAITING_M1', m1Rsi);
  }

  /** Llamado por IcMatrixTriggerService cuando la vela 15m cerró sin entrada (TIMEOUT) */
  onTriggerTimeout(symbol: string): void {
    this.logger.log(
      `[${symbol}] Trigger: timeout (vela cerró) → FailureSwing vuelve a WAITING_M1`,
    );
    this.failureSwing.resumeFrom(symbol, 'WAITING_M1');
  }

  /**
   * M1A — TIMEOUT_CONTINUE.
   * Llamado por IcMatrixTriggerService cuando la vela 15m cerró (TIMEOUT) pero el RSI 15m
   * recién cerrado confirma que el M1A sigue intacto (RSI no recuperó sobre m1Rsi).
   * Solo aplica a M1A (invalidationLevel presente). Continúa en WATCHING_FRESH_DROP
   * sobre la nueva vela 15m sin necesidad de re-detectar el pico.
   */
  onTriggerTimeoutContinue(symbol: string): void {
    this.logger.log(
      `[${symbol}] Trigger M1A: TIMEOUT con M1 intacto → FailureSwing continúa en WATCHING_FRESH_DROP (nueva vela)`,
    );
    this.failureSwing.resumeFrom(symbol, 'WATCHING_FRESH_DROP');
  }

  /**
   * CIMA — CIMA_TIMEOUT_CONTINUE.
   * Llamado por IcMatrixTriggerService cuando la vela 15m cerró (TIMEOUT) y:
   *   1. El RSI 15m cerrado sigue ≤ m1Rsi (SHORT) — pico CIMA intacto.
   *   2. El precio no viajó más de slDistAbs desde m1Price — ventana de entrada válida.
   * Vuelve a WAITING_M1_CONFIRMATION con el contexto CIMA preservado (m1Rsi, m1Price,
   * m1High, lupaScore) para re-lanzar el Trigger en la nueva vela 15m.
   * Ruta completamente separada de M1A — no usa WATCHING_FRESH_DROP.
   */
  onCimaTriggerTimeoutContinue(symbol: string): void {
    this.logger.log(
      `[${symbol}] Trigger CIMA: TIMEOUT con M1 intacto + precio vigente → FailureSwing vuelve a WAITING_M1_CONFIRMATION (nueva vela)`,
    );
    this.failureSwing.resumeFromCimaConfirmation(symbol);
  }

  /** Llamado por IcMatrixTriggerService cuando RSI fresco recuperó sobre invalidationLevel (suave) */
  onTriggerFreshRecovered(symbol: string): void {
    this.logger.log(
      `[${symbol}] Trigger: RSI fresco recuperó → volviendo a WATCHING_FRESH_DROP`,
    );
    this.failureSwing.resumeFrom(symbol, 'WATCHING_FRESH_DROP');
  }

  private invalidate(symbol: string, reason: InvalidationReason): void {
    const window = this.activeWindows.get(symbol);
    logWindowInvalidated(symbol, reason);
    this.failureSwing.stopTracking(symbol);
    this.trigger.stopTracking(symbol);
    if (window) {
      this.recentlyInvalidated.set(symbol, {
        reason,
        direction: window.signal.direction,
        key: window.signal.lookup.key,
        invalidatedAt: Date.now(),
        tradeId: window.tradeId,
      });
      this.saveInvalidated();
      const now = new Date();
      const dateArt = new Date(now.getTime() - 3 * 3600 * 1000)
        .toISOString()
        .slice(0, 10);
      const status =
        reason === 'H3_EXPIRED' || reason === 'TIMEOUT'
          ? 'EXPIRED'
          : 'INVALIDATED';
      const rec: MatrixHistoryRecord = {
        _schema: 'matrix_history_v1',
        trade_id: window.tradeId,
        date: dateArt,
        symbol,
        direction: window.signal.direction,
        status,
        invalidation_reason: reason,
        signal: window.signal,
        opened_at: new Date(window.startedAt).toISOString(),
        sealed_at: now.toISOString(),
      };
      writeHistory(rec);
    }
    this.activeWindows.delete(symbol);
    this.savePending();
  }

  private saveInvalidated(): void {
    try {
      const now = Date.now();
      const out: Record<string, unknown> = {};
      for (const [symbol, v] of this.recentlyInvalidated) {
        if (now - v.invalidatedAt < INVALIDATED_TTL_MS) {
          out[symbol] = {
            _schema: 'matrix_invalidation_v1',
            ...v,
            invalidated_at: new Date(v.invalidatedAt).toISOString(),
          };
        }
      }
      fs.writeFileSync(INVALIDATED_PATH, JSON.stringify(out, null, 2));
    } catch (e) {
      this.logger.error(
        `Error guardando matrix-invalidated: ${(e as Error).message}`,
      );
    }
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

  /** Señal completa por símbolo — para enriquecer el endpoint de estado */
  getActiveWindowSignals(): Map<
    string,
    {
      key: string;
      direction: string;
      generatedAt: number;
      startedAt: number;
      ic4h: number;
      icir: number;
      n: number;
      s1: string;
      rsi1h: number;
      scannerSource?: 'A' | 'B';
    }
  > {
    const out = new Map<
      string,
      {
        key: string;
        direction: string;
        generatedAt: number;
        startedAt: number;
        ic4h: number;
        icir: number;
        n: number;
        s1: string;
        rsi1h: number;
        scannerSource?: 'A' | 'B';
      }
    >();
    for (const [symbol, w] of this.activeWindows) {
      out.set(symbol, {
        key: w.signal.lookup.key,
        direction: w.signal.direction,
        generatedAt: w.signal.generatedAt,
        startedAt: w.startedAt,
        ic4h: w.signal.lookup.ic4h,
        icir: w.signal.lookup.icir,
        n: w.signal.lookup.n,
        s1: w.s1AtSignal,
        rsi1h: w.signal.context.rsi1h,
        scannerSource: w.signal.scannerSource,
      });
    }
    return out;
  }

  getFailureSwingStates(): Map<
    string,
    {
      phase: string;
      m1Rsi: number;
      lupaScore: number;
      lupaCapitalRatio: number;
      mechanism: string;
      direction: string;
      currentRsi?: number;
      prevRsi?: number;
      lastEvaluatedPeakRsi?: number;
      rsi1hAtSignal?: number;
      s1AtSignal?: string;
      mecC?: {
        peakRsi: number;
        dropMin: number;
        dropValidated: boolean;
        expiresAt: number;
        ageMs: number;
      } | null;
    }
  > {
    return this.failureSwing.getAllSwingStates();
  }

  getTriggerStates() {
    return this.trigger.getTriggerStates();
  }

  getTradeId(symbol: string): string {
    return this.activeWindows.get(symbol)?.tradeId ?? '';
  }

  hasActiveWindow(symbol: string): boolean {
    return this.activeWindows.has(symbol);
  }

  /** Tombstones de invalidaciones recientes — limpia los expirados en cada llamada */
  getRecentlyInvalidated(): Map<
    string,
    { reason: string; direction: string; key: string; invalidatedAt: number }
  > {
    const now = Date.now();
    for (const [symbol, v] of this.recentlyInvalidated) {
      if (now - v.invalidatedAt >= INVALIDATED_TTL_MS)
        this.recentlyInvalidated.delete(symbol);
    }
    return this.recentlyInvalidated;
  }
}
