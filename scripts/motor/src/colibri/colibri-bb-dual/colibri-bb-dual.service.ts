import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ExecutorService } from '../../executor/executor.service';
import { CapitalStateService } from '../../capital/capital-state.service';
import { SqueezeService } from '../../squeeze/squeeze.service';
import { ColibriGuardService } from '../../colibri-guard/colibri-guard.service';
import { BbDualTradeService } from './bb-dual-trade.service';
import {
  COLIBRI_SYMBOLS,
  type ColibriSignal,
  type ColibriSymbolParams,
} from '../colibri.config';
import type { ColibriPosition, ColibriState } from '../colibri.service';

// ─── Paths ────────────────────────────────────────────────────────────────────

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/colibri-state.json',
);

const PARAMS_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/colibri-params.json',
);

const LIVE_OPS_DIR = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/live-operations/colibri',
);

const THESIS_LOG_DIR = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/live-operations/colibri/thesis-watcher',
);

// ─── Tipos internos ───────────────────────────────────────────────────────────

interface BbDualParams {
  enabled: boolean;
  capital: number;
  leverage: number;
  sl_pct: number;
  /** Porcentaje máximo del camino hacia mid-band ya recorrido — stale check */
  stale_threshold_pct: number;
  /** Ticks del watcher (cada 60s) antes de escalada si tesis rota */
  thesis_break_grace_ticks: number;
}

interface BbDualParamsFile {
  global: { enabled: boolean };
  symbols: Record<string, ColibriSymbolParams & { bb_dual?: BbDualParams }>;
}

interface ThesisState {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  entryPrice: number;
  bbMid: number;
  ci14AtEntry: number;
  breakTicks: number;
  qty: number;
  openTs: string;
  tradeId: string; // trazabilidad — mismo ID que fluye a todos los live-ops
}

const THESIS_WATCHER_INTERVAL_MS = 60_000;
const THESIS_BREAK_CI_THRESHOLD = 45; // CI < 45 → mercado dejó de ser lateral

// ─── Helper ───────────────────────────────────────────────────────────────────

