/**
 * ic-matrix-trigger.service.ts
 *
 * Capa 4 — Timing de entrada a 1 minuto (simplificado post-backtesting jun-2026).
 *
 * Activado por FailureSwingEntryService cuando Lupa aprueba M1 (score ≥ 4).
 * Entra al PRIMER tick limpio de c1 (sin PRICE_BREACH, sin invalidación 15m).
 * Si c1 expira sin entrada → TIMEOUT_CONTINUE / CIMA_TIMEOUT_CONTINUE (c2/c3).
 *
 * Invalidaciones activas:
 *   - FRESH_RECOVERED     : RSI 15m fresco sube sobre invalidationLevel (M1A)
 *   - M1_INVALIDATED      : RSI 15m cerrado supera m1Rsi+1
 *   - PRICE_BREACH_M1H    : precio supera m1High en velas 15m cerradas o vela abierta
 *   - CHOCH_INVALIDATION  : CHoCH estructural SMC contra el trade
 *
 * Backtesting (16 símbolos, ago-oct 2024, n=9.157):
 *   Block A + Block B removidos — no aportaban WR medible.
 *   Entrada directa produce WR equivalente al baseline de la señal.
 *   TIMEOUT_CONTINUE (c2/c3) produce WR 59-60% M1A y 72-73% CIMA.
 *
 * Este servicio NUNCA ejecuta órdenes. Reporta al padre (EntryExecutorService).
 * Este servicio NUNCA consulta capas superiores. La invalidación le llega en cascada.
 */

import { Injectable, Logger, Inject, forwardRef } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { FetcherService } from '../../fetcher/fetcher.service';
import { BtcMomentumService } from '../../btc-momentum/btc-momentum.service';
import { EntryExecutorService } from '../entry-executor/entry-executor.service';
import { logMechanismTick } from '../ic-matrix.logger';
import { logTriggerScoring, logTriggerReturn } from '../ic-matrix-user-logger';
import { calcSmc } from '../../smc/smc-engine';
import type {
  EntryReadySignal,
  IcEntryMechanism,
  IcSignal,
} from '../ic-matrix.types';

const TRIGGER_STATE_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/live-operations/matrix/state/trigger-state.json',
);

// ─── Contexto que recibe del padre ───────────────────────────────────────────

export interface TriggerContext {
  signal: IcSignal;
  /** RSI 15m en el momento del pico M1 */
  m1Rsi: number;
  /** High (SHORT) o Low (LONG) de la vela M1 — para SL estructural */
  m1High: number;
  /** Precio de cierre de la vela M1 */
  m1Price: number;
  /** Timestamp (ms) de la vela M1 — anchor para lookback de price breach en velas cerradas */
  m1Ts: number;
  /** Score Lupa (4-8) */
  lupaScore: number;
  /** Capital ratio decidido por Lupa (0.5 / 0.75 / 1.0) */
  lupaCapitalRatio: number;
  /**
   * Distancia absoluta de SL en precio (pre-calculada por FailureSwing con ATR 4h).
   * El Trigger la convierte a % usando el entryPrice real al momento de entrar.
   */
  slDistAbs: number;
  /**
   * Mecanismo que activó este Trigger. Por defecto 'TRIGGER_1M'.
   * Mec C lo setea en 'WEAK_RECOVERY' para trazabilidad en el signal.
   */
  mechanism?: IcEntryMechanism;
  /**
   * Nivel de invalidación suave para WATCHING_FRESH_DROP.
   * Si el RSI fresco (vela 15m abierta) sube por encima de este nivel,
   * el Trigger devuelve control → FailureSwing vuelve a WATCHING_FRESH_DROP.
   * Solo presente cuando el Trigger fue lanzado desde WATCHING_FRESH_DROP.
   */
  invalidationLevel?: number;
  /** Mecanismo Lupa que clasificó el M1: 'A' = M1A (pico ≥60), 'CIMA' = zona media */
  lupaMechanism?: 'A' | 'CIMA';
  /** true = el M1 fue detectado via dropAnchor acumulado (no fue drop directo ≥5pp) */
  anchorFired?: boolean;
  /** # picos RSI previos en las últimas 20 velas al momento del M1 */
  m1PeakCount?: number;
  /**
   * Gate CIMA: RSI al cierre de la vela de confirmación del decline/rise.
   * Es el pivot desde el que se mide el invalidador y el comprobador de entrada.
   * Solo presente cuando lupaMechanism === 'CIMA'.
   */
  cimaPivotRsi?: number;
  /** CIMA: pp sobre el pivot que cancela la operación (RSI fresco recuperó). Default 2.5 */
  cimaCancelTolerance?: number;
  /** CIMA: pp bajo el pivot que confirman la entrada (RSI fresco continúa en dirección). Default 0.5 */
  cimaEntryBuffer?: number;
}

