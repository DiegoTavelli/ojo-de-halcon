import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ExecutorService } from '../executor/executor.service';
import { TpWatcherService } from '../tp-watcher/tp-watcher.service';
import { CapitalStateService } from '../capital/capital-state.service';
import { EntryFilterService } from './entry-filters/entry-filter.service';
import { RsiPatternFilter } from './entry-filters/rsi-pattern.filter';
import { PressureMonitorService } from '../pressure-monitor/pressure-monitor.service';
import { RsiTrendWatcher } from './rsi-trend-watcher';
import {
  COLIBRI_SYMBOLS,
  type ColibriSignal,
  type ColibriSymbolParams,
  type FilterResult,
} from './colibri.config';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** COL-20260523-NEARUSDT-LONG-8174 — único por operación, fluye a todos los registros */
function generateTradeId(symbol: string, direction: 'SHORT' | 'LONG'): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = String(Date.now()).slice(-4);
  return `COL-${date}-${symbol}-${direction}-${suffix}`;
}

function outcomeToExitMeta(
  outcome: string,
  exitSourceOverride?: string,
): { exit_source: string; exit_class: string } {
  switch (outcome) {
    case 'TP_HIT':
      return { exit_source: 'binance_tp', exit_class: 'profit' };
    case 'SL_HIT':
      return { exit_source: 'binance_sl', exit_class: 'loss' };
    case 'SL_BE_HIT':
      return { exit_source: 'binance_sl', exit_class: 'breakeven' };
    case 'PROFIT_LOCK_HIT':
      return { exit_source: 'binance_sl', exit_class: 'profit' };
    case 'PRESSURE_EXIT':
      return {
        exit_source: exitSourceOverride ?? 'pressure_monitor',
        exit_class: 'loss',
      };
    case 'RECONCILER':
      return { exit_source: 'reconciler', exit_class: 'unknown' };
    case 'MANUAL':
      return { exit_source: 'manual', exit_class: 'unknown' };
    default:
      return { exit_source: outcome.toLowerCase(), exit_class: 'unknown' };
  }
}

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface ColibriPosition {
  open: boolean;
  pendingLimit?: boolean; // true mientras la LIMIT está en vuelo (pre-fill)
  direction?: 'SHORT' | 'LONG';
  entry?: number;
  tp?: number;
  sl?: number;
  qty?: number;
  slAlgoId?: number;
  tpAlgoId?: number;
  openTs?: string;
  score?: number;
  conviction?: string;
  reason?: string;
  // Trazabilidad — Bloque 1 y 2
  trade_id?: string;
  entry_trigger?: '15M' | '5M_A' | '5M_B';
  // Fuente de cierre — para distinguir pressure_monitor vs rsi_trend_watcher (Bloque 3)
  _exit_source_override?: string;
  // Snapshot de momentum al momento de entrada
  rsi_entry?: number;
  rsi_1h_entry?: number;
  vol_entry?: number;
  mecha_entry?: number;
  btc_bias?: string;
  hour_utc?: number;
  funding_entry?: number;
  bb_pct_entry?: number;
  ob_ratio_entry?: number;
}

export type ColibriState = Record<string, ColibriPosition>;

interface ColibriParamsFile {
  global: { enabled: boolean };
  symbols: Record<string, ColibriSymbolParams>;
}

// ─── Pending queue ───────────────────────────────────────────────────────────

const PENDING_RETRY_MS = 60_000; // re-evaluar cada 60s
const PENDING_MAX_MS = 45 * 60_000; // expirar tras 45min (3 ciclos de vela 15m)
// Sin drift check separado — el stale adverso de RsiPatternFilter (1%) lo cubre

interface PendingSignal {
  signal: ColibriSignal;
  signalPrice: number; // precio del BB touch original (referencia histórica)
  originalSignalPrice: number; // precio del PRIMER toque BB — para stale favorable (drift >1.5% en dirección)
  runningExtreme: number; // HH para SHORT, LL para LONG — se actualiza cada ciclo, referencia stale adverso
  direction: 'SHORT' | 'LONG';
  expiresAt: number; // Date.now() + PENDING_MAX_MS
  filterScore: number; // score del filtro per-símbolo (para RSI direction en retry)
  filterThreshold: number; // threshold del filtro per-símbolo
  pendingId: string; // ID único del pending — agrupa todos los snapshots 5m del mismo ciclo
  tradeId: string; // ID de trazabilidad — fluye a position, live-op JSON, pressure JSONL y events log
}

// ─── Paths ────────────────────────────────────────────────────────────────────

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/colibri-state.json',
);

const PENDING_STATE_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/colibri-pending.json',
);

const PARAMS_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/colibri-params.json',
);

