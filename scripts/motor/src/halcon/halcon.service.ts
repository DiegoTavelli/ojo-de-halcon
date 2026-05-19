import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ExecutorService } from '../executor/executor.service';
import { FetcherService } from '../fetcher/fetcher.service';
import { CapitalStateService } from '../capital/capital-state.service';
import { PriceService } from '../price/price.service';
import { TpWatcherService } from '../tp-watcher/tp-watcher.service';
import { CallbackStrategyService } from '../callback-strategy/callback-strategy.service';
import { HALCON_SYMBOLS } from './halcon.config';
import type {
  HalconState,
  HalconSymbolState,
  HalconPosition,
  HalconSnapshot,
  HalconSignal,
  HalconFilterResult,
  HalconSymbolParams,
} from './halcon.types';

// ─── Paths ────────────────────────────────────────────────────────────────────

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/halcon-state.json',
);
const PARAMS_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/halcon-params.json',
);
const LIVE_OPS_DIR = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/live-operations',
);
const HALCON_OPS_DIR = path.resolve(LIVE_OPS_DIR, 'halcon');

// ─── Parámetros de indicadores (espejo del backtest smcbb) ────────────────────

const BB_FAST_PER = 4;
const BB_FAST_STD = 4; // open, fast
const BB_SLOW_PER = 20;
const BB_SLOW_STD = 2; // close, slow
const WICK_MIN_PCT = 0.2;
const SMC_PIVOT = 5;
const OB_TOLERANCE = 0.01; // 1% para OB activo
const CANDLES_15M = 120;
const CANDLES_1H = 150;
const BTC_1H = 60;

