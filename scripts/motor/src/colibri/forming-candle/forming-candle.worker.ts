// ── Forming Candle Worker ─────────────────────────────────────────────────────
// Monitorea la vela 15m en formación cada 20s con señales de OB, vol y CLV.
// Se activa cuando el RSI pattern filter da PASS — antes de ejecutar la orden.
//
// Ventana deslizante:
//   4 snapshots (80s) → si 2/4 tienen score ≥ 2 en el minuto 5-12 → ENTER
//   Si llega al minuto 12+ sin confirmar → EXPIRED → ColibriService re-analiza
//
// El worker es el paso final entre "filtros pasaron" y "orden ejecutada".
// No reemplaza el RSI pattern — lo complementa con timing intra-vela.

import * as fs from 'fs';
import * as path from 'path';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import {
  FORMING_CONFIG,
  type FormingCandleState,
  type FormingSnapshot,
} from './forming-candle.types';
import type { ColibriSignal } from '../colibri.config';
import { RsiPatternFilter } from '../entry-filters/rsi-pattern.filter';

const FORMING_DIR = path.resolve(
  __dirname,
  '../../../data/live-operations/colibri/forming-candle',
);

@Injectable()
export class FormingCandleWorkerService implements OnModuleDestroy {
  private readonly logger = new Logger(FormingCandleWorkerService.name);
  private readonly workers = new Map<string, FormingCandleState>();

  constructor(private readonly rsiPatternFilter: RsiPatternFilter) {}

