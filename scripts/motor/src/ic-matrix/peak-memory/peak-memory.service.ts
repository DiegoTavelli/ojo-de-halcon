/**
 * peak-memory.service.ts
 *
 * Memoria persistente de picos RSI M1 por símbolo y dirección.
 *
 * ─── Propósito ────────────────────────────────────────────────────────────────
 *
 * Mec C (Recuperación débil / Cardwell Negative Reversal) requiere "recordar"
 * que un Peak1 real (RSI ≥60) ocurrió en el pasado reciente para poder
 * detectar cuando el rebote posterior forma un Peak2 débil (RSI [52,60)).
 *
 * Sin persistencia, un restart del motor entre Peak1 y Peak2 destruiría la
 * oportunidad. Este servicio garantiza que la memoria sobrevive reinicios.
 *
 * ─── Persistencia dual ────────────────────────────────────────────────────────
 *
 * 1. Estado vivo: state/peaks.json
 *    Único archivo, todos los símbolos, ambas direcciones.
 *    Se sobreescribe en cada cambio. El motor lo carga al iniciar.
 *
 * 2. Log diario: peaks/{YYYY-MM-DD}/{symbol}.jsonl
 *    Append-only. Cada evento queda registrado con timestamp y tipo.
 *    Sirve para análisis, debugging y auditoría.
 *
 * ─── Ciclo de vida de un peak ────────────────────────────────────────────────
 *
 *   recordPeak()    → Peak1 detectado (M1-A ≥60 confirmado)
 *   updateDrop()    → cada tick 1m: actualizar RSI mínimo post-pico
 *   getMemory()     → consultar si hay peak válido (no expirado, drop suficiente)
 *   consumePeak()   → Mec C disparó → limpiar peak (no se puede usar dos veces)
 *   expirePeak()    → automático si peak supera la ventana de 4h sin Peak2
 */

import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

// ─── Constantes ───────────────────────────────────────────────────────────────

const PEAK_WINDOW_MS = 4 * 3_600_000; // 4h: ventana máxima Peak1 → Peak2
const DROP_THRESHOLD = 48; // RSI mínimo post-Peak1 (SHORT)
const WEAK_PEAK_MIN = 52; // RSI mínimo del Peak2 débil (SHORT)

const STATE_PATH = path.join(
  __dirname,
  '../../../../data/live-operations/matrix/state/peaks.json',
);
const PEAKS_LOG_BASE = path.join(
  __dirname,
  '../../../../data/live-operations/matrix/peaks',
);

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface PeakEntry {
  symbol: string;
  dir: 'SHORT' | 'LONG';
  peakRsi: number; // RSI del Peak1 (≥60 SHORT / ≤40 LONG)
  peakTs: number; // timestamp ms del Peak1
  dropMin: number; // RSI mínimo visto desde Peak1 (SHORT) / máximo (LONG)
  expiresAt: number; // peakTs + PEAK_WINDOW_MS
}

export interface PeakMemoryState {
  [symbol: string]: {
    SHORT: PeakEntry | null;
    LONG: PeakEntry | null;
  };
}

type EventType =
  | 'PEAK_RECORDED'
  | 'DROP_UPDATED'
  | 'MEC_C_FIRED'
  | 'PEAK_EXPIRED'
  | 'PEAK_CLEARED';

interface LogEntry {
  ts: number;
  event: EventType;
  symbol: string;
  dir: 'SHORT' | 'LONG';
  data: Record<string, unknown>;
}

// ─── Servicio ─────────────────────────────────────────────────────────────────

@Injectable()
export class PeakMemoryService {
  private readonly logger = new Logger(PeakMemoryService.name);
  private state: PeakMemoryState = {};

  onModuleInit(): void {
    this.loadState();
    this.expireAll();
  }

  // ─── API pública ────────────────────────────────────────────────────────────