// ─── Estado interno ───────────────────────────────────────────────────────────

interface ActiveTrigger {
  ctx: TriggerContext;
  /** Timestamp hasta el cual el Trigger puede operar (cierre de la vela 15m actual) */
  timeoutAt: number;
  /** Contador de ticks — para throttle del log visual (cada 30s) */
  tickCount: number;
  handle: ReturnType<typeof setInterval>;
  /** Último tick guardado en JSON — throttle 5s */
  lastWriteAt: number;
  /** Último snapshot del tick para exposición vía API */
  lastSnapshot?: TriggerSnapshot;
}

export interface TriggerSnapshot {
  direction: 'SHORT' | 'LONG';
  lupaScore: number;
  rsi15m: number;
  ttlLeft: number;
  updatedAt: number;
  // Legacy — mantenidos por compatibilidad con UI existente
  scoreA: number;
  scoreB: number;
  total: number;
  rsi1m: number;
  obAvg: number;
  clv: number;
}

// ─── RSI Wilder ───────────────────────────────────────────────────────────────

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

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class IcMatrixTriggerService {
  private readonly logger = new Logger(IcMatrixTriggerService.name);
  private readonly active = new Map<string, ActiveTrigger>();

  constructor(
    private readonly fetcher: FetcherService,
    private readonly btcMomentum: BtcMomentumService,
    @Inject(forwardRef(() => EntryExecutorService))
    private readonly entryExecutor: EntryExecutorService,
  ) {}

  startTracking(ctx: TriggerContext): void {
    if (this.active.has(ctx.signal.symbol)) return;

    const now = Date.now();
    // Tiempo de vida = tiempo restante hasta el próximo cierre de vela 15m.
    // Floor de 60s para evitar activaciones simbólicas en el último minuto.
    const timeoutAt = Math.max(
      now + 60_000,
      Math.ceil(now / 900_000) * 900_000,
    );
    const ttlSec = Math.round((timeoutAt - now) / 1000);

    this.logger.log(
      `[TRIGGER_1M] ${ctx.signal.symbol}: activado ${ctx.signal.direction} | lupaScore=${ctx.lupaScore} TTL=${ttlSec}s`,
    );

    const handle = setInterval(() => void this.tick(ctx.signal.symbol), 1_000);
    this.active.set(ctx.signal.symbol, {
      ctx,
      timeoutAt,
      tickCount: 0,
      handle,
      lastWriteAt: 0,
    });

    void this.tick(ctx.signal.symbol);
  }

  stopTracking(symbol: string): void {
    const t = this.active.get(symbol);
    if (!t) return;
    clearInterval(t.handle);
    this.active.delete(symbol);
    this.clearTriggerStateFile(symbol);
    this.logger.log(`[TRIGGER_1M] ${symbol}: detenido (cascada externa)`);
  }

  private async tick(symbol: string): Promise<void> {
    const trigger = this.active.get(symbol);
    if (!trigger) return;

    const { ctx, timeoutAt } = trigger;
    const now = Date.now();

    // ── Timeout: vela 15m cerró — devolver control a FailureSwing ─────────────
    if (now >= timeoutAt) {
      clearInterval(trigger.handle);
      this.active.delete(symbol);
      this.clearTriggerStateFile(symbol);

      // ── Rutas de continuación post-TIMEOUT ──────────────────────────────────
      //
      // M1A  (invalidationLevel presente): el Trigger vino de WATCHING_FRESH_DROP.
      //   → Verificar RSI 15m cerrado: si M1 intacto → TIMEOUT_CONTINUE → WATCHING_FRESH_DROP.
      //
      // CIMA (invalidationLevel ausente):  el Trigger vino de WAITING_M1_CONFIRMATION.
      //   → Verificar RSI 15m cerrado + precio: si M1 intacto Y precio no llegó al TP
      //     → CIMA_TIMEOUT_CONTINUE → WAITING_M1_CONFIRMATION (nueva vela, re-confirma).
      //
      // En ambos casos: si la condición no se cumple → WAITING_M1 clásico (reset).

      if (ctx.invalidationLevel !== undefined) {
        // ── M1A: continúa en WATCHING_FRESH_DROP si M1 sigue intacto ──────────
        try {
          const candles15mTimeout = await this.fetcher.symKlines(
            symbol,
            '15m',
            20,
          );
          if (candles15mTimeout.length >= 2) {
            const closes15mTimeout = candles15mTimeout
              .slice(0, -1)
              .map((c) => c.c);
            const rsi15mTimeout = calcRsi(closes15mTimeout);
            const m1Intact =
              ctx.signal.direction === 'SHORT'
                ? rsi15mTimeout <= ctx.m1Rsi
                : rsi15mTimeout >= ctx.m1Rsi;

            if (m1Intact) {
              logTriggerReturn({
                symbol,
                direction: ctx.signal.direction,
                reason: 'TIMEOUT_CONTINUE',
                rsi15m: rsi15mTimeout,
                m1Rsi: ctx.m1Rsi,
              });
              this.entryExecutor.onTriggerTimeoutContinue(symbol);
              return;
            }
          }
        } catch {
          // Si el fetch falla, fallback a WAITING_M1
        }
      } else {
        // ── CIMA: re-confirma en WAITING_M1_CONFIRMATION si M1 intacto + precio no se fue ──
        try {
          const candles15mTimeout = await this.fetcher.symKlines(
            symbol,
            '15m',
            20,
          );
          if (candles15mTimeout.length >= 2) {
            const closes15mTimeout = candles15mTimeout
              .slice(0, -1)
              .map((c) => c.c);
            const rsi15mTimeout = calcRsi(closes15mTimeout);
            // Precio de la última vela cerrada (la que acaba de cerrar al expirar el Trigger)
            const currentPrice =
              candles15mTimeout[candles15mTimeout.length - 2].c;

            const m1Intact =
              ctx.signal.direction === 'SHORT'
                ? rsi15mTimeout <= ctx.m1Rsi
                : rsi15mTimeout >= ctx.m1Rsi;

            // Gate precio: si el precio ya viajó más de slDistAbs desde el pico M1,
            // la ventana de entrada se consumió (precio llegó o pasó el TP teórico).
            // No tiene sentido re-confirmar — el RR del nuevo trade sería negativo.
            const pricePastTp =
              ctx.signal.direction === 'SHORT'
                ? currentPrice < ctx.m1Price - ctx.slDistAbs
                : currentPrice > ctx.m1Price + ctx.slDistAbs;

            if (m1Intact && !pricePastTp) {
              logTriggerReturn({
                symbol,
                direction: ctx.signal.direction,
                reason: 'CIMA_TIMEOUT_CONTINUE',
                rsi15m: rsi15mTimeout,
                m1Rsi: ctx.m1Rsi,
              });
              this.entryExecutor.onCimaTriggerTimeoutContinue(symbol);
              return;
            }
          }
        } catch {
          // Si el fetch falla, fallback a WAITING_M1
        }
      }

      logTriggerReturn({
        symbol,
        direction: ctx.signal.direction,
        reason: 'TIMEOUT',
        ttlLeft: 0,
      });
      this.entryExecutor.onTriggerTimeout(symbol);
      return;
    }

    try {
      // ── Datos 1m: última vela cerrada para precio de entrada ──────────────────
      const candles1m = await this.fetcher.symKlines(symbol, '1m', 5);
      if (candles1m.length < 2) return;
      const last = candles1m[candles1m.length - 2]; // última cerrada

      // ── RSI 15m — invalidaciones (100 velas para Wilder estabilizado) ─────────
      const candles15m = await this.fetcher.symKlines(symbol, '15m', 100);
      if (candles15m.length < 20) return;

      const { direction } = ctx.signal;

      // ── FRESH_RECOVERED: RSI fresco (vela abierta incluida) sube sobre nivel ──
      if (ctx.invalidationLevel !== undefined) {
        const closes15mFresh = candles15m.map((c) => c.c);
        const rsi15mFresh = calcRsi(closes15mFresh);
        const freshInvalidated =
          direction === 'SHORT'
            ? rsi15mFresh > ctx.invalidationLevel
            : rsi15mFresh < ctx.invalidationLevel;

        if (freshInvalidated) {
          logTriggerReturn({
            symbol,
            direction,
            reason: 'FRESH_RECOVERED',
            rsi15m: rsi15mFresh,
            m1Rsi: ctx.m1Rsi,
          });
          clearInterval(trigger.handle);
          this.active.delete(symbol);
          this.clearTriggerStateFile(symbol);
          this.entryExecutor.onTriggerFreshRecovered(symbol);
          return;
        }
      }

      const closes15m = candles15m.slice(0, -1).map((c) => c.c);
      const rsi15m = calcRsi(closes15m);

      // ── M1_INVALIDATED: RSI 15m cerrado superó m1Rsi ─────────────────────────
      const m1Invalidated =
        direction === 'SHORT'
          ? rsi15m > ctx.m1Rsi + 1
          : rsi15m < ctx.m1Rsi - 1;

      if (m1Invalidated) {
        logTriggerReturn({
          symbol,
          direction,
          reason: 'M1_INVALIDATED',
          rsi15m,
          m1Rsi: ctx.m1Rsi,
        });
        clearInterval(trigger.handle);
        this.active.delete(symbol);
        this.entryExecutor.onTriggerM1Invalidated(symbol);
        return;
      }

      // ── PRICE_BREACH_M1H: precio superó m1High en 15m ────────────────────────
      // CLOSE en ≥1 vela cerrada (breach definitivo)
      // HIGH en ≥2 velas cerradas (breach sostenido)
      // HIGH en vela abierta (breach en curso)
      const openCandle15m = candles15m[candles15m.length - 1];
      const closedSinceM1 =
        ctx.m1Ts > 0
          ? candles15m.slice(0, -1).filter((c) => c.ts * 1000 >= ctx.m1Ts)
          : [];
      const closeBreaches = closedSinceM1.filter((c) =>
        direction === 'SHORT' ? c.c >= ctx.m1High : c.c <= ctx.m1High,
      );
      const highBreaches = closedSinceM1.filter((c) =>
        direction === 'SHORT' ? c.h >= ctx.m1High : c.l <= ctx.m1High,
      );
      const openBreaching =
        ctx.m1High !== 0 &&
        (direction === 'SHORT'
          ? openCandle15m.h >= ctx.m1High
          : openCandle15m.l <= ctx.m1High);

      const priceBreach15m =
        ctx.m1High !== 0 &&
        (openBreaching || closeBreaches.length >= 1 || highBreaches.length >= 2);

      if (priceBreach15m) {
        logTriggerReturn({
          symbol,
          direction,
          reason: 'PRICE_BREACH_M1H',
          m1Rsi: ctx.m1Rsi,
        });
        clearInterval(trigger.handle);
        this.active.delete(symbol);
        this.clearTriggerStateFile(symbol);
        this.entryExecutor.onTriggerPriceBreach(symbol, ctx.m1Rsi);
        return;
      }

      // ── CHOCH_INVALIDATION: estructura 15m giró contra el trade ──────────────
      if (ctx.m1Ts > 0) {
        const smcCandles = candles15m.slice(0, -1).map((c) => ({
          time: c.ts * 1000,
          open: c.o,
          high: c.h,
          low: c.l,
          close: c.c,
        }));
        const smc = calcSmc(smcCandles, 50, 5);
        const lastChoch = smc.lastChoch;
        const chochInvalidation =
          lastChoch !== null &&
          lastChoch.time >= ctx.m1Ts &&
          (direction === 'SHORT'
            ? lastChoch.bias === 'BULLISH'
            : lastChoch.bias === 'BEARISH');

        if (chochInvalidation) {
          const chochTs = new Date(lastChoch.time).toISOString();
          logTriggerReturn({
            symbol,
            direction,
            reason: 'CHOCH_INVALIDATION',
            m1Rsi: ctx.m1Rsi,
            chochDetail: `CHoCH ${lastChoch.bias} @ ${lastChoch.price.toFixed(5)} (${chochTs}) — estructura 15m giró contra el ${direction}.`,
          });
          clearInterval(trigger.handle);
          this.active.delete(symbol);
          this.clearTriggerStateFile(symbol);
          this.entryExecutor.onTriggerPriceBreach(symbol, ctx.m1Rsi);
          return;
        }
      }

      // ── CIMA_GATE: pivot RSI validado — invalidador (2.5pp) + comprobador (0.5pp) ──
      if (ctx.lupaMechanism === 'CIMA' && ctx.cimaPivotRsi !== undefined) {
        const closes15mFresh = candles15m.map((c) => c.c);
        const freshRsi = calcRsi(closes15mFresh);
        const cimaResult = checkCimaGate(
          direction,
          freshRsi,
          ctx.cimaPivotRsi,
          ctx.cimaCancelTolerance,
          ctx.cimaEntryBuffer,
        );

        if (cimaResult === 'CANCELLED') {
          logTriggerReturn({
            symbol,
            direction,
            reason: 'CIMA_RSI_RECOVERED',
            rsi15m: freshRsi,
            m1Rsi: ctx.m1Rsi,
          });
          clearInterval(trigger.handle);
          this.active.delete(symbol);
          this.clearTriggerStateFile(symbol);
          this.entryExecutor.onTriggerFreshRecovered(symbol);
          return;
        }

        if (cimaResult === 'WAIT') return;
      }

      // ── Todas las gates pasaron — entrada directa ────────────────────────────
      const ttlLeft = Math.round((timeoutAt - now) / 1000);
      trigger.tickCount = (trigger.tickCount ?? 0) + 1;

      logMechanismTick(
        symbol,
        'TRIGGER_1M',
        `ENTERING — RSI15m=${rsi15m.toFixed(1)} m1Rsi=${ctx.m1Rsi} price=${last.c} TTL=${ttlLeft}s`,
      );

      // Snapshot para UI / API
      trigger.lastSnapshot = {
        direction,
        lupaScore: ctx.lupaScore,
        rsi15m,
        ttlLeft,
        updatedAt: now,
        // Legacy
        scoreA: 0, scoreB: 0, total: 1, rsi1m: 0, obAvg: 0, clv: 0,
      };
      if (now - trigger.lastWriteAt >= 5_000) {
        trigger.lastWriteAt = now;
        this.writeTriggerState();
      }

      // BTC Momentum Gate — vetar si BTC está en impulso contrario
      if (await this.btcMomentum.isBtcPushing(direction)) {
        const momentum = await this.btcMomentum.analyze();
        this.logger.warn(
          `[TRIGGER_1M] ${symbol}: HOLD — BTC momentum en contra (${momentum.reason})`,
        );
        return;
      }

      this.enter(symbol, trigger, last.c, ctx.lupaCapitalRatio);
    } catch (err) {
      this.logger.error(
        `[TRIGGER_1M] ${symbol}: error en tick — ${(err as Error).message}`,
      );
    }
  }

  private enter(
    symbol: string,
    trigger: ActiveTrigger,
    entryPrice: number,
    capitalRatio: number,
  ): void {
    const { ctx } = trigger;
    clearInterval(trigger.handle);
    this.active.delete(symbol);
    this.clearTriggerStateFile(symbol);

    const atrBased = (ctx.slDistAbs / entryPrice) * 100;
    const slPct = Math.max(atrBased, 0.5);
    const tpPct = slPct;

    this.logger.log(
      `[TRIGGER_1M] ${symbol}: ENTRADA ${ctx.signal.direction} @ $${entryPrice} | lupaScore=${ctx.lupaScore} capital=${capitalRatio} SL=${slPct.toFixed(2)}%`,
    );

    const entry: EntryReadySignal = {
      tradeId: this.entryExecutor.getTradeId(symbol),
      symbol,
      direction: ctx.signal.direction,
      entryPrice,
      sl_pct: slPct,
      tp_pct: tpPct,
      capitalRatio,
      lupaScore: ctx.lupaScore,
      triggerScore: 1,
      triggerScoreA: 0,
      triggerScoreB: 0,
      triggerCapitalMultiplier: 1.0,
      lupaMechanism: ctx.lupaMechanism,
      lupaCapitalRatio: ctx.lupaCapitalRatio,
      m1Rsi: ctx.m1Rsi,
      m1Ts: ctx.m1Ts,
      anchorFired: ctx.anchorFired,
      m1PeakCount: ctx.m1PeakCount,
      ic4h: ctx.signal.lookup.ic4h,
      icir: ctx.signal.lookup.icir,
      n: ctx.signal.lookup.n,
      leverage: ctx.signal.lookup.leverage,
      signalType: ctx.signal.lookup.entryMechanism,
      mechanism: ctx.mechanism ?? 'TRIGGER_1M',
      icContext: ctx.signal.context,
      signalTs: ctx.signal.generatedAt,
      entryTs: Date.now(),
    };

    this.entryExecutor.onEntryFound(entry);
  }

  // ─── API pública ─────────────────────────────────────────────────────────────

  getTriggerStates(): Map<string, TriggerSnapshot> {
    const out = new Map<string, TriggerSnapshot>();
    for (const [symbol, t] of this.active) {
      if (t.lastSnapshot) out.set(symbol, t.lastSnapshot);
    }
    return out;
  }

  private writeTriggerState(): void {
    try {
      const out: Record<string, TriggerSnapshot> = {};
      for (const [symbol, t] of this.active) {
        if (t.lastSnapshot) out[symbol] = t.lastSnapshot;
      }
      fs.writeFileSync(TRIGGER_STATE_PATH, JSON.stringify(out, null, 2));
    } catch (e) {
      this.logger.error(
        `Error guardando matrix-trigger-state: ${(e as Error).message}`,
      );
    }
  }

  private clearTriggerStateFile(symbol: string): void {
    try {
      if (!fs.existsSync(TRIGGER_STATE_PATH)) return;
      const raw = fs.readFileSync(TRIGGER_STATE_PATH, 'utf-8');
      const data = JSON.parse(raw) as Record<string, unknown>;
      delete data[symbol];
      fs.writeFileSync(TRIGGER_STATE_PATH, JSON.stringify(data, null, 2));
    } catch {
      /* ignorar */
    }
  }
}