  onModuleDestroy(): void {
    // Re-enqueue señales activas antes de destruir — el pendingSignals fue borrado
    // cuando se activó el worker, si no lo rescatamos se pierde en el shutdown.
    const entries = Array.from(this.workers.entries());
    for (const [symbol, state] of entries) {
      this.logger.log(
        `[${symbol}] Shutdown — re-encolando señal activa en forming worker`,
      );
      this.persistSession(
        state,
        'SHUTDOWN',
        state.snapshots.at(-1)?.minutesElapsed ?? 0,
      );
      try {
        state.onExpired(symbol); // ColibriService.pendingSignals.set() + persistPending()
      } catch {
        // ColibriService puede estar ya destruido — señal no recuperable en este ciclo
      }
      this.deactivate(symbol, 'module_destroy');
    }
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  activate(
    symbol: string,
    params: {
      signal: ColibriSignal;
      direction: 'SHORT' | 'LONG';
      tradeId: string;
      enqueuedAt: number;
      ctxSnap: Record<string, unknown> | null;
      requirePeak2: boolean;
      triggerCandleScore: number;
      confirmThreshold: number;
      vol20avg: number;
      onConfirmed: (signal: ColibriSignal) => void;
      onExpired: (symbol: string) => void;
    },
  ): void {
    // Si ya hay un worker activo para el símbolo, cancelarlo primero
    if (this.workers.has(symbol)) {
      this.deactivate(symbol, 'replaced_by_new_signal');
    }

    const candleSlot = Math.floor(Date.now() / 900_000);
    const now = Date.now();
    const dateSuffix = new Date(now)
      .toISOString()
      .slice(0, 10)
      .replace(/-/g, '');
    const sessionId = `FORM-${dateSuffix}-${symbol}-${params.direction}-${String(now).slice(-4)}`;
    const state: FormingCandleState = {
      ...params,
      snapshots: [],
      candleSlot,
      interval: null,
      sessionId,
      activatedAt: now,
    };

    state.interval = setInterval(
      () => void this.poll(symbol),
      FORMING_CONFIG.POLL_MS,
    );
    this.workers.set(symbol, state);

    const C = '\x1b[36m',
      B = '\x1b[1m',
      DIM = '\x1b[2m',
      RST = '\x1b[0m';
    process.stdout.write(
      `${C}┌─ 🕯 FORMING WORKER ACTIVADO ────────────────────────┐${RST}\n` +
        `${C}|${RST}  ${B}${symbol}${RST}  ${params.direction}  trigger_candle_score=${params.triggerCandleScore}  vol_baseline=${params.vol20avg.toFixed(0)}\n` +
        `${C}|${RST}  ${DIM}session=${sessionId}  confirmar ${FORMING_CONFIG.CONFIRM_THRESHOLD}/${FORMING_CONFIG.WINDOW_SIZE} snapshots  ventana min${FORMING_CONFIG.MIN_MINUTES}-max${FORMING_CONFIG.MAX_MINUTES}${RST}\n` +
        `${C}└───────────────────────────────────────────────────────┘${RST}\n`,
    );
    process.stdout.write(
      `ALERT:COLIBRI:FORMING_START sym=${symbol} dir=${params.direction} ` +
        `trigger_candle_score=${params.triggerCandleScore} session=${sessionId}\n`,
    );
  }

  deactivate(symbol: string, reason: string): void {
    const state = this.workers.get(symbol);
    if (!state) return;
    if (state.interval) clearInterval(state.interval);
    this.workers.delete(symbol);
    const DIM = '\x1b[2m',
      RST = '\x1b[0m';
    process.stdout.write(
      `${DIM}[${symbol}] forming worker desactivado — ${reason}${RST}\n`,
    );
  }

  hasWorker(symbol: string): boolean {
    return this.workers.has(symbol);
  }

  // ─── Loop de polling ──────────────────────────────────────────────────────

  private async poll(symbol: string): Promise<void> {
    const state = this.workers.get(symbol);
    if (!state) return;

    // ── Guard: ColibriService puede desactivar externamente ─────────────────
    // Si el worker fue desactivado entre ticks (ej: posición abierta por otro path),
    // el interval habrá sido cleared pero este tick ya estaba en cola.
    // La verificación en workers.get() basta — si fue deactivated, state = undefined ✅

    // ── Detectar cambio de vela 15m ─────────────────────────────────────────
    const currentSlot = Math.floor(Date.now() / 900_000);
    if (currentSlot !== state.candleSlot) {
      this.handleCandleClose(symbol, state, currentSlot);
      return;
    }

    // ── Capturar snapshot ───────────────────────────────────────────────────
    let snapshot: FormingSnapshot | null = null;
    try {
      snapshot = await this.captureSnapshot(symbol, state);
    } catch (err) {
      this.logger.warn(`[${symbol}] Snapshot error: ${(err as Error).message}`);
      return;
    }

    if (!snapshot) return;

    // Mantener solo los últimos WINDOW_SIZE snapshots
    state.snapshots.push(snapshot);
    if (state.snapshots.length > FORMING_CONFIG.WINDOW_SIZE) {
      state.snapshots.shift();
    }

    this.logSnapshot(symbol, state.direction, snapshot, state);

    // ── Evaluar ventana ─────────────────────────────────────────────────────
    const decision = this.evaluateWindow(state);

    if (decision === 'ENTER') {
      const G = '\x1b[32m',
        B = '\x1b[1m',
        DIM = '\x1b[2m',
        RST = '\x1b[0m';
      process.stdout.write(
        `${G}┌─ ✅ FORMING CONFIRMED — ENTRANDO ──────────────────┐${RST}\n` +
          `${G}|${RST}  ${B}${symbol}${RST}  ${state.direction}  min_actual=${snapshot.minutesElapsed.toFixed(1)}/${FORMING_CONFIG.MAX_MINUTES}\n` +
          `${G}|${RST}  ${DIM}ob_ratio=${snapshot.obRatio.toFixed(2)}  mid_clv=${snapshot.midClv.toFixed(2)}  vol_pace=${snapshot.volRate.toFixed(2)}  body_dir=${snapshot.bodyBias ? '✓' : '✗'}  snap_score=${snapshot.score}/4${RST}\n` +
          `${G}|${RST}  ${DIM}ventana: ${this.windowDetail(state)}  → confirmados ${this.windowScore(state)} ✅  trigger_candle_score=${state.triggerCandleScore}${RST}\n` +
          `${G}└───────────────────────────────────────────────────────┘${RST}\n`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:FORMING_ENTER sym=${symbol} dir=${state.direction} ` +
          `min=${snapshot.minutesElapsed.toFixed(1)} window=${this.windowScore(state)}\n`,
      );
      this.persistSession(state, 'ENTER', snapshot.minutesElapsed);
      this.deactivate(symbol, 'confirmed_entry');
      state.onConfirmed(state.signal);
      return;
    }

    if (decision === 'EXPIRED') {
      const Y = '\x1b[33m',
        B = '\x1b[1m',
        DIM = '\x1b[2m',
        RST = '\x1b[0m';
      process.stdout.write(
        `${Y}┌─ ⏱ FORMING EXPIRADO — RE-ENCOLANDO ────────────────┐${RST}\n` +
          `${Y}|${RST}  ${B}${symbol}${RST}  ${state.direction}  min_actual=${snapshot.minutesElapsed.toFixed(1)} sin confirmar\n` +
          `${Y}|${RST}  ${DIM}ventana: ${this.windowDetail(state)}  → confirmados ${this.windowScore(state)} de ${state.confirmThreshold} requeridos${RST}\n` +
          `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:FORMING_EXPIRED sym=${symbol} dir=${state.direction} ` +
          `min=${snapshot.minutesElapsed.toFixed(1)} window=${this.windowScore(state)}\n`,
      );
      this.persistSession(state, 'EXPIRED', snapshot.minutesElapsed);
      this.deactivate(symbol, 'expired');
      state.onExpired(symbol);
    }
  }

  // ─── Snapshot ──────────────────────────────────────────────────────────────

  private async captureSnapshot(
    symbol: string,
    state: FormingCandleState,
  ): Promise<FormingSnapshot | null> {
    const [ohlcv, obRatio] = await Promise.all([
      this.rsiPatternFilter.getFreshCandleOhlcv(symbol),
      this.rsiPatternFilter.fetchObRatio(symbol),
    ]);

    if (!ohlcv) return null;

    const { open, high, low, close, volume, minutesElapsed } = ohlcv;
    const { direction, vol20avg } = state;

    // CLV mid-candle: dónde está el precio dentro del rango formado hasta ahora
    const range = high - low;
    const midClv = range > 0 ? ((close - low) / range) * 2 - 1 : 0;

    // Vol pace: vol acumulado vs lo esperado para este % de vela transcurrida
    const expectedVol = (minutesElapsed / 15) * vol20avg;
    const volRate = expectedVol > 0 ? volume / expectedVol : 0;

    // Body bias: precio movió en la dirección correcta desde el open
    const bodyBias = direction === 'SHORT' ? close < open : close > open;

    // Score del snapshot (0-4, permisivo)
    let score = 0;
    // OB: presión direccional (< 0.60 SHORT = más asks que bids)
    if (direction === 'SHORT' ? obRatio < 0.6 : obRatio > 1 / 0.6) score++;
    // CLV mid-candle en zona correcta
    if (direction === 'SHORT' ? midClv < -0.1 : midClv > 0.1) score++;
    // Vol pace razonable (no vela muerta)
    if (volRate > 0.7) score++;
    // Body bias confirmado + CLV en zona correcta (VSA: body solo es ambiguo sin CLV)
    // SHORT: cuerpo rojo Y cierra en mitad baja del rango → vendedores dominaron la vela
    // LONG:  cuerpo verde Y cierra en mitad alta del rango → compradores dominaron
    if (direction === 'SHORT' ? (bodyBias && midClv < 0) : (bodyBias && midClv > 0)) score++;

    return {
      ts: Date.now(),
      minutesElapsed,
      obRatio,
      midClv,
      volRate,
      bodyBias,
      score,
    };
  }

  // ─── Evaluación de ventana ────────────────────────────────────────────────

  private evaluateWindow(
    state: FormingCandleState,
  ): 'ENTER' | 'WAIT' | 'EXPIRED' {
    const latest = state.snapshots.at(-1);
    if (!latest) return 'WAIT';

    if (latest.minutesElapsed > FORMING_CONFIG.MAX_MINUTES) return 'EXPIRED';
    if (latest.minutesElapsed < FORMING_CONFIG.MIN_MINUTES) return 'WAIT';
    if (state.snapshots.length < FORMING_CONFIG.WINDOW_SIZE) return 'WAIT';

    const confirmed = state.snapshots.filter(
      (s) => s.score >= FORMING_CONFIG.SNAPSHOT_CONFIRM_SCORE,
    ).length;

    if (confirmed >= state.confirmThreshold) return 'ENTER';
    return 'WAIT';
  }

  private windowScore(state: FormingCandleState): string {
    const confirmed = state.snapshots.filter(
      (s) => s.score >= FORMING_CONFIG.SNAPSHOT_CONFIRM_SCORE,
    ).length;
    return `${confirmed}/${state.snapshots.length}`;
  }

  /** Detalle visual de la ventana: [4,3,2,3] con ✓ en los que confirman */
  private windowDetail(state: FormingCandleState): string {
    const scores = state.snapshots.map((s) => {
      const ok = s.score >= FORMING_CONFIG.SNAPSHOT_CONFIRM_SCORE;
      return ok ? `\x1b[32m${s.score}\x1b[0m` : `\x1b[2m${s.score}\x1b[0m`;
    });
    // Pad con _ si la ventana no está llena aún
    while (scores.length < FORMING_CONFIG.WINDOW_SIZE) {
      scores.unshift('\x1b[2m_\x1b[0m');
    }
    return `[${scores.join(',')}]`;
  }

  // ─── Cierre de vela ───────────────────────────────────────────────────────
  // La vela en formación cerró sin que confirmáramos entrada.
  // Notificamos a ColibriService para que re-analice la nueva vela cerrada.

  private handleCandleClose(
    symbol: string,
    state: FormingCandleState,
    newSlot: number,
  ): void {
    const Y = '\x1b[33m',
      B = '\x1b[1m',
      DIM = '\x1b[2m',
      RST = '\x1b[0m';
    const lastMin = state.snapshots.at(-1)?.minutesElapsed.toFixed(1) ?? '?';
    process.stdout.write(
      `${Y}┌─ 🔄 VELA CERRÓ — NUEVA VELA, RE-ANÁLISIS ──────────┐${RST}\n` +
        `${Y}|${RST}  ${B}${symbol}${RST}  ${state.direction}  slot ${state.candleSlot}→${newSlot}  último min=${lastMin}\n` +
        `${Y}|${RST}  ${DIM}ventana: ${this.windowDetail(state)}  → ${this.windowScore(state)} insuficiente — esperando nueva vela cerrada${RST}\n` +
        `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
    );
    this.persistSession(
      state,
      'CANDLE_CLOSE',
      state.snapshots.at(-1)?.minutesElapsed ?? 15,
    );
    this.deactivate(symbol, 'candle_closed');
    state.onExpired(symbol);
  }

  // ─── Persistencia ─────────────────────────────────────────────────────────
  // Un archivo JSON por sesión en forming-candle/YYYY-MM-DD/{sessionId}.json
  // Mismo patrón que pressure-1m — dump completo al cerrar la sesión.

  private persistSession(
    state: FormingCandleState,
    result: 'ENTER' | 'EXPIRED' | 'CANDLE_CLOSE' | 'SHUTDOWN',
    endMinute: number,
  ): void {
    try {
      const activatedAt = state.activatedAt;
      const sessionId = state.sessionId;
      const date = new Date(activatedAt).toISOString().slice(0, 10);
      const dayDir = path.join(FORMING_DIR, date);
      if (!fs.existsSync(dayDir)) fs.mkdirSync(dayDir, { recursive: true });

      const confirmed = state.snapshots.filter(
        (s) => s.score >= FORMING_CONFIG.SNAPSHOT_CONFIRM_SCORE,
      ).length;

      const payload = {
        sessionId,
        symbol: state.signal.symbol,
        direction: state.direction,
        tradeId: state.tradeId,
        triggerCandleScore: state.triggerCandleScore,
        vol20avg: Math.round(state.vol20avg),
        activatedAt: new Date(activatedAt).toISOString(),
        result,
        endMinute: parseFloat(endMinute.toFixed(1)),
        totalSnapshots: state.snapshots.length,
        confirmedSnapshots: confirmed,
        windowScore: `${confirmed}/${state.snapshots.length}`,
        snapshots: state.snapshots.map((s) => ({
          min: parseFloat(s.minutesElapsed.toFixed(1)),
          ob: parseFloat(s.obRatio.toFixed(3)),
          clv: parseFloat(s.midClv.toFixed(3)),
          volRate: parseFloat(s.volRate.toFixed(2)),
          bias: s.bodyBias,
          score: s.score,
        })),
      };

      const filePath = path.join(dayDir, `${state.sessionId}.json`);
      fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
    } catch (e) {
      this.logger.warn(`persistSession error: ${(e as Error).message}`);
    }
  }

  // ─── Logging ──────────────────────────────────────────────────────────────

  private logSnapshot(
    symbol: string,
    direction: 'SHORT' | 'LONG',
    s: FormingSnapshot,
    state: FormingCandleState,
  ): void {
    const C =
      s.score >= 2 ? '\x1b[32m' : s.score === 1 ? '\x1b[33m' : '\x1b[2m';
    const RST = '\x1b[0m';
    process.stdout.write(
      `${C}[${symbol}] forming ${direction}` +
        `  min=${s.minutesElapsed.toFixed(1)}` +
        `  ob_ratio=${s.obRatio.toFixed(2)}` +
        `  mid_clv=${s.midClv.toFixed(2)}` +
        `  vol_pace=${s.volRate.toFixed(2)}` +
        `  body_dir=${s.bodyBias ? '✓' : '✗'}` +
        `  snap_score=${s.score}/4` +
        `  ventana=${this.windowDetail(state)}${RST}\n`,
    );
  }
}