  /**
   * Registra un Peak1 real (M1-A ≥60).
   * Llamar desde failure-swing-entry al confirmar WAITING_M1_CONFIRMATION.
   */
  recordPeak(
    symbol: string,
    dir: 'SHORT' | 'LONG',
    peakRsi: number,
    peakTs: number,
  ): void {
    this.ensureSymbol(symbol);
    const entry: PeakEntry = {
      symbol,
      dir,
      peakRsi,
      peakTs,
      dropMin: peakRsi, // todavía no cayó
      expiresAt: peakTs + PEAK_WINDOW_MS,
    };
    this.state[symbol][dir] = entry;
    this.persist();
    this.log('PEAK_RECORDED', symbol, dir, {
      peakRsi,
      peakTs,
      expiresAt: entry.expiresAt,
    });
    this.logger.log(
      `[PEAK_MEMORY] ${symbol} ${dir}: Peak1 RSI=${peakRsi.toFixed(1)} registrado (expira en 4h)`,
    );
  }

  /**
   * Actualiza el RSI mínimo (SHORT) / máximo (LONG) post-Peak1.
   * Llamar en cada tick 1m mientras el peak esté activo.
   * Retorna true si el peak sigue vivo, false si expiró.
   */
  updateDrop(
    symbol: string,
    dir: 'SHORT' | 'LONG',
    currentRsi: number,
  ): boolean {
    const entry = this.getEntry(symbol, dir);
    if (!entry) return false;

    const now = Date.now();
    if (now > entry.expiresAt) {
      this.expirePeak(symbol, dir);
      return false;
    }

    const improved =
      dir === 'SHORT' ? currentRsi < entry.dropMin : currentRsi > entry.dropMin;

    if (improved) {
      entry.dropMin = currentRsi;
      this.persist();
    }
    return true;
  }

  /**
   * Retorna el peak activo si está en condiciones de disparar Mec C.
   * Null si no hay peak, expiró, o el drop no fue suficiente.
   */
  getMemory(symbol: string, dir: 'SHORT' | 'LONG'): PeakEntry | null {
    const entry = this.getEntry(symbol, dir);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.expirePeak(symbol, dir);
      return null;
    }

    // El drop debe haber sido suficientemente profundo
    const dropSufficient =
      dir === 'SHORT'
        ? entry.dropMin <= DROP_THRESHOLD
        : entry.dropMin >= 100 - DROP_THRESHOLD;

