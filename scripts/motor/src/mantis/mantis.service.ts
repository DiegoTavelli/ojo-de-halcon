import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import type {
  MantisConfig,
  MantisPosition,
  MantisDecision,
  MantisTradeResult,
  MantisSignalSnapshot,
} from '../types';
import { FetcherService } from '../fetcher/fetcher.service';
import { ExecutorService } from '../executor/executor.service';
import { NotifyService } from '../notify/notify.service';
import { CapitalStateService } from '../capital/capital-state.service';
import { TpWatcherService } from '../tp-watcher/tp-watcher.service';

const CONFIG_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/mantis_config.json',
);

const POSITIONS_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/mantis-positions.json',
);

const DECISIONS_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/mantis-decisions.json',
);

const TRADE_RESULTS_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/mantis-trade-results.json',
);

// Señal detectada esperando confirmación de Claude (no serializable — solo en memoria)
interface PendingSignal {
  cfg: MantisConfig;
  decision: MantisDecision;
  timeout: ReturnType<typeof setTimeout>;
}

@Injectable()
export class MantisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MantisService.name);

  // Estado en memoria
  private configs: MantisConfig[] = [];
  private positions: Map<string, MantisPosition> = new Map();
  private scanHandles: Map<string, ReturnType<typeof setInterval>> = new Map();
  private pendingSignals: Map<string, PendingSignal> = new Map();

  // Estado de detección v3 — persistente entre ticks, por símbolo
  private readonly distribState = new Map<
    string,
    { active: boolean; startTs: number | null }
  >();
  private readonly lastSignalTs = new Map<string, number>();
  private readonly CLUSTER_WINDOW_MS = 20 * 60 * 1000; // 20 min

  constructor(
    private readonly fetcher: FetcherService,
    private readonly executor: ExecutorService,
    private readonly notify: NotifyService,
    private readonly capitalState: CapitalStateService,
    private readonly tpWatcher: TpWatcherService,
  ) {}

  onModuleInit(): void {
    this.loadConfig();
    this.loadPositions();

    // Reanudar monitor de TP para posiciones que sobrevivieron un reinicio del motor
    for (const [symbol, pos] of this.positions) {
      const cfg = this.configs.find((c) => c.symbol === symbol);
      this.tpWatcher.start({
        ...this.buildTpWatcherConfig(pos, cfg),
        onClose: this.buildCloseCallback(symbol, pos),
      });
      this.logger.log(
        `Posición recuperada: ${symbol} SHORT @ ${pos.entry_price} — tp-watcher reanudado`,
      );
    }

    // Iniciar scanners solo para símbolos sin posición abierta
    const active = this.configs.filter((c) => c.active);
    for (const cfg of active) {
      if (!this.positions.has(cfg.symbol)) {
        this.startScanner(cfg);
      }
    }

    if (active.length === 0 && this.positions.size === 0) {
      this.logger.log('Mantis en espera — no hay símbolos activos');
    }
  }

  onModuleDestroy(): void {
    for (const h of this.scanHandles.values()) clearInterval(h);
    for (const p of this.pendingSignals.values()) clearTimeout(p.timeout);
  }

  // ─── API pública (usada por MantisController) ─────────────────────────────

  activate(
    symbol: string,
    pump_high: number,
    capital: number,
    leverage: number,
    options?: Partial<
      Pick<
        MantisConfig,
        | 'tp_pct'
        | 'funding_min'
        | 'alert_pct'
        | 'window_1m'
        | 'capa1_min'
        | 'capa2_conf'
      >
    >,
  ): void {
    const sym = symbol.toUpperCase();
    const idx = this.configs.findIndex((c) => c.symbol === sym);
    const cfg: MantisConfig = {
      symbol: sym,
      pump_high,
      capital,
      leverage,
      active: true,
      ...options,
    };
    if (idx >= 0) {
      this.configs[idx] = cfg;
    } else {
      this.configs.push(cfg);
    }
    this.saveConfig();
    this.startScanner(cfg);
    this.logger.log(
      `Mantis activado: ${sym} | pump_high=${pump_high} | capital=${capital} | leverage=${leverage}x`,
    );
  }

  deactivate(symbol: string): void {
    const sym = symbol.toUpperCase();
    const cfg = this.configs.find((c) => c.symbol === sym);
    if (cfg) {
      cfg.active = false;
      this.saveConfig();
    }
    this.stopScanner(sym);
    this.distribState.delete(sym);
    this.lastSignalTs.delete(sym);
    this.logger.log(`Mantis desactivado: ${sym}`);
  }

  getStatus(): {
    configs: MantisConfig[];
    positions: MantisPosition[];
    pendingSignals: string[];
  } {
    return {
      configs: this.configs,
      positions: Array.from(this.positions.values()),
      pendingSignals: Array.from(this.pendingSignals.keys()),
    };
  }

  /**
   * Claude llama este endpoint para aprobar la entrada.
   * POST /mantis/confirm/:symbol  { reason?: string }
   */
  confirmEntry(
    symbol: string,
    reason?: string,
  ): { ok: boolean; message: string } {
    const sym = symbol.toUpperCase();
    const pending = this.pendingSignals.get(sym);
    if (!pending) {
      return { ok: false, message: `Sin señal pendiente para ${sym}` };
    }
    clearTimeout(pending.timeout);
    this.pendingSignals.delete(sym);

    pending.decision.action = 'confirm';
    pending.decision.action_ts = Date.now();
    if (reason) pending.decision.reason = reason;

    void this.enter(pending.cfg, pending.decision).catch((e: Error) => {
      this.logger.error(
        `${sym}: entrada fallida tras confirmación: ${e.message}`,
      );
    });

    this.logger.log(`${sym}: confirmado por Claude — ${reason ?? 'sin razón'}`);
    return {
      ok: true,
      message: `Entrada confirmada — ejecutando MARKET SHORT ${sym}`,
    };
  }

  /**
   * Claude llama este endpoint para rechazar la entrada.
   * POST /mantis/skip/:symbol  { reason?: string }
   */
  skipEntry(symbol: string, reason?: string): { ok: boolean; message: string } {
    const sym = symbol.toUpperCase();
    const pending = this.pendingSignals.get(sym);
    if (!pending) {
      return { ok: false, message: `Sin señal pendiente para ${sym}` };
    }
    clearTimeout(pending.timeout);

    pending.decision.action = 'skip';
    pending.decision.action_ts = Date.now();
    if (reason) pending.decision.reason = reason;

    this.appendDecision(pending.decision);
    this.pendingSignals.delete(sym);

    this.logger.log(`${sym}: rechazado por Claude — ${reason ?? 'sin razón'}`);

    // Reiniciar scanner para no perder próxima oportunidad
    const cfgLive = this.configs.find((c) => c.symbol === sym);
    if (cfgLive?.active) this.startScanner(cfgLive);

    return { ok: true, message: `Señal ${sym} descartada` };
  }

  // ─── Scanner loop ──────────────────────────────────────────────────────────

  private startScanner(cfg: MantisConfig): void {
    const sym = cfg.symbol;
    // Si ya corre un scanner, lo reemplazamos
    const existing = this.scanHandles.get(sym);
    if (existing) clearInterval(existing);

    // Limpiar estado de detección para evitar distribuciones fantasmas
    this.distribState.delete(sym);

    this.logger.log(`Scanner iniciado: ${sym}`);
    // Primera ejecución inmediata, luego cada 60s
    void this.tick(cfg);
    const handle = setInterval(() => void this.tick(cfg), 60_000);
    this.scanHandles.set(sym, handle);
  }

  private stopScanner(symbol: string): void {
    const h = this.scanHandles.get(symbol);
    if (h) {
      clearInterval(h);
      this.scanHandles.delete(symbol);
    }
  }

  private async tick(cfg: MantisConfig): Promise<void> {
    // Si ya hay posición abierta en este símbolo, el scanner no opera
    if (this.positions.has(cfg.symbol)) return;

    try {
      const result = await this.evaluate(cfg);

      if (result.signal === 'ENTRY_SIGNAL') {
        this.logger.log(
          `${cfg.symbol}: ENTRY_SIGNAL — patrón=${result.pattern} score_conf=${result.score_conf} C1=${result.capa1_count}/4 — esperando validación Claude (90s)`,
        );
        this.stopScanner(cfg.symbol);
        void this.emitSignalAndWait(cfg, result).catch((e: Error) => {
          this.logger.error(
            `${cfg.symbol}: emitSignalAndWait error: ${e.message}`,
          );
        });
      } else if (result.signal === 'PARTIAL_SIGNAL') {
        const msg = [
          `ALERT:MANTIS:PARTIAL_SIGNAL`,
          `symbol=${cfg.symbol}`,
          `pattern=${result.pattern}`,
          `score_conf=${result.score_conf}`,
          `capa1=${result.capa1_count}/4`,
          `dynamic_high=${result.dynamic_high.toFixed(6)}`,
          `funding=${result.funding.toFixed(4)}`,
        ].join(' ');
        process.stdout.write(msg + '\n');
        this.logger.warn(
          `${cfg.symbol}: PARTIAL_SIGNAL (patrón=${result.pattern} score=${result.score_conf} C1=${result.capa1_count}/4)`,
        );
      } else {
        this.logger.debug(
          `${cfg.symbol}: NONE [C1=${result.capa1_count}/4 f=${result.funding.toFixed(4)}%]`,
        );
      }
    } catch (e: unknown) {
      this.logger.error(`${cfg.symbol} tick error: ${(e as Error).message}`);
    }
  }

  // ─── Señal pendiente ───────────────────────────────────────────────────────

  private async emitSignalAndWait(
    cfg: MantisConfig,
    signal: {
      pattern: 'A' | 'B' | 'C' | null;
      score_conf: number;
      capa1_count: number;
      capa1_conditions: {
        lower_highs: boolean;
        vol_balance: boolean;
        weak_greens: boolean;
        tight_range: boolean;
      };
      dynamic_high: number;
      window_low: number;
      funding: number;
      currentPrice: number;
    },
  ): Promise<void> {
    const sym = cfg.symbol;

    if (this.pendingSignals.has(sym)) {
      this.logger.warn(`${sym}: señal ya pendiente — ignorando duplicado`);
      return;
    }

    const tpPct = cfg.tp_pct ?? 25;
    const slPrice =
      signal.dynamic_high > 0
        ? parseFloat((signal.dynamic_high * 1.025).toFixed(8))
        : parseFloat((cfg.pump_high * 1.025).toFixed(8));
    const estTpPrice = parseFloat(
      (signal.currentPrice * (1 - tpPct / 100)).toFixed(8),
    );
    const decisionTs = Date.now();

    // Contexto macro adicional para que Claude pueda vetar o confirmar
    let btcBias4h: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
    let btcChange1h = 0;
    let rsi4h = 0;
    let oiDelta1h = 0;
    let candles15mLast5: {
      o: number;
      h: number;
      l: number;
      c: number;
      vol: number;
    }[] = [];
    let depthRatio = 1;

    try {
      const [btcK4h, btcK1h, symK4h, oi, sym15m, depth] = await Promise.all([
        this.fetcher.btcKlines('4h', 4),
        this.fetcher.btcKlines('1h', 3),
        this.fetcher.symKlines(sym, '4h', 20),
        this.fetcher.symOiDelta1h(sym),
        this.fetcher.symKlines(sym, '15m', 7),
        this.fetcher.symDepthRatio(sym),
      ]);

      // btc_bias_4h: ¿los últimos 2 cierres de BTC 4h suben?
      const btcC = (btcK4h as { c: number }[]).map((k) => k.c);
      if (btcC.length >= 3) {
        const up = btcC[btcC.length - 1] > btcC[btcC.length - 2];
        const prevUp = btcC[btcC.length - 2] > btcC[btcC.length - 3];
        btcBias4h =
          up && prevUp ? 'BULLISH' : !up && !prevUp ? 'BEARISH' : 'NEUTRAL';
      }

      // btc_change_1h: variación % en la última hora completa
      const btcH = (btcK1h as { c: number }[]).map((k) => k.c);
      if (btcH.length >= 2) {
        const prev = btcH[btcH.length - 2];
        const curr = btcH[btcH.length - 1];
        btcChange1h =
          prev > 0 ? parseFloat((((curr - prev) / prev) * 100).toFixed(3)) : 0;
      }

      // rsi_4h: RSI-14 del símbolo en 4h
      const sym4hCloses = (symK4h as { c: number }[]).map((k) => k.c);
      if (sym4hCloses.length >= 15) {
        rsi4h = parseFloat(this.calcRSI(sym4hCloses, 14).toFixed(1));
      }

      oiDelta1h = parseFloat((oi as number).toFixed(3));

      // candles_15m_last5: últimas 5 velas 15m completadas
      const completed15m = (
        sym15m as { o: number; h: number; l: number; c: number; vol: number }[]
      ).slice(0, -1);
      candles15mLast5 = completed15m.slice(-5).map((k) => ({
        o: k.o,
        h: k.h,
        l: k.l,
        c: k.c,
        vol: parseFloat(k.vol.toFixed(0)),
      }));

      depthRatio = parseFloat((depth as number).toFixed(3));
    } catch (e: unknown) {
      this.logger.warn(
        `${sym}: contexto macro parcial — ${(e as Error).message}`,
      );
    }

    const snapshot: MantisSignalSnapshot = {
      price: signal.currentPrice,
      pump_high: cfg.pump_high,
      sl_price: slPrice,
      tp_price: estTpPrice,
      pattern: signal.pattern,
      score_conf: signal.score_conf,
      capa1_count: signal.capa1_count,
      capa1_conditions: signal.capa1_conditions,
      dynamic_high: signal.dynamic_high,
      window_low: signal.window_low,
      funding: signal.funding,
      capital: cfg.capital,
      leverage: cfg.leverage,
      tp_pct: tpPct,
      btc_bias_4h: btcBias4h,
      btc_change_1h: btcChange1h,
      rsi_4h: rsi4h,
      oi_delta_1h: oiDelta1h,
      candles_15m_last5: candles15mLast5,
      depth_ratio: depthRatio,
    };

    const decision: MantisDecision = {
      decision_ts: decisionTs,
      symbol: sym,
      action: 'timeout_skip', // default — sobreescrito en confirm/skip
      action_ts: 0,
      snapshot,
    };

    // Emit para Claude Code Monitor
    process.stdout.write(
      `ALERT:MANTIS:ENTRY_SIGNAL ${JSON.stringify({ symbol: sym, decision_ts: decisionTs, ...snapshot })}\n`,
    );

    this.logger.log(
      `${sym}: señal emitida — patrón=${signal.pattern} score_conf=${signal.score_conf} C1=${signal.capa1_count}/4 — esperando confirmación Claude (90s timeout)`,
    );

    const timeout = setTimeout(() => {
      this.logger.warn(
        `${sym}: señal expiró sin confirmación (90s) — skip automático`,
      );
      decision.action = 'timeout_skip';
      decision.action_ts = Date.now();
      this.appendDecision(decision);
      this.pendingSignals.delete(sym);
      process.stdout.write(`ALERT:MANTIS:SIGNAL_EXPIRED symbol=${sym}\n`);
      // Reiniciar scanner para la próxima oportunidad
      const cfgLive = this.configs.find((c) => c.symbol === sym);
      if (cfgLive?.active) this.startScanner(cfgLive);
    }, 90_000);

    this.pendingSignals.set(sym, { cfg, decision, timeout });
  }

  // ─── Evaluación de señal — Modelo v3 (Capa 0/1/2 en 1m) ─────────────────

  private async evaluate(cfg: MantisConfig): Promise<{
    signal: 'ENTRY_SIGNAL' | 'PARTIAL_SIGNAL' | 'NONE';
    pattern: 'A' | 'B' | 'C' | null;
    score_conf: number;
    capa1_count: number;
    capa1_conditions: {
      lower_highs: boolean;
      vol_balance: boolean;
      weak_greens: boolean;
      tight_range: boolean;
    };
    dynamic_high: number;
    window_low: number;
    funding: number;
    currentPrice: number;
  }> {
    const sym = cfg.symbol;
    const WINDOW = cfg.window_1m ?? 8;
    const CAPA1_MIN = cfg.capa1_min ?? 2;
    const CAPA2_CONF = cfg.capa2_conf ?? 1;
    // 35 = warmup MACD (26 slow + 9 signal), +WINDOW, +4 últimas para B, +5 buffer
    const FETCH_1M = WINDOW + 44;

    const [klines1m, klines15m, funding] = await Promise.all([
      this.fetcher.symKlines(sym, '1m', FETCH_1M),
      this.fetcher.symKlines(sym, '15m', 50),
      this.fetcher.symFunding(sym),
    ]);

    const completed1m = klines1m.slice(0, -1); // excluir vela 1m actual (abierta)
    const currentPrice = klines1m.at(-1)?.c ?? 0;
    const noSignal = {
      signal: 'NONE' as const,
      pattern: null as 'A' | 'B' | 'C' | null,
      score_conf: 0,
      capa1_count: 0,
      capa1_conditions: {
        lower_highs: false,
        vol_balance: false,
        weak_greens: false,
        tight_range: false,
      },
      dynamic_high: 0,
      window_low: 0,
      funding,
      currentPrice,
    };

    // Veto absoluto: funding ≤ mínimo configurado → nunca SHORT
    if (funding <= (cfg.funding_min ?? 0.03)) {
      this.logger.debug(
        `${sym}: veto funding=${funding.toFixed(4)} ≤ ${cfg.funding_min ?? 0.03}`,
      );
      return noSignal;
    }

    // Auto-update pump_high si el precio superó el pico configurado
    const recentHigh = Math.max(...completed1m.map((k) => k.h));
    if (recentHigh > cfg.pump_high) {
      cfg.pump_high = parseFloat(recentHigh.toFixed(8));
      this.saveConfig();
      this.logger.warn(`${sym}: pump_high actualizado → ${cfg.pump_high}`);
    }

    // ─ Capa 0 — contexto pump vigente ──────────────────────────────────────
    const completed15m = klines15m.slice(0, -1);
    const c0 = this.capa0Watch(completed15m, currentPrice, cfg);
    if (!c0.watch) {
      this.logger.debug(`${sym}: C0 skip — ${c0.reason}`);
      return noSignal;
    }

    // ─ Capa 1 — distribución 1m ────────────────────────────────────────────
    const c1 = this.capa1Distribution(completed1m, WINDOW);
    const distrib = this.distribState.get(sym) ?? {
      active: false,
      startTs: null,
    };

    if (!distrib.active) {
      if (c1.count >= CAPA1_MIN) {
        this.distribState.set(sym, { active: true, startTs: Date.now() });
        this.logger.debug(`${sym}: C1 distribución activada (${c1.count}/4)`);
        // Continuar evaluando C2 en la misma iteración
      } else {
        this.logger.debug(
          `${sym}: C1 wait ${c1.count}/${CAPA1_MIN} [${Object.entries(
            c1.conditions,
          )
            .filter(([, v]) => v)
            .map(([k]) => k)
            .join(',')}]`,
        );
        return {
          ...noSignal,
          capa1_count: c1.count,
          capa1_conditions: c1.conditions,
        };
      }
    } else {
      // Distribución activa — verificar que el precio no rompió al alza
      const last4Highs = completed1m.slice(-4).map((k) => k.h);
      const dynHigh = Math.max(...last4Highs);
      if (currentPrice > dynHigh * 1.02) {
        this.distribState.set(sym, { active: false, startTs: null });
        this.logger.debug(
          `${sym}: C1 reset — precio rompió dynamic_high al alza`,
        );
        return {
          ...noSignal,
          capa1_count: c1.count,
          capa1_conditions: c1.conditions,
          dynamic_high: dynHigh,
        };
      }
    }

    // ─ Capa 2 — trigger 1m ─────────────────────────────────────────────────
    const c2 = this.capa2Trigger(completed1m, funding, WINDOW);

    if (!c2.pattern) {
      this.logger.debug(
        `${sym}: dist. activa — sin patrón C2 aún [dyn_high=${c2.dynamicHigh.toFixed(4)} win_low=${c2.windowLow.toFixed(4)}]`,
      );
      return {
        ...noSignal,
        capa1_count: c1.count,
        capa1_conditions: c1.conditions,
        dynamic_high: c2.dynamicHigh,
        window_low: c2.windowLow,
      };
    }

    // ─ Cluster guard — primera señal en ventana 20min → PARTIAL (spike risk) ─
    const lastSig = this.lastSignalTs.get(sym) ?? 0;
    const isFirstInCluster = Date.now() - lastSig > this.CLUSTER_WINDOW_MS;
    const meetsConf = c2.score_conf >= CAPA2_CONF;

    const signal: 'ENTRY_SIGNAL' | 'PARTIAL_SIGNAL' =
      meetsConf && !isFirstInCluster ? 'ENTRY_SIGNAL' : 'PARTIAL_SIGNAL';

    this.lastSignalTs.set(sym, Date.now());

    // Resetear distribución: ENTRY_SIGNAL o primer spike del cluster
    if (signal === 'ENTRY_SIGNAL' || isFirstInCluster) {
      this.distribState.set(sym, { active: false, startTs: null });
    }

    const conf = [
      c2.detail.martillo ? 'martillo' : null,
      c2.detail.macd_neg ? 'MACD↓' : null,
      c2.detail.funding_hi ? 'fund_hi' : null,
    ]
      .filter(Boolean)
      .join('+');
    this.logger.log(
      `${sym}: ${signal} — patrón=${c2.pattern} score_conf=${c2.score_conf} (${conf || 'ninguno'}) C1=${c1.count}/4 cluster=${isFirstInCluster ? 'first' : 'confirmed'}`,
    );

    return {
      signal,
      pattern: c2.pattern,
      score_conf: c2.score_conf,
      capa1_count: c1.count,
      capa1_conditions: c1.conditions,
      dynamic_high: c2.dynamicHigh,
      window_low: c2.windowLow,
      funding,
      currentPrice,
    };
  }

  // ─── Entrada autónoma ─────────────────────────────────────────────────────

  private async enter(
    cfg: MantisConfig,
    decision: MantisDecision,
  ): Promise<void> {
    const symbol = cfg.symbol;
    const tpPct = cfg.tp_pct ?? 25;

    try {
      // 1. Orden MARKET — sin SL/TP (los colocamos manualmente con precios absolutos)
      const { qty, entryPrice } = await this.executor.executeMarketOnly(
        symbol,
        'SHORT',
        cfg.capital,
        cfg.leverage,
      );

      // 2. SL estructural: dynamic_high × 1.025 desde la señal (fallback: pump_high × 1.025)
      const snapshotDynHigh = (decision.snapshot as MantisSignalSnapshot)
        .dynamic_high;
      const slPrice =
        snapshotDynHigh > 0
          ? parseFloat((snapshotDynHigh * 1.025).toFixed(8))
          : parseFloat((cfg.pump_high * 1.025).toFixed(8));

      // 3. TP: entryPrice × (1 - tp_pct/100)
      const tpPrice = parseFloat((entryPrice * (1 - tpPct / 100)).toFixed(8));

      // 4. Colocar SL + TP en paralelo
      const [slAlgoId, tpAlgoId] = await Promise.all([
        this.executor.placeAlgoSL(symbol, 'SHORT', qty, slPrice),
        this.executor.placeAlgoTP(symbol, 'SHORT', qty, tpPrice),
      ]);

      // 5. Registrar posición en memoria
      const position: MantisPosition = {
        symbol,
        side: 'SHORT',
        entry_price: entryPrice,
        qty,
        sl_price: slPrice,
        tp_price: tpPrice,
        sl_algo_id: slAlgoId,
        tp_algo_id: tpAlgoId,
        entry_ts: Date.now(),
        tp_alerted: false,
        decision_ts: decision.decision_ts,
      };
      this.positions.set(symbol, position);
      this.savePositions();

      // Persistir la decisión con el precio real de entrada
      decision.entry_price = entryPrice;
      this.appendDecision(decision);

      this.logger.log(
        `MANTIS ENTRADA: ${symbol} SHORT @ ${entryPrice} | SL=${slPrice} (estructural) | TP=${tpPrice} (${tpPct}%) | qty=${qty}`,
      );

      // 6. stdout para Claude Code Monitor
      process.stdout.write(
        [
          'ALERT:MANTIS:ENTRY',
          `symbol=${symbol}`,
          `entry=${entryPrice}`,
          `sl=${slPrice}`,
          `tp=${tpPrice}`,
          `qty=${qty}`,
          `sl_algo=${slAlgoId}`,
          `tp_algo=${tpAlgoId}`,
        ].join(' ') + '\n',
      );

      // 7. Telegram (activar cuando esté configurado):
      // void this.notify.send(
      //   `🦗 <b>Mantis entró SHORT</b>\n` +
      //   `${symbol} @ ${entryPrice}\n` +
      //   `SL estructural: ${slPrice} (pump_high × 1.025)\n` +
      //   `TP: ${tpPrice} (-${tpPct}%)\n` +
      //   `Capital: $${cfg.capital} × ${cfg.leverage}x | qty=${qty}`,
      // );

      // 8. Registrar en capital-state
      this.capitalState.onOpen('mantis', {
        symbol,
        model: 'mantis',
        direction: 'SHORT',
        entry_price: entryPrice,
        qty,
        leverage: cfg.leverage,
        sl_algo_id: slAlgoId,
        tp_algo_id: tpAlgoId,
        note: `SL estructural $${slPrice} | TP $${tpPrice}`,
      });

      // 9. Iniciar tp-watcher
      this.tpWatcher.start({
        ...this.buildTpWatcherConfig(position, cfg),
        onClose: this.buildCloseCallback(symbol, position),
      });
    } catch (e: unknown) {
      this.logger.error(`${symbol} entrada fallida: ${(e as Error).message}`);
      process.stdout.write(
        `ALERT:TRADE_ERROR: MANTIS_ENTRY ${symbol} ${(e as Error).message}\n`,
      );
      // Registrar el intento fallido para el loop de aprendizaje
      decision.action = 'confirm_failed';
      decision.action_ts = Date.now();
      this.appendDecision(decision);
      // Reactivar scanner si fue un error transitorio
      const cfgReloaded = this.configs.find((c) => c.symbol === symbol);
      if (cfgReloaded?.active) this.startScanner(cfgReloaded);
    }
  }

  // ─── RSI Wilder (usado por emitSignalAndWait para contexto 4h) ───────────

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
      const gain = delta > 0 ? delta : 0;
      const loss = delta < 0 ? Math.abs(delta) : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
  }

  // ─── Helpers de detección v3 ─────────────────────────────────────────────

  /**
   * Capa 0 — Verifica que el contexto de pump siga vigente.
   * En el motor, pump_high fue configurado manualmente al activar Mantis.
   * C0 valida que el precio no colapsó (>50% bajo pico) y que hubo pump real.
   */
  private capa0Watch(
    completed15m: { o: number; h: number; l: number; c: number; vol: number }[],
    currentPrice: number,
    cfg: MantisConfig,
  ): { watch: boolean; reason: string } {
    const dropFromPeak =
      cfg.pump_high > 0
        ? (cfg.pump_high - currentPrice) / cfg.pump_high
        : 0;

    if (dropFromPeak > 0.5) {
      return {
        watch: false,
        reason: `pump_colapsado: -${(dropFromPeak * 100).toFixed(1)}% desde pico`,
      };
    }

    // Confirmar pump real en las últimas ~4h (16 velas 15m desde el índice -17)
    if (completed15m.length >= 17) {
      const price4hAgo = completed15m[completed15m.length - 17].c;
      const pump4h =
        price4hAgo > 0
          ? ((cfg.pump_high - price4hAgo) / price4hAgo) * 100
          : 0;
      if (pump4h < 15) {
        return {
          watch: false,
          reason: `pump_4h_weak=${pump4h.toFixed(1)}% (necesita ≥15%)`,
        };
      }
    }

    return {
      watch: true,
      reason: `ok drop=${(dropFromPeak * 100).toFixed(1)}% pump_high=${cfg.pump_high}`,
    };
  }

  /**
   * Capa 1 — Detecta distribución en las últimas `windowSize` velas 1m.
   * 4 condiciones: lower_highs, vol_balance, weak_greens, tight_range.
   * Activar distribución si count >= capa1_min (default 2).
   */
  private capa1Distribution(
    completed1m: { o: number; h: number; l: number; c: number; vol: number }[],
    windowSize = 8,
    tightRangePct = 1.5,
  ): {
    count: number;
    conditions: {
      lower_highs: boolean;
      vol_balance: boolean;
      weak_greens: boolean;
      tight_range: boolean;
    };
  } {
    const noDistrib = {
      count: 0,
      conditions: {
        lower_highs: false,
        vol_balance: false,
        weak_greens: false,
        tight_range: false,
      },
    };
    if (completed1m.length < windowSize) return noDistrib;

    const w = completed1m.slice(-windowSize);
    const highs = w.map((k) => k.h);
    const price = w[w.length - 1].c;

    // ① lower_highs: ≥3 pares consecutivos con high descendente en los últimos 4 pares
    let lhCount = 0;
    for (let i = highs.length - 1; i >= highs.length - 4 && i > 0; i--) {
      if (highs[i] < highs[i - 1]) lhCount++;
    }
    const lower_highs = lhCount >= 3;

    // ② vol_balance: promedio vol rojas > promedio vol verdes
    const redVols = w.filter((k) => k.c < k.o).map((k) => k.vol);
    const greenVols = w.filter((k) => k.c >= k.o).map((k) => k.vol);
    const avgRed =
      redVols.length > 0
        ? redVols.reduce((s, v) => s + v, 0) / redVols.length
        : 0;
    const avgGreen =
      greenVols.length > 0
        ? greenVols.reduce((s, v) => s + v, 0) / greenVols.length
        : 1;
    const vol_balance = avgRed > avgGreen;

    // ③ weak_greens: mayoría de velas verdes cierran bajo su midpoint (h+l)/2
    const greens = w.filter((k) => k.c >= k.o);
    const belowMid = greens.filter((k) => k.c < (k.h + k.l) / 2);
    const weak_greens =
      greens.length > 0 &&
      belowMid.length >= Math.ceil(greens.length / 2);

    // ④ tight_range: rango total de la ventana < tightRangePct% del precio
    const windowHigh = Math.max(...w.map((k) => k.h));
    const windowLowAll = Math.min(...w.map((k) => k.l));
    const rangePct = price > 0 ? ((windowHigh - windowLowAll) / price) * 100 : 0;
    const tight_range = rangePct < tightRangePct;

    const conditions = { lower_highs, vol_balance, weak_greens, tight_range };
    const count = Object.values(conditions).filter(Boolean).length;
    return { count, conditions };
  }

  /**
   * Capa 2 — Detecta patrón de trigger en la vela 1m actual.
   * Patrón A: quiebre del window_low con volumen.
   * Patrón B: wick de rechazo en dynamic_high con volumen bajo.
   * Patrón C: vela roja fuerte con cuerpo >60% y volumen.
   * Score confirmatorio: +1 martillo, +1 MACD↓, +1 funding>0.05%.
   */
  private capa2Trigger(
    completed1m: { o: number; h: number; l: number; c: number; vol: number }[],
    funding: number,
    windowSize = 8,
  ): {
    pattern: 'A' | 'B' | 'C' | null;
    score_conf: number;
    dynamicHigh: number;
    windowLow: number;
    detail: { martillo: boolean; macd_neg: boolean; funding_hi: boolean };
  } {
    const noTrigger = {
      pattern: null as 'A' | 'B' | 'C' | null,
      score_conf: 0,
      dynamicHigh: 0,
      windowLow: 0,
      detail: { martillo: false, macd_neg: false, funding_hi: false },
    };

    // Necesitamos ventana + 4 para dynamic_high (puede solapar con ventana)
    if (completed1m.length < windowSize + 4) return noTrigger;

    const w = completed1m.slice(-windowSize);
    const cur = w[w.length - 1];

    // avgVol excluye la vela actual
    const avgVol =
      w.slice(0, -1).reduce((s, k) => s + k.vol, 0) / (w.length - 1);

    // dynamic_high: max high de las últimas 4 velas (puede incluir velas fuera de la ventana)
    const last4 = completed1m.slice(-4);
    const dynamicHigh = Math.max(...last4.map((k) => k.h));

    // window_low: min low de la ventana, excluyendo la vela actual
    const windowLow = Math.min(...w.slice(0, -1).map((k) => k.l));

    // ── Patrones ───────────────────────────────────────────────────────────
    let pattern: 'A' | 'B' | 'C' | null = null;

    // Patrón A: quiebre del window_low + volumen ≥ 1.2×
    if (cur.c < windowLow && cur.vol >= avgVol * 1.2) {
      pattern = 'A';
    }

    // Patrón B: wick de rechazo en dynamic_high (toca, cierra >0.5% abajo, vol bajo)
    if (!pattern) {
      const touchedHigh = cur.h >= dynamicHigh * 0.999;
      const closedBelow = cur.h > 0 && (cur.h - cur.c) / cur.h > 0.005;
      const lowVol = cur.vol < avgVol;
      if (touchedHigh && closedBelow && lowVol) pattern = 'B';
    }

    // Patrón C: vela roja fuerte (cuerpo >60% del rango) + volumen ≥ 1.3×
    if (!pattern) {
      const isRed = cur.c < cur.o;
      const range = cur.h - cur.l;
      const bodyPct = range > 0 ? Math.abs(cur.c - cur.o) / range : 0;
      if (isRed && bodyPct > 0.6 && cur.vol >= avgVol * 1.3) pattern = 'C';
    }

    if (!pattern) return { ...noTrigger, dynamicHigh, windowLow };

    // ── Score confirmatorio ────────────────────────────────────────────────

    // +1 martillo invertido (shooting star) en las últimas 3 velas:
    //    wick superior ≥ 2× cuerpo, wick inferior ≤ 30% cuerpo
    let martillo = false;
    for (const k of completed1m.slice(-3)) {
      const body = Math.abs(k.c - k.o);
      const upperWick = k.h - Math.max(k.c, k.o);
      const lowerWick = Math.min(k.c, k.o) - k.l;
      if (body > 0 && upperWick >= 2 * body && lowerWick <= 0.3 * body) {
        martillo = true;
        break;
      }
    }

    // +1 MACD 1m histograma negativo
    const closes = completed1m.map((k) => k.c);
    const macdHist = this.calcMACD(closes);
    const macd_neg = macdHist !== null && macdHist < 0;

    // +1 funding elevado (>0.05%)
    const funding_hi = funding > 0.05;

    const score_conf = [martillo, macd_neg, funding_hi].filter(Boolean).length;

    return {
      pattern,
      score_conf,
      dynamicHigh,
      windowLow,
      detail: { martillo, macd_neg, funding_hi },
    };
  }

  /**
   * MACD histograma en 1m.
   * Usa SMA como semilla (igual que backtest v3) para mayor precisión.
   * Retorna null si no hay suficientes datos (necesita slow+signal velas).
   */
  private calcMACD(
    closes: number[],
    fast = 12,
    slow = 26,
    signal = 9,
  ): number | null {
    if (closes.length < slow + signal) return null;

    const smaEma = (arr: number[], n: number): number => {
      const k = 2 / (n + 1);
      let e = arr.slice(0, n).reduce((s, v) => s + v, 0) / n; // SMA como semilla
      for (let i = n; i < arr.length; i++) e = arr[i] * k + e * (1 - k);
      return e;
    };

    // Construir serie de MACD
    const macdSeries: number[] = [];
    for (let i = slow - 1; i < closes.length; i++) {
      const sl = closes.slice(0, i + 1);
      macdSeries.push(smaEma(sl, fast) - smaEma(sl, slow));
    }

    if (macdSeries.length < signal) return null;
    const sigEma = smaEma(macdSeries.slice(-signal - 5), signal);
    return macdSeries[macdSeries.length - 1] - sigEma;
  }

  // ─── Helpers para TpWatcherService ───────────────────────────────────────

  private buildTpWatcherConfig(pos: MantisPosition, cfg?: MantisConfig) {
    return {
      symbol: pos.symbol,
      side: pos.side as 'SHORT' | 'LONG',
      entry: pos.entry_price,
      tp: pos.tp_price,
      qty: pos.qty,
      slAlgoId: pos.sl_algo_id,
      tpAlgoId: pos.tp_algo_id,
      minFunding: cfg?.funding_min ?? 0,
    };
  }

  private buildCloseCallback(symbol: string, pos: MantisPosition) {
    return (
      exitPrice: number,
      outcome:
        | 'TP_HIT'
        | 'SL_HIT'
        | 'SL_BE_HIT'
        | 'PROFIT_LOCK_HIT'
        | 'MANUAL',
    ): void => {
      const current = this.positions.get(symbol);
      if (!current) return; // ya procesado

      const resolvedOutcome: 'TP_HIT' | 'SL_HIT' =
        outcome === 'TP_HIT' ? 'TP_HIT' : 'SL_HIT';

      const pnl = (pos.entry_price - exitPrice) * pos.qty;

      process.stdout.write(
        `ALERT:MANTIS:POSITION_CLOSED symbol=${symbol} entry=${pos.entry_price} exit=${exitPrice} outcome=${resolvedOutcome} pnl=${pnl.toFixed(2)}\n`,
      );

      this.appendTradeResult({
        decision_ts: pos.decision_ts,
        symbol,
        entry_price: pos.entry_price,
        exit_price: exitPrice,
        outcome: resolvedOutcome,
        pnl_usd: parseFloat(pnl.toFixed(4)),
        duration_min: Math.round((Date.now() - pos.entry_ts) / 60_000),
        closed_ts: Date.now(),
      });

      this.capitalState.onClose('mantis', symbol, pnl, resolvedOutcome);
      this.positions.delete(symbol);
      this.savePositions();
    };
  }

  private loadConfig(): void {
    try {
      if (fs.existsSync(CONFIG_PATH)) {
        this.configs = JSON.parse(
          fs.readFileSync(CONFIG_PATH, 'utf-8'),
        ) as MantisConfig[];
        const active = this.configs.filter((c) => c.active).length;
        this.logger.log(
          `Config cargada: ${this.configs.length} símbolo(s), ${active} activo(s)`,
        );
      } else {
        this.configs = [];
        this.logger.log(
          'mantis_config.json no encontrado — sin scanners activos',
        );
      }
    } catch (e: unknown) {
      this.logger.error(
        `Error cargando mantis_config.json: ${(e as Error).message}`,
      );
      this.configs = [];
    }
  }

  private saveConfig(): void {
    try {
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(this.configs, null, 2));
    } catch (e: unknown) {
      this.logger.error(
        `Error guardando mantis_config.json: ${(e as Error).message}`,
      );
    }
  }

  private loadPositions(): void {
    try {
      if (fs.existsSync(POSITIONS_PATH)) {
        const data = JSON.parse(
          fs.readFileSync(POSITIONS_PATH, 'utf-8'),
        ) as MantisPosition[];
        for (const pos of data) {
          this.positions.set(pos.symbol, pos);
        }
        this.logger.log(`Posiciones cargadas: ${data.length} abierta(s)`);
      }
    } catch (e: unknown) {
      this.logger.error(
        `Error cargando mantis-positions.json: ${(e as Error).message}`,
      );
    }
  }

  private savePositions(): void {
    try {
      const data = Array.from(this.positions.values());
      fs.writeFileSync(POSITIONS_PATH, JSON.stringify(data, null, 2));
    } catch (e: unknown) {
      this.logger.error(
        `Error guardando mantis-positions.json: ${(e as Error).message}`,
      );
    }
  }

  private appendDecision(decision: MantisDecision): void {
    try {
      const existing: MantisDecision[] = fs.existsSync(DECISIONS_PATH)
        ? (JSON.parse(
            fs.readFileSync(DECISIONS_PATH, 'utf-8'),
          ) as MantisDecision[])
        : [];
      existing.push(decision);
      fs.writeFileSync(DECISIONS_PATH, JSON.stringify(existing, null, 2));
    } catch (e: unknown) {
      this.logger.error(
        `Error guardando decisión Mantis: ${(e as Error).message}`,
      );
    }
  }

  private appendTradeResult(result: MantisTradeResult): void {
    try {
      const existing: MantisTradeResult[] = fs.existsSync(TRADE_RESULTS_PATH)
        ? (JSON.parse(
            fs.readFileSync(TRADE_RESULTS_PATH, 'utf-8'),
          ) as MantisTradeResult[])
        : [];
      existing.push(result);
      fs.writeFileSync(TRADE_RESULTS_PATH, JSON.stringify(existing, null, 2));
      this.logger.log(
        `${result.symbol}: trade result persistido — ${result.outcome} pnl=${result.pnl_usd.toFixed(2)} USDT`,
      );
    } catch (e: unknown) {
      this.logger.error(
        `Error guardando trade result: ${(e as Error).message}`,
      );
    }
  }
}
