import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { FetcherService } from '../fetcher/fetcher.service';
import { ExecutorService } from '../executor/executor.service';
import { BeEntryMechanism } from './mechanisms/be-entry.mechanism';
import { DangerCheckMechanism } from './mechanisms/danger-check.mechanism';
import { Pressure1mService } from './services/pressure-1m.service';

// ─── Interfaces públicas ──────────────────────────────────────────────────────

export interface ColibriGuardConfig {
  symbol: string;
  side: 'SHORT' | 'LONG';
  entry: number;
  tp: number;
  qty: number;
  slAlgoId: number;
  /** ID del TP fijo. Pasa a 0 cuando se cancela externamente. */
  tpAlgoId: number;
  /** Leverage de la posición — necesario para calcular pnlPct real (ROI). Si se omite, se usa 1x. */
  leverage?: number;
  /** ID de trazabilidad — fluye a guard-events JSONL para análisis posterior. */
  tradeId?: string;
  /** BE lock — trigger % de ganancia (sin leverage) para mover SL a entry+floor. Default: 0.5% */
  beLockTriggerPct?: number;
  /** BE lock — SL se mueve a entry + este % (cubre fees). Default: 0.1% */
  beLockFloorPct?: number;
  /** Profit lock — trigger % de ganancia (sin leverage) para mover SL a entry+(floor×dist). */
  profitLockTriggerPct?: number;
  /** Profit lock — SL queda en entry + (este valor × distancia_total entry→TP). */
  profitLockFloorPct?: number;
  /** Danger check — % de pérdida (sin leverage) para activar análisis SMC+pressure. Default: 0.3% */
  dangerTriggerPct?: number;
  /** Danger check — % de pérdida (sin leverage) para activar pressure directo sin análisis. Default: 0.4% */
  dangerPressureFailsafePct?: number;
  /** Pressure 1m — score mínimo de velas adversas para disparar cierre. Default: 5 */
  pressureExitScoreThreshold?: number;
  /** Pressure 1m — % bajo entry que define zona de pérdida. Default: 0.3% */
  pressureLossZonePct?: number;
  /** Pressure 1m — umbral CVD acumulado adverso para condiciones A y D. Default: -0.8 */
  pressureCvdAdverseThreshold?: number;
  /** Pressure 1m — minutos sin movimiento favorable para time stop (condición B). Default: 15 */
  pressureNoProgressMinutes?: number;
  /** Pressure 1m — % mínimo de movimiento favorable para resetear time stop. Default: 0.20 */
  pressureNoProgressMinMovePct?: number;
  /** Pressure 1m — activar filtro 5m estructural en condición A. Default: true */
  pressureUse5mFilter?: boolean;
  /** Pressure 1m — velas adversas consecutivas para condición C. Default: 3 */
  pressureConsecutiveExitCandles?: number;
  /** Pressure 1m — activar threshold dinámico por tramo de profit (M1_EARLY). Default: false */
  pressureDynamic?: boolean;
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
  leverage: number;
  beLockTriggerPct?: number;
  beLockFloorPct?: number;
  profitLockTriggerPct?: number;
  profitLockFloorPct?: number;
  dangerTriggerPct?: number;
  dangerPressureFailsafePct?: number;
  pressureExitScoreThreshold?: number;
  pressureLossZonePct?: number;
  pressureCvdAdverseThreshold?: number;
  pressureNoProgressMinutes?: number;
  pressureNoProgressMinMovePct?: number;
  pressureUse5mFilter?: boolean;
  pressureConsecutiveExitCandles?: number;
  pressureDynamic?: boolean;
  beSent: boolean;
  beEntrySent: boolean;
  dangerChecked: boolean;
  pressureActive: boolean;
}

/** Estado completo del watcher — exportado para que los mecanismos puedan tiparlo */
export interface WatcherState {
  cfg: ColibriGuardConfig;
  /** profit-lock: SL movido a profit zone */
  beSent: boolean;
  /** be-entry: SL movido a break-even */
  beEntrySent: boolean;
  /** danger-check: análisis SMC ya evaluado */
  dangerChecked: boolean;
  /** pressure-1m corriendo */
  pressureActive: boolean;
  distTotal: number;
}

