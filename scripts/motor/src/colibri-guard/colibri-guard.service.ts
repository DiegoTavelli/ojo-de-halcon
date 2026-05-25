import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { FetcherService } from '../fetcher/fetcher.service';
import { ExecutorService } from '../executor/executor.service';

// ─── Interfaces públicas ──────────────────────────────────────────────────────

export interface ColibriGuardConfig {
  symbol: string;
  /** Siempre SHORT para Mantis; LONG para Ojo de Halcón */
  side: 'SHORT' | 'LONG';
  entry: number;
  tp: number;
  qty: number;
  slAlgoId: number;
  /** ID del TP fijo. Pasa a 0 cuando se cancela externamente. */
  tpAlgoId: number;
  /** Leverage de la posición — necesario para calcular pnlPct real (ROI). Si se omite, se usa 1x. */
  leverage?: number;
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
}

interface WatcherState {
  cfg: ColibriGuardConfig;
  beSent: boolean;
  beEntrySent: boolean;
  distTotal: number;
}

// ─── Constantes ───────────────────────────────────────────────────────────────

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../data/colibri-guard-state.json',
);

const TICK_INTERVAL_MS = 60_000; // 1 minuto

/** Ganancia de precio (%) que activa el SL → BE+offset (independiente del leverage) */
const BE_ENTRY_TRIGGER_PCT = 0.5;
/** Offset sobre entry hacia donde se mueve el SL — cubre spread + fees */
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
  ) {}

  // ─── Ciclo de vida ─────────────────────────────────────────────────────────

  onModuleInit(): void {
    // Restaura watchers que sobrevivieron un reinicio del motor.
    // Los callbacks onClose serán re-registrados por MantisService/ColibriService
    // cuando restauren sus posiciones (start() con onClose actualiza el callback).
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

  /**
   * Inicia (o actualiza el callback de) un watcher.
   * Llamado por MantisService / ColibriService después de enter() y en el recovery de onModuleInit.
   */
  start(cfg: ColibriGuardConfig): void {
    const sym = cfg.symbol.toUpperCase();

    const existing = this.watchers.get(sym);
    if (existing) {
      // Posición ya monitoreada — solo actualizar el callback (caso recovery)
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
    beSent: boolean;
    beEntrySent: boolean;
  }[] {
    return Array.from(this.watchers.values()).map((s) => ({
      symbol: s.cfg.symbol,
      side: s.cfg.side,
      entry: s.cfg.entry,
      tp: s.cfg.tp,
      beSent: s.beSent,
      beEntrySent: s.beEntrySent,
    }));
  }

  /** Devuelve true si el SL ya fue movido a Break Even. */
  isBeSent(symbol: string): boolean {
    return this.watchers.get(symbol.toUpperCase())?.beSent ?? false;
  }

  // ─── Implementación interna ────────────────────────────────────────────────

  private startInternal(
    cfg: ColibriGuardConfig,
    flags?: Partial<Pick<WatcherState, 'beSent' | 'beEntrySent'>>,
  ): void {
    const distTotal = Math.abs(cfg.entry - cfg.tp);

    const state: WatcherState = {
      cfg,
      beSent: flags?.beSent ?? false,
      beEntrySent: flags?.beEntrySent ?? false,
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
    // Verificar si la posición sigue abierta en Binance.
    const openPositions = await this.executor.getOpenPositions();
    const binancePos = openPositions.find((p) => p.symbol === symbol);
    if (!binancePos || Math.abs(binancePos.positionAmt) === 0) {
      // Obtener precio real de cierre desde userTrades (última ejecución registrada).
      // Evita usar el markPrice actual que puede haber rebotado y clasificar mal el outcome.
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

      if (closePrice === null) {
        // Fallback: markPrice solo si getLastClosePrice falla completamente.
        // En este caso el outcome puede ser impreciso — se registra el warning arriba.
        closePrice = price;
      }

      // Clasificación de outcome basada en closePrice vs niveles de la posición.
      // Tolerancia 0.15% para absorber slippage en fills cerca del TP.
      const tpTolerance = cfg.tp * 0.0015;
      // Tolerancia 0.2% alrededor del entry para detectar cierre en BE exacto.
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

    // ── MECANISMO:BE_ENTRY ────────────────────────────────────────────────────
    // Mueve SL a entry + 0.1% (cubre spread + fees) cuando el precio gana 0.5% desde entry.
    // Basado en precio, no en pnlPct — independiente del leverage.
    // Guard: si el precio ya volvió past entry en sentido adverso, skipear
    // (el SL en entry dispararía inmediatamente con error -2021).
    const priceGainPct = (Math.abs(price - cfg.entry) / cfg.entry) * 100;
    const priceIsAdverse =
      cfg.side === 'SHORT' ? price >= cfg.entry : price <= cfg.entry;

    if (
      !state.beEntrySent &&
      priceGainPct >= BE_ENTRY_TRIGGER_PCT &&
      cfg.slAlgoId > 0 &&
      !priceIsAdverse
    ) {
      try {
        const entryStr = cfg.entry.toString();
        const decimals = entryStr.includes('.')
          ? entryStr.split('.')[1].length
          : 0;
        // SL a entry + 0.1% en dirección favorable — cubre fees reales
        const rawBePrice =
          cfg.side === 'LONG'
            ? cfg.entry * (1 + BE_ENTRY_SL_OFFSET_PCT / 100)
            : cfg.entry * (1 - BE_ENTRY_SL_OFFSET_PCT / 100);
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
          state.beEntrySent = true;
          this.persistState();
          cfg.onBeSet?.(newSlId);
          try {
            await this.executor.cancelAlgoOrder(symbol, oldSlId);
          } catch {
            this.logger.warn(
              `[MECANISMO:BE_ENTRY] ${symbol}: no se pudo cancelar SL viejo algoId=${oldSlId}`,
            );
          }
          const _R = '\x1b[0m',
            _B = '\x1b[1m',
            _CYAN = '\x1b[36m',
            _DIM = '\x1b[2m';
          process.stdout.write(
            `${_CYAN}┌─ 🔒 SL → BREAK-EVEN +0.1% ───────────────────────┐${_R}\n` +
              `${_CYAN}|${_R}  ${_B}${symbol}${_R}  sl_price=${_B}${bePrice.toFixed(decimals)}${_R}  precio_ganado=${_CYAN}${_B}+${priceGainPct.toFixed(2)}%${_R}\n` +
              `${_CYAN}|${_R}  ${_DIM}trigger=${BE_ENTRY_TRIGGER_PCT}% precio → SL a entry+${BE_ENTRY_SL_OFFSET_PCT}% (fees cubiertos)${_R}\n` +
              `${_CYAN}└──────────────────────────────────────────────────┘${_R}\n` +
              `${_DIM}  ALERT:TP_WATCHER:SL_MOVED_TO_BE_ENTRY symbol=${symbol} sl_price=${bePrice.toFixed(decimals)} new_sl_algo=${newSlId} old_sl_algo=${oldSlId} price_gain=${priceGainPct.toFixed(2)}%${_R}\n`,
          );
        }
      } catch (e: unknown) {
        this.logger.error(
          `[MECANISMO:BE_ENTRY] ${symbol} error: ${(e as Error).message}`,
        );
      }
    }

    // ── MECANISMO:PROFIT_LOCK ─────────────────────────────────────────────────
    // Mueve SL al 80% del recorrido entry→TP cuando PnL ≥ 8% ROI (una sola vez).
    // Asegura ~0.8% de ganancia real en el peor caso de reversión.
    // Espera que beEntrySent=true para no mover dos SL en el mismo tick.
    if (
      !state.beSent &&
      pnlPct >= 8.0 &&
      cfg.slAlgoId > 0 &&
      state.beEntrySent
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
        // useQty=true cuando hay TP activo — Hedge Mode solo admite un closePosition=true por dirección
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
    // Detección de backup por si Binance ya cerró por TP sin notificar al motor.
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