function generateTradeId(symbol: string, direction: string): string {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = String(Date.now()).slice(-4);
  return `COL-BB-${date}-${symbol}-${direction}-${suffix}`;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class ColibribbdualService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ColibribbdualService.name);

  // Señal cooldown independiente de T1+ET — BB_DUAL_V2 tiene su propio ciclo
  private readonly signalCooldown = new Map<string, number>();
  private readonly SIGNAL_COOLDOWN_MS = 90 * 60 * 1000;

  // ThesisWatcher — estado por posición abierta
  private readonly thesisMap = new Map<string, ThesisState>();
  private watcherTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly executor: ExecutorService,
    private readonly capitalState: CapitalStateService,
    private readonly squeeze: SqueezeService,
    private readonly guard: ColibriGuardService,
    private readonly tradeService: BbDualTradeService,
  ) {}

  onModuleInit(): void {
    // ThesisWatcher deshabilitado — BB_DUAL_V2 señal externa desconectada (IC Matrix es el scanner activo)
    // Reactivar si se reconecta handleSignal() desde un scanner externo.
    // this.watcherTimer = setInterval(
    //   () => void this.runThesisWatcher(),
    //   THESIS_WATCHER_INTERVAL_MS,
    // );
  }

  onModuleDestroy(): void {
    if (this.watcherTimer) clearInterval(this.watcherTimer);
  }

  // ─── Entrada principal ────────────────────────────────────────────────────

  async handleSignal(
    signal: ColibriSignal,
    sharedState: ColibriState,
  ): Promise<{ accepted: boolean; reason: string }> {
    const { symbol, direction } = signal;

    // 1. Símbolo registrado
    const cfg = COLIBRI_SYMBOLS[symbol];
    if (!cfg)
      return this.reject(
        `Símbolo no configurado: ${symbol}`,
        symbol,
        direction,
      );

    // 2. Params BB_DUAL desde colibri-params.json
    const paramsFile = this.loadParams();
    if (!paramsFile?.global.enabled)
      return this.reject(
        'Colibrí deshabilitado globalmente',
        symbol,
        direction,
      );

    const symParams = paramsFile.symbols[symbol];
    const bbDualParams = symParams?.bb_dual;
    if (!bbDualParams?.enabled) {
      return this.reject(
        `${symbol} sin config bb_dual habilitada`,
        symbol,
        direction,
      );
    }

    // 3. Sin posición abierta (estado compartido con T1+ET)
    if (sharedState[symbol]?.open) {
      return this.reject(
        `${symbol} ya tiene posición abierta`,
        symbol,
        direction,
      );
    }

    // 4. Signal cooldown propio
    const cooldownKey = `${symbol}:${direction}`;
    const lastTs = this.signalCooldown.get(cooldownKey) ?? 0;
    if (Date.now() - lastTs < this.SIGNAL_COOLDOWN_MS) {
      const minAgo = Math.round((Date.now() - lastTs) / 60000);
      return this.reject(
        `BB_DUAL cooldown activo — misma señal hace ${minAgo}min`,
        symbol,
        direction,
      );
    }

    // 5. Per-symbol filter — rama BB_DUAL_V2 (el filtro ya distingue por source)
    const filterResult = cfg.filter(signal);
    this.logSignalBox(
      symbol,
      direction,
      filterResult.score,
      filterResult.reason,
    );
    if (!filterResult.approved) {
      return this.reject(
        `Filtro per-símbolo: ${filterResult.reason}`,
        symbol,
        direction,
      );
    }

    // 6. Capital check
    const check = this.capitalState.preTradeCheck('colibri', {
      symbol,
      direction,
      margin_usd: bbDualParams.capital,
      leverage: bbDualParams.leverage,
      sl_pct: bbDualParams.sl_pct,
    });
    if (!check.ok) {
      const msg = check.reason ?? 'Capital insuficiente';
      return this.reject(msg, symbol, direction);
    }
    const effectiveCapital = check.effective_margin_usd ?? bbDualParams.capital;

    // 7. Stale check — ¿el precio ya recorrió demasiado del camino hacia mid-band?
    const staleResult = await this.checkStale(
      signal,
      bbDualParams.stale_threshold_pct,
    );
    if (!staleResult.ok) {
      return this.reject(`Stale: ${staleResult.reason}`, symbol, direction);
    }

    // 8. Ejecución directa — sin pending queue, sin worker
    const tradeId = generateTradeId(symbol, direction);
    sharedState[symbol] = { open: true, direction, pendingLimit: true };
    this.persistState(sharedState);

    process.stdout.write(
      `ALERT:COLIBRI_BBD:ENTRY_APPROVED sym=${symbol} dir=${direction} score=${filterResult.score} capital=${effectiveCapital.toFixed(2)} leverage=${bbDualParams.leverage}x tradeId=${tradeId}\n`,
    );

    try {
      // TP dinámico: distancia desde entry hasta bb_mid
      const bbMid =
        signal.bb_mid ?? signal.entry * (direction === 'SHORT' ? 0.99 : 1.01);
      const tpPct = (Math.abs(signal.entry - bbMid) / signal.entry) * 100;

      const result = await this.executor.executeLimitEntry(symbol, {
        type: 'LIMIT',
        side: direction,
        capital: effectiveCapital,
        leverage: bbDualParams.leverage,
        sl_pct: bbDualParams.sl_pct,
        tp_pct: tpPct,
        monitor_params: {
          ob_high: null,
          ob_low: null,
          choch_level: null,
          rsi_entry: signal.rsi1h,
        },
      });

      const entryPrice =
        parseFloat((result.fill as any).avgPrice) ||
        parseFloat(result.fill.price as unknown as string) ||
        bbMid / (1 + tpPct / 100);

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
        score: filterResult.score,
        conviction: filterResult.conviction,
        reason: filterResult.reason,
        trade_id: tradeId,
        entry_trigger: '15M',
        rsi_1h_entry: signal.rsi1h,
        vol_entry: signal.volRatio,
        mecha_entry: signal.mechaPct,
        btc_bias: signal.btcBias,
        hour_utc: signal.hourUTC,
        funding_entry: signal.funding,
        bb_pct_entry: signal.bb_pct,
      };

      sharedState[symbol] = pos;
      this.persistState(sharedState);
      this.signalCooldown.set(cooldownKey, Date.now());

      // Activar ThesisWatcher para esta posición
      this.thesisMap.set(symbol, {
        symbol,
        direction,
        entryPrice,
        bbMid,
        ci14AtEntry: signal.ci14 ?? 60,
        breakTicks: 0,
        qty: result.fill.qty,
        openTs: pos.openTs ?? new Date().toISOString(),
        tradeId,
      });

      this.tradeService.onOpen(symbol, pos, tradeId);
      process.stdout.write(
        `ALERT:COLIBRI_BBD:ENTERED sym=${symbol} dir=${direction} entry=${entryPrice} tp=${result.tpPrice} sl=${result.slPrice} tradeId=${tradeId}\n`,
      );

      // ColibriGuard — config relajada para mean-reversion lateral
      // BE/profit lock desactivados: BB_DUAL no gestiona SL dinámico (el time stop es la salida primaria)
      // Pressure relajada: movimientos lentos y uniformes, no momentum — umbrales más tolerantes
      this.guard.start({
        symbol,
        side: direction,
        entry: entryPrice,
        tp: result.tpPrice,
        qty: result.fill.qty,
        slAlgoId: result.slAlgoId,
        tpAlgoId: result.tpAlgoId,
        leverage: bbDualParams.leverage,
        tradeId,
        beLockTriggerPct: 999,
        beLockFloorPct: 999,
        profitLockTriggerPct: 999,
        profitLockFloorPct: 999,
        dangerTriggerPct: 999,
        dangerPressureFailsafePct: 999,
        pressureExitScoreThreshold: 4,
        pressureLossZonePct: 0.6,
        pressureNoProgressMinutes: 20,
        pressureConsecutiveExitCandles: 4,
        onClose: (exitPrice, outcome) =>
          void this.onGuardClose(symbol, exitPrice, outcome, sharedState),
      });

      return { accepted: true, reason: 'BB_DUAL_V2 entrada ejecutada' };
    } catch (err) {
      const errMsg = (err as Error).message;
      this.logger.error(`[${symbol}] Error en ejecución: ${errMsg}`);
      sharedState[symbol] = { open: false };
      this.persistState(sharedState);
      process.stdout.write(
        `ALERT:TRADE_ERROR BBD sym=${symbol} err=${errMsg}\n`,
      );
      return this.reject(`Error ejecución: ${errMsg}`);
    }
  }

  // ─── ThesisWatcher ────────────────────────────────────────────────────────

  private async runThesisWatcher(): Promise<void> {
    for (const [symbol, thesis] of this.thesisMap.entries()) {
      try {
        await this.evaluateThesis(symbol, thesis);
      } catch (err) {
        this.logger.warn(
          `[${symbol}] ThesisWatcher error: ${(err as Error).message}`,
        );
      }
    }
  }

  private async evaluateThesis(
    symbol: string,
    thesis: ThesisState,
  ): Promise<void> {
    const squeeze = await this.squeeze.getSeries({ symbol, limit: 30 });
    const ci = squeeze.ci14;
    const sqzOn = squeeze.sqzOn;
    const curPrice = squeeze.curClose;

    const thesisBroken =
      ci < THESIS_BREAK_CI_THRESHOLD || // lateral terminó — mercado en tendencia
      sqzOn; // nuevo squeeze formándose — posible breakout

    if (!thesisBroken) {
      if (thesis.breakTicks > 0) {
        // Tesis se recuperó — registrar la recuperación
        thesis.breakTicks = 0;
        this.appendThesisLog(
          thesis,
          'RECOVERED',
          ci,
          sqzOn,
          curPrice,
          'tesis recuperada',
        );
      }
      return;
    }

    thesis.breakTicks++;
    const breakReason = sqzOn
      ? `sqzOn=true`
      : `ci=${ci.toFixed(1)}<${THESIS_BREAK_CI_THRESHOLD}`;

    process.stdout.write(
      `ALERT:COLIBRI_BBD:THESIS_BREAK sym=${symbol} dir=${thesis.direction} ticks=${thesis.breakTicks} reason=${breakReason}\n`,
    );

    if (thesis.breakTicks >= 3) {
      this.logger.warn(
        `[${symbol}] ThesisWatcher: 3 ticks rota → cierre MARKET`,
      );
      try {
        const closePrice = squeeze.curClose;
        this.appendThesisLog(
          thesis,
          'CLOSE_MARKET',
          ci,
          sqzOn,
          closePrice,
          breakReason,
        );

        await this.executor.closeMarket(symbol, thesis.direction, thesis.qty);
        this.thesisMap.delete(symbol);
        this.guard.stop(symbol);

        const minimalPos: import('../colibri.service').ColibriPosition = {
          open: true,
          direction: thesis.direction,
          entry: thesis.entryPrice,
          qty: thesis.qty,
          openTs: thesis.openTs,
        };
        await this.tradeService.onClose(
          symbol,
          minimalPos,
          closePrice,
          'THESIS_CLOSE',
        );
      } catch (closeErr) {
        this.logger.error(
          `[${symbol}] Error cerrando por tesis: ${(closeErr as Error).message}`,
        );
        process.stdout.write(
          `ALERT:TRADE_ERROR BBD_THESIS sym=${symbol} err=${(closeErr as Error).message}\n`,
        );
      }
    } else if (thesis.breakTicks === 2) {
      this.appendThesisLog(
        thesis,
        'PRESSURE_ESCALATED',
        ci,
        sqzOn,
        curPrice,
        breakReason,
      );
      // eslint-disable-next-line @typescript-eslint/no-unsafe-call
      this.guard.escalatePressure(symbol, {
        pressureExitScoreThreshold: 2,
        pressureLossZonePct: 0.3,
        pressureNoProgressMinutes: 8,
        pressureConsecutiveExitCandles: 2,
      });
      process.stdout.write(
        `ALERT:COLIBRI_BBD:THESIS_PRESSURE sym=${symbol} dir=${thesis.direction} ticks=2\n`,
      );
    } else {
      // Tick 1 — warning, puede ser ruido
      this.appendThesisLog(thesis, 'WARNING', ci, sqzOn, curPrice, breakReason);
    }
  }

  /** Persiste cada tick relevante del ThesisWatcher en JSONL diario por trade_id */
  private appendThesisLog(
    thesis: ThesisState,
    event: 'WARNING' | 'PRESSURE_ESCALATED' | 'CLOSE_MARKET' | 'RECOVERED',
    ci: number,
    sqzOn: boolean,
    curPrice: number,
    reason: string,
  ): void {
    try {
      if (!fs.existsSync(THESIS_LOG_DIR))
        fs.mkdirSync(THESIS_LOG_DIR, { recursive: true });
      const date = new Date().toISOString().slice(0, 10);
      const dayDir = path.join(THESIS_LOG_DIR, date);
      if (!fs.existsSync(dayDir)) fs.mkdirSync(dayDir, { recursive: true });

      const pnlEst =
        thesis.direction === 'SHORT'
          ? (thesis.entryPrice - curPrice) * thesis.qty
          : (curPrice - thesis.entryPrice) * thesis.qty;

      const line = JSON.stringify({
        ts: new Date().toISOString(),
        trade_id: thesis.tradeId,
        event,
        symbol: thesis.symbol,
        direction: thesis.direction,
        break_ticks: thesis.breakTicks,
        ci14: parseFloat(ci.toFixed(2)),
        sqz_on: sqzOn,
        cur_price: curPrice,
        entry_price: thesis.entryPrice,
        bb_mid: thesis.bbMid,
        pnl_est: parseFloat(pnlEst.toFixed(2)),
        reason,
      });
      fs.appendFileSync(
        path.join(dayDir, `${thesis.tradeId}.jsonl`),
        line + '\n',
        'utf8',
      );
    } catch {
      // no bloquear el watcher
    }
  }

  /** Llamar desde colibri.service.ts cuando una posición BB_DUAL cierra (TP/SL/reconciler) */
  onPositionClosed(symbol: string): void {
    this.thesisMap.delete(symbol);
  }

  // ─── Callback de ColibriGuard ─────────────────────────────────────────────

  private async onGuardClose(
    symbol: string,
    exitPrice: number,
    outcome:
      | 'TP_HIT'
      | 'SL_HIT'
      | 'SL_BE_HIT'
      | 'PROFIT_LOCK_HIT'
      | 'MANUAL'
      | 'PRESSURE_EXIT',
    sharedState: ColibriState,
  ): Promise<void> {
    const pos = sharedState[symbol];
    if (!pos?.open) return;

    this.thesisMap.delete(symbol);

    // Mapear outcome del guard al tipo de BbDualTradeService
    const mappedOutcome =
      outcome === 'PRESSURE_EXIT'
        ? 'PRESSURE_EXIT'
        : outcome === 'TP_HIT'
          ? 'TP_HIT'
          : outcome === 'SL_HIT' ||
              outcome === 'SL_BE_HIT' ||
              outcome === 'PROFIT_LOCK_HIT'
            ? 'SL_HIT'
            : 'PRESSURE_EXIT';

    // Limpiar estado antes de delegar — el sub-service no toca sharedState
    this.thesisMap.delete(symbol);
    sharedState[symbol] = { open: false };
    this.persistState(sharedState);

    // Delegar PnL + capital + log al sub-service
    await this.tradeService.onClose(symbol, pos, exitPrice, mappedOutcome);
  }

  // ─── Stale check ─────────────────────────────────────────────────────────

  private async checkStale(
    signal: ColibriSignal,
    staleThresholdPct: number,
  ): Promise<{ ok: boolean; reason?: string }> {
    const { symbol, direction } = signal;
    const bbMid = signal.bb_mid;
    if (!bbMid) {
      // Sin bb_mid en la señal — skip stale check (scanner legacy o missing field)
      return { ok: true };
    }

    try {
      const squeeze = await this.squeeze.getSeries({ symbol, limit: 5 });
      const currentPrice = squeeze.curClose;
      const totalRange = Math.abs(signal.entry - bbMid);
      if (totalRange < 0.0001) return { ok: true }; // rango mínimo irrelevante

      const distToMid = Math.abs(currentPrice - bbMid);
      const pctConsumed = 1 - distToMid / totalRange;

      if (pctConsumed > staleThresholdPct) {
        return {
          ok: false,
          reason: `precio recorrió ${(pctConsumed * 100).toFixed(0)}% del camino al mid-band (threshold ${(staleThresholdPct * 100).toFixed(0)}%)`,
        };
      }

      // Verificar también que el precio no se alejó en dirección adversa (nuevo extremo)
      if (direction === 'SHORT' && currentPrice > signal.entry * 1.005) {
        return {
          ok: false,
          reason: `precio subió +0.5% desde el trigger — posible continuación alcista`,
        };
      }
      if (direction === 'LONG' && currentPrice < signal.entry * 0.995) {
        return {
          ok: false,
          reason: `precio bajó -0.5% desde el trigger — posible continuación bajista`,
        };
      }

      return { ok: true };
    } catch {
      // Si falla el fetch del precio — dejar pasar (no bloquear por error de red)
      return { ok: true };
    }
  }

  // ─── Persistencia ─────────────────────────────────────────────────────────

  private persistState(state: ColibriState): void {
    try {
      fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
    } catch (err) {
      this.logger.error(`Error persistiendo estado: ${(err as Error).message}`);
    }
  }

  private loadParams(): BbDualParamsFile | null {
    try {
      return JSON.parse(
        fs.readFileSync(PARAMS_PATH, 'utf-8'),
      ) as BbDualParamsFile;
    } catch {
      return null;
    }
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private reject(
    reason: string,
    symbol = '?',
    direction = '?',
  ): { accepted: boolean; reason: string } {
    const DIM = '\x1b[2m',
      R = '\x1b[0m',
      CYN = '\x1b[36m';
    process.stdout.write(
      `${CYN}┌─ 🦋 BB_DUAL_V2 — SKIP ─────────────────────────────────────────┐${R}\n` +
        `${CYN}|${R}  ${symbol}  ${direction}  ${DIM}${reason}${R}\n` +
        `${CYN}└────────────────────────────────────────────────────────────────┘${R}\n`,
    );
    return { accepted: false, reason };
  }

  private logSignalBox(
    symbol: string,
    direction: string,
    score: number,
    reason: string,
  ): void {
    const dirArrow = direction === 'SHORT' ? '▼' : '▲';
    process.stdout.write(
      `┌─ 🦋 BB_DUAL_V2 ──────────────────────────────────────────────┐\n` +
        `|  ${symbol}  ${dirArrow} ${direction}  score=${score}\n` +
        `|  ${reason}\n` +
        `└──────────────────────────────────────────────────────────────┘\n`,
    );
  }
}