type Candle = {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  vol: number;
};

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class HalconService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HalconService.name);
  private state: HalconState = {};
  private activeSymbols = new Set<string>();
  private tickInterval: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly executor: ExecutorService,
    private readonly fetcher: FetcherService,
    private readonly capitalState: CapitalStateService,
    private readonly price: PriceService,
    private readonly tpWatcher: TpWatcherService,
    private readonly callbackStrategy: CallbackStrategyService,
  ) {}

  onModuleDestroy(): void {
    if (this.tickInterval) clearInterval(this.tickInterval);
  }

  onModuleInit(): void {
    this.loadState();
    for (const [sym, s] of Object.entries(this.state)) {
      // Restaurar tanto detecting como monitoring — activeSymbols se pierde al reiniciar
      if (s.mode === 'monitoring' || s.mode === 'detecting') {
        this.activeSymbols.add(sym);
      }
    }
    // Cron cada 5 min sin @nestjs/schedule
    this.tickInterval = setInterval(
      () => {
        void this.tick();
      },
      5 * 60 * 1000,
    );
    // Reconciler cada 2 min — limpia monitoring sin posición real en Binance
    setInterval(
      () => {
        void this.validateStateVsBinance();
      },
      2 * 60 * 1000,
    );
    void this.validateStateVsBinance();
    // Tick inmediato al arrancar — no esperar 5 min para detectar/monitorear
    setTimeout(() => void this.tick(), 3000);
    this.logger.log(
      `Halcón iniciado. Símbolos en state: ${Object.keys(this.state).join(', ') || 'ninguno'}`,
    );
  }

  // ─── Tick principal — cada 5 minutos ────────────────────────────────────────

  async tick(): Promise<void> {
    const paramsFile = this.loadParamsFile();
    if (paramsFile?.global.enabled === false) {
      this.logger.debug(
        'Halcón deshabilitado globalmente (global.enabled=false)',
      );
      return;
    }

    for (const symbol of this.activeSymbols) {
      const cfg = HALCON_SYMBOLS[symbol];
      if (!cfg) continue;
      const symState = this.getSymState(symbol);
      try {
        if (symState.mode === 'monitoring') {
          await this.monitorPosition(symbol, symState.position!);
        } else {
          await this.detectSetup(symbol, cfg.filter);
        }
      } catch (e: unknown) {
        this.logger.error(`[${symbol}] tick error: ${(e as Error).message}`);
      }
    }
  }

  // ─── FASE DETECT — busca setup BB+SMC ────────────────────────────────────────

  private async detectSetup(
    symbol: string,
    filter: (s: HalconSignal) => HalconFilterResult,
  ): Promise<void> {
    const snap = await this.buildSnapshot(symbol);
    if (!snap) return;

    const tickResults: { dir: string; decision: string; score: number }[] = [];

    for (const direction of ['SHORT', 'LONG'] as const) {
      const bbOk =
        direction === 'SHORT' ? snap.bbShortSignal : snap.bbLongSignal;
      if (!bbOk) {
        tickResults.push({ dir: direction, decision: 'NO_BB', score: 0 });
        continue;
      }

      const ob = direction === 'SHORT' ? snap.obShort : snap.obLong;
      const signal: HalconSignal = {
        symbol,
        direction,
        price: snap.price,
        rsi15m: snap.rsi15m,
        pump24h: snap.pump24h,
        volRatio: snap.volRatio,
        mechaPct: direction === 'SHORT' ? snap.wickTopPct : snap.wickBotPct,
        btcBias: snap.btcBias,
        smcBias1h: snap.smcBias1h,
        funding: snap.funding,
        obPresent: !!ob,
        obHigh: ob?.high ?? null,
        obLow: ob?.low ?? null,
        choch: direction === 'SHORT' ? snap.chochShort : snap.chochLong,
        hourUTC: new Date(snap.ts * 1000).getUTCHours(),
      };

      const result = filter(signal);
      tickResults.push({
        dir: direction,
        decision: result.decision,
        score: result.score,
      });
      this.appendSignalLog(
        `ALERT:HALCON:DETECT sym=${symbol} dir=${direction} ${result.decision} ${result.conviction} | ${result.reason}`,
      );

      if (!result.approved) continue;

      if (this.getSymState(symbol).mode === 'monitoring') {
        this.logger.warn(
          `[${symbol}] Señal ${direction} ignorada — ya hay posición abierta`,
        );
        break;
      }

      this.printAlert(
        [
          `HALCON ENTRADA APROBADA — ${symbol} ${direction}`,
          `Score: ${result.score} | Convicción: ${result.conviction}`,
          `Precio: $${snap.price.toFixed(3)} | RSI: ${snap.rsi15m.toFixed(1)} | Vol: ${snap.volRatio.toFixed(2)}x`,
        ],
        'warn',
      );
      await this.enterPosition(
        symbol,
        direction,
        signal,
        result.score,
        result.conviction,
        result.reason,
      );
      break;
    }

    this.printTick(symbol, tickResults, {
      price: snap.price,
      rsi: snap.rsi15m,
      btcBias: snap.btcBias,
      funding: snap.funding,
    });
  }

  // ─── Entrada ─────────────────────────────────────────────────────────────────

  private async enterPosition(
    symbol: string,
    direction: 'SHORT' | 'LONG',
    signal: HalconSignal,
    score: number,
    conviction: string,
    reason: string,
  ): Promise<void> {
    const params = this.loadParams(symbol);
    if (!params?.enabled) {
      this.logger.warn(`[${symbol}] params deshabilitado — skip entrada`);
      return;
    }

    // Validación centralizada de capital antes de entrar
    const capital = params.capital;
    const check = this.capitalState.preTradeCheck('halcon', {
      symbol,
      direction,
      margin_usd: capital,
      leverage: params.leverage,
      sl_pct: params.sl_pct,
    });
    if (!check.ok) {
      this.logger.warn(`[${symbol}] Capital check falló: ${check.reason}`);
      this.appendSignalLog(
        `ALERT:HALCON:CAPITAL_BLOCK sym=${symbol} reason=${check.reason}`,
      );
      return;
    }

    this.logger.log(
      `[${symbol}] ENTERING ${direction} | score=${score} | capital=$${capital} | available=$${check.available_usd} | ${reason}`,
    );

    // Lock optimista antes de llamar a Binance — evita segunda señal mientras ejecuta
    this.setSymState(symbol, { mode: 'monitoring', position: null });

    try {
      const result = await this.executor.execute(symbol, {
        type: 'MARKET',
        side: direction,
        capital,
        leverage: params.leverage,
        sl_pct: params.sl_pct,
        tp_pct: params.tp_pct,
        monitor_params: {
          ob_high: signal.obHigh,
          ob_low: signal.obLow,
          choch_level: signal.choch,
          rsi_entry: signal.rsi15m,
        },
      });

      const entryPrice =
        parseFloat((result.fill as any).avgPrice) ||
        parseFloat(String(result.fill.price)) ||
        result.slPrice;

      const position: HalconPosition = {
        side: direction,
        entry: entryPrice,
        sl: result.slPrice,
        tp: result.tpPrice,
        qty: result.fill.qty,
        slAlgoId: result.slAlgoId,
        tpAlgoId: result.tpAlgoId,
        obHigh: signal.obHigh,
        obLow: signal.obLow,
        choch: signal.choch,
        rsiEntry: signal.rsi15m,
        volEntry: signal.volRatio,
        score,
        conviction,
        openedAt: new Date().toISOString(),
      };

      this.setSymState(symbol, { mode: 'monitoring', position });

      this.capitalState.onOpen('halcon', {
        symbol,
        model: 'HALCON',
        direction,
        entry_price: entryPrice,
        qty: result.fill.qty,
        leverage: params.leverage,
        sl_algo_id: result.slAlgoId,
        tp_algo_id: result.tpAlgoId,
      });

      // Callbacks proporcionales a la distancia entry→TP (rsi15m como proxy de momentum)
      const cbRates = this.callbackStrategy.suggest(
        entryPrice,
        result.tpPrice,
        signal.rsi15m,
      );
      this.tpWatcher.start({
        symbol,
        side: direction,
        entry: entryPrice,
        tp: result.tpPrice,
        qty: result.fill.qty,
        slAlgoId: result.slAlgoId,
        tpAlgoId: result.tpAlgoId,
        leverage: params.leverage,
        ts1Callback: cbRates.ts1,
        ts2Callback: cbRates.ts2,
        ts3Callback: cbRates.ts3,
      });

      this.printAlert(
        [
          `HALCON ENTRADA EJECUTADA — ${symbol} ${direction}`,
          `Entry: $${entryPrice.toFixed(3)} | SL: $${result.slPrice.toFixed(3)} | TP: $${result.tpPrice.toFixed(3)}`,
          `Score: ${score} | Convicción: ${conviction}`,
        ],
        'critical',
      );
      this.appendSignalLog(
        `ALERT:HALCON:ENTRY sym=${symbol} dir=${direction} entry=${entryPrice} sl=${result.slPrice} tp=${result.tpPrice} score=${score} ${conviction}`,
      );
    } catch (err: unknown) {
      const msg = (err as Error).message;
      const isHtml = msg.startsWith('JSON parse error:');
      this.logger.error(
        `[${symbol}] execute() falló${isHtml ? ' (HTML WAF)' : ''}: ${msg}`,
      );
      this.appendSignalLog(
        `ALERT:HALCON:TRADE_ERROR sym=${symbol} dir=${direction} error=${msg}`,
      );

      // Esperar antes de verificar — MARKET pudo haber entrado aunque devolvió error
      await this.sleep(2000);

      try {
        const positions = await this.executor.getOpenPositions();
        const live = positions.find(
          (p) => p.symbol === symbol && Math.abs(p.positionAmt) > 0,
        );

        if (!live) {
          // No entró — liberar lock
          this.setSymState(symbol, { mode: 'detecting', position: null });
          this.logger.warn(
            `[${symbol}] Error en execute + sin posición en Binance — lock liberado`,
          );
          return;
        }

        // Posición huérfana: MARKET entró pero SL/TP no se colocaron
        const entryPrice = live.entryPrice;
        const qty = Math.abs(live.positionAmt);
        const side: 'SHORT' | 'LONG' = live.positionAmt < 0 ? 'SHORT' : 'LONG';
        const [slPrice, tpPrice] = await Promise.all([
          this.price.calcSL(symbol, entryPrice, params.sl_pct, side),
          this.price.calcTP(symbol, entryPrice, params.tp_pct, side),
        ]);

        this.logger.warn(
          `[${symbol}] Posición huérfana detectada — colocando SL=${slPrice} TP=${tpPrice}`,
        );

        // Retry SL/TP con backoff (mismo patrón que closeAndReset)
        let slAlgoId = 0;
        let tpAlgoId = 0;
        const delays = [0, 2500, 6000];
        for (let attempt = 0; attempt < delays.length; attempt++) {
          if (delays[attempt] > 0) await this.sleep(delays[attempt]);
          try {
            slAlgoId = await this.executor.placeAlgoSL(
              symbol,
              side,
              qty,
              slPrice,
            );
            tpAlgoId = await this.executor.placeAlgoTP(
              symbol,
              side,
              qty,
              tpPrice,
            );
            break;
          } catch (slTpErr: unknown) {
            const slTpMsg = (slTpErr as Error).message;
            this.logger.warn(
              `[${symbol}] SL/TP intento ${attempt + 1}/${delays.length}: ${slTpMsg}`,
            );
            if (attempt === delays.length - 1) {
              this.executor.logTradeError(`HALCON_SLTP ${symbol}`, slTpMsg);
              this.appendSignalLog(
                `ALERT:HALCON:ORPHAN_UNPROTECTED sym=${symbol} entry=${entryPrice} — SL/TP fallaron, intervención manual urgente`,
              );
              const _R = '\x1b[0m',
                _B = '\x1b[1m',
                _RED = '\x1b[31m',
                _DIM = '\x1b[2m';
              process.stdout.write(
                `${_RED}╔═ 🔴 HALCÓN ORPHAN UNPROTECTED ═══════════════════╗${_R}\n` +
                  `${_RED}║${_R}  ${_B}${symbol}${_R}  entry=${entryPrice}  SL/TP fallaron\n` +
                  `${_RED}║${_R}  ${_RED}${_B}INTERVENCIÓN MANUAL URGENTE${_R}\n` +
                  `${_RED}╚══════════════════════════════════════════════════╝${_R}\n` +
                  `${_DIM}  ALERT:HALCON:ORPHAN_UNPROTECTED sym=${symbol} entry=${entryPrice}${_R}\n`,
              );
            }
          }
        }

        const position: HalconPosition = {
          side,
          entry: entryPrice,
          sl: slPrice,
          tp: tpPrice,
          qty,
          slAlgoId,
          tpAlgoId,
          obHigh: signal.obHigh,
          obLow: signal.obLow,
          choch: signal.choch,
          rsiEntry: signal.rsi15m,
          volEntry: signal.volRatio,
          score,
          conviction,
          openedAt: new Date().toISOString(),
        };

        this.setSymState(symbol, { mode: 'monitoring', position });

        this.capitalState.onOpen('halcon', {
          symbol,
          model: 'HALCON',
          direction: side,
          entry_price: entryPrice,
          qty,
          leverage: params.leverage,
          sl_algo_id: slAlgoId,
          tp_algo_id: tpAlgoId,
        });

        this.tpWatcher.start({
          symbol,
          side,
          entry: entryPrice,
          tp: tpPrice,
          qty,
          slAlgoId,
          tpAlgoId,
          leverage: params.leverage,
        });

        process.stdout.write(
          `ALERT:HALCON:ORPHAN_RECOVERED sym=${symbol} dir=${side} entry=${entryPrice} sl=${slPrice} tp=${tpPrice}\n`,
        );
        this.appendSignalLog(
          `ALERT:HALCON:ORPHAN_RECOVERED sym=${symbol} dir=${side} entry=${entryPrice} sl=${slPrice} tp=${tpPrice}`,
        );
      } catch {
        // getOpenPositions también falló — mantener lock monitoring (sin posición)
        // El reconciler detectará y limpiará en el próximo ciclo
        this.logger.warn(
          `[${symbol}] No se pudo verificar posición post-error — lock mantenido, reconciler resolverá`,
        );
      }
    }
  }

  // ─── FASE MONITOR — verifica invalidación de estructura ─────────────────────

  private async monitorPosition(
    symbol: string,
    pos: HalconPosition,
  ): Promise<void> {
    const positions = await this.executor.getOpenPositions();
    const live = positions.find(
      (p) => p.symbol === symbol && p.positionSide === pos.side,
    );
    if (!live || Math.abs(live.positionAmt) === 0) {
      const { pnl, fees, exitPrice, pnlSource } = await this.resolveTradeResult(
        symbol,
        pos.openedAt,
      );
      this.logger.log(
        `[${symbol}] Posición cerrada por Binance (TP/SL). PnL=${pnl.toFixed(2)} fees=${fees.toFixed(4)} src=${pnlSource}`,
      );
      this.appendSignalLog(
        `ALERT:HALCON:POSITION_CLOSED sym=${symbol} via=Binance pnl=${pnl.toFixed(2)} fees=${fees.toFixed(4)} src=${pnlSource}`,
      );
      try {
        this.capitalState.onClose(
          'halcon',
          symbol,
          pnl - fees,
          'BINANCE_CLOSE',
        );
      } catch (e: unknown) {
        this.logger.error(
          `[${symbol}] capitalState.onClose error: ${(e as Error).message}`,
        );
        process.stdout.write(
          `ALERT:TRADE_ERROR: capitalState.onClose HALCON ${symbol} BINANCE_CLOSE\n`,
        );
      }
      this.appendLiveOp(
        symbol,
        pos,
        pnl,
        'BINANCE_CLOSE',
        exitPrice,
        fees,
        pnlSource,
      );
      this.setSymState(symbol, { mode: 'detecting', position: null });
      return;
    }

    // Posición activa sin SL/TP en state — buscar en Binance antes de colocar nuevos
    if (pos.slAlgoId === 0) {
      const params = this.loadParams(symbol);
      if (params) {
        const entryPrice = live.entryPrice;
        const qty = Math.abs(live.positionAmt);
        let slAlgoId = 0;
        let tpAlgoId = 0;
        let slPrice = pos.sl;
        let tpPrice = pos.tp;

        // Intentar adoptar órdenes existentes en Binance antes de colocar nuevas
        try {
          const existing = await this.executor.getAlgoOrders(symbol);
          const existingSL = existing.find((o) => o.type === 'STOP_MARKET');
          const existingTP = existing.find(
            (o) => o.type === 'TAKE_PROFIT_MARKET',
          );
          if (existingSL) {
            slAlgoId = existingSL.algoId;
            slPrice =
              (existingSL as any).triggerPrice ??
              (existingSL as any).stopPrice ??
              pos.sl;
            this.logger.log(
              `[${symbol}] SL existente adoptado algoId=${slAlgoId} trigger=${slPrice}`,
            );
          }
          if (existingTP) {
            tpAlgoId = existingTP.algoId;
            tpPrice =
              (existingTP as any).triggerPrice ??
              (existingTP as any).stopPrice ??
              pos.tp;
            this.logger.log(
              `[${symbol}] TP existente adoptado algoId=${tpAlgoId} trigger=${tpPrice}`,
            );
          }
        } catch {
          // Si falla la consulta, caemos a colocar nuevas
        }

        // Si no había órdenes en Binance, colocar nuevas
        if (slAlgoId === 0) {
          [slPrice, tpPrice] = await Promise.all([
            this.price.calcSL(symbol, entryPrice, params.sl_pct, pos.side),
            this.price.calcTP(symbol, entryPrice, params.tp_pct, pos.side),
          ]);
          this.logger.warn(
            `[${symbol}] Sin SL/TP en Binance — colocando SL=${slPrice} TP=${tpPrice}`,
          );
          try {
            [slAlgoId, tpAlgoId] = await Promise.all([
              this.executor.placeAlgoSL(symbol, pos.side, slPrice, qty),
              this.executor.placeAlgoTP(symbol, pos.side, tpPrice, qty),
            ]);
          } catch (e: unknown) {
            this.logger.error(
              `[${symbol}] Error colocando SL/TP en monitor orphan: ${(e as Error).message}`,
            );
          }
        }

        const updatedPos: HalconPosition = {
          ...pos,
          sl: slPrice,
          tp: tpPrice,
          slAlgoId,
          tpAlgoId,
        };
        this.setSymState(symbol, { mode: 'monitoring', position: updatedPos });

        // Registrar en capital state si no está ya (evita orphan alert del reconciler)
        const stratState = this.capitalState.getStrategyState('halcon');
        const alreadyRegistered = stratState?.operations.some(
          (op) => op.symbol === symbol,
        );
        if (!alreadyRegistered) {
          this.capitalState.onOpen('halcon', {
            symbol,
            model: 'HALCON',
            direction: pos.side,
            entry_price: entryPrice,
            qty,
            leverage: params.leverage,
            sl_algo_id: slAlgoId,
            tp_algo_id: tpAlgoId,
          });
        }

        this.tpWatcher.start({
          symbol,
          side: pos.side,
          entry: entryPrice,
          tp: tpPrice,
          qty,
          slAlgoId,
          tpAlgoId,
          leverage: params.leverage,
        });
        process.stdout.write(
          `ALERT:HALCON:ORPHAN_RECOVERED sym=${symbol} dir=${pos.side} entry=${entryPrice} sl=${slPrice} tp=${tpPrice}\n`,
        );
      }
    }

    const raw15m = await this.fetcher.symKlines(symbol, '15m', 50);
    const raw1h = await this.fetcher.symKlines(symbol, '1h', 30);
    if (!raw15m?.length || !raw1h?.length) return;

    const closes = raw15m.map((k) => k.c);
    const curPrice = closes[closes.length - 1] ?? 0;
    const rsiNow = this.calcRSI(closes);
    const priceDelta =
      pos.side === 'SHORT'
        ? ((pos.entry - curPrice) / pos.entry) * 100
        : ((curPrice - pos.entry) / pos.entry) * 100;

    const params = this.loadParams(symbol);
    const lev = params?.leverage ?? 7;
    const notional = (params?.capital ?? 100) * lev;
    const pnlUsd = (priceDelta / 100) * notional;
    const roiPct = priceDelta * lev;

    // [A] OB consumido
    if (pos.obHigh && pos.obLow) {
      const prevClose = raw15m[raw15m.length - 2]?.c ?? 0;
      const obBroken =
        pos.side === 'SHORT' ? prevClose > pos.obHigh : prevClose < pos.obLow;
      if (obBroken) {
        this.logger.warn(
          `[${symbol}] OB consumido — tesis invalidada. Cerrando.`,
        );
        await this.closeAndReset(symbol, pos, pnlUsd, 'OB_BROKEN');
        return;
      }
    }

    // [B] RSI bounce
    if (rsiNow !== null && pos.rsiEntry) {
      const rsiDelta =
        pos.side === 'SHORT' ? rsiNow - pos.rsiEntry : pos.rsiEntry - rsiNow;
      if (rsiDelta > 4 && priceDelta < -1.0) {
        this.logger.warn(
          `[${symbol}] RSI bounce (${rsiNow.toFixed(1)}) — salida anticipada`,
        );
        await this.closeAndReset(symbol, pos, pnlUsd, 'RSI_BOUNCE');
        return;
      }
    }

    // [C] CHoCH flip — solo cierra si: en pérdida O cascade no activo (TS gestionando)
    if (pos.choch && raw1h.length >= 10) {
      const entryTs = new Date(pos.openedAt).getTime() / 1000;
      const chochFlip =
        pos.side === 'SHORT'
          ? this.lastPivotHigh(raw1h, entryTs) > pos.choch
          : this.lastPivotLow(raw1h, entryTs) < pos.choch;
      if (chochFlip) {
        const cascadeActive = this.tpWatcher.isCascadeActive(symbol);
        const beActive = this.tpWatcher.isBeSent(symbol);
        if (cascadeActive) {
          this.logger.warn(
            `[${symbol}] CHoCH flip detectado pero cascade activo — TS gestiona la salida`,
          );
        } else if (beActive) {
          // SL en entry — posición protegida, dejar respirar
          this.logger.warn(
            `[${symbol}] CHoCH flip detectado pero BE activo — SL en entry, dejando correr`,
          );
        } else {
          // Sin BE ni cascade — estructura invalidada sin protección
          this.logger.warn(
            `[${symbol}] CHoCH flip — estructura invalidada sin BE. Cerrando.`,
          );
          await this.closeAndReset(symbol, pos, pnlUsd, 'CHOCH_FLIP');
          return;
        }
      }
    }

    // [D] Max hold time
    if (params?.maxHoldMin) {
      const holdMin = (Date.now() - new Date(pos.openedAt).getTime()) / 60000;
      if (holdMin > params.maxHoldMin) {
        this.logger.warn(
          `[${symbol}] MAX_HOLD_TIME (${holdMin.toFixed(0)}min > ${params.maxHoldMin}min). Cerrando.`,
        );
        await this.closeAndReset(symbol, pos, pnlUsd, 'MAX_TIME');
        return;
      }
    }

    this.logger.log(
      `[${symbol}] MONITOR ${pos.side} price=${curPrice} pnl=${pnlUsd >= 0 ? '+' : ''}${pnlUsd.toFixed(2)} (${roiPct >= 0 ? '+' : ''}${roiPct.toFixed(2)}% ROI | ${priceDelta >= 0 ? '+' : ''}${priceDelta.toFixed(2)}% price) rsi=${rsiNow?.toFixed(1)}`,
    );
  }

  // ─── Cierre de posición + reset a detecting ──────────────────────────────────

  private async closeAndReset(
    symbol: string,
    pos: HalconPosition,
    pnlUsd: number,
    reason: string,
  ): Promise<void> {
    // 1. Cancelar SL/TP algo orders antes de cerrar
    //    Soft fail: si ya no existen (p.ej. Binance los canceló al cerrar) no importa
    if (pos.slAlgoId) {
      await this.executor
        .cancelAlgoOrder(symbol, pos.slAlgoId)
        .catch((e: Error) => {
          this.logger.warn(
            `[${symbol}] cancelAlgoOrder SL ${pos.slAlgoId}: ${e.message}`,
          );
        });
    }
    if (pos.tpAlgoId) {
      await this.executor
        .cancelAlgoOrder(symbol, pos.tpAlgoId)
        .catch((e: Error) => {
          this.logger.warn(
            `[${symbol}] cancelAlgoOrder TP ${pos.tpAlgoId}: ${e.message}`,
          );
        });
    }

    // 2. Cerrar posición a mercado — 3 intentos con backoff exponencial
    //    Misma lógica que executor.postAlgoWithRetry: detecta HTML del WAF
    let lastErr: Error | null = null;
    const delays = [0, 2500, 6000];
    for (let attempt = 0; attempt < delays.length; attempt++) {
      if (delays[attempt] > 0) await this.sleep(delays[attempt]);
      try {
        await this.executor.closeMarket(symbol, pos.side, pos.qty);
        lastErr = null;
        break;
      } catch (e: unknown) {
        lastErr = e as Error;
        const isHtml = lastErr.message.startsWith('JSON parse error:');
        this.logger.warn(
          `[${symbol}] closeMarket intento ${attempt + 1}/${delays.length}${isHtml ? ' (HTML WAF)' : ''}: ${lastErr.message}`,
        );
      }
    }

    if (lastErr !== null) {
      // Todos los intentos fallaron — emitir alerta crítica para intervención manual
      this.executor.logTradeError(
        `HALCON_CLOSE ${symbol} ${pos.side}`,
        lastErr.message,
      );
      this.appendSignalLog(
        `ALERT:HALCON:CLOSE_FAILED sym=${symbol} reason=${reason} error=${lastErr.message}`,
      );
      this.logger.error(
        `[${symbol}] closeMarket falló ${delays.length} veces — posición aún abierta, intervención manual requerida`,
      );
      // Reset state de todas formas — evita loop infinito de intentos
      // El ALERT:TRADE_ERROR notificará al usuario vía Claude Code Monitor
    }

    // Obtener PnL real de Binance tras el cierre MARKET
    const { pnl, fees, exitPrice, pnlSource } = await this.resolveTradeResult(
      symbol,
      pos.openedAt,
    );
    // Si Binance no devolvió fills (fallo), usar el estimado del caller como fallback
    const finalPnl = pnlSource === 'binance' ? pnl : pnlUsd;
    const finalExit = pnlSource === 'binance' ? exitPrice : 0;

    // Actualizar capital central (siempre, incluso si el cierre falló — el reconciler lo corrige)
    try {
      this.capitalState.onClose('halcon', symbol, finalPnl - fees, reason);
    } catch (e: unknown) {
      this.logger.error(
        `[${symbol}] capitalState.onClose error: ${(e as Error).message}`,
      );
      process.stdout.write(
        `ALERT:TRADE_ERROR: capitalState.onClose HALCON ${symbol} ${reason}\n`,
      );
    }

    const pnlStr = `${finalPnl >= 0 ? '+' : ''}$${finalPnl.toFixed(2)}`;
    this.printAlert(
      [
        `HALCON CIERRE — ${symbol} ${pos.side}  [${reason}]`,
        `PnL: ${pnlStr} fees=${fees.toFixed(4)} src=${pnlSource}${lastErr ? ' ⚠ CLOSE_FAILED — intervención manual' : ''}`,
      ],
      lastErr ? 'critical' : finalPnl >= 0 ? 'info' : 'warn',
    );
    this.appendSignalLog(
      `ALERT:HALCON:CLOSE sym=${symbol} reason=${reason} pnl=${pnlStr} fees=${fees.toFixed(4)} src=${pnlSource}${lastErr ? ' [CLOSE_FAILED]' : ''}`,
    );
    this.appendLiveOp(
      symbol,
      pos,
      finalPnl,
      reason,
      finalExit,
      fees,
      pnlSource,
    );
    this.setSymState(symbol, { mode: 'detecting', position: null });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ─── Snapshot de mercado ────────────────────────────────────────────────────

  private async buildSnapshot(symbol: string): Promise<HalconSnapshot | null> {
    try {
      const [raw15m, rawBtc1h, rawSym1h, funding] = await Promise.all([
        this.fetcher.symKlines(symbol, '15m', CANDLES_15M),
        this.fetcher.btcKlines('1h', BTC_1H),
        this.fetcher.symKlines(symbol, '1h', CANDLES_1H),
        this.fetcher.symFunding(symbol),
      ]);

      const closes = raw15m.map((k) => k.c);
      const opens = raw15m.map((k) => k.o);
      const vols = raw15m.map((k) => k.vol);
      const lastCandle = raw15m[raw15m.length - 1];
      const ts = lastCandle?.ts ?? 0;

      const curClose = lastCandle?.c ?? 0;
      const curOpen = lastCandle?.o ?? 0;
      const curHigh = lastCandle?.h ?? 0;
      const curLow = lastCandle?.l ?? 0;
      const curVol = lastCandle?.vol ?? 0;

      const rsi15m = this.calcRSI(closes) ?? 50;
      const p24 = closes[closes.length - 97] ?? closes[0] ?? curClose;
      const pump24h = p24 > 0 ? ((curClose - p24) / p24) * 100 : 0;

      const bbFast = this.calcBB(opens.slice(0, -1), BB_FAST_PER, BB_FAST_STD);
      const bbSlow = this.calcBB(closes.slice(0, -1), BB_SLOW_PER, BB_SLOW_STD);

      const range = curHigh - curLow;
      const wickTop = curHigh - Math.max(curClose, curOpen);
      const wickBot = Math.min(curClose, curOpen) - curLow;
      const isBear = curClose < curOpen;
      const isBull = curClose > curOpen;

      const bbShortSignal = !!(
        bbFast &&
        bbSlow &&
        curHigh >= bbFast.upper &&
        curHigh >= bbSlow.upper &&
        isBear &&
        range > 0 &&
        wickTop / range >= WICK_MIN_PCT / 100
      );

      const bbLongSignal = !!(
        bbFast &&
        bbSlow &&
        curLow <= bbFast.lower &&
        curLow <= bbSlow.lower &&
        isBull &&
        range > 0 &&
        wickBot / range >= WICK_MIN_PCT / 100
      );

      const avVol = this.avgVol(vols.slice(0, -1), 20);
      const volRatio = avVol > 0 ? curVol / avVol : 0;

      // SMC BTC 1h — btcKlines returns object[]
      const btcH1 = rawBtc1h as Candle[];
      const btcPivots = this.smcPivots(btcH1, SMC_PIVOT);
      const btcBias = this.smcBias(btcPivots);

      // SMC símbolo 1h
      const symH1 = rawSym1h;
      const symPivots = this.smcPivots(symH1, SMC_PIVOT);
      const smcBias1h = this.smcBias(symPivots);
      const obShort = this.smcActiveOB(symH1, symPivots, curClose, 'SHORT');
      const obLong = this.smcActiveOB(symH1, symPivots, curClose, 'LONG');
      const chochShort = this.smcLastCHoCH(symPivots, 'SHORT');
      const chochLong = this.smcLastCHoCH(symPivots, 'LONG');

      return {
        symbol,
        price: curClose,
        rsi15m,
        pump24h,
        volRatio,
        bbShortSignal,
        bbLongSignal,
        wickTopPct: range > 0 ? (wickTop / range) * 100 : 0,
        wickBotPct: range > 0 ? (wickBot / range) * 100 : 0,
        btcBias: btcBias ?? 'NEUTRAL',
        smcBias1h: smcBias1h ?? 'NEUTRAL',
        obShort,
        obLong,
        chochShort,
        chochLong,
        funding: funding ?? 0,
        ts,
      };
    } catch (e: unknown) {
      this.logger.error(
        `[${symbol}] buildSnapshot error: ${(e as Error).message}`,
      );
      return null;
    }
  }

  // ─── Indicadores ─────────────────────────────────────────────────────────────

  private calcBB(values: number[], period: number, stdMult: number) {
    if (values.length < period) return null;
    const slice = values.slice(-period);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const std = Math.sqrt(
      slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period,
    );
    return { upper: mean + stdMult * std, lower: mean - stdMult * std, mean };
  }

  private calcRSI(closes: number[], period = 14): number | null {
    if (closes.length < period + 1) return null;
    let ag = 0,
      al = 0;
    for (let i = 1; i <= period; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) ag += d;
      else al -= d;
    }
    ag /= period;
    al /= period;
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      ag = (ag * (period - 1) + Math.max(d, 0)) / period;
      al = (al * (period - 1) + Math.max(-d, 0)) / period;
    }
    return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }

  private avgVol(vols: number[], n = 20): number {
    if (vols.length < n) return vols.reduce((a, b) => a + b, 0) / vols.length;
    return vols.slice(-n).reduce((a, b) => a + b, 0) / n;
  }

  // ─── SMC ─────────────────────────────────────────────────────────────────────

  private smcLeg(candles: Candle[], i: number, size: number): number {
    if (i < size) return -1;
    const hs = candles.slice(i - size, i + 1).map((c) => c.h);
    const ls = candles.slice(i - size, i + 1).map((c) => c.l);
    if (candles[i].h > Math.max(...hs.slice(0, -1))) return 0;
    if (candles[i].l < Math.min(...ls.slice(0, -1))) return 1;
    return -1;
  }

  private smcPivots(candles: Candle[], size: number) {
    const pivots: {
      level: number;
      type: string;
      label?: string;
      idx: number;
      ts: number;
    }[] = [];
    let prevLeg = -1;
    for (let i = size; i < candles.length - size; i++) {
      const leg = this.smcLeg(candles, i, size);
      if (leg === -1 || leg === prevLeg) continue;
      const type = leg === 0 ? 'high' : 'low';
      const level = type === 'high' ? candles[i].h : candles[i].l;
      const last = [...pivots].reverse().find((p) => p.type === type);
      let label: string | undefined;
      if (last)
        label =
          type === 'high'
            ? level > last.level
              ? 'HH'
              : 'LH'
            : level < last.level
              ? 'LL'
              : 'HL';
      pivots.push({ level, type, label, idx: i, ts: candles[i].ts });
      prevLeg = leg;
    }
    return pivots;
  }

  private smcBias(
    pivots: { label?: string }[],
  ): 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null {
    if (pivots.length < 4) return null;
    const recent = pivots.slice(-6);
    let b = 0,
      r = 0;
    for (const p of recent) {
      if (p.label === 'HH' || p.label === 'HL') b++;
      if (p.label === 'LL' || p.label === 'LH') r++;
    }
    if (b > r) return 'BULLISH';
    if (r > b) return 'BEARISH';
    const last = [...pivots].reverse().find((p) => p.label);
    if (!last) return null;
    return last.label === 'HH' || last.label === 'HL' ? 'BULLISH' : 'BEARISH';
  }

  private smcActiveOB(
    candles: Candle[],
    pivots: { level: number; type: string; label?: string; idx: number }[],
    price: number,
    side: 'SHORT' | 'LONG',
  ): { high: number; low: number } | null {
    for (let i = pivots.length - 1; i >= 1; i--) {
      const prev = pivots[i - 1],
        curr = pivots[i];
      if (
        side === 'SHORT' &&
        prev.type === 'high' &&
        curr.type === 'low' &&
        curr.label === 'LL'
      ) {
        for (let j = curr.idx - 1; j >= Math.max(0, curr.idx - 10); j--) {
          const c = candles[j];
          if (c && c.c > c.o) {
            const ob = { high: c.h, low: c.l };
            const mid = (ob.high + ob.low) / 2;
            if (
              Math.abs(price - mid) / price <= OB_TOLERANCE ||
              (price >= ob.low && price <= ob.high)
            )
              return ob;
          }
        }
      }
      if (
        side === 'LONG' &&
        prev.type === 'low' &&
        curr.type === 'high' &&
        curr.label === 'HH'
      ) {
        for (let j = curr.idx - 1; j >= Math.max(0, curr.idx - 10); j--) {
          const c = candles[j];
          if (c && c.c < c.o) {
            const ob = { high: c.h, low: c.l };
            const mid = (ob.high + ob.low) / 2;
            if (
              Math.abs(price - mid) / price <= OB_TOLERANCE ||
              (price >= ob.low && price <= ob.high)
            )
              return ob;
          }
        }
      }
    }
    return null;
  }

  private smcLastCHoCH(
    pivots: { level: number; type: string; label?: string }[],
    side: 'SHORT' | 'LONG',
  ): number | null {
    for (let i = pivots.length - 1; i >= 2; i--) {
      const curr = pivots[i];
      if (!curr.label) continue;
      if (side === 'SHORT' && curr.type === 'low' && curr.label === 'LL')
        return curr.level;
      if (side === 'LONG' && curr.type === 'high' && curr.label === 'HH')
        return curr.level;
    }
    return null;
  }

  private lastPivotHigh(candles: Candle[], sinceTs: number): number {
    let lastH = 0;
    for (let i = SMC_PIVOT; i < candles.length - SMC_PIVOT; i++) {
      if ((candles[i].ts ?? 0) < sinceTs) continue;
      if (this.smcLeg(candles, i, SMC_PIVOT) === 0 && candles[i].h > lastH)
        lastH = candles[i].h;
    }
    return lastH;
  }

  private lastPivotLow(candles: Candle[], sinceTs: number): number {
    let lastL = Infinity;
    for (let i = SMC_PIVOT; i < candles.length - SMC_PIVOT; i++) {
      if ((candles[i].ts ?? 0) < sinceTs) continue;
      if (this.smcLeg(candles, i, SMC_PIVOT) === 1 && candles[i].l < lastL)
        lastL = candles[i].l;
    }
    return lastL === Infinity ? 0 : lastL;
  }

  // ─── State ────────────────────────────────────────────────────────────────────

  private async validateStateVsBinance(): Promise<void> {
    try {
      const positions = await this.executor.getOpenPositions();
      const binanceSymbols = new Set(
        positions
          .filter((p) => Math.abs(p.positionAmt) > 0)
          .map((p) => p.symbol),
      );
      for (const [symbol, s] of Object.entries(this.state)) {
        if (s.mode !== 'monitoring') continue;
        if (!binanceSymbols.has(symbol)) {
          // Obtener PnL real desde Binance antes de registrar el cierre.
          const startTime = s.position?.openedAt
            ? new Date(s.position.openedAt).getTime()
            : Date.now() - 24 * 60 * 60 * 1000;
          let realPnl = 0;
          try {
            realPnl = await this.executor.getRealizedPnl(symbol, startTime);
          } catch (pnlErr) {
            this.logger.warn(
              `[reconciler] No se pudo obtener PnL real para ${symbol}: ${(pnlErr as Error).message}`,
            );
          }

          this.logger.warn(
            `[reconciler] ${symbol} cerrado externamente — pnl_real=$${realPnl.toFixed(4)}`,
          );
          this.capitalState.onClose(
            'halcon',
            symbol,
            realPnl,
            'RECONCILER_CLOSE',
          );
          this.setSymState(symbol, { mode: 'detecting', position: null });
        }
      }
    } catch (e: unknown) {
      this.logger.warn(`[reconciler] error: ${(e as Error).message}`);
    }
  }

  private loadState(): void {
    try {
      if (fs.existsSync(STATE_PATH))
        this.state = JSON.parse(
          fs.readFileSync(STATE_PATH, 'utf-8'),
        ) as HalconState;
    } catch {
      this.state = {};
    }
  }

  private saveState(): void {
    try {
      fs.writeFileSync(STATE_PATH, JSON.stringify(this.state, null, 2));
    } catch {}
  }

  private getSymState(symbol: string): HalconSymbolState {
    return this.state[symbol] ?? { mode: 'detecting', position: null };
  }

  private setSymState(symbol: string, s: HalconSymbolState): void {
    this.state[symbol] = s;
    this.saveState();
  }

  // ─── Params ──────────────────────────────────────────────────────────────────

  private loadParamsFile(): {
    global: { enabled: boolean };
    [k: string]: unknown;
  } | null {
    try {
      return JSON.parse(fs.readFileSync(PARAMS_PATH, 'utf-8')) as {
        global: { enabled: boolean };
        [k: string]: unknown;
      };
    } catch {
      return null;
    }
  }

  private loadParams(symbol: string): HalconSymbolParams | null {
    try {
      const all = this.loadParamsFile() as Record<
        string,
        HalconSymbolParams
      > | null;
      return all?.[symbol] ?? null;
    } catch {
      return null;
    }
  }

  // ─── HTTP API (llamados desde controller) ────────────────────────────────────

  enableSymbol(symbol: string): { ok: boolean; message: string } {
    if (!HALCON_SYMBOLS[symbol])
      return { ok: false, message: `Símbolo no registrado: ${symbol}` };
    this.activeSymbols.add(symbol);
    if (!this.state[symbol])
      this.setSymState(symbol, { mode: 'detecting', position: null });
    this.logger.log(`[${symbol}] Halcón ACTIVADO`);
    return { ok: true, message: `${symbol}: detector activo` };
  }

  disableSymbol(symbol: string): { ok: boolean; message: string } {
    this.activeSymbols.delete(symbol);
    this.logger.log(`[${symbol}] Halcón DESACTIVADO`);
    return { ok: true, message: `${symbol}: detector detenido` };
  }

  async closeEmergency(
    symbol: string,
  ): Promise<{ ok: boolean; message: string }> {
    const s = this.getSymState(symbol);
    if (!s.position)
      return { ok: false, message: `${symbol}: sin posición abierta` };
    await this.closeAndReset(symbol, s.position, 0, 'EMERGENCY');
    return { ok: true, message: `${symbol}: posición cerrada a mercado` };
  }

  getStatus(): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const sym of this.activeSymbols) {
      result[sym] = this.getSymState(sym);
    }
    return result;
  }

  // ─── Visual stdout ───────────────────────────────────────────────────────────

  private printTick(
    symbol: string,
    results: { dir: string; decision: string; score: number }[],
    ctx?: { price: number; rsi: number; btcBias: string; funding: number },
  ): void {
    const ts = new Date().toISOString().slice(11, 16);
    const parts = results
      .map((r) => `${r.dir}: ${r.decision}(${r.score})`)
      .join(' | ');
    const info = ctx
      ? ` $${ctx.price.toFixed(2)} rsi=${ctx.rsi.toFixed(1)} btc=${ctx.btcBias} fund=${ctx.funding >= 0 ? '+' : ''}${(ctx.funding * 100).toFixed(3)}%`
      : '';
    process.stdout.write(`[HALCON] ${ts} ${symbol}${info} — ${parts}\n`);
  }

  private printAlert(
    lines: string[],
    style: 'info' | 'warn' | 'critical' = 'info',
  ): void {
    const top = style === 'critical' ? '╔' : '┌';
    const mid = style === 'critical' ? '║' : '│';
    const bot = style === 'critical' ? '╚' : '└';
    const border = style === 'critical' ? '═' : '─';
    const width = Math.max(...lines.map((l) => l.length)) + 2;
    const hr = border.repeat(width);
    process.stdout.write(`${top}${hr}╗\n`);
    for (const l of lines)
      process.stdout.write(`${mid} ${l.padEnd(width - 1)}║\n`);
    process.stdout.write(`${bot}${hr}╝\n`);
  }

  // ─── Logs ─────────────────────────────────────────────────────────────────────

  private appendSignalLog(line: string): void {
    try {
      if (!fs.existsSync(LIVE_OPS_DIR))
        fs.mkdirSync(LIVE_OPS_DIR, { recursive: true });
      const filePath = path.join(LIVE_OPS_DIR, 'signals.log');
      fs.appendFileSync(filePath, `${new Date().toISOString()} | ${line}\n`);
    } catch (e: unknown) {
      this.logger.error(`appendSignalLog: ${(e as Error).message}`);
    }
  }

  /**
   * Consulta Binance por el resultado real del trade (exitPrice, grossPnl, fees, netPnl).
   * Reintenta 3 veces con 1.5s de espera — Binance puede tardar en procesar el fill.
   * Si falla devuelve estimado basado en precio actual.
   */
  private async resolveTradeResult(
    symbol: string,
    openedAt: string | undefined,
  ): Promise<{
    pnl: number;
    fees: number;
    exitPrice: number;
    pnlSource: 'binance' | 'estimated';
  }> {
    if (openedAt) {
      const startTime = new Date(openedAt).getTime();
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await new Promise((r) => setTimeout(r, 1500));
          const result = await this.executor.getTradeResult(symbol, startTime);
          if (result) {
            return {
              pnl: result.netPnl,
              fees: result.fees,
              exitPrice: result.exitPrice,
              pnlSource: 'binance',
            };
          }
          this.logger.warn(
            `[${symbol}] resolveTradeResult intento ${attempt}/3: sin trades — reintentando`,
          );
        } catch (e: unknown) {
          this.logger.warn(
            `[${symbol}] resolveTradeResult intento ${attempt}/3 error: ${(e as Error).message}`,
          );
        }
      }
      process.stdout.write(
        `ALERT:HALCON:PNL_ESTIMATED sym=${symbol} — Binance no devolvió fills tras 3 intentos\n`,
      );
    }
    return { pnl: 0, fees: 0, exitPrice: 0, pnlSource: 'estimated' };
  }

  private appendLiveOp(
    symbol: string,
    pos: HalconPosition,
    pnl: number,
    reason: string,
    exitPrice = 0,
    fees = 0,
    pnlSource: 'binance' | 'estimated' = 'estimated',
  ): void {
    try {
      if (!fs.existsSync(HALCON_OPS_DIR))
        fs.mkdirSync(HALCON_OPS_DIR, { recursive: true });
      const date = new Date().toISOString().slice(0, 10);
      const filePath = path.join(HALCON_OPS_DIR, `${date}.json`);
      const existing = fs.existsSync(filePath)
        ? (JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown[])
        : [];
      existing.push({
        ts_open: pos.openedAt,
        ts_close: new Date().toISOString(),
        symbol,
        direction: pos.side,
        entry: pos.entry,
        exit: exitPrice || null,
        tp: pos.tp,
        sl: pos.sl,
        qty: pos.qty,
        pnl_usd: parseFloat(pnl.toFixed(2)),
        fees_usd: fees > 0 ? parseFloat(fees.toFixed(4)) : undefined,
        pnl_source: pnlSource,
        outcome: reason,
        // Scoring y momentum entrada
        score: pos.score ?? null,
        conviction: pos.conviction ?? null,
        rsi_entry: pos.rsiEntry,
        vol_entry: pos.volEntry ?? null,
        ob_high: pos.obHigh,
        ob_low: pos.obLow,
        choch: pos.choch,
      });
      fs.writeFileSync(filePath, JSON.stringify(existing, null, 2));
    } catch (e: unknown) {
      this.logger.error(`appendLiveOp: ${(e as Error).message}`);
    }
  }
}
