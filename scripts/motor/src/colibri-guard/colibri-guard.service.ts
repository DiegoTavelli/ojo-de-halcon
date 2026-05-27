import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { FetcherService } from '../fetcher/fetcher.service';
import { ExecutorService } from '../executor/executor.service';
import { BeEntryMechanism } from './mechanisms/be-entry.mechanism';
import { MomentumCheckMechanism } from './mechanisms/momentum-check.mechanism';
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
  /** BE lock — trigger % de ganancia para mover SL a entry. Default: 0.5% */
  beLockTriggerPct?: number;
  /** BE lock — SL se mueve a entry + este %. Default: 0.1% */
  beLockFloorPct?: number;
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
  beSent: boolean;
  beEntrySent: boolean;
  momentumChecked: boolean;
  dangerChecked: boolean;
  pressureActive: boolean;
}

/** Estado completo del watcher — exportado para que los mecanismos puedan tiparlo */
export interface WatcherState {
  cfg: ColibriGuardConfig;
  /** profit-lock backstop (mantenemos nombre por compatibilidad con persistencia) */
  beSent: boolean;
  /** be-entry 0.5% ya enviado */
  beEntrySent: boolean;
  /** momentum-check 0.8% ya evaluado */
  momentumChecked: boolean;
  /** danger-check -0.3% ya evaluado */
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

const BE_ENTRY_TRIGGER_PCT = 0.5;
const BE_ENTRY_SL_OFFSET_PCT = 0.1;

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
    private readonly momentumCheck: MomentumCheckMechanism,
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
        };
        this.startInternal(cfg, {
          beSent: s.beSent,
          beEntrySent: s.beEntrySent,
          momentumChecked: s.momentumChecked ?? false,
          dangerChecked: s.dangerChecked ?? false,
          pressureActive: s.pressureActive ?? false,
        });
      }

      this.logger.log(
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
        `${_BLUE}|${_R}  ${_DIM}slAlgoId=${cfg.slAlgoId}  tpAlgoId=${cfg.tpAlgoId}  be_trigger=${BE_ENTRY_TRIGGER_PCT}%→sl+${BE_ENTRY_SL_OFFSET_PCT}%${_R}\n` +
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

  getStatus(): {
    symbol: string;
    side: string;
    entry: number;
    tp: number;
    beSent: boolean;
    beEntrySent: boolean;
    momentumChecked: boolean;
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
      momentumChecked: s.momentumChecked,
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
        | 'beSent'
        | 'beEntrySent'
        | 'momentumChecked'
        | 'dangerChecked'
        | 'pressureActive'
      >
    >,
  ): void {
    const distTotal = Math.abs(cfg.entry - cfg.tp);

    const state: WatcherState = {
      cfg,
      beSent: flags?.beSent ?? false,
      beEntrySent: flags?.beEntrySent ?? false,
      momentumChecked: flags?.momentumChecked ?? false,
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

    // ── MECANISMO:MOMENTUM_CHECK ───────────────────────────────────────────────
    try {
      const momResult = await this.momentumCheck.evaluate(
        symbol,
        state,
        priceGainPctFav,
      );
      if (momResult.action !== 'NONE') {
        const t = momResult.trace;
        this.appendGuardEvent(tradeId, 'GUARD_MOMENTUM', {
          sym: symbol,
          action: momResult.action,
          smc_bias: t.smcBias,
          rsi_current: t.rsiCurrent,
          rsi_prev2: t.rsiPrev2,
          rsi_weakening: t.rsiWeakening,
          price_gain_pct: priceGainPctFav,
          ...(momResult.action === 'MOVE_SL'
            ? { sl_target: momResult.price }
            : {}),
          ...(momResult.action === 'CLOSE_MARKET'
            ? { reason: momResult.reason }
            : {}),
        });
      }
      if (momResult.action === 'CLOSE_MARKET') {
        await this.executeClose(
          symbol,
          state,
          momResult.reason,
          'PRESSURE_EXIT',
        );
        return;
      }
      if (momResult.action === 'MOVE_SL' && cfg.slAlgoId > 0) {
        const oldSlId = cfg.slAlgoId;
        const newSlId = await this.executor.placeAlgoSL(
          symbol,
          cfg.side,
          cfg.qty,
          momResult.price,
          cfg.tpAlgoId > 0,
        );
        if (newSlId > 0) {
          cfg.slAlgoId = newSlId;
          this.persistState();
          cfg.onBeSet?.(newSlId);
          try {
            await this.executor.cancelAlgoOrder(symbol, oldSlId);
          } catch {
            this.logger.warn(
              `[MECANISMO:MOMENTUM_CHECK] ${symbol}: no se pudo cancelar SL viejo algoId=${oldSlId}`,
            );
          }
        }
      }
    } catch (e: unknown) {
      this.logger.error(
        `[MECANISMO:MOMENTUM_CHECK] ${symbol} error: ${(e as Error).message}`,
      );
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
          ...(dangerResult.action === 'CLOSE_MARKET'
            ? { reason: dangerResult.reason }
            : {}),
        });
      }
      if (dangerResult.action === 'CLOSE_MARKET') {
        await this.executeClose(
          symbol,
          state,
          dangerResult.reason,
          'PRESSURE_EXIT',
        );
        return;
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

    // ── MECANISMO:PROFIT_LOCK backstop ────────────────────────────────────────
    // Solo cuando pnl >= 8% y momentumChecked=false (precio saltó sin pasar por 0.8%)
    if (
      !state.beSent &&
      pnlPct >= 8.0 &&
      cfg.slAlgoId > 0 &&
      state.beEntrySent &&
      !state.momentumChecked
    ) {
      try {
        const entryStr = cfg.entry.toString();
        const decimals = entryStr.includes('.')
          ? entryStr.split('.')[1].length
          : 0;
        const rawBePrice =
          cfg.side === 'LONG'
            ? cfg.entry + state.distTotal * 0.8
            : cfg.entry - state.distTotal * 0.8;
        const bePrice = parseFloat(rawBePrice.toFixed(decimals));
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
              `${_GREEN}|${_R}  ${_B}${symbol}${_R}  sl_price=${_B}${bePrice.toFixed(4)}${_R}  pnl=${_GREEN}${_B}${pnlPct.toFixed(2)}%${_R}\n` +
              `${_GREEN}|${_R}  ${_DIM}new_sl=${newSlId}  old_sl=${oldSlId}${_R}\n` +
              `${_GREEN}└──────────────────────────────────────────────────┘${_R}\n` +
              `${_DIM}  ALERT:TP_WATCHER:SL_MOVED_TO_BE symbol=${symbol} sl_price=${bePrice.toFixed(4)} new_sl_algo=${newSlId} old_sl_algo=${oldSlId} pnl=${pnlPct.toFixed(2)}%${_R}\n`,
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
          beSent: s.beSent,
          beEntrySent: s.beEntrySent,
          momentumChecked: s.momentumChecked,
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
