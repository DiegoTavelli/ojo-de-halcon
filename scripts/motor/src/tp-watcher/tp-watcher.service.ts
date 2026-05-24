import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { FetcherService } from '../fetcher/fetcher.service';
import { ExecutorService } from '../executor/executor.service';

// ─── Interfaces públicas ──────────────────────────────────────────────────────

export interface TpWatcherConfig {
  symbol: string;
  /** Siempre SHORT para Mantis; LONG para Ojo de Halcón */
  side: 'SHORT' | 'LONG';
  entry: number;
  tp: number;
  qty: number;
  slAlgoId: number;
  /** ID del TP fijo (Modo 1). Pasa a 0 cuando el cascade lo cancela. */
  tpAlgoId: number;
  /** Funding mínimo. Si cae por debajo → cierre de mercado. 0 = desactivado. */
  minFunding?: number;
  /** Leverage de la posición — necesario para calcular pnlPct real (ROI). Si se omite, se usa 1x. */
  leverage?: number;
  /**
   * Callback fijo (%) para el TS sugerido en ALERT:TP_ZONE.
   * Si se omite → se usa el cálculo dinámico basado en RSI (6-12%, para Mantis/Halcón).
   * Colibrí usa 0.3 — TP pequeño requiere callback pequeño.
   * @deprecated Preferir ts1Callback/ts2Callback/ts3Callback calculados por CallbackStrategyService.
   */
  fixedCallback?: number;
  /**
   * Callbacks explícitos calculados por CallbackStrategyService (proporcionales a distPct).
   * Si presentes, tienen prioridad sobre fixedCallback y suggestCallback (RSI-based).
   * ts1 → TP_ZONE | ts2 → STEP2 (65%) | ts3 → STEP3 (85%)
   */
  ts1Callback?: number;
  ts2Callback?: number;
  ts3Callback?: number;
  /** Si true, suprime ALERT:TP_ZONE. Útil en scalps con TP pequeño (Colibrí). */
  suppressTpZone?: boolean;
  /** Si true, no coloca TS en cascade (m40/m65/m85). Deja que SL profit-lock y pressure bars gestionen la salida. */
  suppressCascadeTs?: boolean;
  /**
   * pnlPct (precio×leverage) en el que mover el SL a entry (break-even 0%).
   * Colibrí usa 3.0 (= 0.3% precio × 10x). Si no se especifica, el mecanismo está desactivado.
   * Dispara solo una vez; el profit-lock posterior (pnlPct≥8.0) lo sobreescribe a +0.7%.
   */
  beEntryTriggerPct?: number;
  /** Callback cuando la posición se cierra (TP, SL o cierre manual). */
  onClose?: (
    exitPrice: number,
    outcome: 'TP_HIT' | 'SL_HIT' | 'SL_BE_HIT' | 'PROFIT_LOCK_HIT' | 'MANUAL',
  ) => void;
  /** Callback cuando el SL es movido a BE — notifica el nuevo algoId para actualizar state. */
  onBeSet?: (newSlAlgoId: number) => void;
}

// ─── Tipos internos ───────────────────────────────────────────────────────────

/** Porción persistible (onClose no es serializable) */
interface PersistedState {
  symbol: string;
  side: 'SHORT' | 'LONG';
  entry: number;
  tp: number;
  qty: number;
  slAlgoId: number;
  tpAlgoId: number;
  minFunding: number;
  leverage: number;
  fixedCallback?: number;
  ts1Callback?: number;
  ts2Callback?: number;
  ts3Callback?: number;
  cascadeMode: boolean;
  ts1CallbackUsed: number;
  tpZoneAlertSent: boolean;
  step2Sent: boolean;
  step3Sent: boolean;
  beSent: boolean;
  /** ID del TS activo en Binance (último colocado por cascade). 0 = ninguno. */
  tsAlgoId: number;
  suppressCascadeTs?: boolean;
  beEntryTriggerPct?: number;
  beEntrySent: boolean;
}

