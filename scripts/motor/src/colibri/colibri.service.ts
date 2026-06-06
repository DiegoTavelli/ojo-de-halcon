import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ExecutorService } from '../executor/executor.service';
import { ColibriGuardService } from '../colibri-guard/colibri-guard.service';
import { buildPressureConfig } from '../colibri-guard/services/pressure-config.builder';
import { CapitalStateService } from '../capital/capital-state.service';
import {
  TradeLogService,
  type TradeLogEntry,
} from '../capital/trade-log.service';
import { EntryFilterService } from './entry-filters/entry-filter.service';
import { type MechanismTag } from './entry-filters/entry-filter.interface';
import {
  RsiPatternFilter,
  type RsiPatternMeta,
} from './entry-filters/rsi-pattern.filter';
import { SmcService } from '../smc/smc.service';
import { MarketRegimeService } from '../market-regime/market-regime.service';
import { ColibriRegimeService } from './colibri-regime/colibri-regime.service';
import { isCoherentWithZone } from './colibri-regime/zone-router';
import { ColibribbdualService } from './colibri-bb-dual/colibri-bb-dual.service';
import { SignalContextService } from '../signal-context/signal-context.service';
import { FormingCandleWorkerService } from './forming-candle/forming-candle.worker';
import { buildWorkerConfig } from './forming-candle/forming-candle-config.builder';
import {
  COLIBRI_SYMBOLS,
  type ColibriSignal,
  type ColibriSymbolParams,
  type FilterResult,
} from './colibri.config';
import { applyBbEmaFilter } from './bb-ema-filters';
import { logPositionConfirmed as logIcPosition } from '../ic-matrix/ic-matrix.logger';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** COL-T1ET-20260523-NEARUSDT-LONG-8174 — único por operación, fluye a todos los registros */
function generateTradeId(symbol: string, direction: 'SHORT' | 'LONG'): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = String(Date.now()).slice(-4);
  return `COL-T1ET-${date}-${symbol}-${direction}-${suffix}`;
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

type EntryMeta = RsiPatternMeta;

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
  entry_trigger?: '15M' | '5M_A' | '5M_B' | 'FORMING_15M';
  // Fuente de cierre — para distinguir pressure_monitor vs rsi_trend_watcher (Bloque 3)
  _exit_source_override?: string;
  // Snapshot de momentum al momento de entrada
  rsi_15m_entry?: number;
  rsi_1h_entry?: number;
  vol_entry?: number;
  mecha_entry?: number;
  btc_bias?: string;
  hour_utc?: number;
  funding_entry?: number;
  bb_pct_entry?: number;
  ob_ratio_entry?: number;
  rsi_phase_entry?: string;
  rsi_swing_peak1?: number;
  rsi_swing_pullback?: number;
  rsi_swing_rsi_now?: number;
  score_adj?: number;
  score_effective?: number;
  queue_wait_ms?: number;
  smc_swing_bias?: string;
  smc_nearest_ob_dist?: number;
  smc_nearest_ob_type?: string;
  smc_last_choch_bias?: string;
  // Régimen de mercado al momento de la entrada
  market_regime?: string;
  fng_value?: number | null;
  fng_label?: string | null;
  btc_change_30d?: number | null;
  btc_dominance?: number | null;
  // SL gate — bloquea re-entrada en misma dirección si bb_pct indica tendencia en contra
  sl_gate_active?: boolean;
  sl_gate_direction?: 'SHORT' | 'LONG';
  // SignalContext al momento de entrada — contexto estructural RSI+SMC
  ctx_label?: string;
  ctx_score?: number;
  ctx_oversold_plateau?: boolean;
  ctx_oversold_plateau_candles?: number;
  ctx_choch_1h?: string | null;
  ctx_nearest_bullish_ob_dist?: number | null;
  ctx_rsi1h_delta_3c?: number | null;
  ctx_require_peak2?: boolean;
}

export type ColibriState = Record<string, ColibriPosition>;

interface ColibriParamsFile {
  global: { enabled: boolean; long_enabled?: boolean };
  symbols: Record<string, ColibriSymbolParams>;
}

// ─── Pending queue ───────────────────────────────────────────────────────────

const PENDING_RETRY_MS = 60_000; // re-evaluar cada 60s

// ── Timeouts contextuales ──────────────────────────────────────────────────────
// El timeout inicial se asigna en el enqueue según dirección conocida.
// SHORT sin context especial: 90min (6 velas 15m) — setup rápido o no es el momento.
// LONG: 3h desde el enqueue — la acumulación lleva más tiempo (trough2 + failure swing).
// SHORT requirePeak2: se extiende a 4h en el primer eval, cuando se detecta el contexto.
// Hard cap absoluto: 6h desde enqueuedAt — ninguna señal vive más de eso.
const PENDING_MAX_MS = 3 * 60 * 60_000; // SHORT default — 3h (patrón RSI puede tardar varias horas)
const PENDING_MAX_MS_PEAK2 = 8 * 60 * 60_000; // SHORT requirePeak2 — peak2 puede tardar 4-6h en 15m
const PENDING_MAX_MS_LONG = 6 * 60 * 60_000; // LONG — acumulación lenta, ventana generosa
const PENDING_HARD_CAP_MS = 12 * 60 * 60_000; // límite absoluto — máximo medio día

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
  enqueuedAt: number; // Date.now() al momento del enqueue — para calcular queue_wait_ms
  /**
   * M1_EARLY ya se ejecutó en este ciclo de pending (TP, SL o pressure exit).
   * Bloquea re-activación de M1_EARLY — el momentum de early solo se usa una vez.
   * El pending sigue vivo para que M1/M2/M3 puedan entrar si el patrón evoluciona.
   */
  m1EarlyConsumed?: boolean;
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

