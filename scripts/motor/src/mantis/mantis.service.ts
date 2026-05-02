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
  private tpHandles: Map<string, ReturnType<typeof setInterval>> = new Map();
  private pendingSignals: Map<string, PendingSignal> = new Map();

  constructor(
    private readonly fetcher: FetcherService,
    private readonly executor: ExecutorService,
    private readonly notify: NotifyService,
    private readonly capitalState: CapitalStateService,
  ) {}

  onModuleInit(): void {
    this.loadConfig();
    this.loadPositions();

    // Reanudar monitor de TP para posiciones que sobrevivieron un reinicio del motor
    for (const [symbol, pos] of this.positions) {
      const cfg = this.configs.find((c) => c.symbol === symbol);
      const alertPct = cfg?.alert_pct ?? 8;
      this.startTpProximity(pos, alertPct);
      this.logger.log(
        `Posición recuperada: ${symbol} SHORT @ ${pos.entry_price} — monitor TP reanudado`,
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
    for (const h of this.tpHandles.values()) clearInterval(h);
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
        'tp_pct' | 'rsi_threshold' | 'funding_min' | 'alert_pct'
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
      const signal = await this.evaluate(cfg);

      if (signal.conditionsMet === 4) {
        this.logger.log(
          `${cfg.symbol}: 4/4 — señal emitida, esperando validación Claude (90s)`,
        );
        this.stopScanner(cfg.symbol);
        void this.emitSignalAndWait(cfg, signal).catch((e: Error) => {
          this.logger.error(
            `${cfg.symbol}: emitSignalAndWait error: ${e.message}`,
          );
        });
      } else if (signal.conditionsMet === 3 && signal.fundingOk) {
        // 3/4 con funding ok → el agente puede evaluar manualmente
        const msg = [
          `ALERT:MANTIS:PARTIAL_SIGNAL`,
          `symbol=${cfg.symbol}`,
          `rsi=${signal.rsi1h.toFixed(1)}`,
          `vol_ratio=${signal.volRatio.toFixed(3)}`,
          `last2red=${signal.last2Red}`,
          `funding=${signal.funding.toFixed(4)}`,
          `missing=${signal.missing.join('|')}`,
        ].join(' ');
        process.stdout.write(msg + '\n');
        this.logger.warn(`${cfg.symbol}: 3/4 (funding ok) — señal parcial`);

        // Telegram (activar cuando esté configurado):
        // void this.notify.send(
        //   `🦗 <b>Mantis PARCIAL — ${cfg.symbol}</b>\n` +
        //   `RSI 1h: ${signal.rsi1h.toFixed(1)} | Vol: ${signal.volRatio.toFixed(3)} | Funding: ${signal.funding.toFixed(4)}%\n` +
        //   `Faltan: ${signal.missing.join(', ')}`,
        // );
      } else if (signal.conditionsMet === 3 && !signal.fundingOk) {
        // Funding negativo = regla absoluta — nunca entrar, solo log silencioso
        this.logger.debug(
          `${cfg.symbol}: 3/4 (funding NEGATIVO) — skip. RSI=${signal.rsi1h.toFixed(1)} vol=${signal.volRatio.toFixed(3)}`,
        );
      } else {
        this.logger.debug(
          `${cfg.symbol}: ${signal.conditionsMet}/4 [RSI=${signal.rsi1h.toFixed(1)} vol=${signal.volRatio.toFixed(3)} red2=${signal.last2Red} f=${signal.funding.toFixed(4)}%]`,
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
      rsi1h: number;
      funding: number;
      volRatio: number;
      last2Red: boolean;
      conditionsMet: number;
      currentPrice: number;
    },
  ): Promise<void> {
    const sym = cfg.symbol;

    if (this.pendingSignals.has(sym)) {
      this.logger.warn(`${sym}: señal ya pendiente — ignorando duplicado`);
      return;
    }

    const tpPct = cfg.tp_pct ?? 25;
    const slPrice = parseFloat((cfg.pump_high * 1.025).toFixed(6));
    const estTpPrice = parseFloat(
      (signal.currentPrice * (1 - tpPct / 100)).toFixed(6),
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

      oiDelta1h = parseFloat(oi.toFixed(3));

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

      depthRatio = parseFloat(depth.toFixed(3));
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
      rsi_1h: signal.rsi1h,
      funding: signal.funding,
      vol_ratio: signal.volRatio,
      last2_red: signal.last2Red,
      conditions_met: signal.conditionsMet,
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
      `${sym}: señal 4/4 emitida — esperando confirmación Claude (90s timeout)`,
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

  // ─── Evaluación de señal ──────────────────────────────────────────────────

  private async evaluate(cfg: MantisConfig): Promise<{
    conditionsMet: number;
    fundingOk: boolean;
    rsi1h: number;
    volRatio: number;
    last2Red: boolean;
    funding: number;
    missing: string[];
    currentPrice: number;
    snapshot: Record<string, number | boolean>;
  }> {
    const rsiThreshold = cfg.rsi_threshold ?? 72;
    const fundingMin = cfg.funding_min ?? 0.03;

    const [klines1h, klines15m, funding] = await Promise.all([
      this.fetcher.symKlines(cfg.symbol, '1h', 21), // 21 para tener 20 completadas
      this.fetcher.symKlines(cfg.symbol, '15m', 26), // 26 para tener 25 completadas
      this.fetcher.symFunding(cfg.symbol),
    ]);

    // Excluir la vela actual (abierta) — usar solo las completadas
    const closes1h = klines1h.slice(0, -1).map((k) => k.c);
    const completed15m = klines15m.slice(0, -1);

    // Auto-update pump_high si el precio superó el pico configurado
    const recent20hHigh = Math.max(...klines1h.slice(0, -1).map((k) => k.h));
    if (recent20hHigh > cfg.pump_high) {
      cfg.pump_high = parseFloat(recent20hHigh.toFixed(6));
      this.saveConfig();
      this.logger.warn(
        `${cfg.symbol}: pump_high actualizado → ${cfg.pump_high} (nuevo máximo detectado)`,
      );
    }

    // C1: RSI 1h Wilder 14
    const rsi1h = this.calcRSI(closes1h, 14);

    // C2: Últimas 2 velas 15m completadas con close < open (bearish)
    const last2 = completed15m.slice(-2);
    const last2Red = last2.length === 2 && last2.every((k) => k.c < k.o);

    // C3: Volumen última vela 15m < vol_threshold del pico de las últimas 20
    const volThreshold = cfg.vol_threshold ?? 0.6;
    const vols15m = completed15m.slice(-20).map((k) => k.vol);
    const peakVol = Math.max(...vols15m);
    const lastVol = completed15m[completed15m.length - 1]?.vol ?? 0;
    const volRatio = peakVol > 0 ? lastVol / peakVol : 1;

    // C4: Funding > mínimo (regla absoluta — si falla, nunca se entra)
    const c1_rsi = rsi1h > rsiThreshold;
    const c2_red2 = last2Red;
    const c3_vol = volRatio < volThreshold;
    const c4_funding = funding > fundingMin;

    const conditionsMet = [c1_rsi, c2_red2, c3_vol, c4_funding].filter(
      Boolean,
    ).length;
    const missing: string[] = [];
    if (!c1_rsi) missing.push(`RSI_1h=${rsi1h.toFixed(1)}<${rsiThreshold}`);
    if (!c2_red2) missing.push('2_velas_15m_no_rojas');
    if (!c3_vol)
      missing.push(
        `vol_ratio=${volRatio.toFixed(3)}>${volThreshold.toFixed(2)}`,
      );
    if (!c4_funding)
      missing.push(`funding=${funding.toFixed(4)}<${fundingMin}`);

    const currentPrice = completed15m[completed15m.length - 1]?.c ?? 0;

    return {
      conditionsMet,
      fundingOk: c4_funding,
      rsi1h,
      volRatio,
      last2Red,
      funding,
      missing,
      currentPrice,
      snapshot: {
        rsi1h,
        volRatio,
        last2Red: last2Red ? 1 : 0,
        funding,
        currentPrice,
      },
    };
  }

  // ─── Entrada autónoma ─────────────────────────────────────────────────────

  private async enter(
    cfg: MantisConfig,
    decision: MantisDecision,
  ): Promise<void> {
    const symbol = cfg.symbol;
    const tpPct = cfg.tp_pct ?? 25;
    const alertPct = cfg.alert_pct ?? 8;

    try {
      // 1. Orden MARKET — sin SL/TP (los colocamos manualmente con precios absolutos)
      const { qty, entryPrice } = await this.executor.executeMarketOnly(
        symbol,
        'SHORT',
        cfg.capital,
        cfg.leverage,
      );

      // 2. SL estructural: pump_high × 1.025 (absoluto, no depende del entry)
      const slPrice = parseFloat((cfg.pump_high * 1.025).toFixed(6));

      // 3. TP: entryPrice × (1 - tp_pct/100)
      const tpPrice = parseFloat((entryPrice * (1 - tpPct / 100)).toFixed(6));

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
      this.capitalState.onOpen({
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

      // 9. Iniciar monitor de proximidad al TP
      this.startTpProximity(position, alertPct);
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

  // ─── Monitor de proximidad al TP ──────────────────────────────────────────

  private startTpProximity(position: MantisPosition, alertPct: number): void {
    const { symbol } = position;
    this.logger.log(
      `TP proximity monitor: ${symbol} | TP=${position.tp_price} | alerta ≤${alertPct}%`,
    );

    // Primera verificación al minuto, luego cada 60s
    const handle = setInterval(() => {
      void this.checkTpProximity(symbol, alertPct).catch((e: unknown) => {
        this.logger.error(`TP proxy ${symbol}: ${(e as Error).message}`);
      });
    }, 60_000);

    this.tpHandles.set(symbol, handle);
  }

  private async checkTpProximity(
    symbol: string,
    alertPct: number,
  ): Promise<void> {
    const pos = this.positions.get(symbol);
    if (!pos) {
      this.stopTpMonitor(symbol);
      return;
    }

    // Datos frescos siempre — necesarios tanto para precio como para algo orders
    const [klines15m, funding] = await Promise.all([
      this.fetcher.symKlines(symbol, '15m', 21),
      this.fetcher.symFunding(symbol),
    ]);

    const completed15m = klines15m.slice(0, -1);
    const currentPrice = completed15m[completed15m.length - 1]?.c ?? 0;
    if (currentPrice === 0) return;

    // Verificar vía Algo Orders si Binance ya cerró la posición (más confiable que precio)
    if (pos.sl_algo_id > 0 && pos.tp_algo_id > 0) {
      try {
        const algoOrders = await this.executor.getAlgoOrders(symbol);
        const activeIds = new Set(algoOrders.map((o) => o.algoId));
        if (!activeIds.has(pos.sl_algo_id) && !activeIds.has(pos.tp_algo_id)) {
          // Determinar outcome estimado por proximidad al SL o TP
          const distSL = Math.abs(currentPrice - pos.sl_price);
          const distTP = Math.abs(currentPrice - pos.tp_price);
          const outcome: 'TP_HIT' | 'SL_HIT' =
            distTP < distSL ? 'TP_HIT' : 'SL_HIT';
          const pnl = (pos.entry_price - currentPrice) * pos.qty;
          this.logger.log(
            `${symbol}: posición cerrada por Binance — estimado ${outcome} @ ${currentPrice}`,
          );
          process.stdout.write(
            `ALERT:MANTIS:POSITION_CLOSED symbol=${symbol} entry=${pos.entry_price} exit_est=${currentPrice} outcome_est=${outcome} pnl_est=${pnl.toFixed(2)}\n`,
          );
          this.appendTradeResult({
            decision_ts: pos.decision_ts,
            symbol,
            entry_price: pos.entry_price,
            exit_price: currentPrice,
            outcome,
            pnl_usd: parseFloat(pnl.toFixed(4)),
            duration_min: Math.round((Date.now() - pos.entry_ts) / 60_000),
            closed_ts: Date.now(),
          });
          this.capitalState.onClose(symbol, pnl, outcome);
          this.positions.delete(symbol);
          this.savePositions();
          this.stopTpMonitor(symbol);
          return;
        }
      } catch {
        this.logger.warn(
          `${symbol}: no se pudo verificar algo orders — usando precio`,
        );
      }
    }

    // Fallback: detección por precio
    const slHit = currentPrice >= pos.sl_price;
    const tpHit = currentPrice <= pos.tp_price;

    if (slHit) {
      const pnl = (pos.entry_price - currentPrice) * pos.qty;
      this.logger.warn(
        `${symbol}: SL tocado @ ${currentPrice} (SL=${pos.sl_price})`,
      );
      process.stdout.write(
        `ALERT:MANTIS:SL_HIT symbol=${symbol} price=${currentPrice} sl=${pos.sl_price} pnl=${pnl.toFixed(2)}\n`,
      );
      // Telegram:
      // void this.notify.send(`🛑 <b>Mantis SL tocado</b> — ${symbol}\nPrecio: ${currentPrice} | SL: ${pos.sl_price}`);
      this.appendTradeResult({
        decision_ts: pos.decision_ts,
        symbol,
        entry_price: pos.entry_price,
        exit_price: currentPrice,
        outcome: 'SL_HIT',
        pnl_usd: parseFloat(pnl.toFixed(4)),
        duration_min: Math.round((Date.now() - pos.entry_ts) / 60_000),
        closed_ts: Date.now(),
      });
      this.capitalState.onClose(symbol, pnl, 'SL_HIT');
      this.positions.delete(symbol);
      this.savePositions();
      this.stopTpMonitor(symbol);
      return;
    }

    if (tpHit) {
      const pnl = (pos.entry_price - currentPrice) * pos.qty;
      this.logger.log(
        `${symbol}: TP alcanzado @ ${currentPrice} (TP=${pos.tp_price})`,
      );
      process.stdout.write(
        `ALERT:MANTIS:TP_HIT symbol=${symbol} price=${currentPrice} tp=${pos.tp_price} pnl=${pnl.toFixed(2)}\n`,
      );
      // Telegram:
      // void this.notify.send(`✅ <b>Mantis TP alcanzado</b> — ${symbol}\nPrecio: ${currentPrice} | TP: ${pos.tp_price}`);
      this.appendTradeResult({
        decision_ts: pos.decision_ts,
        symbol,
        entry_price: pos.entry_price,
        exit_price: currentPrice,
        outcome: 'TP_HIT',
        pnl_usd: parseFloat(pnl.toFixed(4)),
        duration_min: Math.round((Date.now() - pos.entry_ts) / 60_000),
        closed_ts: Date.now(),
      });
      this.capitalState.onClose(symbol, pnl, 'TP_HIT');
      this.positions.delete(symbol);
      this.savePositions();
      this.stopTpMonitor(symbol);
      return;
    }

    // Distancia al TP en SHORT: (precio actual - TP) / precio actual
    const distancePct = ((currentPrice - pos.tp_price) / currentPrice) * 100;

    // Alertar si entramos en la zona y no se alertó aún
    if (distancePct <= alertPct && !pos.tp_alerted) {
      const closes15m = completed15m.map((k) => k.c);
      const rsi15m = this.calcRSI(closes15m, 14);

      // Descent 3 velas: cuánto bajó desde el open de hace 3 velas al close de la última
      const last3 = completed15m.slice(-3);
      const descent3c =
        last3.length === 3 ? ((last3[0].o - last3[2].c) / last3[0].o) * 100 : 0;

      const volLast = completed15m[completed15m.length - 1]?.vol ?? 1;
      const volPrev = completed15m[completed15m.length - 2]?.vol ?? 1;
      const volRatio = volPrev > 0 ? volLast / volPrev : 1;

      // Callback sugerido — misma lógica que tp-watcher.cjs
      const suggestedCallback =
        rsi15m < 35 ? 5 : descent3c > 1 && volRatio > 1.2 ? 4 : 5;

      process.stdout.write(
        [
          'ALERT:MANTIS:TP_ZONE',
          `symbol=${symbol}`,
          `price=${currentPrice}`,
          `tp=${pos.tp_price}`,
          `dist=${distancePct.toFixed(2)}%`,
          `rsi_15m=${rsi15m.toFixed(1)}`,
          `descent_3c=${descent3c.toFixed(2)}`,
          `vol_ratio=${volRatio.toFixed(2)}`,
          `funding=${funding.toFixed(4)}`,
          `callback_sugerido=${suggestedCallback}`,
        ].join(' ') + '\n',
      );

      this.logger.warn(
        `${symbol}: TP_ZONE @ ${currentPrice} — dist=${distancePct.toFixed(2)}% callback=${suggestedCallback}%`,
      );

      // Telegram:
      // void this.notify.send(
      //   `🎯 <b>${symbol} en zona TP</b>\n` +
      //   `Precio: ${currentPrice} | TP: ${pos.tp_price} | Dist: ${distancePct.toFixed(2)}%\n` +
      //   `RSI 15m: ${rsi15m.toFixed(1)} | Descent: ${descent3c.toFixed(2)}%\n` +
      //   `Callback sugerido: ${suggestedCallback}%`,
      // );

      pos.tp_alerted = true;
      this.positions.set(symbol, pos);
    }
  }

  private stopTpMonitor(symbol: string): void {
    const h = this.tpHandles.get(symbol);
    if (h) {
      clearInterval(h);
      this.tpHandles.delete(symbol);
    }
  }

  // ─── RSI Wilder ───────────────────────────────────────────────────────────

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