// ─── Scoring helpers (fuera del servicio — puras, testeables) ────────────────

/**
 * Bloque A — Herencia estadística de La Lupa.
 * Representa el modelo validado en backtest. No puede ser superado por microestructura.
 * Rango: 2-5 pts.
 *
 * Calibrado para Lupa v3 (score range 7-13 para entradas válidas):
 *   ≥12  → pts 4  (señal excepcional: wickRatio limpio + macd combo + RSI extremo)
 *   ≥10  → pts 3  (señal fuerte: HIGH conviction)
 *   7-9  → pts 2  (señal válida: MEDIUM conviction, mínimo para que Trigger esté activo)
 */
export function calcBlockA(
  lupaScore: number,
  lupaCapitalRatio: number,
): number {
  let pts = 0;

  if (lupaScore >= 12) pts = 4;
  else if (lupaScore >= 10) pts = 3;
  else pts = 2; // score 7-9

  // Bonus por convicción máxima de La Lupa (capitalRatio 1.0 = score ≥10)
  if (lupaCapitalRatio >= 1.0) pts += 1;

  return pts;
}

/**
 * Bloque B — Microestructura institucional 1m.
 * Cada eje es independiente. Con 3/4 o 4/4 → timing preciso.
 * Rango: 0-4 pts.
 */