// Historial acumulativo de pendings — nunca se pisa, solo se append.
// Cada línea es un evento de resolución: EXPIRED, ENTERED, CANCELLED, HARD_CAP.
const PENDING_HISTORY_DIR = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/live-operations/colibri/pending-history',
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
const TRADES_DIR = path.resolve(COLIBRI_OPS_DIR, 'trades');

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class ColibriService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ColibriService.name);
  private state: ColibriState = {};
  private syncTimer: NodeJS.Timeout | null = null;
  private pendingTimer: NodeJS.Timeout | null = null;
  /** Lock por símbolo: previene doble entrada si receiveIcEntry es llamado concurrentemente */
  private readonly icEntryLock = new Set<string>();

  // Cola de señales esperando confirmación de RSI pattern
  // Un solo pending por símbolo — señal nueva con score ≥ reemplaza; score < hace shutdown
  private pendingSignals = new Map<string, PendingSignal>();
  // Símbolos con FormingCandleWorker activo — evalPending los salta para no
  // re-evaluar RSI mientras el worker tiene el control de entrada.
  // Se limpia en onExpired, onConfirmed y onDeferToM2.
  private workerActiveSymbols = new Set<string>();

  // Cooldown post-ejecución: bloquea re-enqueue 2min después de PENDING_EXECUTE
  // Evita el loop execute → re-enqueue → execute mientras el 15m RSI sigue en abort
  private executionCooldown = new Map<string, number>();
  private readonly EXECUTION_COOLDOWN_MS = 2 * 60 * 1000;

  // Cooldown de señal entrante: rechaza duplicados del scanner dentro de la misma ventana de squeeze.
  // Protege contra restart del scanner que pierda su dedup en memoria.
  // Clave: `${symbol}:${direction}` | Valor: timestamp de la última señal aceptada
  private readonly signalCooldown = new Map<string, number>();
  private readonly SIGNAL_COOLDOWN_MS = 90 * 60 * 1000; // 90 min

  constructor(
    private readonly executor: ExecutorService,
    private readonly colibriGuard: ColibriGuardService,
    private readonly capitalState: CapitalStateService,
    private readonly entryFilters: EntryFilterService,
    private readonly rsiPatternFilter: RsiPatternFilter,
    private readonly smcService: SmcService,
    private readonly marketRegime: MarketRegimeService,
    private readonly colibriRegime: ColibriRegimeService,
    private readonly bbDual: ColibribbdualService,
    private readonly tradeLog: TradeLogService,
    private readonly signalContext: SignalContextService,
    private readonly formingCandleWorker: FormingCandleWorkerService,
  ) {
    this.loadState();
  }

  onModuleInit(): void {
    this.recoverActiveColibriGuards();
    void this.validateStateVsBinance();
    // Régimen inicial desactivado — IC Matrix reemplaza el sistema de régimen T1ET/BB_DUAL
    // setTimeout(
    //   () => void this.colibriRegime.logAllRegimes(Object.keys(COLIBRI_SYMBOLS)),
    //   8_000,
    // );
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
          changed = true;

          // Limpiar mecanismos según estrategia de la posición cerrada.
          // El guard y el ThesisWatcher deben detenerse aunque el cierre
          // vino de Binance (TP/SL) sin pasar por el onClose callback.
          const closedTradeId = pos.trade_id ?? '';
          if (closedTradeId.startsWith('COL-BB-')) {
            // BB_DUAL_V2: limpiar ThesisWatcher + ColibriGuard
            this.bbDual.onPositionClosed(symbol);
            this.colibriGuard.stop(symbol);
            process.stdout.write(
              `ALERT:COLIBRI_BBD:RECONCILER_CLOSE sym=${symbol} tradeId=${closedTradeId}\n`,
            );
          } else {
            // T1+ET: el guard se detiene solo vía su propio tick o el onClose callback
            // stop() explícito como seguridad ante cierre externo sin callback
            this.colibriGuard.stop(symbol);
          }
        }
      }
      if (changed) this.persistState();

      // ── SL gate monitor — limpiar gate cuando bb_pct vuelve a zona baja (≤0.4) ──
      // El scanner solo manda señales cuando el precio toca la banda opuesta (bb_pct alto
      // para SHORT), así que el gate no puede limpiarse en onSignal(). Se limpia acá.
      let gateChanged = false;
      for (const [symbol, pos] of Object.entries(this.state)) {
        if (!pos.sl_gate_active || pos.open) continue;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call
        const bbPct = this.rsiPatternFilter.getCurrentBbPct(symbol) as
          | number
          | null;
        if (bbPct === null) continue;
        const isLow =
          pos.sl_gate_direction === 'SHORT' ? bbPct <= 0.4 : bbPct >= 0.6;
        if (isLow) {
          this.state[symbol] = { open: false };
          gateChanged = true;
          this.logger.log(
            `[${symbol}] SL gate liberado — bb_pct=${bbPct} (loop)`,
          );
          process.stdout.write(
            `ALERT:COLIBRI:SL_GATE_CLEARED sym=${symbol} dir=${pos.sl_gate_direction} bb_pct=${bbPct}\n`,
          );
        }
      }
      if (gateChanged) this.persistState();
    } catch (e: unknown) {
      this.logger.warn(
        `[startup] validateStateVsBinance error: ${(e as Error).message}`,
      );
    }
  }

  // ─── Recovery al arrancar — re-activa ColibriGuard para posiciones abiertas ─────

  private recoverActiveColibriGuards(): void {
    const paramsFile = this.loadParams();
    if (!paramsFile) return;

    for (const [symbol, pos] of Object.entries(this.state)) {
      if (!pos.open || !pos.slAlgoId || !pos.tpAlgoId) continue;

      const params = paramsFile.symbols[symbol];
      if (!params) continue;

      // Recovery startup: mecanismo desconocido → M2 (estándar)
      const startupPressure = buildPressureConfig('M2', 1.0);
      this.colibriGuard.start({
        symbol,
        side: pos.direction!,
        entry: pos.entry!,
        tp: pos.tp!,
        qty: pos.qty!,
        slAlgoId: pos.slAlgoId,
        tpAlgoId: pos.tpAlgoId,
        leverage: params.leverage,
        tradeId: pos.trade_id,
        beLockTriggerPct: params.break_even_lock?.trigger_pct,
        beLockFloorPct: params.break_even_lock?.floor_pct,
        profitLockTriggerPct: params.profit_lock?.trigger_pct,
        profitLockFloorPct: params.profit_lock?.floor_pct,
        dangerTriggerPct: params.danger_check?.trigger_pct,
        dangerPressureFailsafePct: params.danger_check?.pressure_failsafe_pct,
        pressureExitScoreThreshold: startupPressure.exitScoreThreshold,
        pressureLossZonePct: startupPressure.lossZonePct,
        pressureCvdAdverseThreshold: startupPressure.cvdAdverseThreshold,
        pressureNoProgressMinutes: startupPressure.noProgressMinutes,
        pressureNoProgressMinMovePct: startupPressure.noProgressMinMovePct,
        pressureUse5mFilter: startupPressure.use5mFilter,
        pressureConsecutiveExitCandles: startupPressure.consecutiveExitCandles,
        onClose: (exitPrice, outcome) =>
          void this.onClose(symbol, exitPrice, outcome),
        onBeSet: (newSlAlgoId) => this.onColibriGuardBeSet(symbol, newSlAlgoId),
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

  /**
   * Append-only log de resolución de pendings.
   * No se pisa nunca — acumula trades across restarts.
   * outcome: 'EXPIRED' | 'HARD_CAP' | 'ENTERED' | 'CANCELLED' | 'DIRECTION_FLIP'
   */
  private appendPendingHistory(
    pending: PendingSignal,
    outcome: string,
    detail?: string,
  ): void {
    try {
      if (!fs.existsSync(PENDING_HISTORY_DIR)) {
        fs.mkdirSync(PENDING_HISTORY_DIR, { recursive: true });
      }
      const date = new Date().toISOString().slice(0, 10);
      const filePath = path.join(PENDING_HISTORY_DIR, `${date}.jsonl`);
      const livedMin = Math.round((Date.now() - pending.enqueuedAt) / 60_000);
      const record = {
        ts: new Date().toISOString(),
        symbol: pending.signal.symbol,
        direction: pending.direction,
        outcome,
        detail: detail ?? '',
        enqueuedAt: new Date(pending.enqueuedAt).toISOString(),
        livedMin,
        expiresAt: new Date(pending.expiresAt).toISOString(),
        signalPrice: pending.signalPrice,
        filterScore: pending.filterScore,
        tradeId: pending.tradeId,
      };
      fs.appendFileSync(filePath, JSON.stringify(record) + '\n', 'utf8');
    } catch {
      // no bloquear el flujo principal si falla el historial
    }
  }

  /**
   * Cancela el pending de un símbolo en memoria Y en disco.
   * Único punto de verdad para shutdown de tracking — garantiza consistencia.
   * Llamar desde: VETO recibido, señal de baja calidad, endpoint manual.
   */
  shutdownSymbolTracking(symbol: string, reason: string): void {
    const had = this.pendingSignals.has(symbol);
    const pendingSnap = this.pendingSignals.get(symbol);
    if (pendingSnap)
      this.appendPendingHistory(pendingSnap, 'CANCELLED', reason);
    this.pendingSignals.delete(symbol);
    this.persistPending();
    const msg = `ALERT:COLIBRI:TRACKING_SHUTDOWN sym=${symbol} reason=${reason}`;
    this.logger.warn(`[${symbol}] Tracking apagado — ${reason}`);
    process.stdout.write(`${msg}\n`);
    if (had) {
      process.stdout.write(
        `\x1b[31m┌─ 🔴 TRACKING SHUTDOWN ──────────────────────────────┐\x1b[0m\n` +
          `\x1b[31m|\x1b[0m  \x1b[1m${symbol}\x1b[0m  pending cancelado en memoria + disco\n` +
          `\x1b[31m|\x1b[0m  \x1b[2mreason: ${reason}\x1b[0m\n` +
          `\x1b[31m└───────────────────────────────────────────────────────┘\x1b[0m\n`,
      );
    }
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
    entryMeta?: {
      tradeId?: string;
      trigger?: '15M' | '5M_A' | '5M_B' | 'FORMING_15M';
      enqueuedAt?: number;
      ctxSnap?: {
        label: string;
        score: number;
        oversoldPlateau: boolean;
        oversoldPlateauCandles: number;
        choch1h: string | null;
        nearestBullishObDist: number | null;
        rsi1hDelta3c: number | null;
      } | null;
      requirePeak2?: boolean;
      /**
       * HH (SHORT) o LL (LONG) actualizado durante el ciclo de pending.
       * Usado como signalPrice en la re-evaluación del stale adverso.
       * En FORMING_15M es más preciso que signal.entry (precio del BB touch original)
       * porque refleja el peor precio visto mientras el pending estuvo vivo.
       */
      runningExtreme?: number;
    },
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

    if (direction === 'LONG' && !paramsFile.global.long_enabled) {
      const msg =
        'LONGs deshabilitados globalmente (global.long_enabled=false)';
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

    // 3.2. Signal cooldown — protege contra duplicados por restart del scanner
    const cooldownKey = `${symbol}:${direction}`;
    const lastSignalTs = this.signalCooldown.get(cooldownKey) ?? 0;
    if (Date.now() - lastSignalTs < this.SIGNAL_COOLDOWN_MS) {
      const minAgo = Math.round((Date.now() - lastSignalTs) / 60000);
      const msg = `signal cooldown activo — misma señal hace ${minAgo}min (cooldown 90min)`;
      this.logger.debug(`[${symbol}] SKIP: ${msg}`);
      return { accepted: false, reason: msg };
    }

    // 3.5. SL gate — bloquea re-entrada misma dirección si bb_pct indica tendencia en contra.
    // Activado tras SL_HIT. Se limpia cuando bb_pct ≤ 0.4 (precio volvió al rango bajo).
    const gateState = this.state[symbol];
    if (
      gateState?.sl_gate_active &&
      gateState.sl_gate_direction === direction
    ) {
      const bbPct = signal.bb_pct ?? 0.5;
      if (bbPct > 0.4) {
        const msg = `SL gate activo — bb_pct=${bbPct.toFixed(3)} > 0.4, tendencia en contra`;
        this.logger.log(`[${symbol}] SKIP: ${msg}`);
        process.stdout.write(
          `ALERT:COLIBRI:SL_GATE sym=${symbol} dir=${direction} bb_pct=${bbPct.toFixed(3)}\n`,
        );
        return { accepted: false, reason: msg };
      }
      // bb_pct ≤ 0.4 → tendencia revertida, limpiar gate
      this.state[symbol] = { open: false };
      this.persistState();
      this.logger.log(
        `[${symbol}] SL gate liberado — bb_pct=${bbPct.toFixed(3)} ≤ 0.4`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:SL_GATE_CLEARED sym=${symbol} dir=${direction} bb_pct=${bbPct.toFixed(3)}\n`,
      );
    }

    // 3.6. BB-EMA filter (T1+ET model) — veto rápido antes de cualquier fetch SMC
    // Evalúa mechaPct, hourUTC, volRatio, direction por símbolo.
    // Si el scanner no envió mechaPct (señal de motor viejo) el filtro pasa por defecto.
    if (signal.mechaPct !== undefined && signal.mechaPct > 0) {
      const bbEmaResult = applyBbEmaFilter({
        symbol,
        direction: direction as 'LONG' | 'SHORT',
        hourUTC: signal.hourUTC,
        mechaPct: signal.mechaPct,
        volRatio: signal.volRatio,
      });
      if (!bbEmaResult.passed) {
        this.logger.debug(
          `[${symbol}] BB-EMA filter veto: ${bbEmaResult.reason ?? ''}`,
        );
        return {
          accepted: false,
          reason: bbEmaResult.reason ?? 'bb-ema-filter',
        };
      }
    }

    // 3.65. Regime coherence — valida source vs zona CI actual del símbolo.
    // Sin source → rechazar (sistema cerrado, fuente obligatoria).
    // Si el CI cambió desde que el scanner disparó y contradice el modelo → rechazar.
    {
      const { ci14, zone } = await this.colibriRegime.getSnapshot(symbol);
      if (!isCoherentWithZone(signal.source, zone)) {
        const src = signal.source ?? 'undefined';
        const msg = `source=${src} incoherente con zone=${zone} (ci14=${ci14 >= 0 ? ci14.toFixed(1) : '?'})`;
        this.logger.log(`[${symbol}] SKIP: ${msg}`);
        return { accepted: false, reason: msg };
      }
      this.logger.debug(
        `[${symbol}] regime OK: source=${signal.source} zone=${zone} ci14=${ci14.toFixed(1)}`,
      );
      // Detectar y loguear cambio de régimen si ocurrió entre señales
      void this.colibriRegime.checkAndLogChange(symbol);
    }

    // 3.66. Delegación BB_DUAL_V2 — flujo completamente separado
    if (signal.source === 'BB_DUAL_V2') {
      return this.bbDual.handleSignal(signal, this.state);
    }

    // 3.7. Enriquecer señal con contexto SMC — fetch paralelo 1h + 4h
    // Los filtros consumen smcContext?.smc1h / smcContext?.smc4h y leen lo que necesitan.
    // Si SmcService falla el smcContext queda vacío — el filtro opera sin penalización SMC.
    try {
      const [smc1h, smc4h, smc15m] = await Promise.allSettled([
        this.smcService.getSmc({ symbol, interval: '1h' }),
        this.smcService.getSmc({ symbol, interval: '4h' }),
        this.smcService.getSmc({ symbol, interval: '15m' }),
      ]);
      signal.smcContext = {
        smc1h: smc1h.status === 'fulfilled' ? smc1h.value : undefined,
        smc4h: smc4h.status === 'fulfilled' ? smc4h.value : undefined,
        smc15m: smc15m.status === 'fulfilled' ? smc15m.value : undefined,
      };
    } catch {
      // Promise.allSettled no lanza — este catch es defensa extra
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
      // VETO del filtro principal → apagar tracking del símbolo si había pending
      if (this.pendingSignals.has(symbol)) {
        this.shutdownSymbolTracking(
          symbol,
          `veto_filter: ${filter.reason ?? 'sin razón'}`,
        );
      }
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

    // 5.5. Filtros pre-entrada — siempre corren, sin bypass
    await this.entryFilters.warmup(symbol);
    // signalPrice: en FORMING_15M usar runningExtreme (HH/LL dinámico actualizado
    // durante el pending) en lugar del precio del BB touch original. El runningExtreme
    // es el peor precio adverso real visto — el stale check lo compara contra el cierre
    // actual para detectar si el precio siguió corriendo en contra durante el worker.
    const signalPrice = entryMeta?.runningExtreme ?? signal.entry;
    const entryEval = await this.entryFilters.evaluate(symbol, direction, {
      score: Number(filter.score),
      threshold: Number(filter.threshold),
      signalPrice,
      tpPrice:
        direction === 'SHORT'
          ? signalPrice * (1 - params.tp_pct / 100)
          : signalPrice * (1 + params.tp_pct / 100),
      smcContext: signal.smcContext,
      obRatio: signal.obRatio,
      requirePeak2: entryMeta?.requirePeak2,
      signalSource: signal.source,
      tradeId: entryMeta?.tradeId,
    });
    if (!entryEval.pass) {
      // RsiPattern contradicts/neutral → encolar para retry en el próximo tick (60s)
      // STALE no encola: precio ya se escapó del peak, la señal está muerta
      const isRsiPattern = entryEval.filterName === 'RsiPattern15m';
      const isStale = entryEval.reason?.includes('stale') ?? false;
      const inCooldown = (this.executionCooldown.get(symbol) ?? 0) > Date.now();
      if (isRsiPattern && !isStale && !inCooldown) {
        const existing = this.pendingSignals.get(symbol);
        const existingDir = existing?.direction;
        const sameDirection = !existing || existingDir === direction;
        const newScore = Number(filter.score);

        // ── Reglas de choque de señales ──────────────────────────────────────
        // Mismo lado: cualquier señal aprobada por el filtro principal reemplaza el pending
        //   (no comparar scores — el filtro ya validó calidad mínima).
        //   Excepción: si el score cae mucho (< threshold) el filtro ya vetaría antes de llegar acá.
        //
        // Lado contrario: solo reemplaza si score estrictamente MAYOR al pending existente.
        //   Si no supera → cancelar pending actual (mercado ambiguo) sin crear nuevo pending.
        if (!sameDirection) {
          const Y = '\x1b[33m',
            RST = '\x1b[0m',
            B = '\x1b[1m',
            DIM = '\x1b[2m';

          // ── Señal válida en dirección contraria → cancelar worker activo ──────
          // No se compara score — si el motor marcó la señal contraria como VÁLIDA
          // (pasó filtros y RSI pattern) es suficiente para cancelar el worker.
          // El capital no se compromete hasta que el nuevo pending confirme.
          if (this.formingCandleWorker.hasWorker(symbol)) {
            this.formingCandleWorker.deactivate(
              symbol,
              'direction_flip_valid_signal',
            );
            this.workerActiveSymbols.delete(symbol);
            process.stdout.write(
              `${Y}[${symbol}] Worker cancelado — señal válida en dirección contraria (${existingDir}→${direction})${RST}\n`,
            );
            process.stdout.write(
              `ALERT:COLIBRI:WORKER_CANCELLED sym=${symbol} reason=direction_flip dir_old=${existingDir} dir_new=${direction}\n`,
            );
          }

          process.stdout.write(
            `${Y}┌─ 🔄 DIRECTION FLIP EN PENDING ─────────────────────┐${RST}\n` +
              `${Y}|${RST}  ${B}${symbol}${RST}  pending ${existingDir} score=${existing?.filterScore} → nueva señal ${direction} score=${newScore}\n` +
              `${Y}|${RST}  ${DIM}${newScore > (existing?.filterScore ?? 0) ? `score nuevo (${newScore}) > pending (${existing?.filterScore}) → reemplaza con nueva dirección` : `score nuevo (${newScore}) ≤ pending (${existing?.filterScore}) → mercado ambiguo, se cancela pending sin nueva entrada`}${RST}\n` +
              `${Y}└───────────────────────────────────────────────────────┘${RST}\n`,
          );
          process.stdout.write(
            `ALERT:COLIBRI:PENDING_DIRECTION_FLIP sym=${symbol} from=${existingDir} to=${direction} score_old=${existing?.filterScore} score_new=${newScore}\n`,
          );
          if (newScore <= (existing?.filterScore ?? 0)) {
            // Mercado ambiguo — cancelar pending sin crear uno nuevo
            this.shutdownSymbolTracking(
              symbol,
              `direction_flip: ${existingDir}→${direction} score ${newScore} ≤ ${existing?.filterScore}`,
            );
            return {
              accepted: false,
              reason: `direction flip: ${existingDir}→${direction} score insuficiente — pending cancelado`,
            };
          }
          // score nuevo > pending: el nuevo lado tiene más convicción → reemplazar
        }
        // Mismo lado: si llegó hasta acá es porque pasó el filtro principal (score ≥ threshold).
        // No comparar score contra pending — el threshold ya garantizó calidad mínima.
        // Siempre reemplaza para tener el tick más fresco del mismo setup.

        const replaced = existing !== undefined;
        const pending: PendingSignal = {
          signal,
          signalPrice: signal.entry,
          // Preservar el precio del primer toque BB si ya había pending del MISMO lado
          originalSignalPrice: sameDirection
            ? (existing?.originalSignalPrice ?? signal.entry)
            : signal.entry,
          // HH para SHORT, LL para LONG — resetear si cambia dirección
          runningExtreme: sameDirection
            ? (existing?.runningExtreme ?? signal.entry)
            : signal.entry,
          direction,
          expiresAt:
            Date.now() +
            (direction === 'LONG' ? PENDING_MAX_MS_LONG : PENDING_MAX_MS),
          filterScore: newScore,
          filterThreshold: Number(filter.threshold),
          pendingId: `${symbol}-${Date.now()}`,
          // Nuevo tradeId si cambia dirección; preservar si es el mismo lado
          tradeId: sameDirection
            ? (existing?.tradeId ?? generateTradeId(symbol, direction))
            : generateTradeId(symbol, direction),
          enqueuedAt: sameDirection
            ? (existing?.enqueuedAt ?? Date.now())
            : Date.now(),
        };
        this.pendingSignals.set(symbol, pending);
        this.persistPending();
        const pendingMaxLabel = direction === 'LONG' ? '3h' : '90min';
        const msg = !replaced
          ? `RsiPattern ABORT → señal encolada (pending queue, max ${pendingMaxLabel})`
          : sameDirection
            ? `RsiPattern ABORT → señal BB+SMC pisa pending anterior (max ${pendingMaxLabel})`
            : `RsiPattern ABORT → dirección flip ${existingDir}→${direction} con mayor convicción (${newScore} > ${existing?.filterScore})`;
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

    const meta = entryEval.meta as EntryMeta | undefined;
    const rsiMeta = meta;

    // M1_EARLY: override de TP/SL — trade rápido con menor objetivo y mayor protección
    const isEarlyEntry =
      (rsiMeta as { mechanismTag?: string } | undefined)?.mechanismTag ===
      'M1_EARLY';
    const effectiveTpPct = isEarlyEntry ? 0.6 : params.tp_pct;
    const effectiveSlPct = isEarlyEntry ? 0.7 : params.sl_pct;

    // Régimen de mercado — fire-and-forget, nunca bloquea la entrada
    const regimeSnap = await this.marketRegime.getSnapshot().catch(() => null);

    try {
      const result = await this.executor.executeLimitEntry(symbol, {
        type: 'LIMIT',
        side: direction,
        capital: effectiveCapital,
        leverage: params.leverage,
        sl_pct: effectiveSlPct,
        tp_pct: effectiveTpPct,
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
        rsi_15m_entry: signal.rsi15m,
        rsi_1h_entry: signal.rsi1h,
        vol_entry: signal.volRatio,
        mecha_entry: signal.mechaPct,
        btc_bias: signal.btcBias,
        hour_utc: signal.hourUTC,
        funding_entry: signal.funding,
        bb_pct_entry: signal.bb_pct,
        ob_ratio_entry: signal.obRatio,
        rsi_phase_entry: rsiMeta?.rsi_phase,
        rsi_swing_peak1: rsiMeta?.swing.extremum1,
        rsi_swing_pullback: rsiMeta?.swing.pivot,
        rsi_swing_rsi_now: rsiMeta?.swing.currentRsi,
        score_adj: rsiMeta?.adj,
        score_effective: filter.score + (rsiMeta?.adj ?? 0),
        queue_wait_ms:
          entryMeta?.enqueuedAt != null ? Date.now() - entryMeta.enqueuedAt : 0,
        smc_swing_bias: signal.smcContext?.smc1h?.swingBias,
        smc_nearest_ob_dist:
          direction === 'SHORT'
            ? signal.smcContext?.smc1h?.nearestBearishOB?.distPct
            : signal.smcContext?.smc1h?.nearestBullishOB?.distPct,
        smc_nearest_ob_type:
          direction === 'SHORT'
            ? signal.smcContext?.smc1h?.nearestBearishOB
              ? 'BEARISH'
              : undefined
            : signal.smcContext?.smc1h?.nearestBullishOB
              ? 'BULLISH'
              : undefined,
        smc_last_choch_bias: signal.smcContext?.smc1h?.lastChoch?.bias,
        market_regime: regimeSnap?.regime,
        fng_value: regimeSnap?.fng_value,
        fng_label: regimeSnap?.fng_label,
        btc_change_30d: regimeSnap?.btc_change_30d,
        btc_dominance: regimeSnap?.btc_dominance,
        // SignalContext snapshot — contexto estructural RSI+SMC al momento de entrada
        ctx_label: entryMeta?.ctxSnap?.label,
        ctx_score: entryMeta?.ctxSnap?.score,
        ctx_oversold_plateau: entryMeta?.ctxSnap?.oversoldPlateau,
        ctx_oversold_plateau_candles:
          entryMeta?.ctxSnap?.oversoldPlateauCandles,
        ctx_choch_1h: entryMeta?.ctxSnap?.choch1h,
        ctx_nearest_bullish_ob_dist: entryMeta?.ctxSnap?.nearestBullishObDist,
        ctx_rsi1h_delta_3c: entryMeta?.ctxSnap?.rsi1hDelta3c,
        ctx_require_peak2: entryMeta?.requirePeak2,
      };
      this.state[symbol] = pos;
      this.persistState();
      const mechanism = rsiMeta?.mechanismTag ?? 'M1';
      const earlyExtra = isEarlyEntry
        ? {
            m1early_live_drop: rsiMeta?.m1EarlyLiveDrop,
            m1early_delta_rsi: rsiMeta?.m1EarlyDeltaRsi,
            m1early_live_rsi: rsiMeta?.m1EarlyLiveRsi,
            m1early_peak1_rsi: rsiMeta?.m1EarlyPeak1Rsi,
          }
        : {};
      this.appendEvent(tradeId, 'ENTRY_EXECUTED', {
        symbol,
        direction,
        entry: entryPrice,
        tp: result.tpPrice,
        sl: result.slPrice,
        trigger: entryTrigger,
        score: filter.score,
        conviction: filter.conviction,
        mechanism,
        ...earlyExtra,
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

      // 7. Activar ColibriGuard + PressureMonitor
      // Calibrar presión según mecanismo de entrada (M1/M2/M3) + vol de entry candle.
      // Presión calibrada dinámicamente por mecanismo — buildPressureConfig() es la única fuente.
      const entryRsiMeta = entryEval.meta as RsiPatternMeta | undefined;
      const pressureOverride = buildPressureConfig(
        (entryRsiMeta?.mechanismTag as MechanismTag | undefined) ?? 'M2',
        Number(entryRsiMeta?.entryCandleVolRatio ?? 1.0),
        direction,
      );

      this.colibriGuard.start({
        symbol,
        side: direction,
        entry: pos.entry!,
        tp: pos.tp!,
        qty: pos.qty!,
        slAlgoId: pos.slAlgoId!,
        tpAlgoId: pos.tpAlgoId!,
        leverage: params.leverage,
        tradeId,
        beLockTriggerPct: params.break_even_lock?.trigger_pct,
        beLockFloorPct: params.break_even_lock?.floor_pct,
        profitLockTriggerPct: params.profit_lock?.trigger_pct,
        profitLockFloorPct: params.profit_lock?.floor_pct,
        dangerTriggerPct: params.danger_check?.trigger_pct,
        dangerPressureFailsafePct: params.danger_check?.pressure_failsafe_pct,
        pressureExitScoreThreshold: pressureOverride.exitScoreThreshold,
        pressureLossZonePct: pressureOverride.lossZonePct,
        pressureCvdAdverseThreshold: pressureOverride.cvdAdverseThreshold,
        pressureNoProgressMinutes: pressureOverride.noProgressMinutes,
        pressureNoProgressMinMovePct: pressureOverride.noProgressMinMovePct,
        pressureUse5mFilter: pressureOverride.use5mFilter,
        pressureConsecutiveExitCandles: pressureOverride.consecutiveExitCandles,
        pressureDynamic: isEarlyEntry,
        onClose: (exitPrice, outcome) =>
          void this.onClose(symbol, exitPrice, outcome),
        onBeSet: (newSlAlgoId) => this.onColibriGuardBeSet(symbol, newSlAlgoId),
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
        `${GREEN}|${R}  ${B}${symbol}${R}  ${GREEN}${dirIcon} ${direction}${R}  entry=${B}${pos.entry?.toFixed(4)}${R}  tp=${GREEN}${pos.tp?.toFixed(4)}${R}  sl=\x1b[31m${pos.sl?.toFixed(4)}${R}${isEarlyEntry ? `  \x1b[35m[M1_EARLY TP=0.6% SL=0.7% pressure=DYNAMIC]\x1b[0m` : ''}`,
        `${GREEN}|${R}  ${DIM}RSI15m ${signal.rsi15m.toFixed(1)}  RSI1h ${signal.rsi1h.toFixed(1)}  fund ${(signal.funding * 100).toFixed(4)}%  score=${filter.score} conviction=${filter.conviction}${R}`,
        `${GREEN}└${sep}┘${R}`,
        `${DIM}  ALERT:COLIBRI:ENTRY sym=${symbol} dir=${direction} entry=${pos.entry?.toFixed(4)} tp=${pos.tp?.toFixed(4)} sl=${pos.sl?.toFixed(4)} score=${filter.score} conviction=${filter.conviction}${R}`,
      ].join('\n');
      process.stdout.write(entryBox + '\n');

      this.signalCooldown.set(`${symbol}:${direction}`, Date.now());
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
          // Liberar reserva de capital — la orden no entró
          this.capitalState.releaseReservation('colibri', symbol);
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
            const rsiMeta = entryEval.meta as EntryMeta | undefined;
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
              rsi_15m_entry: signal.rsi15m,
              rsi_1h_entry: signal.rsi1h,
              vol_entry: signal.volRatio,
              mecha_entry: signal.mechaPct,
              btc_bias: signal.btcBias,
              hour_utc: signal.hourUTC,
              funding_entry: signal.funding,
              bb_pct_entry: signal.bb_pct,
              ob_ratio_entry: signal.obRatio,
              rsi_phase_entry: rsiMeta?.rsi_phase,
              rsi_swing_peak1: rsiMeta?.swing.extremum1,
              rsi_swing_pullback: rsiMeta?.swing.pivot,
              rsi_swing_rsi_now: rsiMeta?.swing.currentRsi,
              score_adj: rsiMeta?.adj,
              score_effective: filter.score + (rsiMeta?.adj ?? 0),
              queue_wait_ms:
                entryMeta?.enqueuedAt != null
                  ? Date.now() - entryMeta.enqueuedAt
                  : 0,
              smc_swing_bias: signal.smcContext?.smc1h?.swingBias,
              smc_nearest_ob_dist:
                direction === 'SHORT'
                  ? signal.smcContext?.smc1h?.nearestBearishOB?.distPct
                  : signal.smcContext?.smc1h?.nearestBullishOB?.distPct,
              smc_nearest_ob_type:
                direction === 'SHORT'
                  ? signal.smcContext?.smc1h?.nearestBearishOB
                    ? 'BEARISH'
                    : undefined
                  : signal.smcContext?.smc1h?.nearestBullishOB
                    ? 'BULLISH'
                    : undefined,
              smc_last_choch_bias: signal.smcContext?.smc1h?.lastChoch?.bias,
            };
            this.state[symbol] = pos;
            this.persistState();
            // Recovery path: mecanismo desconocido → default M2 (estándar)
            const recoveryPressure = buildPressureConfig('M2', 1.0);
            this.colibriGuard.start({
              symbol,
              side,
              entry: entryPrice,
              tp: tpPrice,
              qty,
              slAlgoId,
              tpAlgoId,
              leverage: params.leverage,
              beLockTriggerPct: params.break_even_lock?.trigger_pct,
              beLockFloorPct: params.break_even_lock?.floor_pct,
              profitLockTriggerPct: params.profit_lock?.trigger_pct,
              profitLockFloorPct: params.profit_lock?.floor_pct,
              dangerTriggerPct: params.danger_check?.trigger_pct,
              dangerPressureFailsafePct:
                params.danger_check?.pressure_failsafe_pct,
              pressureExitScoreThreshold: recoveryPressure.exitScoreThreshold,
              pressureLossZonePct: recoveryPressure.lossZonePct,
              pressureCvdAdverseThreshold: recoveryPressure.cvdAdverseThreshold,
              pressureNoProgressMinutes: recoveryPressure.noProgressMinutes,
              pressureConsecutiveExitCandles:
                recoveryPressure.consecutiveExitCandles,
              pressureUse5mFilter: recoveryPressure.use5mFilter,
              onClose: (exitPrice, outcome) =>
                void this.onClose(symbol, exitPrice, outcome),
              onBeSet: (newSlAlgoId) =>
                this.onColibriGuardBeSet(symbol, newSlAlgoId),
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
    // 0. Worker activo — el FormingCandleWorker tiene control de entrada para este símbolo.
    // No re-evaluar el RSI pattern mientras el worker está corriendo.
    // El worker llama onExpired/onConfirmed/onDeferToM2 cuando termina.
    if (this.workerActiveSymbols.has(symbol)) return;

    // 1. Hard cap — límite absoluto. Ninguna señal vive más que esto independientemente del contexto.
    if (Date.now() > pending.enqueuedAt + PENDING_HARD_CAP_MS) {
      this.appendPendingHistory(pending, 'HARD_CAP');
      this.pendingSignals.delete(symbol);
      this.persistPending();
      this.logger.log(
        `[${symbol}] Pending expirado (hard cap 12h) — señal descartada`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:PENDING_EXPIRED sym=${symbol} dir=${pending.direction} reason=hard_cap\n`,
      );
      return;
    }

    // 2. Ya hay posición abierta — descartar pending y cualquier forming worker activo
    if (this.state[symbol]?.open) {
      this.pendingSignals.delete(symbol);
      this.persistPending();
      if (this.formingCandleWorker.hasWorker(symbol)) {
        this.formingCandleWorker.deactivate(symbol, 'position_already_open');
      }
      return;
    }

    // 3. Detectar cruce de vela 1h/15m e invalidar cache RSI si es necesario
    this.rsiPatternFilter.invalidateRsi1hIfNewCandle(symbol);
    this.rsiPatternFilter.invalidateRsi15mIfNewCandle(symbol);

    // 4. Forzar refresh del buffer RSI antes de re-evaluar (evita datos stale en pending)
    await this.entryFilters.warmup(symbol);

    // 4b. OB ratio fresco — el obRatio del signal original puede tener horas de antigüedad.
    //     El OB cambia cada segundo; usar el snapshot congelado para condiciones como
    //     vol-ob-aggressive introduciría señales falsas.
    //     fetchObRatio() llama fapi/v1/depth (endpoint público, sin rate limit preocupante).
    let freshObRatio = pending.signal.obRatio ?? 1.0;
    try {
      freshObRatio = await this.rsiPatternFilter.fetchObRatio(symbol);
    } catch {
      // fallback al valor original si falla — no bloquear el pending
    }

    // 5. Actualizar HH (SHORT) o LL (LONG) con el precio actual del buffer RSI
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

    // 6. SignalContext — evalúa régimen de mercado para esta señal
    //    requirePeak2: si el contexto indica recovery post-dump, PULLBACK_FOUND no es suficiente.
    //    Condiciones: oversoldPlateau (RSI 1h estuvo en zona baja) o CHoCH alcista reciente en 1h.
    //    No bloquea ni aborta — solo sube la barra de confirmación RSI.
    //    Si el servicio falla → requirePeak2=false (no penalizar por timeout).
    let requirePeak2 = false;
    let pendingCtxSnap: {
      label: string;
      score: number;
      oversoldPlateau: boolean;
      oversoldPlateauCandles: number;
      choch1h: string | null;
      nearestBullishObDist: number | null;
      rsi1hDelta3c: number | null;
    } | null = null;

    try {
      const ctx = await this.signalContext.getContext(symbol);
      const rsi1hSeries = ctx.rsi.rsi1h.value; // valor actual
      // Delta RSI 1h: diferencia entre vela actual y vela de hace 3 períodos cerrados
      // Usa el servicio RSI directamente para obtener la serie completa
      let rsi1hDelta3c: number | null = null;
      try {
        const rsi1hFull = await this.signalContext[
          'rsiService'
        ]?.getRsiSeries?.({
          symbol,
          interval: '1h' as const,
          period: 14,
          limit: 60,
        });
        if (rsi1hFull && rsi1hFull.series.length >= 4) {
          const s = rsi1hFull.series;
          rsi1hDelta3c = parseFloat(
            (s[s.length - 1] - s[s.length - 4]).toFixed(2),
          );
        }
      } catch {
        /* delta no disponible */
      }

      if (pending.direction === 'SHORT') {
        const hasOversoldPlateau = ctx.rsi.oversoldPlateau.detected;
        const hasBullishChoch = ctx.smc.chochRecent1h === 'BULLISH';
        requirePeak2 = hasOversoldPlateau || hasBullishChoch;

        if (requirePeak2) {
          const reason = [
            hasOversoldPlateau
              ? `oversoldPlateau(${ctx.rsi.oversoldPlateau.candles}c)`
              : '',
            hasBullishChoch ? 'choch1h=BULLISH' : '',
          ]
            .filter(Boolean)
            .join(' + ');
          process.stdout.write(
            `\x1b[33m[${symbol}] PEAK2 requerido — recovery context: ${reason}\x1b[0m\n`,
          );
        }
      }

      pendingCtxSnap = {
        label: ctx.labelFor(pending.direction),
        score: ctx.scoreFor(pending.direction),
        oversoldPlateau: ctx.rsi.oversoldPlateau.detected,
        oversoldPlateauCandles: ctx.rsi.oversoldPlateau.candles,
        choch1h: ctx.smc.chochRecent1h,
        nearestBullishObDist: ctx.smc.nearestBullishObDist,
        rsi1hDelta3c,
      };
    } catch (e) {
      this.logger.warn(
        `[${symbol}] SignalContext error en pending — requirePeak2=false: ${(e as Error).message}`,
      );
    }

    // Adjuntar snapshot de contexto al pending para que onSignal() lo guarde en la posición
    (pending as any)._ctxSnap = pendingCtxSnap;
    (pending as any)._requirePeak2 = requirePeak2;

    // ── Timeout contextual — extiende expiresAt solo para SHORT requirePeak2 ──────
    // LONG ya recibe 3h al encolar (PENDING_MAX_MS_LONG).
    // SHORT sin requirePeak2: 90min al encolar — no se extiende.
    // SHORT requirePeak2: se detecta aquí en el primer eval → extiende a 4h.
    if (requirePeak2 && pending.direction === 'SHORT') {
      const ctxExpiry = pending.enqueuedAt + PENDING_MAX_MS_PEAK2;
      if (ctxExpiry > pending.expiresAt) {
        const prevMin = Math.round(
          (pending.expiresAt - pending.enqueuedAt) / 60_000,
        );
        pending.expiresAt = ctxExpiry;
        this.persistPending();
        const Y = '\x1b[33m',
          RST = '\x1b[0m';
        process.stdout.write(
          `${Y}[${symbol}] ⏱ Timeout extendido: ${prevMin}min → 240min (SHORT requirePeak2)${RST}\n`,
        );
      }
    }

    // ── Check de expiración con timeout contextual ya aplicado ──────────────────
    if (Date.now() > pending.expiresAt) {
      this.appendPendingHistory(pending, 'EXPIRED');
      this.pendingSignals.delete(symbol);
      this.persistPending();
      this.logger.log(`[${symbol}] Pending expirado — señal descartada`);
      process.stdout.write(
        `ALERT:COLIBRI:PENDING_EXPIRED sym=${symbol} dir=${pending.direction}\n`,
      );
      return;
    }

    // 7. Re-evaluar filtros — stale adverso usa runningExtreme (HH/LL dinámico)
    const pendingParams = this.loadParams()?.symbols[symbol];
    const pendingTpPrice = pendingParams
      ? pending.direction === 'SHORT'
        ? pending.runningExtreme * (1 - pendingParams.tp_pct / 100)
        : pending.runningExtreme * (1 + pendingParams.tp_pct / 100)
      : undefined;
    const currentEval = await this.entryFilters.evaluate(
      symbol,
      pending.direction,
      {
        score: pending.filterScore,
        threshold: pending.filterThreshold,
        signalPrice: pending.runningExtreme,
        originalSignalPrice: pending.originalSignalPrice,
        tpPrice: pendingTpPrice,
        smcContext: pending.signal.smcContext,
        requirePeak2,
        obRatio: freshObRatio,
        signalSource: pending.signal.source,
        tradeId: pending.tradeId,
      },
    );

    if (!currentEval.pass) {
      const isStale = currentEval.reason?.includes('stale') ?? false;
      const isRsi1hGate = currentEval.reason?.includes('rsi1h gate') ?? false;

      if (isStale || isRsi1hGate) {
        // Stale: precio escapó del peak RSI — señal muerta
        // RSI 1h gate: TF mayor contradice — no tiene sentido seguir esperando
        const abortReason = isRsi1hGate ? 'rsi1h_gate' : 'stale';
        this.appendPendingHistory(pending, 'CANCELLED', abortReason);
        this.appendEvent(pending.tradeId, 'PENDING_ABORTED', {
          symbol,
          direction: pending.direction,
          reason: abortReason,
          filter: currentEval.filterName ?? 'rsi1h',
          detail: currentEval.reason,
        });
        this.pendingSignals.delete(symbol);
        this.persistPending();
        this.logger.log(
          `[${symbol}] Pending: señal ABORTADA (${abortReason}) — requiere nueva señal BB+SMC`,
        );
        process.stdout.write(
          `ALERT:COLIBRI:PENDING_ABORTED sym=${symbol} dir=${pending.direction} filter=${currentEval.filterName ?? 'rsi1h'} reason=${abortReason}\n`,
        );
        return;
      }

      // Filtros aún no confirman — reintento en 60s
      process.stdout.write(
        `ALERT:COLIBRI:PENDING sym=${symbol} dir=${pending.direction} reason=${currentEval.reason ?? 'filter_abort'}\n`,
      );
      return;
    }

    // 5. RSI confirmó — activar FormingCandleWorker para timing intra-vela
    // El pending signal se MANTIENE vivo — el worker puede hacer DEFER_TO_M2
    // y devolver el control al RSI pattern sin perder el contexto.
    // workerActiveSymbols bloquea re-evaluación de RSI mientras worker corre.
    this.workerActiveSymbols.add(symbol);
    this.persistPending();

    const rsiMeta = currentEval.meta as RsiPatternMeta | undefined;

    // ── M1_EARLY consumed — bloqueo de re-activación ─────────────────────────
    // M1_EARLY solo se ejecuta UNA VEZ por ciclo de pending (momentum de early).
    // Después de TP, SL o pressure exit, el pendingSignal sigue vivo pero el early
    // está consumido — solo M1/M2/M3 pueden activarse en ticks posteriores.
    if (rsiMeta?.mechanismTag === 'M1_EARLY' && pending.m1EarlyConsumed) {
      const DIM = '\x1b[2m',
        RST = '\x1b[0m';
      process.stdout.write(
        `${DIM}[${symbol}] M1_EARLY consumed — ya entró una vez en este ciclo. ` +
          `Esperando M1/M2/M3 para re-entrada${RST}\n`,
      );
      process.stdout.write(
        `ALERT:COLIBRI:M1_EARLY_CONSUMED sym=${symbol} dir=${pending.direction}\n`,
      );
      return; // no activar worker, evalPending reintentará en 60s
    }

    // Trazar detección M1_EARLY en el events JSONL (antes del worker)
    if (rsiMeta?.mechanismTag === 'M1_EARLY') {
      this.appendEvent(pending.tradeId, 'M1_EARLY_DETECTED', {
        symbol,
        direction: pending.direction,
        peak1_rsi: rsiMeta.m1EarlyPeak1Rsi,
        live_rsi: rsiMeta.m1EarlyLiveRsi,
        live_drop: rsiMeta.m1EarlyLiveDrop,
        delta_rsi: rsiMeta.m1EarlyDeltaRsi,
      });
    }
    const vol20avg =
      rsiMeta?.vol20avg ?? this.rsiPatternFilter.getVol20avg(symbol);
    const triggerCandleScore = rsiMeta?.entryCandleScore ?? 0;

    // ── Worker config por mecanismo — mismo patrón que pressure-config.builder ──
    // buildWorkerConfig() retorna confirmThreshold, snapshotConfirmScore,
    // minMinutes, maxMinutes y watchdog calibrados para M1/M1_EARLY/M2/M3.
    // Para M1_EARLY LONG: override a 3 confirmaciones (2 velas 5m distintas).
    const mechanism: MechanismTag = rsiMeta?.mechanismTag ?? 'M1';
    const referenceRsi =
      mechanism === 'M1_EARLY'
        ? rsiMeta?.m1EarlyPeak1Rsi
        : mechanism === 'M2'
          ? rsiMeta?.peak2Rsi
          : undefined;
    const workerCfg = buildWorkerConfig(mechanism, referenceRsi);

    const isM1EarlyLong =
      mechanism === 'M1_EARLY' && pending.direction === 'LONG';
    // LONG M1_EARLY necesita 3 confirmaciones (2 velas 5m distintas) — override puntual
    const confirmThreshold: 1 | 2 | 3 = isM1EarlyLong
      ? 3
      : workerCfg.confirmThreshold;
    const { snapshotConfirmScore, maxMinutes, watchdog } = workerCfg;
    // M2 CONFIRMED: RSI ya rompió el pivot → entrar pronto (min 2).
    // M2 PEAK2_FOUND: esperar min 8 para ver si el rechazo se sostiene.
    const minMinutes =
      mechanism === 'M2' && rsiMeta?.rsi_phase === 'CONFIRMED'
        ? 2
        : workerCfg.minMinutes;

    // _ctxSnap y _requirePeak2 son campos dinámicos adjuntados en evalPending
    type CtxSnap = {
      label: string;
      score: number;
      oversoldPlateau: boolean;
      oversoldPlateauCandles: number;
      choch1h: string | null;
      nearestBullishObDist: number | null;
      rsi1hDelta3c: number | null;
    };
    const pendingExt = pending as PendingSignal & {
      _ctxSnap?: CtxSnap;
      _requirePeak2?: boolean;
    };
    const ctxSnap = pendingExt._ctxSnap ?? null;
    const requirePeak2Ext = pendingExt._requirePeak2 ?? false;

    this.logger.log(
      `[${symbol}] Pending: RSI confirmó → FormingCandleWorker activado (triggerScore=${triggerCandleScore})`,
    );

    this.formingCandleWorker.activate(symbol, {
      signal: pending.signal,
      direction: pending.direction,
      tradeId: pending.tradeId,
      enqueuedAt: pending.enqueuedAt,
      ctxSnap: ctxSnap as Record<string, unknown> | null, // FormingCandleState usa Record genérico
      requirePeak2: requirePeak2Ext,
      triggerCandleScore,
      confirmThreshold,
      snapshotConfirmScore,
      minMinutes,
      maxMinutes,
      watchdog,
      peak1Rsi: rsiMeta?.m1EarlyPeak1Rsi,
      // Gate 1h: umbrales fijos por dirección — mismo criterio que rsiPatternFilter
      // SHORT: 40-60 | LONG: 40-60 (el threshold dinámico de 65 se aplica en evalPending,
      // aquí usamos el conservador para no abrir contra tendencia 1h durante el worker)
      rsi1hGate:
        pending.direction === 'SHORT'
          ? { min: 40, max: 60 }
          : { min: 40, max: 60 },
      vol20avg,
      onConfirmed: (sig: ColibriSignal) => {
        // Worker confirmó entrada — limpiar estado y ejecutar
        this.appendPendingHistory(pending, 'ENTERED', `trigger=FORMING_15M`);
        this.workerActiveSymbols.delete(symbol);
        // M1_EARLY: mantener pendingSignal vivo para continuar tracking post-cierre.
        // state[symbol].open=true bloquea evalPending mientras la posición está abierta.
        // Al cerrar → evalPending retoma con el pending existente, stale checks cortan
        // si el precio salió de rango, o detectan M1/M2/M3 si el patrón evoluciona.
        // M1_EARLY consumed: bloquea re-activación del early — el momentum se usa UNA VEZ.
        const isEarlyConfirm = rsiMeta?.mechanismTag === 'M1_EARLY';
        if (!isEarlyConfirm) {
          this.pendingSignals.delete(symbol);
        } else {
          // m1EarlyConsumed persiste en colibri-pending.json vía persistPending()
          // El campo opcional es serializado por JSON.stringify → sobrevive restart.
          pending.m1EarlyConsumed = true;
        }
        this.persistPending();
        this.executionCooldown.set(
          symbol,
          Date.now() + this.EXECUTION_COOLDOWN_MS,
        );
        process.stdout.write(
          `ALERT:COLIBRI:PENDING_EXECUTE sym=${symbol} dir=${pending.direction} trigger=FORMING_15M\n`,
        );
        void this.onSignal(sig, {
          tradeId: pending.tradeId,
          trigger: 'FORMING_15M',
          enqueuedAt: pending.enqueuedAt,
          ctxSnap,
          requirePeak2: requirePeak2Ext,
          runningExtreme: pending.runningExtreme,
        });
      },
      onExpired: (sym: string) => {
        // Vela cerró sin confirmar → pending ya está vivo, solo liberar el lock
        // para que evalPending retome en el próximo tick con la nueva vela cerrada.
        this.workerActiveSymbols.delete(sym);
        this.logger.log(
          `[${sym}] FormingCandle expiró — RSI pattern retoma con nueva vela`,
        );
        process.stdout.write(
          `ALERT:COLIBRI:FORMING_REQUEUE sym=${sym} dir=${pending.direction}\n`,
        );
        this.persistPending();
      },
      onDeferToM2: (sym: string) => {
        // Worker detectó RSI bounce — devuelve control al RSI pattern para track M2.
        // El pending signal sigue vivo — evalPending retomará en el próximo tick.
        this.workerActiveSymbols.delete(sym);
        this.logger.log(
          `[${sym}] Worker DEFER_TO_M2 — RSI pattern retoma control (M2 path activo)`,
        );
        // pendingSignal ya existe → evalPending lo evaluará en el próximo ciclo de 60s
      },
    });
  }

  // ─── Cierre de posición (callback de ColibriGuard) ──────────────────────────────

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
    // LIMIT todavía en vuelo (entry no seteado) — ignorar, el executor maneja el estado
    if ((pos as any).pendingLimit) return;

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

    // Limpiar estado inmediatamente para evitar re-entradas mientras el fetch corre.
    // SL_HIT activa sl_gate: bloquea re-entrada misma dirección hasta que bb_pct ≤ 0.4
    const gateActive = outcome === 'SL_HIT';
    this.state[symbol] = {
      open: false,
      ...(gateActive && pos.direction
        ? { sl_gate_active: true, sl_gate_direction: pos.direction }
        : {}),
    };
    this.persistState();

    // PnL estimado como fallback (sin fees, usa precio recibido del colibri-guard)
    let realExitPrice = exitPrice;
    const entryForPnl = pos.entry ?? 0;
    let pnl =
      pos.direction === 'SHORT'
        ? (entryForPnl - exitPrice) * (pos.qty ?? 0)
        : (exitPrice - entryForPnl) * (pos.qty ?? 0);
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

    const logOutcome: TradeLogEntry['outcome'] =
      outcome === 'SL_BE_HIT'
        ? 'SL_HIT'
        : outcome === 'PROFIT_LOCK_HIT'
          ? 'TP_HIT'
          : outcome === 'PRESSURE_EXIT'
            ? 'MANUAL'
            : outcome;
    this.tradeLog.append({
      date: new Date().toISOString().slice(0, 10),
      symbol,
      model: 'COLIBRI',
      direction: pos.direction ?? 'LONG',
      entry: pos.entry ?? 0,
      exit_price: realExitPrice,
      qty: pos.qty ?? 0,
      margin: parseFloat((((pos.entry ?? 0) * (pos.qty ?? 0)) / 10).toFixed(2)),
      leverage: 10,
      outcome: logOutcome,
      pnl: parseFloat((pnl - fees).toFixed(2)),
      note: `src=${pnlSource} score=${pos.score ?? '?'} conviction=${pos.conviction ?? '?'}`,
    });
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
      if (!fs.existsSync(TRADES_DIR))
        fs.mkdirSync(TRADES_DIR, { recursive: true });
      const date = new Date().toISOString().slice(0, 10);
      const filePath = path.join(TRADES_DIR, `${date}.json`);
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
        rsi_15m_entry: pos.rsi_15m_entry,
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
        // ── RSI failure swing snapshot ────────────────────────────────
        score_effective: pos.score_effective ?? null,
        score_adj: pos.score_adj ?? null,
        queue_wait_ms: pos.queue_wait_ms ?? 0,
        rsi_phase_entry: pos.rsi_phase_entry ?? null,
        rsi_swing_peak1: pos.rsi_swing_peak1 ?? null,
        rsi_swing_pullback: pos.rsi_swing_pullback ?? null,
        rsi_swing_rsi_now: pos.rsi_swing_rsi_now ?? null,
        // ── SMC context 1h ───────────────────────────────────────────
        smc_swing_bias: pos.smc_swing_bias ?? null,
        smc_nearest_ob_dist: pos.smc_nearest_ob_dist ?? null,
        smc_nearest_ob_type: pos.smc_nearest_ob_type ?? null,
        smc_last_choch_bias: pos.smc_last_choch_bias ?? null,
        // ── SignalContext — régimen de mercado (RSI+SMC integrado) ───
        ctx_label: pos.ctx_label ?? null,
        ctx_score: pos.ctx_score ?? null,
        ctx_oversold_plateau: pos.ctx_oversold_plateau ?? null,
        ctx_oversold_plateau_candles: pos.ctx_oversold_plateau_candles ?? null,
        ctx_choch_1h: pos.ctx_choch_1h ?? null,
        ctx_nearest_bullish_ob_dist: pos.ctx_nearest_bullish_ob_dist ?? null,
        ctx_rsi1h_delta_3c: pos.ctx_rsi1h_delta_3c ?? null,
        ctx_require_peak2: pos.ctx_require_peak2 ?? null,
      });
      fs.writeFileSync(filePath, JSON.stringify(trades, null, 2));
      // Evento de cierre en events log (Bloque 5)
      if (pos.trade_id) {
        this.appendEvent(pos.trade_id, 'TRADE_CLOSED', {
          symbol,
          direction: pos.direction,
          outcome,
          exit_source: exitMeta.exit_source,
          exit_class: exitMeta.exit_class,
          pnl_net_usd: netPnl,
          pnl_source: pnlSource,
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
        JSON.stringify({
          ts: new Date().toISOString(),
          trade_id: tradeId,
          event,
          ...data,
        }) + '\n';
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

  private onColibriGuardBeSet(symbol: string, newSlAlgoId: number): void {
    const pos = this.state[symbol];
    if (!pos?.open) return;
    this.state[symbol] = { ...pos, slAlgoId: newSlAlgoId };
    this.persistState();
  }

  // ─── IC Matrix — entrada validada por datos, sin filtro de scoring ───────────
  //
  // Llamado por EntryExecutorService cuando el mecanismo de entrada (BB_DUAL o
  // FAILURE_SWING) encontró el precio de entrada dentro de la ventana IC.
  // Bypasea el filtro por símbolo — la validación estadística ya la hizo la matriz.

  async receiveIcEntry(entry: import('../ic-matrix/ic-matrix.types').EntryReadySignal): Promise<void> {
    const { symbol, direction, entryPrice, sl_pct, tp_pct } = entry;
    // capital ya no existe en EntryReadySignal — receiveIcEntry es legacy (no se llama en el nuevo flujo)
    const capital = 0;

    // Lock de concurrencia: evita doble entrada si receiveIcEntry es llamado
    // simultáneamente antes de que this.state[symbol].open se actualice (~2s de delay)
    if (this.icEntryLock.has(symbol)) {
      this.logger.warn(`[IC] ${symbol}: entrada ya en progreso — llamada concurrente ignorada`);
      return;
    }
    if (this.state[symbol]?.open) {
      this.logger.warn(`[IC] ${symbol}: posición ya abierta — señal ignorada`);
      return;
    }
    this.icEntryLock.add(symbol);

    const paramsFile = this.loadParams();
    if (!paramsFile?.global.enabled) {
      this.logger.warn(`[IC] Colibrí deshabilitado globalmente — señal ignorada`);
      this.icEntryLock.delete(symbol);
      return;
    }

    if (direction === 'LONG' && !paramsFile.global.long_enabled) {
      this.logger.warn(`[IC] LONGs deshabilitados globalmente — señal ignorada`);
      this.icEntryLock.delete(symbol);
      return;
    }

    // Límite de posiciones simultáneas — protección ante correlación de mercado
    const maxConcurrent = (paramsFile.global as Record<string, unknown>)['max_concurrent_ic_positions'] as number ?? 3;
    const openCount = Object.values(this.state).filter((s) => s?.open).length;
    if (openCount >= maxConcurrent) {
      this.logger.warn(
        `[IC] ${symbol}: límite de posiciones simultáneas alcanzado (${openCount}/${maxConcurrent}) — señal ignorada`,
      );
      this.icEntryLock.delete(symbol);
      return;
    }

    // Chequeo de presupuesto diario de riesgo
    const budgetCheck = this.capitalState.preTradeCheck('ic_matrix', {
      symbol,
      direction,
      margin_usd: capital,
      leverage: entry.leverage,
      sl_pct: entry.sl_pct,
    });
    if (!budgetCheck.ok) {
      this.logger.warn(`[IC] ${symbol}: presupuesto diario agotado — maxLoss=${budgetCheck.max_loss_usd.toFixed(2)} ${budgetCheck.reason}`);
      return;
    }

    const leverage = entry.leverage;

    const tradeId = `COL-IC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${symbol}-${direction}-${String(Date.now()).slice(-4)}`;

    const entryLine = `ALERT:COLIBRI:IC_ENTRY sym=${symbol} dir=${direction} ic=${entry.ic4h} icir=${entry.icir} capital=${capital} leverage=${leverage}x mechanism=${entry.mechanism}`;
    process.stdout.write(`${entryLine}\n`);

    try {
      const result = await this.executor.executeLimitEntry(symbol, {
        type: 'LIMIT',
        side: direction,
        capital,
        leverage,
        sl_pct,
        tp_pct,
        monitor_params: { ob_high: null, ob_low: null, choch_level: null, rsi_entry: entry.icContext.rsi1h },
      });

      const fill = parseFloat((result.fill as any).avgPrice) || parseFloat(result.fill.price as unknown as string) || entryPrice;

      const pos: ColibriPosition = {
        open: true,
        direction,
        entry: fill,
        tp: result.tpPrice,
        sl: result.slPrice,
        qty: result.fill.qty,
        slAlgoId: result.slAlgoId,
        tpAlgoId: result.tpAlgoId,
        openTs: new Date().toISOString(),
        score: Math.round(Math.abs(entry.ic4h) * 100),
        conviction: entry.signalType === 'FAILURE_SWING' ? 'ALTA' : 'MEDIA',
        reason: `IC Matrix: ${entry.icContext.s1}+${entry.icContext.s2}+${entry.icContext.rsiZone}`,
        trade_id: tradeId,
        entry_trigger: '15M',
        rsi_1h_entry: entry.icContext.rsi1h,
      };

      this.state[symbol] = pos;
      this.persistState();
      const params = paramsFile?.symbols?.[symbol];
      // Pressure desactivado para IC Matrix — salida solo por SL/TP de Binance.
      // Reactivar cuando implementemos pressure basado en VSA (NTI + vol institucional).
      this.colibriGuard.start({
        symbol,
        side: direction,
        entry: fill,
        tp: result.tpPrice,
        qty: result.fill.qty,
        slAlgoId: result.slAlgoId,
        tpAlgoId: result.tpAlgoId,
        leverage,
        tradeId,
        beLockTriggerPct: params?.break_even_lock?.trigger_pct,
        beLockFloorPct: params?.break_even_lock?.floor_pct,
        profitLockTriggerPct: params?.profit_lock?.trigger_pct,
        profitLockFloorPct: params?.profit_lock?.floor_pct,
        dangerTriggerPct: params?.danger_check?.trigger_pct,
        dangerPressureFailsafePct: params?.danger_check?.pressure_failsafe_pct,
        pressureExitScoreThreshold: 999, // desactivado — IC Matrix usa solo SL/TP
        pressureLossZonePct: 999,
        pressureCvdAdverseThreshold: -999,
        pressureNoProgressMinutes: 9999,
        pressureNoProgressMinMovePct: 0,
        pressureUse5mFilter: false,
        pressureConsecutiveExitCandles: 999,
        onClose: (exitPrice, outcome) => void this.onClose(symbol, exitPrice, outcome),
        onBeSet: (newSlAlgoId) => this.onColibriGuardBeSet(symbol, newSlAlgoId),
      });

      process.stdout.write(`ALERT:COLIBRI:ENTRY_CONFIRMED sym=${symbol} dir=${direction} entry=${fill} sl=${result.slPrice} tp=${result.tpPrice} trade_id=${tradeId}\n`);
      logIcPosition(symbol, direction, fill, result.slPrice, result.tpPrice, tradeId);
    } catch (err: unknown) {
      const msg = (err as Error).message;
      process.stdout.write(`ALERT:COLIBRI:TRADE_ERROR sym=${symbol} ic_entry error=${msg}\n`);
    } finally {
      this.icEntryLock.delete(symbol);
    }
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