// ─── Constantes ───────────────────────────────────────────────────────────────

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../data/colibri-guard-state.json',
);

const EVENTS_DIR = path.resolve(
  __dirname,
  '../../../../data/live-operations/colibri/events',
);

const TICK_INTERVAL_MS = 60_000; // 1 minuto

// ─────────────────────────────────────────────────────────────────────────────

@Injectable()
export class ColibriGuardService implements OnModuleInit {
  readonly logger = new Logger('ColibriGuard');

  private readonly watchers = new Map<string, WatcherState>();
  private readonly handles = new Map<string, ReturnType<typeof setInterval>>();

  constructor(
    private readonly fetcher: FetcherService,
    private readonly executor: ExecutorService,
    private readonly beEntry: BeEntryMechanism,
    private readonly dangerCheck: DangerCheckMechanism,
    private readonly pressure1m: Pressure1mService,
  ) {}

  // ─── Ciclo de vida ─────────────────────────────────────────────────────────

  onModuleInit(): void {
    try {
      if (!fs.existsSync(STATE_PATH)) return;

      const states = JSON.parse(
        fs.readFileSync(STATE_PATH, 'utf-8'),
      ) as PersistedState[];

      for (const s of states) {
        const cfg: ColibriGuardConfig = {
          symbol: s.symbol,
          side: s.side,
          entry: s.entry,
          tp: s.tp,
          qty: s.qty,
          slAlgoId: s.slAlgoId,
          tpAlgoId: s.tpAlgoId,
          leverage: s.leverage ?? 1,
          beLockTriggerPct: s.beLockTriggerPct,
          beLockFloorPct: s.beLockFloorPct,
          profitLockTriggerPct: s.profitLockTriggerPct,
          profitLockFloorPct: s.profitLockFloorPct,
          dangerTriggerPct: s.dangerTriggerPct,
          dangerPressureFailsafePct: s.dangerPressureFailsafePct,
          pressureExitScoreThreshold: s.pressureExitScoreThreshold,
          pressureLossZonePct: s.pressureLossZonePct,
          // Todos los params de pressure — sin esto, post-restart usan defaults
          pressureCvdAdverseThreshold: s.pressureCvdAdverseThreshold,
          pressureNoProgressMinutes: s.pressureNoProgressMinutes,
          pressureNoProgressMinMovePct: s.pressureNoProgressMinMovePct,
          pressureUse5mFilter: s.pressureUse5mFilter,
          pressureConsecutiveExitCandles: s.pressureConsecutiveExitCandles,
          pressureDynamic: s.pressureDynamic,
        };
        this.startInternal(cfg, {
          beSent: s.beSent,
          beEntrySent: s.beEntrySent,
          dangerChecked: s.dangerChecked ?? false,
          pressureActive: s.pressureActive ?? false,
        });
      }

      this.logger.debug(
        `Restaurados ${states.length} colibri-guard(s) desde estado persistido`,
      );
    } catch (e: unknown) {
      this.logger.error(
        `Error restaurando colibri-guard-state.json: ${(e as Error).message}`,
      );
    }
  }

  // ─── API pública ───────────────────────────────────────────────────────────

  start(cfg: ColibriGuardConfig): void {
    const sym = cfg.symbol.toUpperCase();

    const existing = this.watchers.get(sym);
    if (existing) {
      if (cfg.onClose) existing.cfg.onClose = cfg.onClose;
      this.logger.log(`${sym}: watcher ya activo — callback actualizado`);
      return;
    }

    this.startInternal({ ...cfg, symbol: sym });
    const _R = '\x1b[0m',
      _B = '\x1b[1m',
      _BLUE = '\x1b[34m',
      _DIM = '\x1b[2m';
    const distPct = (Math.abs(cfg.entry - cfg.tp) / cfg.entry) * 100;
    process.stdout.write(
      `${_BLUE}┌─ 👁  COLIBRI GUARD — INICIADO ──────────────────────┐${_R}\n` +
        `${_BLUE}|${_R}  ${_B}${sym}${_R}  side=${cfg.side}  leverage=${cfg.leverage ?? 1}x\n` +
        `${_BLUE}|${_R}  entry=${_B}${cfg.entry}${_R}  tp=${_B}${cfg.tp}${_R}  dist=${distPct.toFixed(2)}%\n` +
        `${_BLUE}|${_R}  ${_DIM}slAlgoId=${cfg.slAlgoId}  tpAlgoId=${cfg.tpAlgoId}  be=${cfg.beLockTriggerPct ?? 0.5}%→sl+${cfg.beLockFloorPct ?? 0.1}%  pl=${cfg.profitLockTriggerPct ?? '-'}%→${cfg.profitLockFloorPct != null ? (cfg.profitLockFloorPct * 100).toFixed(0) + '%dist' : '-'}${_R}\n` +
        `${_BLUE}└──────────────────────────────────────────────────┘${_R}\n`,
    );
  }