export function calcBlockB(
  direction: 'SHORT' | 'LONG',
  rsi1m: number,
  prevRsi1m: number,
  obHistory: number[],
  vol1m: number,
  vol1mAvg: number,
  clv: number,
): number {
  let pts = 0;

  // Eje 1 — OB sostenido (presión de flujo, no spike puntual)
  const obThreshold = 0.65;
  if (obHistory.length >= 3) {
    const obAvg = obHistory.reduce((s, v) => s + v, 0) / obHistory.length;
    if (obAvg >= obThreshold) pts += 1;
  }

  // Eje 2 — Volumen: confirmación de participación institucional
  if (vol1mAvg > 0 && vol1m >= vol1mAvg * 1.2) pts += 1;

  // Eje 3 — CLV: cierre del lado correcto de la vela
  // SHORT: CLV < -0.3 (cierre cerca del mínimo, wick superior = distribución)
  // LONG:  CLV > +0.3 (cierre cerca del máximo, wick inferior = acumulación)
  const clvConfirms = direction === 'SHORT' ? clv < -0.3 : clv > 0.3;
  if (clvConfirms) pts += 1;

  // Eje 4 — RSI 1m declinando en zona correcta (no en extremos)
  // SHORT: RSI 1m en 55-75 y bajando → agotamiento real del rally
  // LONG:  RSI 1m en 25-45 y subiendo → rebote real desde depresión
  const rsiInZone =
    direction === 'SHORT'
      ? rsi1m >= 55 && rsi1m <= 75
      : rsi1m >= 25 && rsi1m <= 45;
  const rsiMoving =
    direction === 'SHORT' ? rsi1m < prevRsi1m : rsi1m > prevRsi1m;
  if (rsiInZone && rsiMoving) pts += 1;

  return pts;
}