interface WatcherState {
  cfg: TpWatcherConfig;
  cascadeMode: boolean;
  /** Callback real usado en TS1 (guardado para derivar ts2 si no hay override). */
  ts1Callback: number;
  tpZoneAlertSent: boolean;
  step2Sent: boolean;
  step3Sent: boolean;
  beSent: boolean;
  beEntrySent: boolean;
  /** ID del TS activo en Binance (último colocado por cascade). 0 = ninguno. */
  tsAlgoId: number;
  distTotal: number;
  /** Precio del milestone 40% (Modo 1 → ALERT:TP_ZONE) */
  m40: number;
  /** Precio del milestone 65% (Modo 2 → TS2) */
  m65: number;
  /** Precio del milestone 85% (Modo 2 → TS3) */
  m85: number;
}

// ─── Constantes ───────────────────────────────────────────────────────────────

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../data/tp-watcher-state.json',
);

const TICK_INTERVAL_MS = 60_000; // 1 minuto

// ─────────────────────────────────────────────────────────────────────────────

@Injectable()
export class TpWatcherService implements OnModuleInit {
  private readonly logger = new Logger(TpWatcherService.name);

  private readonly watchers = new Map<string, WatcherState>();
  private readonly handles = new Map<string, ReturnType<typeof setInterval>>();

  constructor(
    private readonly fetcher: FetcherService,
    private readonly executor: ExecutorService,
  ) {}

  // ─── Ciclo de vida ─────────────────────────────────────────────────────────

  onModuleInit(): void {
    // Restaura watchers que sobrevivieron un reinicio del motor.
    // Los callbacks onClose serán re-registrados por MantisService cuando se
    // restauren sus posiciones (start() con onClose actualiza el callback).
    try {
      if (!fs.existsSync(STATE_PATH)) return;

      const states = JSON.parse(
        fs.readFileSync(STATE_PATH, 'utf-8'),
      ) as PersistedState[];

      for (const s of states) {
        const cfg: TpWatcherConfig = {
          symbol: s.symbol,
          side: s.side,
          entry: s.entry,
          tp: s.tp,
          qty: s.qty,
          slAlgoId: s.slAlgoId,
          tpAlgoId: s.tpAlgoId,
          minFunding: s.minFunding,
          leverage: s.leverage ?? 1,
          fixedCallback: s.fixedCallback,
          ts1Callback: s.ts1Callback,
          ts2Callback: s.ts2Callback,
          ts3Callback: s.ts3Callback,
          suppressCascadeTs: s.suppressCascadeTs ?? false,
          beEntryTriggerPct: s.beEntryTriggerPct,
        };
        this.startInternal(cfg, s.cascadeMode, s.ts1CallbackUsed ?? 0, s);
      }

      this.logger.log(
        `Restaurados ${states.length} tp-watcher(s) desde estado persistido`,
      );
    } catch (e: unknown) {
      this.logger.error(
        `Error restaurando tp-watcher-state.json: ${(e as Error).message}`,
      );
    }
  }

  // ─── API pública ───────────────────────────────────────────────────────────

  /**
   * Inicia (o actualiza el callback de) un watcher.
   * Llamado por MantisService después de enter() y en el recovery de onModuleInit.
   */
  start(cfg: TpWatcherConfig): void {
    const sym = cfg.symbol.toUpperCase();

    const existing = this.watchers.get(sym);
    if (existing) {
      // Posición ya monitoreada — solo actualizar el callback (caso recovery)
      if (cfg.onClose) existing.cfg.onClose = cfg.onClose;
      this.logger.log(`${sym}: watcher ya activo — callback actualizado`);
      return;
    }

    this.startInternal({ ...cfg, symbol: sym }, false, 0);
    this.logger.log(
      `${sym}: tp-watcher iniciado | entry=${cfg.entry} tp=${cfg.tp} side=${cfg.side}`,
    );
  }