  stop(symbol: string): void {
    const sym = symbol.toUpperCase();
    const h = this.handles.get(sym);
    if (h) {
      clearInterval(h);
      this.handles.delete(sym);
    }
    this.pressure1m.stop(sym);
    this.watchers.delete(sym);
    this.persistState();
    this.logger.log(`${sym}: watcher detenido`);
  }

  /**
   * Escala la config de pressure de una posición abierta en caliente.
   * Llamado por ThesisWatcher (BB_DUAL_V2) en tick 2 cuando la tesis se debilita.
   * No reinicia el guard — solo actualiza los umbrales que usa pressure_1m en el próximo tick.
   */
  escalatePressure(
    symbol: string,
    patch: Pick<
      ColibriGuardConfig,
      | 'pressureExitScoreThreshold'
      | 'pressureLossZonePct'
      | 'pressureNoProgressMinutes'
      | 'pressureConsecutiveExitCandles'
    >,
  ): boolean {
    const sym = symbol.toUpperCase();
    const state = this.watchers.get(sym);
    if (!state) return false;

    if (patch.pressureExitScoreThreshold !== undefined)
      state.cfg.pressureExitScoreThreshold = patch.pressureExitScoreThreshold;
    if (patch.pressureLossZonePct !== undefined)
      state.cfg.pressureLossZonePct = patch.pressureLossZonePct;
    if (patch.pressureNoProgressMinutes !== undefined)
      state.cfg.pressureNoProgressMinutes = patch.pressureNoProgressMinutes;
    if (patch.pressureConsecutiveExitCandles !== undefined)
      state.cfg.pressureConsecutiveExitCandles = patch.pressureConsecutiveExitCandles;

    process.stdout.write(
      `ALERT:COLIBRI_GUARD:PRESSURE_ESCALATED sym=${sym} score_thr=${state.cfg.pressureExitScoreThreshold} loss_zone=${state.cfg.pressureLossZonePct} no_progress=${state.cfg.pressureNoProgressMinutes}m\n`,
    );
    this.logger.warn(`${sym}: pressure escalada por ThesisWatcher`);
    return true;
  }

  getStatus(): {
    symbol: string;
    side: string;
    entry: number;
    tp: number;
    beSent: boolean;
    beEntrySent: boolean;
    dangerChecked: boolean;
    pressureActive: boolean;
  }[] {
    return Array.from(this.watchers.values()).map((s) => ({
      symbol: s.cfg.symbol,
      side: s.cfg.side,
      entry: s.cfg.entry,
      tp: s.cfg.tp,
      beSent: s.beSent,
      beEntrySent: s.beEntrySent,
      dangerChecked: s.dangerChecked,
      pressureActive: s.pressureActive,
    }));
  }

  isBeSent(symbol: string): boolean {
    return this.watchers.get(symbol.toUpperCase())?.beSent ?? false;
  }

  // ─── Implementación interna ────────────────────────────────────────────────