/**
 * Gate puro para CIMA_TIMEOUT_CONTINUE — función exportada para testing.
 *
 * Cuando el Trigger CIMA expira (TIMEOUT), decide si:
 *   → CIMA_TIMEOUT_CONTINUE: volver a WAITING_M1_CONFIRMATION (M1 vigente)
 *   → TIMEOUT normal: reset a WAITING_M1
 *
 * Condiciones para CONTINUE:
 *   1. m1Intact: RSI 15m actual ≤ m1Rsi (SHORT) — M1 no fue superado
 *   2. !pricePastTp: precio actual no viajó más de slDistAbs desde m1Price
 *      (si ya llegó al TP teórico, el RR del re-entry sería negativo)
 */
/**
 * Gate puro: ¿el precio superó m1High en las velas 15m?
 * Exportado para testing. Encapsula la misma lógica que corre en tick().
 *
 * candles15m: array ordenado ascendente, última entrada = vela abierta en curso.
 *   ts en segundos (como devuelve FetcherService).
 *
 * Breach si cualquiera de:
 *   - openBreaching  : HIGH vela abierta >= m1High (SHORT) / LOW <= m1High (LONG)
 *   - closeBreaches  : ≥1 vela cerrada cuyo CLOSE superó m1High
 *   - highBreaches   : ≥2 velas cerradas cuyo HIGH/LOW alcanzó m1High (breach sostenido)
 */