  /**
   * Activa el modo cascade (Modo 2).
   * Claude llama este endpoint después de colocar el TS1 manualmente.
   * POST /tp-watcher/cascade/:symbol  { ts1Callback: number }
   */
  activateCascade(
    symbol: string,
    ts1Callback: number,
  ): { ok: boolean; message: string } {
    const sym = symbol.toUpperCase();
    const state = this.watchers.get(sym);
    if (!state) {
      return { ok: false, message: `No hay watcher activo para ${sym}` };
    }

    state.cascadeMode = true;
    state.ts1Callback = ts1Callback;
    state.cfg.tpAlgoId = 0; // TP fijo fue cancelado manualmente
    this.persistState();

    this.logger.log(
      `${sym}: cascade activado con ts1_callback=${ts1Callback}%`,
    );
    return {
      ok: true,
      message: `Cascade activado para ${sym} — ts1_callback=${ts1Callback}%`,
    };
  }

  /**
   * Detiene el watcher y limpia el estado persistido.
   */
  stop(symbol: string): void {
    const sym = symbol.toUpperCase();
    const h = this.handles.get(sym);
    if (h) {
      clearInterval(h);
      this.handles.delete(sym);
    }
    this.watchers.delete(sym);
    this.persistState();
    this.logger.log(`${sym}: watcher detenido`);
  }

  getStatus(): {
    symbol: string;
    side: string;
    entry: number;
    tp: number;
    cascadeMode: boolean;
    ts1Callback: number;
    tpZoneAlertSent: boolean;
    beSent: boolean;
  }[] {
    return Array.from(this.watchers.values()).map((s) => ({
      symbol: s.cfg.symbol,
      side: s.cfg.side,
      entry: s.cfg.entry,
      tp: s.cfg.tp,
      cascadeMode: s.cascadeMode,
      ts1Callback: s.ts1Callback,
      tpZoneAlertSent: s.tpZoneAlertSent,
      beSent: s.beSent,
    }));
  }

  /** Devuelve true si el watcher del símbolo está en cascade mode (TS activo). */
  isCascadeActive(symbol: string): boolean {
    return this.watchers.get(symbol.toUpperCase())?.cascadeMode ?? false;
  }

  /** Devuelve true si el SL ya fue movido a Break Even. */
  isBeSent(symbol: string): boolean {
    return this.watchers.get(symbol.toUpperCase())?.beSent ?? false;
  }

  // ─── Implementación interna ────────────────────────────────────────────────

  private startInternal(
    cfg: TpWatcherConfig,
    cascadeMode: boolean,
    ts1Callback: number,
    flags?: Partial<PersistedState>,
  ): void {
    const distTotal = Math.abs(cfg.entry - cfg.tp);

    const milestone = (pct: number): number =>
      cfg.side === 'SHORT'
        ? cfg.entry - distTotal * pct
        : cfg.entry + distTotal * pct;

    const state: WatcherState = {
      cfg,
      cascadeMode,
      ts1Callback,
      tpZoneAlertSent: flags?.tpZoneAlertSent ?? false,
      step2Sent: flags?.step2Sent ?? false,
      step3Sent: flags?.step3Sent ?? false,
      beSent: flags?.beSent ?? false,
      beEntrySent: flags?.beEntrySent ?? false,
      tsAlgoId: flags?.tsAlgoId ?? 0,
      distTotal,
      m40: milestone(0.4),
      m65: milestone(0.65),
      m85: milestone(0.85),
    };

    this.watchers.set(cfg.symbol, state);

    const handle = setInterval(() => {
      void this.tick(cfg.symbol).catch((e: unknown) => {
        this.logger.error(`${cfg.symbol} tick fatal: ${(e as Error).message}`);
      });
    }, TICK_INTERVAL_MS);

    this.handles.set(cfg.symbol, handle);
  }

  // ─── Tick principal (60s) ─────────────────────────────────────────────────