  private startInternal(
    cfg: ColibriGuardConfig,
    flags?: Partial<
      Pick<
        WatcherState,
        'beSent' | 'beEntrySent' | 'dangerChecked' | 'pressureActive'
      >
    >,
  ): void {
    const distTotal = Math.abs(cfg.entry - cfg.tp);

    const state: WatcherState = {
      cfg,
      beSent: flags?.beSent ?? false,
      beEntrySent: flags?.beEntrySent ?? false,
      dangerChecked: flags?.dangerChecked ?? false,
      pressureActive: flags?.pressureActive ?? false,
      distTotal,
    };

    this.watchers.set(cfg.symbol, state);

    const handle = setInterval(() => {
      void this.tick(cfg.symbol).catch((e: unknown) => {
        this.logger.error(`${cfg.symbol} tick fatal: ${(e as Error).message}`);
      });
    }, TICK_INTERVAL_MS);

    this.handles.set(cfg.symbol, handle);

    // ── Pressure1m arranca desde que abre el trade ────────────────────────────
    // No espera a danger_check (0.3%). Las condiciones B y D necesitan monitorear
    // desde t=0. El start() es idempotente — danger_check puede llamarlo de nuevo sin problema.
    state.pressureActive = true;
    this.persistState();
    void this.pressure1m.start({
      symbol: cfg.symbol,
      direction: cfg.side,
      entryPrice: cfg.entry,
      leverage: cfg.leverage,
      tradeId: cfg.tradeId,
      exitScoreThreshold: cfg.pressureExitScoreThreshold,
      lossZonePct: cfg.pressureLossZonePct,
      cvdAdverseThreshold: cfg.pressureCvdAdverseThreshold,
      noProgressMinutes: cfg.pressureNoProgressMinutes,
      noProgressMinMovePct: cfg.pressureNoProgressMinMovePct,
      use5mFilter: cfg.pressureUse5mFilter,
      consecutiveExitCandles: cfg.pressureConsecutiveExitCandles,
      dynamicPressure: cfg.pressureDynamic,
      onExit: (reason) => {
        process.stdout.write(
          `ALERT:COLIBRI:PRESSURE_EXIT sym=${cfg.symbol} ${reason}\n`,
        );
        void this.executeClose(cfg.symbol, state, reason, 'PRESSURE_EXIT');
      },
    });
  }

  // ─── Tick principal (60s) ─────────────────────────────────────────────────