export function checkPriceBreach15m(
  direction: 'SHORT' | 'LONG',
  m1High: number,
  m1Ts: number, // ms
  candles15m: Array<{ ts: number; o: number; h: number; l: number; c: number }>,
): boolean {
  if (m1High === 0) return false;
  const openCandle = candles15m[candles15m.length - 1];
  const closedSinceM1 =
    m1Ts > 0
      ? candles15m.slice(0, -1).filter((c) => c.ts * 1000 >= m1Ts)
      : [];

  const closeBreaches = closedSinceM1.filter((c) =>
    direction === 'SHORT' ? c.c >= m1High : c.c <= m1High,
  );
  const highBreaches = closedSinceM1.filter((c) =>
    direction === 'SHORT' ? c.h >= m1High : c.l <= m1High,
  );
  const openBreaching =
    direction === 'SHORT' ? openCandle.h >= m1High : openCandle.l <= m1High;

  return openBreaching || closeBreaches.length >= 1 || highBreaches.length >= 2;
}

/**
 * Gate puro: ¿el RSI 15m cerrado invalidó el M1?
 * SHORT: rsi15m > m1Rsi + 1  (tolerancia de 1pt para ruido Wilder)
 * LONG:  rsi15m < m1Rsi - 1
 */
export function checkM1Invalidated(
  direction: 'SHORT' | 'LONG',
  rsi15m: number,
  m1Rsi: number,
): boolean {
  return direction === 'SHORT' ? rsi15m > m1Rsi + 1 : rsi15m < m1Rsi - 1;
}