  private async tick(symbol: string): Promise<void> {
    const state = this.watchers.get(symbol);
    if (!state) return;
    const { cfg } = state;

    // 1. Precio actual + funding (un solo call)
    const { markPrice: price, fundingRate: funding } =
      await this.fetcher.symMarkPriceAndFunding(symbol);

    // 2. POSITION_CLOSED — verificar vía positionRisk (más fiable que AlgoOrders en cascade)
    const openPositions = await this.executor.getOpenPositions();
    const binancePos = openPositions.find((p) => p.symbol === symbol);
    if (!binancePos || Math.abs(binancePos.positionAmt) === 0) {
      // Obtener precio real de cierre desde userTrades — evita usar el precio actual
      // que puede haber rebotado y clasificar mal como SL_HIT una salida ganadora.
      const startTime = Date.now() - 24 * 60 * 60 * 1000;
      let closePrice = price; // fallback al precio actual si falla el fetch
      try {
        const real = await this.executor.getLastClosePrice(symbol, startTime);
        if (real > 0) closePrice = real;
      } catch {
        this.logger.warn(
          `${symbol}: no se pudo obtener closePrice real — usando markPrice`,
        );
      }

      // Tolerancia 0.15% para absorber slippage en fills cerca del TP
      const tpTolerance = cfg.tp * 0.0015;
      // Tolerancia 0.2% alrededor del entry para detectar cierre en BE exacto
      const beTolerance = cfg.entry * 0.002;
      const tpReached =
        cfg.side === 'SHORT'
          ? closePrice <= cfg.tp + tpTolerance
          : closePrice >= cfg.tp - tpTolerance;
      const outcome: 'TP_HIT' | 'SL_HIT' | 'SL_BE_HIT' | 'PROFIT_LOCK_HIT' =
        tpReached
          ? 'TP_HIT'
          : !state.beSent && !state.beEntrySent
            ? 'SL_HIT'
            : cfg.side === 'SHORT'
              ? closePrice <= cfg.entry - beTolerance
                ? 'PROFIT_LOCK_HIT' // cerró en zona de ganancia (SL movido a profit lock)
                : closePrice <= cfg.entry + beTolerance
                  ? 'SL_BE_HIT' // cerró en zona de breakeven
                  : 'SL_HIT' // defensivo: SL movido pero price superó entry
              : closePrice >= cfg.entry + beTolerance
                ? 'PROFIT_LOCK_HIT'
                : closePrice >= cfg.entry - beTolerance
                  ? 'SL_BE_HIT'
                  : 'SL_HIT';

      process.stdout.write(
        `ALERT:TP_WATCHER:POSITION_CLOSED symbol=${symbol} closePrice=${closePrice.toFixed(4)} outcome=${outcome} beSent=${state.beSent}\n`,
      );
      this.logger.log(
        `${symbol}: posición cerrada — ${outcome} @ ${closePrice.toFixed(4)}`,
      );
      cfg.onClose?.(closePrice, outcome);
      this.stop(symbol);
      return;
    }

    // Métricas de la posición — ROI real incluyendo leverage
    const leverage = cfg.leverage ?? 1;
    const pnlPct =
      cfg.side === 'SHORT'
        ? ((cfg.entry - price) / cfg.entry) * leverage * 100
        : ((price - cfg.entry) / cfg.entry) * leverage * 100;

    const pctTraveled =
      state.distTotal > 0
        ? (Math.abs(cfg.entry - price) / state.distTotal) * 100
        : 0;

    // 3. Funding auto-close
    const minFunding = cfg.minFunding ?? 0;
    if (minFunding > 0 && funding < minFunding && cfg.qty > 0) {
      process.stdout.write(
        `ALERT:TP_WATCHER:FUNDING_CLOSE symbol=${symbol} funding=${funding.toFixed(4)} min=${minFunding} pnl=${pnlPct.toFixed(2)}%\n`,
      );
      try {
        await this.executor.closeMarket(symbol, cfg.side, cfg.qty);
        cfg.onClose?.(price, 'MANUAL');
        this.stop(symbol);
        return;
      } catch (e: unknown) {
        this.logger.error(
          `${symbol} funding_close error: ${(e as Error).message}`,
        );
      }
    }

    // 3.5. SL → entry (break-even 0%) cuando PnL ≥ beEntryTriggerPct (una sola vez)
    // Colibrí: 3.0 = 0.3% precio × 10x. Protege la zona media entry→+0.8%.
    // Guard: si el precio ya volvió past entry en sentido adverso, el SL en entry
    // dispararía inmediatamente (-2021). En ese caso skipeamos — pressure bars manejan la salida.
    const priceIsAdverse =
      cfg.side === 'SHORT' ? price >= cfg.entry : price <= cfg.entry;

    if (
      cfg.beEntryTriggerPct &&
      !state.beEntrySent &&
      pnlPct >= cfg.beEntryTriggerPct &&
      cfg.slAlgoId > 0 &&
      !priceIsAdverse
    ) {
      try {
        const entryStr = cfg.entry.toString();
        const decimals = entryStr.includes('.')
          ? entryStr.split('.')[1].length
          : 0;
        const bePrice = parseFloat(cfg.entry.toFixed(decimals));
        const newSlId = await this.executor.placeAlgoSL(
          symbol,
          cfg.side,
          cfg.qty,
          bePrice,
          cfg.tpAlgoId > 0,
        );
        if (newSlId > 0) {
          const oldSlId = cfg.slAlgoId;
          cfg.slAlgoId = newSlId;
          state.beEntrySent = true;
          this.persistState();
          cfg.onBeSet?.(newSlId);
          try {
            await this.executor.cancelAlgoOrder(symbol, oldSlId);
          } catch {
            this.logger.warn(
              `${symbol} BE-entry: no se pudo cancelar SL viejo algoId=${oldSlId}`,
            );
          }
          const _R = '\x1b[0m',
            _B = '\x1b[1m',
            _CYAN = '\x1b[36m',
            _DIM = '\x1b[2m';
          process.stdout.write(
            `${_CYAN}┌─ 🔒 SL → BREAK-EVEN ENTRY ───────────────────────┐${_R}\n` +
              `${_CYAN}|${_R}  ${_B}${symbol}${_R}  sl_price=${_B}${bePrice.toFixed(decimals)}${_R}  pnl=${_CYAN}${_B}+${pnlPct.toFixed(2)}%${_R}\n` +
              `${_CYAN}|${_R}  ${_DIM}SL movido a entry — zona media protegida${_R}\n` +
              `${_CYAN}└──────────────────────────────────────────────────┘${_R}\n` +
              `${_DIM}  ALERT:TP_WATCHER:SL_MOVED_TO_BE_ENTRY symbol=${symbol} sl_price=${bePrice.toFixed(decimals)} new_sl_algo=${newSlId} old_sl_algo=${oldSlId} pnl=${pnlPct.toFixed(2)}%${_R}\n`,
          );
        }
      } catch (e: unknown) {
        this.logger.error(
          `${symbol} SL→BE-entry error: ${(e as Error).message}`,
        );
      }
    }

    // 4. SL → 80% del recorrido al TP cuando PnL ≥ 8% (una sola vez)
    // Precio = entry + 80% de la distancia entry→tp → asegura ~0.8% de ganancia real
    // Orden: place new → validate → cancel old (así la posición nunca queda sin SL)
    // Guard: si beEntryTriggerPct está activo, esperar que beEntrySent sea true para
    // no intentar dos movimientos de SL en el mismo tick si el precio saltó directo a +0.8%.
    if (
      !state.beSent &&
      pnlPct >= 8.0 &&
      cfg.slAlgoId > 0 &&
      (!cfg.beEntryTriggerPct || state.beEntrySent)
    ) {
      try {
        // Derivar precisión decimal del entry para evitar -1111 (too many decimals)
        const entryStr = cfg.entry.toString();
        const decimals = entryStr.includes('.')
          ? entryStr.split('.')[1].length
          : 0;
        const rawBePrice =
          cfg.side === 'LONG'
            ? cfg.entry + state.distTotal * 0.8
            : cfg.entry - state.distTotal * 0.8;
        const bePrice = parseFloat(rawBePrice.toFixed(decimals));
        // useQty=true cuando hay TP activo — Hedge Mode solo admite un closePosition=true por dirección
        const newSlId = await this.executor.placeAlgoSL(
          symbol,
          cfg.side,
          cfg.qty,
          bePrice,
          cfg.tpAlgoId > 0,
        );
        if (newSlId > 0) {
          // Nuevo SL confirmado — cancelar el anterior
          const oldSlId = cfg.slAlgoId;
          cfg.slAlgoId = newSlId;
          state.beSent = true;
          this.persistState();
          cfg.onBeSet?.(newSlId);
          try {
            await this.executor.cancelAlgoOrder(symbol, oldSlId);
          } catch {
            this.logger.warn(
              `${symbol} BE: no se pudo cancelar SL viejo algoId=${oldSlId} — cancelar manualmente`,
            );
          }
          const _R = '\x1b[0m',
            _B = '\x1b[1m',
            _GREEN = '\x1b[32m',
            _DIM = '\x1b[2m';
          process.stdout.write(
            `${_GREEN}┌─ 🛡 SL → PROFIT LOCK ────────────────────────────┐${_R}\n` +
              `${_GREEN}|${_R}  ${_B}${symbol}${_R}  sl_price=${_B}${bePrice.toFixed(4)}${_R}  pnl=${_GREEN}${_B}${pnlPct.toFixed(2)}%${_R}\n` +
              `${_GREEN}|${_R}  ${_DIM}new_sl=${newSlId}  old_sl=${oldSlId}${_R}\n` +
              `${_GREEN}└──────────────────────────────────────────────────┘${_R}\n` +
              `${_DIM}  ALERT:TP_WATCHER:SL_MOVED_TO_BE symbol=${symbol} sl_price=${bePrice.toFixed(4)} new_sl_algo=${newSlId} old_sl_algo=${oldSlId} pnl=${pnlPct.toFixed(2)}%${_R}\n`,
          );
        }
      } catch (e: unknown) {
        this.logger.error(`${symbol} SL→BE error: ${(e as Error).message}`);
      }
    }

    // 5. TP cruzado — detección de backup (por si Binance ya lo cerró sin notificar)
    const tpCrossed = cfg.side === 'SHORT' ? price <= cfg.tp : price >= cfg.tp;
    if (tpCrossed) {
      process.stdout.write(
        `ALERT:TP_WATCHER:TP_HIT symbol=${symbol} price=${price} tp=${cfg.tp}\n`,
      );
      cfg.onClose?.(price, 'TP_HIT');
      this.stop(symbol);
      return;
    }

    // 6. Lógica de modo
    if (!state.cascadeMode && !cfg.suppressCascadeTs) {
      // ── Modo 1: vigilar milestone 40% → emitir ALERT:TP_ZONE para Claude ──
      const inZone =
        cfg.side === 'SHORT' ? price <= state.m40 : price >= state.m40;

      if (!state.tpZoneAlertSent && inZone && !cfg.suppressTpZone) {
        const klines1h = await this.fetcher.symKlines(symbol, '1h', 22);
        const closes1h = klines1h.slice(0, -1).map((k) => k.c);
        const rsi1h = this.calcRSI(closes1h, 14);
        // Prioridad: ts1Callback (CallbackStrategy) > fixedCallback > RSI dinámico
        const callbackRate =
          cfg.ts1Callback ?? cfg.fixedCallback ?? this.suggestCallback(rsi1h);

        // place TS primero → si OK, placeCascadeTs cancela el TP fijo (place-first cancel-after)
        // tpZoneAlertSent se marca DESPUÉS de éxito — si falla, el próximo tick reintenta
        await this.placeCascadeTs(
          symbol,
          cfg,
          callbackRate,
          price,
          'TP_ZONE',
          cfg.tpAlgoId,
        );
        state.tpZoneAlertSent = true;
        state.cascadeMode = true;
        state.ts1Callback = callbackRate;
        this.persistState();

        const _R = '\x1b[0m',
          _B = '\x1b[1m',
          _GREEN = '\x1b[32m',
          _DIM = '\x1b[2m';
        process.stdout.write(
          `${_GREEN}┌─ 🎯 TP ZONE → TRAILING STOP ─────────────────────┐${_R}\n` +
            `${_GREEN}|${_R}  ${_B}${symbol}${_R}  price=${_B}${price}${_R}  traveled=${_GREEN}${pctTraveled.toFixed(1)}%${_R}\n` +
            `${_GREEN}|${_R}  pnl=${_GREEN}${_B}${pnlPct.toFixed(2)}%${_R}  rsi_1h=${rsi1h.toFixed(1)}  callback=${_B}${callbackRate}%${_R}\n` +
            `${_GREEN}└──────────────────────────────────────────────────┘${_R}\n` +
            `${_DIM}  ALERT:TP_WATCHER:TP_ZONE_AUTO symbol=${symbol} price=${price} pct_traveled=${pctTraveled.toFixed(1)}% rsi_1h=${rsi1h.toFixed(1)} callback=${callbackRate} pnl=${pnlPct.toFixed(2)}%${_R}\n`,
        );
        this.logger.warn(
          `${symbol}: TP_ZONE_AUTO @ ${price} | rsi_1h=${rsi1h.toFixed(1)} callback=${callbackRate}%`,
        );
      }
    } else {
      // ── Modo 2: cascade autónomo ──────────────────────────────────────────
      // Prioridad: ts2Callback/ts3Callback explícitos (CallbackStrategy) > derivado de ts1
      const ts2Callback =
        cfg.ts2Callback ?? Math.max(1, Math.floor(state.ts1Callback * 0.67));

      const inStep3 =
        cfg.side === 'SHORT' ? price <= state.m85 : price >= state.m85;
      const inStep2 =
        cfg.side === 'SHORT' ? price <= state.m65 : price >= state.m65;

      const ts3Callback = cfg.ts3Callback ?? 2;
      if (!state.step3Sent && inStep3) {
        await this.placeCascadeTs(
          symbol,
          cfg,
          ts3Callback,
          price,
          'STEP3',
          cfg.tpAlgoId,
        );
        state.step2Sent = true;
        state.step3Sent = true;
        this.persistState();
      } else if (!state.step2Sent && inStep2) {
        await this.placeCascadeTs(
          symbol,
          cfg,
          ts2Callback,
          price,
          `STEP2`,
          cfg.tpAlgoId,
        );
        state.step2Sent = true;
        this.persistState();
      }
    }

    this.logger.debug(
      `${symbol}: price=${price} pnl=${pnlPct.toFixed(2)}% traveled=${pctTraveled.toFixed(1)}% [${state.cascadeMode ? 'CASCADE' : 'GUARD'}]`,
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async placeCascadeTs(
    symbol: string,
    cfg: TpWatcherConfig,
    callbackRate: number,
    price: number,
    step: string,
    tpAlgoIdToCancel = 0,
  ): Promise<void> {
    if (cfg.qty <= 0) return;
    try {
      await this.executor.cancelAllTrailingStops(symbol);
      // useQty=true cuando hay TP activo — Hedge Mode rechaza dos closePosition=true simultáneos
      const useQty = tpAlgoIdToCancel > 0;
      const newTsId = await this.executor.placeAlgoTS(
        symbol,
        cfg.side,
        cfg.qty,
        callbackRate,
        price,
        useQty,
      );
      // TS confirmado → ahora sí cancelar el TP fijo (place-first, cancel-after)
      if (tpAlgoIdToCancel > 0) {
        try {
          await this.executor.cancelAlgoOrder(symbol, tpAlgoIdToCancel);
          cfg.tpAlgoId = 0;
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          this.logger.warn(
            `${symbol} cascade ${step}: TS colocado pero TP fijo no cancelado algoId=${tpAlgoIdToCancel} — ${msg}`,
          );
        }
      }
      // Persistir el ID del TS activo para tracking en caso de reinicio
      const state = this.watchers.get(symbol);
      if (state) state.tsAlgoId = newTsId;
      this.persistState();
      const _R = '\x1b[0m',
        _B = '\x1b[1m',
        _CYAN = '\x1b[36m',
        _DIM = '\x1b[2m';
      process.stdout.write(
        `${_CYAN}┌─ 📉 TS CASCADE ${step} ${'─'.repeat(32 - step.length)}┐${_R}\n` +
          `${_CYAN}|${_R}  ${_B}${symbol}${_R}  price=${price}  callback=${_CYAN}${_B}${callbackRate}%${_R}\n` +
          `${_CYAN}|${_R}  ${_DIM}algo_id=${newTsId}${_R}\n` +
          `${_CYAN}└──────────────────────────────────────────────────┘${_R}\n` +
          `${_DIM}  ALERT:TP_WATCHER:TS_CASCADE:${step}:EXECUTED symbol=${symbol} callback=${callbackRate}% price=${price} algo_id=${newTsId}${_R}\n`,
      );
      this.logger.log(
        `${symbol} cascade ${step}: TS ${callbackRate}% @ ${price} algoId=${newTsId}`,
      );
    } catch (e: unknown) {
      process.stdout.write(
        `ALERT:TP_WATCHER:TS_CASCADE:${step}:ERROR symbol=${symbol} error=${(e as Error).message}\n`,
      );
      this.logger.error(
        `${symbol} cascade ${step} error: ${(e as Error).message}`,
      );
    }
  }

  /**
   * Callback sugerido basado en RSI 1h.
   * Calibrado en tp-watcher.cjs v3:
   *   RSI < 30 → 12%  (momentum muy fuerte, precio puede rebotar lejos)
   *   30–40   → 10%
   *   40–50   →  8%
   *   ≥ 50    →  6%  (momentum moderado)
   */
  private suggestCallback(rsi1h: number): number {
    if (rsi1h < 30) return 12;
    if (rsi1h < 40) return 10;
    if (rsi1h < 50) return 8;
    return 6;
  }

  /** RSI Wilder de N períodos sobre array de cierres. */
  private calcRSI(closes: number[], period = 14): number {
    if (closes.length < period + 1) return 50;

    let avgGain = 0;
    let avgLoss = 0;

    for (let i = 1; i <= period; i++) {
      const delta = closes[i] - closes[i - 1];
      if (delta > 0) avgGain += delta;
      else avgLoss += Math.abs(delta);
    }
    avgGain /= period;
    avgLoss /= period;

    for (let i = period + 1; i < closes.length; i++) {
      const delta = closes[i] - closes[i - 1];
      avgGain = (avgGain * (period - 1) + Math.max(delta, 0)) / period;
      avgLoss = (avgLoss * (period - 1) + Math.max(-delta, 0)) / period;
    }

    return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  // ─── Persistencia ─────────────────────────────────────────────────────────

  private persistState(): void {
    try {
      const states: PersistedState[] = Array.from(this.watchers.values()).map(
        (s) => ({
          symbol: s.cfg.symbol,
          side: s.cfg.side,
          entry: s.cfg.entry,
          tp: s.cfg.tp,
          qty: s.cfg.qty,
          slAlgoId: s.cfg.slAlgoId,
          tpAlgoId: s.cfg.tpAlgoId,
          minFunding: s.cfg.minFunding ?? 0,
          leverage: s.cfg.leverage ?? 1,
          fixedCallback: s.cfg.fixedCallback,
          ts1Callback: s.cfg.ts1Callback,
          ts2Callback: s.cfg.ts2Callback,
          ts3Callback: s.cfg.ts3Callback,
          suppressCascadeTs: s.cfg.suppressCascadeTs,
          beEntryTriggerPct: s.cfg.beEntryTriggerPct,
          cascadeMode: s.cascadeMode,
          ts1CallbackUsed: s.ts1Callback,
          tpZoneAlertSent: s.tpZoneAlertSent,
          step2Sent: s.step2Sent,
          step3Sent: s.step3Sent,
          beSent: s.beSent,
          beEntrySent: s.beEntrySent,
          tsAlgoId: s.tsAlgoId,
        }),
      );
      const dir = path.dirname(STATE_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(STATE_PATH, JSON.stringify(states, null, 2));
    } catch (e: unknown) {
      this.logger.error(`persistState error: ${(e as Error).message}`);
    }
  }
}