  private async tick(symbol: string): Promise<void> {
    const state = this.watchers.get(symbol);
    if (!state) return;
    const { cfg } = state;

    // 1. Precio actual
    const { markPrice: price } =
      await this.fetcher.symMarkPriceAndFunding(symbol);

    // ── MECANISMO:POSITION_CLOSED ─────────────────────────────────────────────
    const openPositions = await this.executor.getOpenPositions();
    const binancePos = openPositions.find((p) => p.symbol === symbol);
    if (!binancePos || Math.abs(binancePos.positionAmt) === 0) {
      const startTime = Date.now() - 24 * 60 * 60 * 1000;
      let closePrice: number | null = null;
      try {
        const real = await this.executor.getLastClosePrice(symbol, startTime);
        if (real > 0) closePrice = real;
      } catch {
        this.logger.warn(
          `[MECANISMO:POSITION_CLOSED] ${symbol}: getLastClosePrice falló — usando markPrice como fallback`,
        );
      }

      if (closePrice === null) closePrice = price;

      const tpTolerance = cfg.tp * 0.0015;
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
                ? 'PROFIT_LOCK_HIT'
                : closePrice <= cfg.entry + beTolerance
                  ? 'SL_BE_HIT'
                  : 'SL_HIT'
              : closePrice >= cfg.entry + beTolerance
                ? 'PROFIT_LOCK_HIT'
                : closePrice >= cfg.entry - beTolerance
                  ? 'SL_BE_HIT'
                  : 'SL_HIT';

      const _R = '\x1b[0m',
        _B = '\x1b[1m',
        _DIM = '\x1b[2m';
      const [_COLOR, _ICON, _LABEL] =
        outcome === 'TP_HIT'
          ? ['\x1b[32m', '✅', 'TP HIT        ']
          : outcome === 'PROFIT_LOCK_HIT'
            ? ['\x1b[32m', '🛡 ', 'PROFIT LOCK   ']
            : outcome === 'SL_BE_HIT'
              ? ['\x1b[33m', '⚖️ ', 'SL BREAKEVEN  ']
              : ['\x1b[31m', '❌', 'SL HIT        '];
      const pnlReal =
        cfg.side === 'SHORT'
          ? ((cfg.entry - closePrice) / cfg.entry) * (cfg.leverage ?? 1) * 100
          : ((closePrice - cfg.entry) / cfg.entry) * (cfg.leverage ?? 1) * 100;
      const pnlSign = pnlReal >= 0 ? '+' : '';
      process.stdout.write(
        `${_COLOR}┌─ ${_ICON} POSICIÓN CERRADA — ${_LABEL}──────────────┐${_R}\n` +
          `${_COLOR}|${_R}  ${_B}${symbol}${_R}  side=${cfg.side}  closePrice=${_B}${closePrice.toFixed(4)}${_R}\n` +
          `${_COLOR}|${_R}  entry=${cfg.entry}  tp=${cfg.tp}  pnl=${_COLOR}${_B}${pnlSign}${pnlReal.toFixed(2)}%${_R}\n` +
          `${_COLOR}|${_R}  ${_DIM}beSent=${state.beSent}  beEntrySent=${state.beEntrySent}${_R}\n` +
          `${_COLOR}└──────────────────────────────────────────────────┘${_R}\n` +
          `${_DIM}  ALERT:TP_WATCHER:POSITION_CLOSED symbol=${symbol} closePrice=${closePrice.toFixed(4)} outcome=${outcome} beSent=${state.beSent} beEntrySent=${state.beEntrySent}${_R}\n`,
      );
      cfg.onClose?.(closePrice, outcome);
      this.stop(symbol);
      return;
    }

    // Métricas de la posición
    const leverage = cfg.leverage ?? 1;
    const pnlPct =
      cfg.side === 'SHORT'
        ? ((cfg.entry - price) / cfg.entry) * leverage * 100
        : ((price - cfg.entry) / cfg.entry) * leverage * 100;

    const pctTraveled =
      state.distTotal > 0
        ? (Math.abs(cfg.entry - price) / state.distTotal) * 100
        : 0;

    const priceGainPct = (Math.abs(price - cfg.entry) / cfg.entry) * 100;
    const priceIsAdverse =
      cfg.side === 'SHORT' ? price >= cfg.entry : price <= cfg.entry;
    const priceLossPct = priceIsAdverse ? priceGainPct : 0;
    const priceGainPctFav = priceIsAdverse ? 0 : priceGainPct;

    const tradeId = cfg.tradeId ?? symbol;

    // ── MECANISMO:BE_ENTRY ─────────────────────────────────────────────────────
    if (!priceIsAdverse) {
      try {
        const beResult = await this.beEntry.evaluate(symbol, state, price);
        if (beResult.action === 'MOVE_SL') {
          const oldSlId = cfg.slAlgoId;
          cfg.slAlgoId = beResult.newSlId;
          state.beEntrySent = true;
          this.persistState();
          cfg.onBeSet?.(beResult.newSlId);
          this.appendGuardEvent(tradeId, 'GUARD_BE_ENTRY', {
            sym: symbol,
            trigger_pct: priceGainPctFav,
            sl_price: beResult.bePrice,
            new_sl_id: beResult.newSlId,
            old_sl_id: oldSlId,
            action: 'MOVE_SL',
          });
          try {
            await this.executor.cancelAlgoOrder(symbol, oldSlId);
          } catch {
            this.logger.warn(
              `[MECANISMO:BE_ENTRY] ${symbol}: no se pudo cancelar SL viejo algoId=${oldSlId}`,
            );
          }
        }
      } catch (e: unknown) {
        this.logger.error(
          `[MECANISMO:BE_ENTRY] ${symbol} error: ${(e as Error).message}`,
        );
      }
    }

    // ── MECANISMO:DANGER_CHECK ─────────────────────────────────────────────────
    try {
      const dangerResult = await this.dangerCheck.evaluate(
        symbol,
        state,
        priceLossPct,
      );
      if (dangerResult.action !== 'NONE') {
        const t = dangerResult.trace;
        this.appendGuardEvent(tradeId, 'GUARD_DANGER', {
          sym: symbol,
          action: dangerResult.action,
          phase: t.phase,
          price_loss_pct: t.priceLossPct,
          par_smc: t.parSmcBias,
          btc_smc: t.btcSmcBias,
          rsi_current: t.rsiCurrent,
          rsi_pattern: t.rsiPatternConfirms,
        });
      }
      if (
        dangerResult.action === 'ACTIVATE_PRESSURE' &&
        !state.pressureActive
      ) {
        state.pressureActive = true;
        this.persistState();
        void this.pressure1m.start({
          symbol,
          direction: cfg.side,
          entryPrice: cfg.entry,
          tradeId: cfg.tradeId,
          exitScoreThreshold: cfg.pressureExitScoreThreshold,
          lossZonePct: cfg.pressureLossZonePct,
          onExit: (reason) => {
            process.stdout.write(
              `ALERT:COLIBRI:PRESSURE_EXIT sym=${symbol} ${reason}\n`,
            );
            void this.executeClose(symbol, state, reason, 'PRESSURE_EXIT');
          },
        });
      }
    } catch (e: unknown) {
      this.logger.error(
        `[MECANISMO:DANGER_CHECK] ${symbol} error: ${(e as Error).message}`,
      );
    }

    // ── MECANISMO:PROFIT_LOCK ─────────────────────────────────────────────────
    // Activa cuando el precio gana profitLockTriggerPct (sin leverage).
    // Mueve SL a entry + (profitLockFloorPct × distancia_total entry→TP).
    const profitLockTriggerPct = cfg.profitLockTriggerPct;
    const profitLockFloorPct = cfg.profitLockFloorPct;
    if (
      !state.beSent &&
      profitLockTriggerPct != null &&
      profitLockTriggerPct < 999 &&
      profitLockFloorPct != null &&
      profitLockFloorPct < 999 &&
      priceGainPctFav >= profitLockTriggerPct &&
      !priceIsAdverse &&
      cfg.slAlgoId > 0 &&
      state.beEntrySent
    ) {
      try {
        const entryStr = cfg.entry.toString();
        const decimals = entryStr.includes('.')
          ? entryStr.split('.')[1].length
          : 0;
        const rawSlPrice =
          cfg.side === 'LONG'
            ? cfg.entry + state.distTotal * profitLockFloorPct
            : cfg.entry - state.distTotal * profitLockFloorPct;
        const slPrice = parseFloat(rawSlPrice.toFixed(decimals));
        const newSlId = await this.executor.placeAlgoSL(
          symbol,
          cfg.side,
          cfg.qty,
          slPrice,
          cfg.tpAlgoId > 0,
        );
        if (newSlId > 0) {
          const oldSlId = cfg.slAlgoId;
          cfg.slAlgoId = newSlId;
          state.beSent = true;
          this.persistState();
          cfg.onBeSet?.(newSlId);
          try {
            await this.executor.cancelAlgoOrder(symbol, oldSlId);
          } catch {
            this.logger.warn(
              `[MECANISMO:PROFIT_LOCK] ${symbol}: no se pudo cancelar SL viejo algoId=${oldSlId} — cancelar manualmente`,
            );
          }
          const _R = '\x1b[0m',
            _B = '\x1b[1m',
            _GREEN = '\x1b[32m',
            _DIM = '\x1b[2m';
          process.stdout.write(
            `${_GREEN}┌─ 🛡 SL → PROFIT LOCK ────────────────────────────┐${_R}\n` +
              `${_GREEN}|${_R}  ${_B}${symbol}${_R}  sl_price=${_B}${slPrice.toFixed(decimals)}${_R}  gain=${_GREEN}${_B}+${priceGainPctFav.toFixed(2)}%${_R}\n` +
              `${_GREEN}|${_R}  ${_DIM}trigger=${profitLockTriggerPct}% → SL a ${(profitLockFloorPct * 100).toFixed(0)}% del recorrido${_R}\n` +
              `${_GREEN}|${_R}  ${_DIM}new_sl=${newSlId}  old_sl=${oldSlId}${_R}\n` +
              `${_GREEN}└──────────────────────────────────────────────────┘${_R}\n` +
              `${_DIM}  ALERT:TP_WATCHER:SL_MOVED_TO_BE symbol=${symbol} sl_price=${slPrice.toFixed(decimals)} new_sl_algo=${newSlId} old_sl_algo=${oldSlId} gain=${priceGainPctFav.toFixed(2)}%${_R}\n`,
          );
        }
      } catch (e: unknown) {
        this.logger.error(
          `[MECANISMO:PROFIT_LOCK] ${symbol} error: ${(e as Error).message}`,
        );
      }
    }

    // ── MECANISMO:TP_CROSSED_BACKUP ───────────────────────────────────────────
    const tpCrossed = cfg.side === 'SHORT' ? price <= cfg.tp : price >= cfg.tp;
    if (tpCrossed) {
      const _R2 = '\x1b[0m',
        _B2 = '\x1b[1m',
        _GREEN2 = '\x1b[32m',
        _DIM2 = '\x1b[2m';
      process.stdout.write(
        `${_GREEN2}┌─ ✅ TP CRUZADO (BACKUP) ──────────────────────────┐${_R2}\n` +
          `${_GREEN2}|${_R2}  ${_B2}${symbol}${_R2}  markPrice=${_B2}${price}${_R2}  tp=${cfg.tp}\n` +
          `${_GREEN2}|${_R2}  ${_DIM2}Binance cerró por TP — watcher detectó cruce de precio${_R2}\n` +
          `${_GREEN2}└──────────────────────────────────────────────────┘${_R2}\n` +
          `${_DIM2}  ALERT:TP_WATCHER:TP_HIT symbol=${symbol} price=${price} tp=${cfg.tp}${_R2}\n`,
      );
      cfg.onClose?.(price, 'TP_HIT');
      this.stop(symbol);
      return;
    }

    this.logger.debug(
      `${symbol}: price=${price} pnl=${pnlPct.toFixed(2)}% traveled=${pctTraveled.toFixed(1)}%`,
    );
  }