/**
 * Gate puro: ¿el RSI fresco (vela abierta incluida) recuperó sobre invalidationLevel?
 * Solo aplica para M1A (invalidationLevel definido).
 * SHORT: rsi15mFresh > invalidationLevel
 * LONG:  rsi15mFresh < invalidationLevel
 */
export function checkFreshRecovered(
  direction: 'SHORT' | 'LONG',
  rsi15mFresh: number,
  invalidationLevel: number,
): boolean {
  return direction === 'SHORT'
    ? rsi15mFresh > invalidationLevel
    : rsi15mFresh < invalidationLevel;
}

/**
 * Gate puro: ¿el M1 sigue intacto para TIMEOUT_CONTINUE (M1A)?
 * SHORT: rsi15m <= m1Rsi
 * LONG:  rsi15m >= m1Rsi
 */
export function checkM1IntactForTimeout(
  direction: 'SHORT' | 'LONG',
  rsi15m: number,
  m1Rsi: number,
): boolean {
  return direction === 'SHORT' ? rsi15m <= m1Rsi : rsi15m >= m1Rsi;
}

export function checkCimaTriggerTimeoutContinue(
  direction: 'SHORT' | 'LONG',
  rsi15m: number,
  m1Rsi: number,
  currentPrice: number,
  m1Price: number,
  slDistAbs: number,
): boolean {
  const m1Intact = direction === 'SHORT' ? rsi15m <= m1Rsi : rsi15m >= m1Rsi;

  const pricePastTp =
    direction === 'SHORT'
      ? currentPrice < m1Price - slDistAbs
      : currentPrice > m1Price + slDistAbs;

  return m1Intact && !pricePastTp;
}