const LIVE_OPS_DIR = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/live-operations',
);
const COLIBRI_OPS_DIR = path.resolve(LIVE_OPS_DIR, 'colibri');
const SNAPSHOTS_5M_DIR = path.resolve(COLIBRI_OPS_DIR, '5m-snapshots');

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class ColibriService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ColibriService.name);
  private state: ColibriState = {};
  private syncTimer: NodeJS.Timeout | null = null;
  private pendingTimer: NodeJS.Timeout | null = null;

  // Cola de señales esperando que el micro-momentum 1m alinee
  // Un solo pending por símbolo — si llega otra señal mientras hay una pendiente, se reemplaza
  private pendingSignals = new Map<string, PendingSignal>();

  // Cooldown post-ejecución: bloquea re-enqueue 2min después de PENDING_EXECUTE
  // Evita el loop execute → re-enqueue → execute mientras el 15m RSI sigue en abort
  private executionCooldown = new Map<string, number>();
  private readonly EXECUTION_COOLDOWN_MS = 2 * 60 * 1000;

  constructor(
    private readonly executor: ExecutorService,
    private readonly tpWatcher: TpWatcherService,
    private readonly capitalState: CapitalStateService,
    private readonly entryFilters: EntryFilterService,
    private readonly rsiPatternFilter: RsiPatternFilter,
    private readonly pressureMonitor: PressureMonitorService,
    private readonly rsiTrendWatcher: RsiTrendWatcher,
  ) {
    this.loadState();
  }

  onModuleInit(): void {
    this.recoverActiveTpWatchers();
    void this.validateStateVsBinance();
    this.syncTimer = setInterval(
      () => void this.validateStateVsBinance(),
      2 * 60 * 1000,
    );
    // Worker de pending queue: re-evalúa señales en espera cada 60s
    this.pendingTimer = setInterval(
      () => void this.processPendingQueue(),
      PENDING_RETRY_MS,
    );
  }

  onModuleDestroy(): void {
    if (this.syncTimer) clearInterval(this.syncTimer);
    if (this.pendingTimer) clearInterval(this.pendingTimer);
  }

  // ─── Startup: limpia open:true que no existen en Binance ─────────────────────

  private async validateStateVsBinance(): Promise<void> {
    try {
      const positions = await this.executor.getOpenPositions();
      const binanceSymbols = new Set(
        positions
          .filter((p) => Math.abs(p.positionAmt) > 0)
          .map((p) => p.symbol),
      );
      let changed = false;
      for (const [symbol, pos] of Object.entries(this.state)) {
        if (pos.open && !binanceSymbols.has(symbol)) {
          if ((pos as any).pendingLimit) continue;

          // Obtener PnL real desde Binance antes de registrar el cierre.
          // Sin esto el capital-state registra pnl=0 y la pérdida se clasifica
          // erróneamente como "retiro" en updateWalletBalance.
          const startTime = pos.openTs
            ? new Date(pos.openTs).getTime()
            : Date.now() - 24 * 60 * 60 * 1000;
          let realPnl = 0;
          try {
            realPnl = await this.executor.getRealizedPnl(symbol, startTime);
          } catch (pnlErr) {
            this.logger.warn(
              `[reconciler] No se pudo obtener PnL real para ${symbol}: ${(pnlErr as Error).message}`,
            );
          }

          let closePrice = 0;
          try {
            closePrice = await this.executor.getLastClosePrice(
              symbol,
              startTime,
            );
          } catch {
            /* ignorar — no bloquea el cierre */
          }

          this.logger.warn(
            `[reconciler] ${symbol} cerrado externamente — pnl_real=$${realPnl.toFixed(4)} closePrice=${closePrice}`,
          );
          this.capitalState.onClose(
            'colibri',
            symbol,
            realPnl,
            'RECONCILER_CLOSE',
          );
          this.appendLiveOp(
            symbol,
            pos,
            closePrice,
            realPnl,
            0,
            'binance',
            'RECONCILER',
          );
          this.state[symbol] = { open: false };
          this.pressureMonitor.stop(symbol, 'RECONCILER');
          this.rsiTrendWatcher.stop(symbol);
          changed = true;
        }
      }
      if (changed) this.persistState();
    } catch (e: unknown) {
      this.logger.warn(
        `[startup] validateStateVsBinance error: ${(e as Error).message}`,
      );
    }
  }

  // ─── Recovery al arrancar — re-activa TpWatcher para posiciones abiertas ─────

  private recoverActiveTpWatchers(): void {
    const paramsFile = this.loadParams();
    if (!paramsFile) return;

    for (const [symbol, pos] of Object.entries(this.state)) {
      if (!pos.open || !pos.slAlgoId || !pos.tpAlgoId) continue;

      const params = paramsFile.symbols[symbol];
      if (!params) continue;

      this.tpWatcher.start({
        symbol,
        side: pos.direction!,
        entry: pos.entry!,
        tp: pos.tp!,
        qty: pos.qty!,
        slAlgoId: pos.slAlgoId,
        tpAlgoId: pos.tpAlgoId,
        leverage: params.leverage,
        fixedCallback: params.ts_callback,
        suppressTpZone: true,
        suppressCascadeTs: true,
        beEntryTriggerPct: 5.0,
        onClose: (exitPrice, outcome) =>
          this.onClose(symbol, exitPrice, outcome),
        onBeSet: (newSlAlgoId) => this.onTpWatcherBeSet(symbol, newSlAlgoId),
      });
      void this.pressureMonitor.start({
        symbol,
        direction: pos.direction!,
        entryPrice: pos.entry!,
        tradeId: pos.trade_id,
        onExit: (reason) => this.onPressureExit(symbol, reason),
        onProfitLock: (floorPrice) =>
          this.onPressureProfitLock(symbol, floorPrice),
        profitLockTriggerPct: params.profit_lock_trigger_pct,
        profitLockFloorPct: params.profit_lock_floor_pct,
      });
      this.rsiTrendWatcher.start({
        symbol,
        direction: pos.direction!,
        rsiEntry: pos.rsi_entry!,
        onExit: (reason) => this.onPressureExit(symbol, reason),
      });

      const DIM = '\x1b[2m',
        Y = '\x1b[33m',
        R = '\x1b[0m',
        B = '\x1b[1m';
      const dirIcon = pos.direction === 'SHORT' ? '▼' : '▲';
      process.stdout.write(
        `${Y}┌─ ♻ RECOVERY ─────────────────────────────────┐${R}\n` +
          `${Y}|${R}  ${B}${symbol}${R}  ${dirIcon} ${pos.direction}  entry=${B}${pos.entry}${R}  tp=${pos.tp}  sl=${pos.sl}\n` +
          `${Y}|${R}  ${DIM}slAlgoId=${pos.slAlgoId} tpAlgoId=${pos.tpAlgoId}${R}\n` +
          `${Y}└──────────────────────────────────────────────┘${R}\n` +
          `${DIM}  ALERT:COLIBRI:RECOVERY sym=${symbol} dir=${pos.direction} entry=${pos.entry} sl=${pos.sl} tp=${pos.tp}${R}\n`,
      );
    }
  }

  // ─── Params en vivo (leídos en cada señal) ────────────────────────────────────

  private loadParams(): ColibriParamsFile | null {
    try {
      return JSON.parse(
        fs.readFileSync(PARAMS_PATH, 'utf-8'),
      ) as ColibriParamsFile;
    } catch {
      this.logger.error('No se pudo leer colibri-params.json');
      return null;
    }
  }

  // ─── Estado ──────────────────────────────────────────────────────────────────

  private loadState(): void {
    try {
      if (fs.existsSync(STATE_PATH)) {
        this.state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));
      }
    } catch {
      this.state = {};
    }
    for (const sym of Object.keys(COLIBRI_SYMBOLS)) {
      if (!this.state[sym]) this.state[sym] = { open: false };
    }
    this.loadPending();
    this.persistState();
  }

  private loadPending(): void {
    try {
      if (!fs.existsSync(PENDING_STATE_PATH)) return;
      const raw = JSON.parse(
        fs.readFileSync(PENDING_STATE_PATH, 'utf-8'),
      ) as Record<string, PendingSignal>;
      const now = Date.now();
      let restored = 0;
      for (const [sym, pending] of Object.entries(raw)) {
        if (pending.expiresAt > now) {
          this.pendingSignals.set(sym, pending);
          restored++;
        }
      }
      if (restored > 0) {
        this.logger.log(
          `[pending] Restaurados ${restored} pending(s) desde disco`,
        );
      }
    } catch {
      // archivo corrupto o inexistente — ignorar
    }
  }

  private persistPending(): void {
    const obj: Record<string, PendingSignal> = {};
    for (const [sym, pending] of this.pendingSignals.entries()) {
      obj[sym] = pending;
    }
    fs.writeFileSync(PENDING_STATE_PATH, JSON.stringify(obj, null, 2));
  }

  private persistState(): void {
    fs.writeFileSync(STATE_PATH, JSON.stringify(this.state, null, 2));
  }

  getState(): ColibriState {
    return this.state;
  }

  // ─── Señal entrante del scanner ──────────────────────────────────────────────

  async onSignal(
    signal: ColibriSignal,
    skipEntryFilters = false,
    entryMeta?: { tradeId?: string; trigger?: '15M' | '5M_A' | '5M_B' },
  ): Promise<{ accepted: boolean; reason: string }> {
    const { symbol, direction } = signal;

    // 1. Símbolo soportado en el registro de filtros
    const cfg = COLIBRI_SYMBOLS[symbol];
    if (!cfg) {
      const msg = `Símbolo no configurado: ${symbol}`;
      this.logger.warn(msg);
      return { accepted: false, reason: msg };
    }

    // 2. Leer params operativos en vivo desde colibri-params.json
    const paramsFile = this.loadParams();
    if (!paramsFile) {
      return { accepted: false, reason: 'colibri-params.json no disponible' };
    }

    if (!paramsFile.global.enabled) {
      const msg = 'Colibrí deshabilitado globalmente (global.enabled=false)';
      this.logger.debug(msg);
      return { accepted: false, reason: msg };
    }

    const params = paramsFile.symbols[symbol];
    if (!params) {
      const msg = `${symbol} no tiene params en colibri-params.json`;
      this.logger.warn(msg);
      return { accepted: false, reason: msg };
    }

    if (!params.enabled) {
      const msg = `${symbol} deshabilitado en colibri-params.json`;
      this.logger.debug(msg);
      return { accepted: false, reason: msg };
    }

    // 3. Sin posición abierta en ese símbolo
    if (this.state[symbol]?.open) {
      const msg = `${symbol} ya tiene posición abierta — señal ignorada`;
      this.logger.log(`[${symbol}] SKIP: posición ya abierta`);
      return { accepted: false, reason: msg };
    }

    // 4. Filtro determinístico per-símbolo
    // Nota: scanner siempre envía score=0 (placeholder), BB touch se confirma por
    // el hecho de que el scanner haya POSTeado la señal (solo lo hace con direction set)
    const filter: FilterResult = cfg.filter(signal);
    process.stdout.write(
      this.formatSignalBox(symbol, direction, signal.score, filter, signal) +
        '\n',
    );

    if (!filter.approved) {
      this.logger.log(`[${symbol}] SKIP filtro: ${filter.reason}`);
      return { accepted: false, reason: filter.reason };
    }

    // 5. Chequeo de capital centralizado
    const check = this.capitalState.preTradeCheck('colibri', {
      symbol,
      direction,
      margin_usd: params.capital,
      leverage: params.leverage,
      sl_pct: params.sl_pct,
    });
    if (!check.ok) {
      const msg = check.reason ?? 'Capital insuficiente';
      this.logger.warn(`[${symbol}] ${msg}`);
      this.appendSignalLog(
        `ALERT:COLIBRI:CAPITAL_BLOCK sym=${symbol} | ${msg}`,
      );
      return { accepted: false, reason: msg };
    }
    const effectiveCapital = check.effective_margin_usd ?? params.capital;
    if (check.effective_margin_usd) {
      this.logger.warn(
        `[${symbol}] Capital reducido: $${effectiveCapital.toFixed(2)} (disponible) en lugar de $${params.capital}`,
      );
    }

    // 5.5. Filtros pre-entrada — refresh previo para datos frescos en la evaluación inicial
    // Si viene de PENDING_EXECUTE vía 5m, saltear: la confirmación 5m ya reemplazó al filtro 15m
    await this.entryFilters.warmup(symbol);
    const entryEval = skipEntryFilters
      ? {
          pass: true as const,
          filterName: 'skipped',
          reason: 'bypassed by 5m confirmation',
        }
      : await this.entryFilters.evaluate(symbol, direction, {
          score: Number(filter.score),
          threshold: Number(filter.threshold),
          signalPrice: signal.entry,
        });
    if (!entryEval.pass) {
      // RsiPattern contradicts/neutral → encolar para retry en el próximo tick (60s)
      // STALE no encola: precio ya se escapó del peak, la señal está muerta
      const isRsiPattern = entryEval.filterName === 'RsiPattern15m';
      const isStale = entryEval.reason?.includes('stale') ?? false;
      const inCooldown = (this.executionCooldown.get(symbol) ?? 0) > Date.now();
      if (isRsiPattern && !isStale && !inCooldown) {
        const existing = this.pendingSignals.get(symbol);
        const replaced = existing !== undefined;
        const pending: PendingSignal = {
          signal,
          signalPrice: signal.entry,
          // Preservar el precio del primer toque BB si ya había pending — es un nuevo tick de la misma vela
          originalSignalPrice: existing?.originalSignalPrice ?? signal.entry,
          // HH para SHORT, LL para LONG — arranca en el precio de señal, se actualiza cada ciclo
          runningExtreme: existing?.runningExtreme ?? signal.entry,
          direction,
          expiresAt: Date.now() + PENDING_MAX_MS,
          filterScore: Number(filter.score),
          filterThreshold: Number(filter.threshold),
          pendingId: `${symbol}-${Date.now()}`,
          // Preservar tradeId si ya había pending (misma operación, nuevo tick BB)
          tradeId: existing?.tradeId ?? generateTradeId(symbol, direction),
        };
        this.pendingSignals.set(symbol, pending);
        this.persistPending();
        const msg = replaced
          ? `RsiPattern ABORT → señal BB+SMC pisa pending anterior (max 30min)`
          : `RsiPattern ABORT → señal encolada (pending queue, max 30min)`;
        this.logger.log(`[${symbol}] ${msg}`);
        process.stdout.write(
          `ALERT:COLIBRI:PENDING_ENQUEUE sym=${symbol} dir=${direction} reason=${entryEval.reason ?? ''}\n`,
        );
        return { accepted: false, reason: msg };
      }

      const msg = `EntryFilter ABORT [${entryEval.filterName}]: ${entryEval.reason ?? ''}`;
      const R = '\x1b[0m',
        B = '\x1b[1m',
        RED = '\x1b[31m',
        DIM = '\x1b[2m';
      const dirArrow = direction === 'SHORT' ? '▼' : '▲';
      process.stdout.write(
        `${RED}┌─ 🚫 ENTRY FILTER ABORT ──────────────────────────────────────┐${R}\n` +
          `${RED}|${R}  ${B}${symbol}${R}  ${dirArrow} ${direction}  ${DIM}filtro: ${entryEval.filterName}${R}\n` +
          `${RED}|${R}  ${entryEval.reason ?? ''}\n` +
          `${RED}└───────────────────────────────────────────────────────────────┘${R}\n`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:ENTRY_FILTER_ABORT sym=${symbol} dir=${direction} filter=${entryEval.filterName} reason=${entryEval.reason}\n`,
      );
      return { accepted: false, reason: msg };
    }

    // 6. Ejecutar entrada — lock optimista ANTES de llamar a Binance
    // Si execute() lanza (ej. entryPrice=0 → SL/TP fallan), el estado queda `open: true`
    // para evitar que una segunda señal entre antes de que el reconciler confirme.
    // El reconciler actualizará capital-state.json; acá dejamos el lock hasta confirmar.
    const tradeId = entryMeta?.tradeId ?? generateTradeId(symbol, direction);
    const entryTrigger = entryMeta?.trigger ?? '15M';
    this.state[symbol] = { open: true, direction, pendingLimit: true };
    this.persistState();

    const entryLine = `ALERT:COLIBRI:ENTRY_APPROVED sym=${symbol} dir=${direction} score=${filter.score} conviction=${filter.conviction} capital=${effectiveCapital.toFixed(2)} leverage=${params.leverage}x`;
    process.stdout.write(`${entryLine}\n`);
    this.appendSignalLog(entryLine);

    try {
      const result = await this.executor.executeLimitEntry(symbol, {
        type: 'LIMIT',
        side: direction,
        capital: effectiveCapital,
        leverage: params.leverage,
        sl_pct: params.sl_pct,
        tp_pct: params.tp_pct,
        monitor_params: {
          ob_high: null,
          ob_low: null,
          choch_level: null,
          rsi_entry: signal.rsi15m,
        },
      });

      // 6. Actualizar estado
      const entryPrice =
        parseFloat((result.fill as any).avgPrice) ||
        parseFloat(result.fill.price as unknown as string) ||
        result.tpPrice / (1 + params.tp_pct / 100);
      const pos: ColibriPosition = {
        open: true,
        direction,
        entry: entryPrice,
        tp: result.tpPrice,
        sl: result.slPrice,
        qty: result.fill.qty,
        slAlgoId: result.slAlgoId,
        tpAlgoId: result.tpAlgoId,
        openTs: new Date().toISOString(),
        score: filter.score,
        conviction: filter.conviction,
        reason: filter.reason,
        trade_id: tradeId,
        entry_trigger: entryTrigger,
        rsi_entry: signal.rsi15m,
        rsi_1h_entry: signal.rsi1h,
        vol_entry: signal.volRatio,
        mecha_entry: signal.mechaPct,
        btc_bias: signal.btcBias,
        hour_utc: signal.hourUTC,
        funding_entry: signal.funding,
        bb_pct_entry: signal.bb_pct,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        ob_ratio_entry: signal.obRatio,
      };
      this.state[symbol] = pos;
      this.persistState();
      this.appendEvent(tradeId, 'ENTRY_EXECUTED', {
        symbol, direction, entry: entryPrice, tp: result.tpPrice,
        sl: result.slPrice, trigger: entryTrigger, score: filter.score,
        conviction: filter.conviction,
      });

      // Registrar en capital central
      this.capitalState.onOpen('colibri', {
        symbol,
        model: 'COLIBRI',
        direction,
        entry_price: entryPrice,
        qty: result.fill.qty,
        leverage: params.leverage,
        sl_algo_id: result.slAlgoId,
        tp_algo_id: result.tpAlgoId,
      });

      // 7. Activar TpWatcher + PressureMonitor
      this.tpWatcher.start({
        symbol,
        side: direction,
        entry: pos.entry!,
        tp: pos.tp!,
        qty: pos.qty!,
        slAlgoId: pos.slAlgoId!,
        tpAlgoId: pos.tpAlgoId!,
        leverage: params.leverage,
        fixedCallback: params.ts_callback,
        suppressTpZone: true,
        suppressCascadeTs: true,
        beEntryTriggerPct: 5.0,
        onClose: (exitPrice, outcome) =>
          this.onClose(symbol, exitPrice, outcome),
        onBeSet: (newSlAlgoId) => this.onTpWatcherBeSet(symbol, newSlAlgoId),
      });
      void this.pressureMonitor.start({
        symbol,
        direction,
        entryPrice: pos.entry!,
        tradeId: pos.trade_id,
        onExit: (reason) => this.onPressureExit(symbol, reason),
        onProfitLock: (floorPrice) =>
          this.onPressureProfitLock(symbol, floorPrice),
        profitLockTriggerPct: params.profit_lock_trigger_pct,
        profitLockFloorPct: params.profit_lock_floor_pct,
      });
      this.rsiTrendWatcher.start({
        symbol,
        direction,
        rsiEntry: pos.rsi_entry!,
        onExit: (reason) => this.onPressureExit(symbol, reason),
      });

      const R = '\x1b[0m',
        B = '\x1b[1m',
        GREEN = '\x1b[32m',
        DIM = '\x1b[2m';
      const W = 62,
        sep = '─'.repeat(W);
      const dirIcon = direction === 'LONG' ? '▲' : '▼';
      const entryBox = [
        `${GREEN}┌─ ✅ ENTRADA EJECUTADA ${'─'.repeat(W - 20)}┐${R}`,
        `${GREEN}|${R}  ${B}${symbol}${R}  ${GREEN}${dirIcon} ${direction}${R}  entry=${B}${pos.entry?.toFixed(4)}${R}  tp=${GREEN}${pos.tp?.toFixed(4)}${R}  sl=\x1b[31m${pos.sl?.toFixed(4)}${R}`,
        `${GREEN}|${R}  ${DIM}RSI15m ${signal.rsi15m.toFixed(1)}  RSI1h ${signal.rsi1h.toFixed(1)}  fund ${(signal.funding * 100).toFixed(4)}%  score=${filter.score} conviction=${filter.conviction}${R}`,
        `${GREEN}└${sep}┘${R}`,
        `${DIM}  ALERT:COLIBRI:ENTRY sym=${symbol} dir=${direction} entry=${pos.entry?.toFixed(4)} tp=${pos.tp?.toFixed(4)} sl=${pos.sl?.toFixed(4)} score=${filter.score} conviction=${filter.conviction}${R}`,
      ].join('\n');
      process.stdout.write(entryBox + '\n');

      return { accepted: true, reason: filter.reason };
    } catch (err: unknown) {
      const msg = (err as Error).message;
      process.stdout.write(
        `ALERT:COLIBRI:TRADE_ERROR sym=${symbol} error=${msg}\n`,
      );
      this.logger.error(`Error ejecutando entrada ${symbol}: ${msg}`);

      // Esperar antes de verificar — si el MARKET entró pero devolvió HTML,
      // la posición puede tardar en aparecer en getOpenPositions().
      await new Promise((r) => setTimeout(r, 2000));

      // Verificar si la posición realmente existe en Binance antes de liberar el lock.
      // Si existe → mantener lock (el reconciler completará el estado en el próximo ciclo).
      // Si no existe → liberar lock para que futuras señales puedan entrar.
      try {
        const positions = await this.executor.getOpenPositions();
        const hasPos = positions.some(
          (p) => p.symbol === symbol && Math.abs(p.positionAmt) > 0,
        );
        if (!hasPos) {
          this.state[symbol] = { open: false };
          this.persistState();
          this.logger.warn(
            `[${symbol}] Error en execute + sin posición en Binance — lock liberado`,
          );
        } else {
          // Posición huérfana: entró pero SL/TP no se colocaron. Recuperar e intentar protegerla.
          const livePos = positions.find(
            (p) => p.symbol === symbol && Math.abs(p.positionAmt) > 0,
          )!;
          const entryPrice = livePos.entryPrice;
          const qty = Math.abs(livePos.positionAmt);
          const side: 'SHORT' | 'LONG' =
            livePos.positionAmt < 0 ? 'SHORT' : 'LONG';
          const slPct = params.sl_pct / 100;
          const tpPct = params.tp_pct / 100;
          const slPrice =
            side === 'SHORT'
              ? parseFloat((entryPrice * (1 + slPct)).toFixed(4))
              : parseFloat((entryPrice * (1 - slPct)).toFixed(4));
          const tpPrice =
            side === 'SHORT'
              ? parseFloat((entryPrice * (1 - tpPct)).toFixed(4))
              : parseFloat((entryPrice * (1 + tpPct)).toFixed(4));

          this.logger.warn(
            `[${symbol}] Posición huérfana detectada — intentando colocar SL=${slPrice} TP=${tpPrice}`,
          );
          try {
            const slAlgoId = await this.executor.placeAlgoSL(
              symbol,
              side,
              qty,
              slPrice,
            );
            const tpAlgoId = await this.executor.placeAlgoTP(
              symbol,
              side,
              qty,
              tpPrice,
            );
            const pos: ColibriPosition = {
              open: true,
              direction: side,
              entry: entryPrice,
              tp: tpPrice,
              sl: slPrice,
              qty,
              slAlgoId,
              tpAlgoId,
              openTs: new Date().toISOString(),
              score: filter.score,
              conviction: filter.conviction,
              reason: filter.reason,
              rsi_entry: signal.rsi15m,
              rsi_1h_entry: signal.rsi1h,
              vol_entry: signal.volRatio,
              mecha_entry: signal.mechaPct,
              btc_bias: signal.btcBias,
              hour_utc: signal.hourUTC,
              funding_entry: signal.funding,
              bb_pct_entry: signal.bb_pct,
              // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
              ob_ratio_entry: signal.obRatio,
            };
            this.state[symbol] = pos;
            this.persistState();
            this.tpWatcher.start({
              symbol,
              side,
              entry: entryPrice,
              tp: tpPrice,
              qty,
              slAlgoId,
              tpAlgoId,
              leverage: params.leverage,
              fixedCallback: params.ts_callback,
              suppressTpZone: true,
              suppressCascadeTs: true,
              beEntryTriggerPct: 5.0,
              onClose: (exitPrice, outcome) =>
                this.onClose(symbol, exitPrice, outcome),
              onBeSet: (newSlAlgoId) =>
                this.onTpWatcherBeSet(symbol, newSlAlgoId),
            });
            void this.pressureMonitor.start({
              symbol,
              direction: side,
              entryPrice,
              tradeId: pos.trade_id,
              onExit: (reason) => this.onPressureExit(symbol, reason),
              onProfitLock: (floorPrice) =>
                this.onPressureProfitLock(symbol, floorPrice),
              profitLockTriggerPct: params.profit_lock_trigger_pct,
              profitLockFloorPct: params.profit_lock_floor_pct,
            });
            this.rsiTrendWatcher.start({
              symbol,
              direction: side,
              rsiEntry: signal.rsi15m,
              onExit: (reason) => this.onPressureExit(symbol, reason),
            });
            process.stdout.write(
              `ALERT:COLIBRI:ORPHAN_RECOVERED sym=${symbol} dir=${side} entry=${entryPrice} sl=${slPrice} tp=${tpPrice}\n`,
            );
          } catch (slTpErr: unknown) {
            this.logger.error(
              `[${symbol}] No se pudo colocar SL/TP en posición huérfana: ${(slTpErr as Error).message}`,
            );
            // Registrar en capital-state aunque no haya SL/TP — la posición existe en Binance
            // y el reconciler necesita saber que está en uso para no alertar discrepancia.
            this.capitalState.onOpen('colibri', {
              symbol,
              model: 'COLIBRI',
              direction: side,
              entry_price: entryPrice,
              qty,
              leverage: params.leverage,
              sl_algo_id: 0,
              tp_algo_id: 0,
            });
            const _R = '\x1b[0m',
              _B = '\x1b[1m',
              _RED = '\x1b[31m',
              _DIM = '\x1b[2m';
            process.stdout.write(
              `${_RED}╔═ 🔴 COLIBRÍ ORPHAN UNPROTECTED ══════════════════╗${_R}\n` +
                `${_RED}║${_R}  ${_B}${symbol}${_R}  entry=${entryPrice}  SL/TP fallaron\n` +
                `${_RED}║${_R}  ${_RED}${_B}INTERVENCIÓN MANUAL URGENTE${_R}\n` +
                `${_RED}╚══════════════════════════════════════════════════╝${_R}\n` +
                `${_DIM}  ALERT:COLIBRI:ORPHAN_UNPROTECTED sym=${symbol} entry=${entryPrice}${_R}\n`,
            );
          }
        }
      } catch {
        // Si getOpenPositions también falla (Binance caído), mantener lock por seguridad
        this.logger.warn(
          `[${symbol}] No se pudo verificar posición post-error — lock mantenido por seguridad`,
        );
      }

      return { accepted: false, reason: `Error de ejecución: ${msg}` };
    }
  }

  // ─── Pending queue worker ─────────────────────────────────────────────────────

  private async processPendingQueue(): Promise<void> {
    if (this.pendingSignals.size === 0) return;

    // Evaluar todos los símbolos en paralelo — evita latencia acumulada con N símbolos
    const entries = Array.from(this.pendingSignals.entries());
    await Promise.allSettled(
      entries.map(([symbol, pending]) => this.evalPending(symbol, pending)),
    );
  }

  private async evalPending(
    symbol: string,
    pending: PendingSignal,
  ): Promise<void> {
    // 1. Expiró el tiempo de espera
    if (Date.now() > pending.expiresAt) {
      this.pendingSignals.delete(symbol);
      this.persistPending();
      this.logger.log(`[${symbol}] Pending expirado — señal descartada`);
      process.stdout.write(
        `ALERT:COLIBRI:PENDING_EXPIRED sym=${symbol} dir=${pending.direction}\n`,
      );
      return;
    }

    // 2. Ya hay posición abierta — descartar
    if (this.state[symbol]?.open) {
      this.pendingSignals.delete(symbol);
      this.persistPending();
      return;
    }

    // 3. Forzar refresh del buffer RSI antes de re-evaluar (evita datos stale en pending)
    await this.entryFilters.warmup(symbol);

    // 4. Actualizar HH (SHORT) o LL (LONG) con el precio actual del buffer RSI
    //    runningExtreme es la referencia real para STALE_ADVERSE — si el precio supera
    //    el pico de la vela de pump, el impulso sigue activo y la tesis es inválida.
    const currentClose = this.rsiPatternFilter.getCurrentClose(symbol);
    if (currentClose !== null) {
      if (
        pending.direction === 'SHORT' &&
        currentClose > pending.runningExtreme
      ) {
        pending.runningExtreme = currentClose;
      } else if (
        pending.direction === 'LONG' &&
        currentClose < pending.runningExtreme
      ) {
        pending.runningExtreme = currentClose;
      }
    }

    // 5. Re-evaluar filtros — stale adverso usa runningExtreme (HH/LL dinámico)
    const currentEval = await this.entryFilters.evaluate(
      symbol,
      pending.direction,
      {
        score: pending.filterScore,
        threshold: pending.filterThreshold,
        signalPrice: pending.runningExtreme,
        originalSignalPrice: pending.originalSignalPrice,
      },
    );

    if (!currentEval.pass) {
      const isStale = currentEval.reason?.includes('stale') ?? false;
      if (isStale) {
        // Precio ya se escapó del peak RSI — señal muerta, requiere nueva señal BB+SMC
        this.pendingSignals.delete(symbol);
        this.persistPending();
        this.logger.log(
          `[${symbol}] Pending: señal STALE — requiere nueva señal BB+SMC`,
        );
        process.stdout.write(
          `ALERT:COLIBRI:PENDING_ABORTED sym=${symbol} dir=${pending.direction} filter=${currentEval.filterName} reason=stale\n`,
        );
        return;
      }

      // 4b. Acelerador 5m: 15m aún no confirmó, pero si RSI 5m gira → entrar anticipado
      const dec5m = await this.rsiPatternFilter.check5mDecline(
        symbol,
        pending.direction,
      );

      // Timestamp ART para los logs de pending
      const tsArt = new Date(Date.now() - 3 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 16)
        .replace('T', ' ');

      // Vol adaptativo: si la señal 15m fue débil en volumen (<0.7x), exigir
      // mayor confirmación en 5m (1.0x en lugar de 0.7x) — señal floja necesita
      // presión real de vendedores/compradores en la continuación
      const vol15m = pending.signal.volRatio;
      const minVol5m = vol15m < 0.7 ? 1.0 : vol15m < 1.0 ? 0.85 : 0.7;
      const volOk5m = dec5m.volRatio >= minVol5m;

      const G = '\x1b[32m',
        Y = '\x1b[33m',
        R = '\x1b[0m',
        B = '\x1b[1m',
        DIM = '\x1b[2m',
        RED = '\x1b[31m';

      const dirLbl = pending.direction === 'SHORT' ? '▼ SHORT' : '▲ LONG';

      if (dec5m.confirmed && volOk5m) {
        // ✅ RSI 5m confirmó Y volumen suficiente → ejecutar
        const pathDesc =
          dec5m.path === 'B'
            ? 'fresca >2pts — anticipado'
            : '3 cerradas consecutivas';
        const rsiCheck =
          pending.direction === 'SHORT'
            ? `${dec5m.rsi3}→${dec5m.rsi2}→${dec5m.rsi1} (↓ giro ✓)`
            : `${dec5m.rsi3}→${dec5m.rsi2}→${dec5m.rsi1} (↑ giro ✓)`;
        process.stdout.write(
          `${G}┌─ ⚡ 5M CONFIRMADO [${dec5m.path}] ── ${tsArt} ART ─────────────────┐${R}\n` +
            `${G}|${R}  ${B}${symbol}${R}  ${dirLbl}  ${DIM}señalPrice=${pending.signalPrice.toFixed(4)}${R}\n` +
            `${G}|${R}  RSI 5m:  ${G}${rsiCheck}${R}  gap=${dec5m.freshGap}\n` +
            `${G}|${R}  Vol 5m:  ${G}${dec5m.volRatio.toFixed(2)}x ✓${R}${DIM} (umbral ${minVol5m.toFixed(1)}x | vol15m=${vol15m.toFixed(2)}x)${R}\n` +
            `${G}|${R}  BB5m: ${dec5m.bbPct5m.toFixed(2)}  BTC RSI5m: ${dec5m.btcRsi5m.toFixed(1)}  ${DIM}path=${pathDesc}${R}\n` +
            `${G}|${R}  ${G}${B}✅ Giro confirmado — ejecutando señal${R}\n` +
            `${G}└───────────────────────────────────────────────────────────┘${R}\n`,
        );
        process.stdout.write(
          `ALERT:COLIBRI:PENDING_5M_ACCEL sym=${symbol} dir=${pending.direction} rsi5m=${dec5m.rsi3.toFixed(1)}-${dec5m.rsi2.toFixed(1)}-${dec5m.rsi1.toFixed(1)} vol5m=${dec5m.volRatio.toFixed(2)}x\n`,
        );
        // Ejecutar con trigger 5M_A o 5M_B según el camino confirmado
        this.pendingSignals.delete(symbol);
        this.persistPending();
        this.executionCooldown.set(symbol, Date.now() + this.EXECUTION_COOLDOWN_MS);
        void this.onSignal(pending.signal, true, {
          tradeId: pending.tradeId,
          trigger: dec5m.path === 'B' ? '5M_B' : '5M_A',
        });
        this.append5mSnapshot(
          symbol,
          pending.direction,
          pending.signalPrice,
          pending.pendingId,
          dec5m,
          true,
        );
        return; // ya ejecutado — no caer al section 5 del final
      } else if (dec5m.confirmed && !volOk5m) {
        // ⚠️ RSI 5m confirmó pero vol 5m insuficiente para señal 15m débil → no ejecutar
        process.stdout.write(
          `${Y}┌─ ⏳ 5M PENDIENTE — vol insuficiente ── ${tsArt} ART ──────────────┐${R}\n` +
            `${Y}|${R}  ${B}${symbol}${R}  ${dirLbl}  ${DIM}señalPrice=${pending.signalPrice.toFixed(4)}${R}\n` +
            `${Y}|${R}  RSI 5m:  ${G}✓ giro confirmado${R}  (${dec5m.rsi3}→${dec5m.rsi2}→${dec5m.rsi1})\n` +
            `${Y}|${R}  Vol 5m:  ${RED}${dec5m.volRatio.toFixed(2)}x ✗${R}${DIM} necesita ${minVol5m.toFixed(1)}x (vol15m=${vol15m.toFixed(2)}x < 0.70x → umbral elevado)${R}\n` +
            `${Y}|${R}  BB5m: ${dec5m.bbPct5m.toFixed(2)}  BTC RSI5m: ${dec5m.btcRsi5m.toFixed(1)}\n` +
            `${Y}|${R}  ${Y}⏳ Esperando volumen real de continuación — reintento en 60s${R}\n` +
            `${Y}└───────────────────────────────────────────────────────────┘${R}\n`,
        );
        process.stdout.write(
          `ALERT:COLIBRI:PENDING sym=${symbol} dir=${pending.direction} reason=vol5m_insuficiente vol5m=${dec5m.volRatio.toFixed(2)}x umbral=${minVol5m.toFixed(1)}x vol15m=${vol15m.toFixed(2)}x\n`,
        );
        this.append5mSnapshot(
          symbol,
          pending.direction,
          pending.signalPrice,
          pending.pendingId,
          dec5m,
          false,
        );
        return;
      } else {
        // ⏳ RSI 5m aún no confirma — mostrar estado y mantener en cola
        const rsiState =
          pending.direction === 'SHORT'
            ? `${dec5m.rsi3}→${dec5m.rsi2}→${dec5m.rsi1} (sin giro)`
            : `${dec5m.rsi3}→${dec5m.rsi2}→${dec5m.rsi1} (sin giro)`;
        const volMark = volOk5m
          ? `${G}${dec5m.volRatio.toFixed(2)}x ✓${R}`
          : `${RED}${dec5m.volRatio.toFixed(2)}x ✗${R}`;
        process.stdout.write(
          `${Y}┌─ ⏳ 5M PENDIENTE ── ${tsArt} ART ─────────────────────────────────┐${R}\n` +
            `${Y}|${R}  ${B}${symbol}${R}  ${dirLbl}  ${DIM}señalPrice=${pending.signalPrice.toFixed(4)}${R}\n` +
            `${Y}|${R}  RSI 5m:  ${RED}✗ sin giro claro${R}  ${DIM}${rsiState}  gap=${dec5m.freshGap}${R}\n` +
            `${Y}|${R}  Vol 5m:  ${volMark}${DIM} (umbral ${minVol5m.toFixed(1)}x | vol15m=${vol15m.toFixed(2)}x)${R}\n` +
            `${Y}|${R}  BB5m: ${dec5m.bbPct5m.toFixed(2)}  BTC RSI5m: ${dec5m.btcRsi5m.toFixed(1)}\n` +
            `${Y}|${R}  ${Y}⏳ Esperando confirmación — reintento en 60s${R}\n` +
            `${Y}└───────────────────────────────────────────────────────────┘${R}\n`,
        );
        process.stdout.write(
          `ALERT:COLIBRI:PENDING sym=${symbol} dir=${pending.direction} reason=rsi5m_sin_giro rsi5m=${dec5m.rsi3.toFixed(1)}-${dec5m.rsi2.toFixed(1)}-${dec5m.rsi1.toFixed(1)} vol5m=${dec5m.volRatio.toFixed(2)}x\n`,
        );
        this.append5mSnapshot(
          symbol,
          pending.direction,
          pending.signalPrice,
          pending.pendingId,
          dec5m,
          false,
        );
        return;
      }
    }

    // 5. RSI confirmó (15m o acelerador 5m) — ejecutar señal completa
    this.pendingSignals.delete(symbol);
    this.persistPending();
    this.executionCooldown.set(symbol, Date.now() + this.EXECUTION_COOLDOWN_MS);
    this.logger.log(`[${symbol}] Pending: RSI confirmó — ejecutando señal`);
    process.stdout.write(
      `ALERT:COLIBRI:PENDING_EXECUTE sym=${symbol} dir=${pending.direction}\n`,
    );
    // Pasar tradeId preservado del pending y el trigger real (15M si confirmó por RSI pattern)
    void this.onSignal(pending.signal, true, {
      tradeId: pending.tradeId,
      trigger: '15M',
    });
  }

  // ─── Cierre de posición (callback de TpWatcher) ──────────────────────────────

  private async onClose(
    symbol: string,
    exitPrice: number,
    outcome:
      | 'TP_HIT'
      | 'SL_HIT'
      | 'SL_BE_HIT'
      | 'PROFIT_LOCK_HIT'
      | 'MANUAL'
      | 'PRESSURE_EXIT',
  ): Promise<void> {
    const pos = this.state[symbol];
    if (!pos?.open) return;

    // Cancelar la orden contraria a la que disparó el cierre — evita que quede activa
    // sobre una posición nueva si el símbolo vuelve a entrar antes de que Binance la expire.
    const toCancel: number[] = [];
    if (outcome === 'TP_HIT' && pos.slAlgoId) toCancel.push(pos.slAlgoId);
    if (
      (outcome === 'SL_HIT' ||
        outcome === 'SL_BE_HIT' ||
        outcome === 'PROFIT_LOCK_HIT') &&
      pos.tpAlgoId
    )
      toCancel.push(pos.tpAlgoId);
    if (outcome === 'PRESSURE_EXIT' || outcome === 'MANUAL') {
      if (pos.slAlgoId) toCancel.push(pos.slAlgoId);
      if (pos.tpAlgoId) toCancel.push(pos.tpAlgoId);
    }
    await Promise.allSettled(
      toCancel.map((id) => this.executor.cancelAlgoOrder(symbol, id)),
    );

    // Limpiar estado inmediatamente para evitar re-entradas mientras el fetch corre
    this.state[symbol] = { open: false };
    this.persistState();
    this.pressureMonitor.stop(symbol, outcome);
    this.rsiTrendWatcher.stop(symbol);

    // PnL estimado como fallback (sin fees, usa precio recibido del tp-watcher)
    let realExitPrice = exitPrice;
    let pnl =
      pos.direction === 'SHORT'
        ? (pos.entry! - exitPrice) * pos.qty!
        : (exitPrice - pos.entry!) * pos.qty!;
    let fees = 0;

    // Enriquecer con datos reales de Binance (precio de fill real + fees incluidas).
    // Reintenta hasta 3 veces con 1.5s de espera — Binance puede tardar en procesar el fill.
    let pnlSource: 'binance' | 'estimated' = 'estimated';
    if (pos.openTs) {
      const startTime = new Date(pos.openTs).getTime();
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await new Promise((r) => setTimeout(r, 1500));
          const result = await this.executor.getTradeResult(symbol, startTime);
          if (result) {
            realExitPrice = result.exitPrice;
            pnl = result.netPnl;
            fees = result.fees;
            pnlSource = 'binance';
            break;
          }
          this.logger.warn(
            `onClose [${symbol}] intento ${attempt}/3: getTradeResult sin trades — reintentando`,
          );
        } catch (e: unknown) {
          this.logger.warn(
            `onClose [${symbol}] intento ${attempt}/3 error: ${(e as Error).message}`,
          );
        }
      }
      if (pnlSource === 'estimated') {
        process.stdout.write(
          `ALERT:COLIBRI:PNL_ESTIMATED sym=${symbol} — Binance no devolvió fills tras 3 intentos. pnl estimado=${pnl.toFixed(2)}\n`,
        );
      }
    }

    const closeLine = `ALERT:COLIBRI:${outcome} sym=${symbol} dir=${pos.direction} entry=${pos.entry?.toFixed(4)} exit=${realExitPrice.toFixed(4)} pnl=${pnl.toFixed(2)} fees=${fees.toFixed(4)} src=${pnlSource}`;

    if (outcome === 'PRESSURE_EXIT') {
      const netPnl = pnl - fees;
      const arrow = netPnl >= 0 ? '▲' : '▼';
      const sign = netPnl >= 0 ? '+' : '';
      process.stdout.write(
        `┌─ 💨 PRESSURE EXIT ────────────────────────────────┐\n` +
          `|  ${symbol}  ${pos.direction}  entry=${pos.entry?.toFixed(4)}  exit=${realExitPrice.toFixed(4)}\n` +
          `|  ${arrow} net=${sign}${netPnl.toFixed(2)}  (pnl=${pnl.toFixed(2)}  fees=${fees.toFixed(4)})  src=${pnlSource}\n` +
          `└───────────────────────────────────────────────────┘\n`,
      );
    }

    process.stdout.write(`${closeLine}\n`);
    this.appendSignalLog(closeLine);

    try {
      this.capitalState.onClose('colibri', symbol, pnl - fees, outcome);
    } catch (e: unknown) {
      this.logger.error(
        `onClose: capitalState.onClose falló para ${symbol}: ${(e as Error).message}`,
      );
      process.stdout.write(
        `ALERT:TRADE_ERROR: capitalState.onClose ${symbol} ${outcome} — capital no actualizado\n`,
      );
    }
    this.appendLiveOp(
      symbol,
      pos,
      realExitPrice,
      pnl,
      fees,
      pnlSource,
      outcome,
    );
  }

  private append5mSnapshot(
    symbol: string,
    direction: 'SHORT' | 'LONG',
    signalPrice: number,
    pendingId: string,
    dec: {
      path: 'A' | 'B' | null;
      rsi3: number;
      rsi2: number;
      rsi1: number;
      rsiFresh: number;
      freshGap: number;
      volRatio: number;
      bbPct5m: number;
      btcRsi5m: number;
    },
    confirmed: boolean,
  ): void {
    try {
      const date = new Date().toISOString().slice(0, 10);
      const dayDir = path.join(SNAPSHOTS_5M_DIR, date);
      if (!fs.existsSync(dayDir)) fs.mkdirSync(dayDir, { recursive: true });
      const filePath = path.join(dayDir, `${symbol}.jsonl`);
      const entry =
        JSON.stringify({
          ts: new Date().toISOString(),
          pendingId,
          sym: symbol,
          dir: direction,
          signalPrice,
          path: dec.path,
          rsi3: dec.rsi3,
          rsi2: dec.rsi2,
          rsi1: dec.rsi1,
          rsiFresh: dec.rsiFresh,
          peakRsi5m: +Math.max(dec.rsi3, dec.rsi2).toFixed(1),
          freshGap: dec.freshGap,
          volRatio: dec.volRatio,
          bbPct5m: dec.bbPct5m,
          btcRsi5m: dec.btcRsi5m,
          confirmed,
        }) + '\n';
      fs.appendFileSync(filePath, entry);
    } catch (e) {
      this.logger.warn(
        `[5m-snapshot] Error guardando: ${(e as Error).message}`,
      );
    }
  }

  private appendLiveOp(
    symbol: string,
    pos: ColibriPosition,
    exitPrice: number,
    pnl: number,
    fees: number,
    pnlSource: 'binance' | 'estimated',
    outcome:
      | 'TP_HIT'
      | 'SL_HIT'
      | 'SL_BE_HIT'
      | 'PROFIT_LOCK_HIT'
      | 'MANUAL'
      | 'RECONCILER'
      | 'PRESSURE_EXIT',
  ): void {
    try {
      if (!fs.existsSync(COLIBRI_OPS_DIR))
        fs.mkdirSync(COLIBRI_OPS_DIR, { recursive: true });
      const date = new Date().toISOString().slice(0, 10);
      const filePath = path.join(COLIBRI_OPS_DIR, `${date}.json`);
      const trades = fs.existsSync(filePath)
        ? (JSON.parse(fs.readFileSync(filePath, 'utf-8')) as object[])
        : [];
      const exitMeta = outcomeToExitMeta(outcome, pos._exit_source_override);
      const netPnl = parseFloat((pnl - fees).toFixed(2));
      trades.push({
        // ── Trazabilidad (Bloques 1-3) ──────────────────────────────
        trade_id: pos.trade_id,
        entry_trigger: pos.entry_trigger,
        exit_source: exitMeta.exit_source,
        exit_class: exitMeta.exit_class,
        // ── Ciclo de vida ────────────────────────────────────────────
        ts_open: pos.openTs,
        ts_close: new Date().toISOString(),
        symbol,
        direction: pos.direction,
        entry: pos.entry,
        exit: parseFloat(exitPrice.toFixed(6)),
        tp: pos.tp,
        sl: pos.sl,
        qty: pos.qty,
        pnl_usd: parseFloat(pnl.toFixed(2)),
        pnl_net_usd: netPnl,
        fees_usd: fees > 0 ? parseFloat(fees.toFixed(4)) : undefined,
        pnl_source: pnlSource,
        outcome,
        // ── Scoring ──────────────────────────────────────────────────
        score: pos.score,
        conviction: pos.conviction,
        // ── Momentum al momento de entrada ───────────────────────────
        rsi_entry: pos.rsi_entry,
        rsi_1h_entry: pos.rsi_1h_entry ?? null,
        vol_entry: pos.vol_entry ? parseFloat(pos.vol_entry.toFixed(2)) : null,
        mecha_entry: pos.mecha_entry
          ? parseFloat(pos.mecha_entry.toFixed(1))
          : null,
        btc_bias: pos.btc_bias,
        hour_utc: pos.hour_utc,
        funding_entry:
          pos.funding_entry != null
            ? parseFloat(pos.funding_entry.toFixed(4))
            : null,
        bb_pct_entry:
          pos.bb_pct_entry != null
            ? parseFloat(pos.bb_pct_entry.toFixed(3))
            : null,
      });
      fs.writeFileSync(filePath, JSON.stringify(trades, null, 2));
      // Evento de cierre en events log (Bloque 5)
      if (pos.trade_id) {
        this.appendEvent(pos.trade_id, 'TRADE_CLOSED', {
          symbol, direction: pos.direction, outcome,
          exit_source: exitMeta.exit_source, exit_class: exitMeta.exit_class,
          pnl_net_usd: netPnl, pnl_source: pnlSource,
        });
      }
    } catch (e: unknown) {
      this.logger.error(`appendLiveOp error: ${(e as Error).message}`);
    }
  }

  private appendSignalLog(line: string): void {
    try {
      if (!fs.existsSync(LIVE_OPS_DIR))
        fs.mkdirSync(LIVE_OPS_DIR, { recursive: true });
      const filePath = path.join(LIVE_OPS_DIR, 'signals.log');
      const ts = new Date().toISOString();
      fs.appendFileSync(filePath, `${ts} | ${line}\n`);
    } catch (e: unknown) {
      this.logger.error(`appendSignalLog error: ${(e as Error).message}`);
    }
  }

  // ─── Bloque 5: events log por trade ──────────────────────────────────────────
  // Un JSONL diario con todos los eventos del ciclo de vida de cada operación.
  // Permite reconstruir cualquier trade sin cruzar archivos manualmente.

  private appendEvent(
    tradeId: string,
    event: string,
    data: Record<string, unknown>,
  ): void {
    try {
      const eventsDir = path.join(COLIBRI_OPS_DIR, 'events');
      if (!fs.existsSync(eventsDir))
        fs.mkdirSync(eventsDir, { recursive: true });
      const date = new Date().toISOString().slice(0, 10);
      const filePath = path.join(eventsDir, `${date}.jsonl`);
      const line =
        JSON.stringify({ ts: new Date().toISOString(), trade_id: tradeId, event, ...data }) +
        '\n';
      fs.appendFileSync(filePath, line);
    } catch (e: unknown) {
      this.logger.warn(`appendEvent error: ${(e as Error).message}`);
    }
  }

  // ─── Formato visual de señal ─────────────────────────────────────────────────

  private formatSignalBox(
    symbol: string,
    direction: string,
    scannerScore: number,
    filter: FilterResult,
    signal?: import('./colibri.config').ColibriSignal,
  ): string {
    const R = '\x1b[0m';
    const B = '\x1b[1m';
    const DIM = '\x1b[2m';
    const GREEN = '\x1b[32m';
    const YELLOW = '\x1b[33m';
    const RED = '\x1b[31m';
    const CYAN = '\x1b[36m';

    const fs = filter.score; // score del filtro (no del scanner BB)

    // Colores según decisión
    const decColor =
      filter.decision === 'ENTRAR'
        ? GREEN
        : filter.decision === 'ESPERAR'
          ? YELLOW
          : RED;
    const decIcon =
      filter.decision === 'ENTRAR'
        ? '✅'
        : filter.decision === 'ESPERAR'
          ? '||'
          : 'XX';
    const dirIcon = direction === 'LONG' ? '▲' : '▼';

    // Barra de progreso hacia threshold real del filtro (DOT/NEAR tienen threshold propio)
    const THRESHOLD = filter.threshold ?? 4;
    const BAR_W = 8;
    const filled = Math.min(Math.max(fs, 0), BAR_W);
    const empty = BAR_W - filled;
    const barBody = '█'.repeat(filled) + '░'.repeat(empty);
    const barColor = filter.approved ? GREEN : fs >= THRESHOLD ? YELLOW : RED;
    const bar = `${barColor}[${barBody}]${R}`;
    const ptsLabel = filter.approved
      ? `${GREEN}${B}${fs}/8 ok${R}`
      : `${DIM}${fs}/8 (min ${THRESHOLD})${R}`;

    // Separar checks positivos y negativos del reason
    const parts = filter.reason.split(/\s*[|—]\s*/);
    const pos = parts.filter((p) => p.startsWith('✓')).join('  ');
    const neg = parts.filter((p) => p.startsWith('✗')).join('  ');

    const W = 62;
    const sep = '─'.repeat(W);

    const lines: string[] = [];
    lines.push(`${CYAN}┌─ 🐦 COLIBRI ${'─'.repeat(W - 12)}┐${R}`);
    lines.push(
      `${CYAN}|${R}  ${decColor}${B}${decIcon} ${filter.decision}${R}` +
        `  ${B}${symbol}${R}  ${decColor}${dirIcon} ${direction}${R}` +
        `  ${bar}  ${ptsLabel}  ${decColor}${filter.conviction}${R}`,
    );
    if (signal) {
      const entryStr = signal.entry.toFixed(4);
      const slStr = signal.sl.toFixed(4);
      const tpStr = signal.tp.toFixed(4);
      const fundingStr = (signal.funding * 100).toFixed(4) + '%';
      const rsiStr = `RSI15m ${signal.rsi15m.toFixed(1)}  RSI1h ${signal.rsi1h.toFixed(1)}`;
      lines.push(
        `${CYAN}|${R}  ${DIM}entry ${B}${entryStr}${R}${DIM}  SL ${slStr}  TP ${tpStr}  fund ${fundingStr}  ${rsiStr}${R}`,
      );
    }
    if (pos) lines.push(`${CYAN}|${R}  ${GREEN}${pos}${R}`);
    if (neg) {
      const faltanPts = Math.max(0, THRESHOLD - fs);
      const faltanStr =
        faltanPts > 0
          ? `  ${DIM}— faltan ${faltanPts} pt${faltanPts > 1 ? 's' : ''}${R}`
          : '';
      lines.push(`${CYAN}|${R}  ${RED}${neg}${R}${faltanStr}`);
    }
    lines.push(`${CYAN}└${sep}┘${R}`);

    // Línea máquina (sin ANSI) — compatible con grep y monitor
    lines.push(
      `${DIM}  ALERT:COLIBRI:SIGNAL sym=${symbol} dir=${direction}` +
        ` bbScore=${scannerScore} filterScore=${fs} filter=${filter.decision} conviction=${filter.conviction}${R}`,
    );

    return lines.join('\n');
  }

  // ─── Salida por presión adversa (callback de PressureMonitor) ───────────────

  private onTpWatcherBeSet(symbol: string, newSlAlgoId: number): void {
    const pos = this.state[symbol];
    if (!pos?.open) return;
    this.state[symbol] = { ...pos, slAlgoId: newSlAlgoId };
    this.persistState();
  }

  private onPressureProfitLock(symbol: string, floorPrice: number): void {
    const pos = this.state[symbol];
    if (!pos?.open || !pos.slAlgoId) return;

    const oldSlAlgoId = pos.slAlgoId;
    void (async () => {
      try {
        await this.executor.cancelAlgoOrder(symbol, oldSlAlgoId);

        // Re-verificar que la posición sigue abierta después del cancel.
        // El reconciler puede haberla marcado cerrada mientras esperábamos,
        // y colocar el SL en ese caso dispararía -2021 (no position).
        if (!this.state[symbol]?.open) {
          this.logger.debug(
            `[${symbol}] profit_lock: posición ya cerrada antes de colocar floor SL — abortando`,
          );
          return;
        }

        const newSlAlgoId = await this.executor.placeAlgoSL(
          symbol,
          pos.direction!,
          pos.qty!,
          floorPrice,
        );
        this.state[symbol] = { ...pos, slAlgoId: newSlAlgoId, sl: floorPrice };
        this.persistState();

        const G = '\x1b[32m',
          B = '\x1b[1m',
          R = '\x1b[0m',
          DIM = '\x1b[2m';
        process.stdout.write(
          `${G}┌─ 🔒 PROFIT LOCK ─────────────────────────────────┐${R}\n` +
            `${G}|${R}  ${B}${symbol}${R}  ${pos.direction}  entry=${pos.entry?.toFixed(4)}  floorSL=${G}${floorPrice}${R}\n` +
            `${G}|${R}  ${DIM}oldSlAlgoId=${oldSlAlgoId} → newSlAlgoId=${newSlAlgoId}${R}\n` +
            `${G}└───────────────────────────────────────────────────┘${R}\n`,
        );
      } catch (err: unknown) {
        this.logger.warn(
          `[${symbol}] profit_lock falló: ${(err as Error).message}`,
        );
        process.stdout.write(
          `ALERT:COLIBRI:PROFIT_LOCK_ERROR sym=${symbol} error=${(err as Error).message}\n`,
        );
      }
    })();
  }

  private onPressureExit(symbol: string, reason: string): void {
    const pos = this.state[symbol];
    if (!pos?.open) return;
    // Guardar fuente antes de cerrar — distingue pressure_monitor vs rsi_trend_watcher (Bloque 3)
    const exitSource = reason.includes('rsi_trend') ? 'rsi_trend_watcher' : 'pressure_monitor';
    this.state[symbol] = { ...pos, _exit_source_override: exitSource };
    process.stdout.write(
      `ALERT:COLIBRI:PRESSURE_EXIT sym=${symbol} ${reason}\n`,
    );
    void this.executor
      .closeMarket(symbol, pos.direction!, pos.qty!)
      .then(
        (exitPrice) => void this.onClose(symbol, exitPrice, 'PRESSURE_EXIT'),
      )
      .catch((err: unknown) => {
        // closeMarket puede fallar si Binance ya cerró la posición (race con SL/TP)
        // En ese caso el reconciler (cada 2 min) detectará y registrará el cierre real.
        // No emitir TRADE_ERROR para no disparar alertas falsas en este escenario esperado.
        this.logger.warn(
          `[${symbol}] pressure_exit closeMarket falló (posible race con SL/TP): ${(err as Error).message}`,
        );
        process.stdout.write(
          `ALERT:COLIBRI:PRESSURE_EXIT_RACE sym=${symbol} — reconciler lo resolverá\n`,
        );
      });
  }

  // ─── Cierre de emergencia ─────────────────────────────────────────────────────

  async closeEmergency(
    symbol: string,
  ): Promise<{ ok: boolean; message: string }> {
    const pos = this.state[symbol];
    if (!pos?.open) {
      return { ok: false, message: `${symbol} no tiene posición abierta` };
    }

    try {
      const exitPrice = await this.executor.closeMarket(
        symbol,
        pos.direction!,
        pos.qty!,
      );
      this.onClose(symbol, exitPrice, 'MANUAL');
      process.stdout.write(
        `ALERT:COLIBRI:EMERGENCY_CLOSE sym=${symbol} exit=${exitPrice}\n`,
      );
      return {
        ok: true,
        message: `${symbol} cerrado a mercado @ ${exitPrice}`,
      };
    } catch (err: unknown) {
      const msg = (err as Error).message;
      process.stdout.write(
        `ALERT:COLIBRI:TRADE_ERROR sym=${symbol} emergencia error=${msg}\n`,
      );
      return { ok: false, message: msg };
    }
  }
}