    return dropSufficient ? entry : null;
  }

  /**
   * Verifica si un RSI dado califica como Peak2 débil dado el peak activo.
   * SHORT: peak2Rsi en [WEAK_PEAK_MIN, 60) y menor que Peak1
   * LONG:  peak2Rsi en (40, 100-WEAK_PEAK_MIN] y mayor que Peak1
   */
  isWeakRecovery(
    symbol: string,
    dir: 'SHORT' | 'LONG',
    peak2Rsi: number,
  ): boolean {
    const mem = this.getMemory(symbol, dir);
    if (!mem) return false;

    if (dir === 'SHORT') {
      return (
        peak2Rsi >= WEAK_PEAK_MIN && peak2Rsi < 60 && peak2Rsi < mem.peakRsi
      );
    } else {
      return (
        peak2Rsi <= 100 - WEAK_PEAK_MIN &&
        peak2Rsi > 40 &&
        peak2Rsi > mem.peakRsi
      );
    }
  }

  /**
   * Marca el peak como consumido (Mec C disparó).
   * Un Peak1 solo puede generar un Mec C. Llamar al entrar la posición.
   */
  consumePeak(symbol: string, dir: 'SHORT' | 'LONG', peak2Rsi: number): void {
    const entry = this.getEntry(symbol, dir);
    if (!entry) return;
    this.log('MEC_C_FIRED', symbol, dir, {
      peak1Rsi: entry.peakRsi,
      peak2Rsi,
      dropMin: entry.dropMin,
      ageMs: Date.now() - entry.peakTs,
    });
    this.logger.log(
      `[PEAK_MEMORY] ${symbol} ${dir}: Mec C disparado — Peak1=${entry.peakRsi.toFixed(1)} Peak2=${peak2Rsi.toFixed(1)} drop=${entry.dropMin.toFixed(1)}`,
    );
    this.state[symbol][dir] = null;
    this.persist();
  }

  /**
   * Limpia manualmente el peak (ej: si Mec A entró antes que Mec C).
   */
  clearPeak(symbol: string, dir: 'SHORT' | 'LONG'): void {
    if (!this.getEntry(symbol, dir)) return;
    this.log('PEAK_CLEARED', symbol, dir, {});
    this.state[symbol][dir] = null;
    this.persist();
  }

  /** Estado completo para debugging / endpoint */
  getFullState(): PeakMemoryState {
    return this.state;
  }

  /**
   * Estado del Mec C para display en UI — incluye datos crudos sin validar drop.
   * Devuelve null si no hay peak activo o está expirado.
   */
  getMecCDisplay(
    symbol: string,
    dir: 'SHORT' | 'LONG',
  ): {
    peakRsi: number;
    dropMin: number;
    dropValidated: boolean;
    expiresAt: number;
    ageMs: number;
  } | null {
    const entry = this.getEntry(symbol, dir);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) return null;
    const dropValidated =
      dir === 'SHORT'
        ? entry.dropMin <= DROP_THRESHOLD
        : entry.dropMin >= 100 - DROP_THRESHOLD;
    return {
      peakRsi: entry.peakRsi,
      dropMin: entry.dropMin,
      dropValidated,
      expiresAt: entry.expiresAt,
      ageMs: Date.now() - entry.peakTs,
    };
  }

  // ─── Internos ────────────────────────────────────────────────────────────────

  private getEntry(symbol: string, dir: 'SHORT' | 'LONG'): PeakEntry | null {
    return this.state[symbol]?.[dir] ?? null;
  }

  private ensureSymbol(symbol: string): void {
    if (!this.state[symbol]) {
      this.state[symbol] = { SHORT: null, LONG: null };
    }
  }

  private expirePeak(symbol: string, dir: 'SHORT' | 'LONG'): void {
    const entry = this.getEntry(symbol, dir);
    if (!entry) return;
    this.log('PEAK_EXPIRED', symbol, dir, {
      peakRsi: entry.peakRsi,
      dropMin: entry.dropMin,
    });
    this.logger.debug(
      `[PEAK_MEMORY] ${symbol} ${dir}: peak expirado (Peak1=${entry.peakRsi.toFixed(1)})`,
    );
    this.state[symbol][dir] = null;
    this.persist();
  }

  private expireAll(): void {
    const now = Date.now();
    for (const symbol of Object.keys(this.state)) {
      for (const dir of ['SHORT', 'LONG'] as const) {
        const entry = this.state[symbol][dir];
        if (entry && now > entry.expiresAt) {
          this.expirePeak(symbol, dir);
        }
      }
    }
  }

  // ─── Persistencia ────────────────────────────────────────────────────────────

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
      fs.writeFileSync(STATE_PATH, JSON.stringify(this.state, null, 2), 'utf8');
    } catch (err) {
      this.logger.error(
        `[PEAK_MEMORY] Error escribiendo state: ${(err as Error).message}`,
      );
    }
  }

  private loadState(): void {
    try {
      if (!fs.existsSync(STATE_PATH)) {
        this.logger.log(
          '[PEAK_MEMORY] state/peaks.json no existe — iniciando vacío',
        );
        return;
      }
      const raw = fs.readFileSync(STATE_PATH, 'utf8');
      this.state = JSON.parse(raw) as PeakMemoryState;
      const activeCount = Object.values(this.state)
        .flatMap((s) => [s.SHORT, s.LONG])
        .filter(Boolean).length;
      this.logger.log(
        `[PEAK_MEMORY] Estado cargado: ${activeCount} peaks activos`,
      );
    } catch (err) {
      this.logger.error(
        `[PEAK_MEMORY] Error cargando state: ${(err as Error).message} — iniciando vacío`,
      );
      this.state = {};
    }
  }

  private log(
    event: EventType,
    symbol: string,
    dir: 'SHORT' | 'LONG',
    data: Record<string, unknown>,
  ): void {
    try {
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const dir_path = path.join(PEAKS_LOG_BASE, today);
      fs.mkdirSync(dir_path, { recursive: true });

      const logPath = path.join(dir_path, `${symbol}.jsonl`);
      const entry: LogEntry = { ts: Date.now(), event, symbol, dir, data };
      fs.appendFileSync(logPath, JSON.stringify(entry) + '\n', 'utf8');
    } catch {
      // El log diario es best-effort — no bloquear el flujo principal
    }
  }
}