/**
 * Gate CIMA — evaluación pura del pivot RSI.
 * Retorna 'CANCELLED' | 'WAIT' | 'ENTER'.
 *
 * CANCELLED: RSI fresco recuperó sobre pivot + cancelTolerance (SHORT)
 *            o cayó bajo pivot - cancelTolerance (LONG).
 * WAIT:      RSI fresco no alcanzó el nivel de entrada (pivot - entryBuffer SHORT).
 * ENTER:     RSI fresco confirmó dirección — entrada habilitada.
 *
 * Exportada como función pura para testing unitario.
 */
export function checkCimaGate(
  direction: 'SHORT' | 'LONG',
  freshRsi: number,
  pivotRsi: number,
  cancelTolerance = 2.5,
  entryBuffer = 0.5,
): 'CANCELLED' | 'WAIT' | 'ENTER' {
  const cancelled =
    direction === 'SHORT'
      ? freshRsi > pivotRsi + cancelTolerance
      : freshRsi < pivotRsi - cancelTolerance;

  if (cancelled) return 'CANCELLED';

  const confirmed =
    direction === 'SHORT'
      ? freshRsi <= pivotRsi - entryBuffer
      : freshRsi >= pivotRsi + entryBuffer;

  return confirmed ? 'ENTER' : 'WAIT';
}