  // ─── Cierre de mercado desde mecanismos internos ───────────────────────────

  private async executeClose(
    symbol: string,
    state: WatcherState,
    reason: string,
    outcome: 'PRESSURE_EXIT' | 'MANUAL',
  ): Promise<void> {
    const { cfg } = state;
    if (!this.watchers.has(symbol)) return; // ya cerrado en tick anterior
    try {
      const exitPrice = await this.executor.closeMarket(
        symbol,
        cfg.side,
        cfg.qty,
      );
      cfg.onClose?.(
        exitPrice,
        outcome === 'PRESSURE_EXIT' ? 'SL_HIT' : 'MANUAL',
      );
      this.stop(symbol);
    } catch (e: unknown) {
      this.logger.error(
        `[executeClose] ${symbol}: ${(e as Error).message} — reason: ${reason}`,
      );
      process.stdout.write(
        `ALERT:TRADE_ERROR: colibriGuard closeMarket ${symbol} failed: ${(e as Error).message}\n`,
      );
    }
  }

  // ─── Trazabilidad de mecanismos ───────────────────────────────────────────

  private appendGuardEvent(
    tradeId: string,
    event: string,
    data: Record<string, unknown>,
  ): void {
    try {
      const date = new Date().toISOString().slice(0, 10);
      const filePath = path.join(EVENTS_DIR, `${date}.jsonl`);
      if (!fs.existsSync(EVENTS_DIR))
        fs.mkdirSync(EVENTS_DIR, { recursive: true });
      const line =
        JSON.stringify({
          ts: new Date().toISOString(),
          trade_id: tradeId,
          event,
          ...data,
        }) + '\n';
      fs.appendFileSync(filePath, line, 'utf8');
    } catch (e: unknown) {
      this.logger.warn(`appendGuardEvent error: ${(e as Error).message}`);
    }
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
          leverage: s.cfg.leverage ?? 1,
          beLockTriggerPct: s.cfg.beLockTriggerPct,
          beLockFloorPct: s.cfg.beLockFloorPct,
          profitLockTriggerPct: s.cfg.profitLockTriggerPct,
          profitLockFloorPct: s.cfg.profitLockFloorPct,
          dangerTriggerPct: s.cfg.dangerTriggerPct,
          dangerPressureFailsafePct: s.cfg.dangerPressureFailsafePct,
          pressureExitScoreThreshold: s.cfg.pressureExitScoreThreshold,
          pressureLossZonePct: s.cfg.pressureLossZonePct,
          pressureDynamic: s.cfg.pressureDynamic,
          beSent: s.beSent,
          beEntrySent: s.beEntrySent,
          dangerChecked: s.dangerChecked,
          pressureActive: s.pressureActive,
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
