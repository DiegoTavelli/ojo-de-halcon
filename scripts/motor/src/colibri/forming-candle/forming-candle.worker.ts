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
      snapshotConfirmScore: number;
      minMinutes: number;
      peak1Rsi?: number;
      vol20avg: number;
      onConfirmed: (signal: ColibriSignal) => void;
      onExpired: (symbol: string) => void;
      onDeferToM2: (symbol: string) => void;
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
        `${C}|${RST}  ${DIM}session=${sessionId}  confirmar ${FORMING_CONFIG.CONFIRM_THRESHOLD}/${FORMING_CONFIG.WINDOW_SIZE} snapshots  ventana min${params.minMinutes}-max${FORMING_CONFIG.MAX_MINUTES}  [clv/vol → 5m cerrada]${RST}\n` +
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
          `${G}|${RST}  ${DIM}ob=${snapshot.obRatio.toFixed(2)}  clv5m=${snapshot.midClv.toFixed(2)}  volR5m=${snapshot.volRate.toFixed(2)}  dry=${snapshot.volDecline ? '✓' : '✗'}  body15m=${snapshot.bodyBias ? '✓' : '✗'}  score=${snapshot.score}/5${RST}\n` +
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
      return;
    }

    if (decision === 'DEFER_TO_M2') {
      const rsiSnaps = state.snapshots
        .filter((s) => s.rsiAtSnapshot !== undefined)
        .map((s) => s.rsiAtSnapshot!);
      const rsiVelocity =
        rsiSnaps.length >= 2 ? rsiSnaps.at(-1)! - rsiSnaps[0] : 0;
      // Distinguir causa del DEFER: tesis M1_EARLY rota vs bounce RSI normal
      const liveRsiNow = rsiSnaps.at(-1) ?? snapshot.rsiAtSnapshot ?? NaN;
      const m1EarlyThesisBroke =
        state.peak1Rsi !== undefined &&
        !isNaN(liveRsiNow) &&
        (state.direction === 'SHORT'
          ? state.peak1Rsi - liveRsiNow < 5.0
          : liveRsiNow - state.peak1Rsi < 5.0);
      const deferReason = m1EarlyThesisBroke
        ? `M1_EARLY tesis rota — live_drop recuperó (peak1=${state.peak1Rsi?.toFixed(1)} rsi_now=${liveRsiNow.toFixed(1)})`
        : `RSI bounce detectado (velocity=${rsiVelocity >= 0 ? '+' : ''}${rsiVelocity.toFixed(1)}pts)`;
      const Y = '\x1b[33m',
        B = '\x1b[1m',
        DIM = '\x1b[2m',
        RST = '\x1b[0m';
      process.stdout.write(
        `${Y}┌─ 🔄 FORMING DEFER → M2 ────────────────────────────┐${RST}\n` +
          `${Y}|${RST}  ${B}${symbol}${RST}  ${state.direction}  ${deferReason}\n` +
          `${Y}|${RST}  ${DIM}rsi_vals=[${rsiSnaps.map((v) => v.toFixed(1)).join(',')}]  RSI pattern retoma control${RST}\n` +
          `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:FORMING_DEFER_M2 sym=${symbol} dir=${state.direction} ` +
          `reason=${m1EarlyThesisBroke ? 'm1early_broke' : 'rsi_bounce'} rsi_velocity=${rsiVelocity.toFixed(1)}\n`,
      );
      this.persistSession(state, 'DEFER_TO_M2', snapshot.minutesElapsed);
      this.deactivate(symbol, 'defer_to_m2');
      state.onDeferToM2(symbol);
    }
  }

  // ─── Snapshot ──────────────────────────────────────────────────────────────

  private async captureSnapshot(
    symbol: string,
    state: FormingCandleState,
  ): Promise<FormingSnapshot | null> {
    const [candles5m, ohlcv15m, obRatio, rsiNow] = await Promise.all([
      this.rsiPatternFilter.getLastClosed5mCandles(symbol, 3),
      this.rsiPatternFilter.getFreshCandleOhlcv(symbol),
      this.rsiPatternFilter.fetchObRatio(symbol),
      this.rsiPatternFilter.getCurrentRsiValue(symbol),
    ]);

    // Necesitamos al menos la vela 15m para minutesElapsed
    if (!ohlcv15m) return null;

    const { open: open15m, close: close15m, minutesElapsed } = ohlcv15m;
    const { direction, vol20avg } = state;

    // ── CLV: última vela 5m CERRADA (no repinta, denominador estable) ─────────
    // VSA: el CLV de una vela cerrada mide dónde cerró el precio en su rango real.
    // La vela 15m en formación tiene rango en expansión → CLV ruidoso.
    const c5m = candles5m.at(-1); // última cerrada
    const range5m = c5m ? c5m.high - c5m.low : 0;
    const midClv = c5m && range5m > 0 ? ((c5m.close - c5m.low) / range5m) * 2 - 1 : 0;

    // ── VolRate: última 5m cerrada vs baseline de período 5m ─────────────────
    // vol20avg es el promedio de velas 15m → dividir por 3 da el expected por período 5m.
    const vol5mBaseline = vol20avg / 3;
    const volRate = c5m && vol5mBaseline > 0 ? c5m.volume / vol5mBaseline : 0;

    // ── Volume Dry-Up: patrón secuencial documentado (ATAS/Wyckoff) ──────────
    // Comparación direccional entre última y penúltima vela 5m cerrada.
    // No es un promedio — la DIRECCIÓN del cambio es la señal.
    const prev5m = candles5m.at(-2);
    const volDecline =
      c5m !== undefined &&
      prev5m !== undefined &&
      c5m.volume < prev5m.volume;

    // ── Body bias: vela 15m contexto macro (close vs open del 15m) ───────────
    // Responde "¿la vela 15m en su conjunto va en la dirección?", complementa el 5m.
    const bodyBias = direction === 'SHORT' ? close15m < open15m : close15m > open15m;

    // ── Score del snapshot (0-4 base + 0-1 bonus volDecline) ─────────────────
    let score = 0;
    // OB: presión direccional (< 0.60 SHORT = más asks que bids)
    if (direction === 'SHORT' ? obRatio < 0.6 : obRatio > 1 / 0.6) score++;
    // CLV 5m cerrada en zona correcta (señal limpia de cierre)
    if (direction === 'SHORT' ? midClv < -0.1 : midClv > 0.1) score++;
    // VolRate 5m: hay volumen real (no vela fantasma)
    if (volRate > 0.7) score++;
    // Body bias 15m + CLV 5m coherentes (VSA: ambos deben coincidir)
    if (direction === 'SHORT' ? bodyBias && midClv < 0 : bodyBias && midClv > 0)
      score++;
    // Bonus: patrón dry-up confirmado (agotamiento de la presión dominante)
    if (volDecline) score++;

    return {
      ts: Date.now(),
      minutesElapsed,
      obRatio,
      midClv,
      volRate,
      bodyBias,
      volDecline,
      score,
      rsiAtSnapshot: rsiNow ?? undefined,
    };
  }

  // ─── Evaluación de ventana ────────────────────────────────────────────────

  private evaluateWindow(
    state: FormingCandleState,
  ): 'ENTER' | 'WAIT' | 'EXPIRED' | 'DEFER_TO_M2' {
    const latest = state.snapshots.at(-1);
    if (!latest) return 'WAIT';

    if (latest.minutesElapsed > FORMING_CONFIG.MAX_MINUTES) return 'EXPIRED';
    if (latest.minutesElapsed < state.minMinutes) return 'WAIT';

    // ── M1_EARLY watchdog — tesis rota si RSI live recuperó ──────────────────
    // Si el live drop desde peak1 cayó por debajo de 5pts, la presión ya no está.
    // Usar DEFER_TO_M2: worker se apaga, pendingSignal vivo, engine retoma.
    if (state.peak1Rsi !== undefined && latest.rsiAtSnapshot !== undefined) {
      const M1_EARLY_DROP_MIN = 5.0;
      const liveDrop =
        state.direction === 'SHORT'
          ? state.peak1Rsi - latest.rsiAtSnapshot
          : latest.rsiAtSnapshot - state.peak1Rsi;
      if (liveDrop < M1_EARLY_DROP_MIN) {
        return 'DEFER_TO_M2'; // log se emite en poll() con contexto DEFER
      }
    }

    // ── RSI velocity — slope entre el primer y último snapshot con RSI ─────────
    // Simétrico: SHORT=velocity>+1 es bounce (contra), LONG=velocity<-1 es drop (contra)
    const rsiSnaps = state.snapshots
      .filter((s) => s.rsiAtSnapshot !== undefined)
      .map((s) => s.rsiAtSnapshot!);
    const rsiVelocity =
      rsiSnaps.length >= 2 ? rsiSnaps.at(-1)! - rsiSnaps[0] : 0;

    const RSI_DEFER_THRESHOLD = 1.0;
    const rsiGoingAgainst =
      state.direction === 'SHORT'
        ? rsiVelocity > RSI_DEFER_THRESHOLD // RSI subiendo → posible M2
        : rsiVelocity < -RSI_DEFER_THRESHOLD; // RSI bajando → posible M2

    // Solo deferimos si tenemos al menos 2 snaps con RSI (suficiente evidencia)
    if (rsiGoingAgainst && rsiSnaps.length >= 2) return 'DEFER_TO_M2';

    if (state.snapshots.length < FORMING_CONFIG.WINDOW_SIZE) return 'WAIT';

    const confirmed = state.snapshots.filter(
      (s) => s.score >= state.snapshotConfirmScore,
    ).length;

    // ── Threshold dinámico por velocity ─────────────────────────────────────
    // RSI cayendo fuerte en SHORT (o subiendo fuerte en LONG) = momentum claro
    // → reducir threshold en 1 para entrar más rápido
    const RSI_FAST_THRESHOLD = 2.0;
    const rsiCommitted =
      state.direction === 'SHORT'
        ? rsiVelocity < -RSI_FAST_THRESHOLD // RSI cayendo rápido → entrada fast
        : rsiVelocity > RSI_FAST_THRESHOLD; // RSI subiendo rápido → entrada fast
    const effectiveThreshold = rsiCommitted
      ? Math.max(1, state.confirmThreshold - 1)
      : state.confirmThreshold;

    if (confirmed >= effectiveThreshold) return 'ENTER';
    return 'WAIT';
  }

  private windowScore(state: FormingCandleState): string {
    const confirmed = state.snapshots.filter(
      (s) => s.score >= state.snapshotConfirmScore,
    ).length;
    return `${confirmed}/${state.snapshots.length}`;
  }

  /** Detalle visual de la ventana: [4,3,2,3] con ✓ en los que confirman */
  private windowDetail(state: FormingCandleState): string {
    const scores = state.snapshots.map((s) => {
      const ok = s.score >= state.snapshotConfirmScore;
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
    result: 'ENTER' | 'EXPIRED' | 'CANDLE_CLOSE' | 'SHUTDOWN' | 'DEFER_TO_M2',
    endMinute: number,
  ): void {
    try {
      const activatedAt = state.activatedAt;
      const sessionId = state.sessionId;
      const date = new Date(activatedAt).toISOString().slice(0, 10);
      const dayDir = path.join(FORMING_DIR, date);
      if (!fs.existsSync(dayDir)) fs.mkdirSync(dayDir, { recursive: true });

      const confirmed = state.snapshots.filter(
        (s) => s.score >= state.snapshotConfirmScore,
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
          clv5m: parseFloat(s.midClv.toFixed(3)),
          volR5m: parseFloat(s.volRate.toFixed(2)),
          volDecline: s.volDecline,
          body15m: s.bodyBias,
          score: s.score,
          rsi: s.rsiAtSnapshot !== undefined ? parseFloat(s.rsiAtSnapshot.toFixed(2)) : undefined,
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
    const maxScore = 5; // 4 base + 1 bonus volDecline
    const C =
      s.score >= 2 ? '\x1b[32m' : s.score === 1 ? '\x1b[33m' : '\x1b[2m';
    const RST = '\x1b[0m';
    process.stdout.write(
      `${C}[${symbol}] forming ${direction}` +
        `  min=${s.minutesElapsed.toFixed(1)}` +
        `  ob=${s.obRatio.toFixed(2)}` +
        `  clv5m=${s.midClv.toFixed(2)}` +
        `  volR5m=${s.volRate.toFixed(2)}` +
        `  dry=${s.volDecline ? '✓' : '✗'}` +
        `  body15m=${s.bodyBias ? '✓' : '✗'}` +
        `  score=${s.score}/${maxScore}` +
        `  ventana=${this.windowDetail(state)}${RST}\n`,
    );
  }
}
