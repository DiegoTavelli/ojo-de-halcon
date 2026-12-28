/**
 * ic-matrix-executor.service.ts
 *
 * Ejecutor de entradas IC Matrix.
 * Único responsable de convertir un EntryReadySignal en una orden real en Binance.
 *
 * Flujo:
 *   1. Leer matrix-params.json → validar símbolo habilitado
 *   2. Verificar concurrencia vs positions/active.json
 *   3. Calcular capital = capitalRatio × max_capital_usd  (sin fallback — error si falta)
 *   4. Llamar ExecutorService.execute() → MARKET + SL + TP algo orders
 *   5. Persistir posición en positions/active.json + trade abierto en trades/YYYY-MM-DD.json
 *
 * Persistencia en live-operations/matrix/:
 *   positions/active.json     — posiciones abiertas (schema: matrix_position_v1)
 *   trades/YYYY-MM-DD.json    — trades del día (schema: matrix_trade_v1)
 */

import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ExecutorService } from '../../executor/executor.service';
import { IcMatrixGuardService } from '../guard/ic-matrix-guard.service';
import type { EntryReadySignal } from '../ic-matrix.types';
import {
  logEntryExecuted,
  logEntryVetoed,
  logExecutionError,
} from '../ic-matrix-user-logger';
import { updateHistory } from '../matrix-history';

// ─── Interfaces internas ─────────────────────────────────────────────────────

interface MatrixSymbolParams {
  enabled: boolean;
  max_capital_usd: number;
}

interface MatrixParams {
  global: {
    enabled: boolean;
    long_enabled: boolean;
    max_concurrent: number;
    leverage: number;
    /** Fracción del dist entry→TP que activa el lock. Default: 0.80 */
    lock_trigger_dist_frac?: number;
    /** Fracción del dist entry→TP donde queda el SL tras el lock. Default: 0.70 */
    lock_floor_dist_frac?: number;
    /** Buffer ATR 4h sobre m1High para el SL. Default: 0.20 */
    atr_mult?: number;
    /** Ratio R:R — tp_pct = sl_pct × rr_ratio. Default: 1.0 */
    rr_ratio?: number;
  };
  symbols: Record<string, MatrixSymbolParams>;
}

// ─── Schemas MongoDB-ready ────────────────────────────────────────────────────

export interface IcMatrixPosition {
  _schema: 'matrix_position_v1';
  trade_id: string;
  symbol: string;
  direction: 'SHORT' | 'LONG';
  mechanism: string;
  // Capa 1 — señal IC
  signal_key: string;
  ic4h: number;
  icir: number;
  n: number;
  s1: string;
  // Capa 2 — Lupa
  lupa_score: number;
  lupa_capital_ratio: number;
  // Ejecución
  entry_price: number;
  capital_usd: number;
  leverage: number;
  sl_price: number;
  tp_price: number;
  sl_pct: number;
  tp_pct: number;
  sl_algo_id: number;
  tp_algo_id: number;
  ts_open: string;
  /** PnL no realizado en USD — actualizado por el reconciler cada 2 min */
  pnl_usd?: number;
  pnl_updated_at?: string;
}

export interface IcMatrixTradeRecord {
  _schema: 'matrix_trade_v1';
  trade_id: string;
  symbol: string;
  direction: 'SHORT' | 'LONG';
  mechanism: string;
  // Capa 1 — señal IC
  signal_key: string;
  ic4h: number;
  icir: number;
  n: number;
  s1: string;
  // Capa 2 — Lupa
  lupa_score: number;
  lupa_capital_ratio: number;
  // Capa 2b — Lupa detalle
  lupa_mechanism: 'M1A' | 'CIMA' | null;
  // Contexto del pico M1
  m1_rsi: number | null;
  m1_ts: string | null;
  m1_peak_count: number | null;
  rsi1h_at_entry: number | null;
  anchor_fired: boolean | null;
  // Ejecución
  entry_price: number;
  capital_usd: number;
  leverage: number;
  sl_price: number;
  tp_price: number;
  sl_pct: number;
  tp_pct: number;
  sl_algo_id: number;
  tp_algo_id: number;
  // Cierre (null hasta cerrar)
  exit_price: number | null;
  exit_source: 'binance_sl' | 'binance_tp' | 'reconciler' | 'manual' | null;
  outcome: 'TP_HIT' | 'SL_HIT' | 'RECONCILER' | 'MANUAL' | null;
  pnl_usd: number | null;
  fees_usd: number | null;
  duration_ms: number | null;
  // Timestamps ISO
  ts_signal: string;
  ts_open: string;
  ts_close: string | null;
}

// ─── Paths ────────────────────────────────────────────────────────────────────

const PARAMS_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/matrix-params.json',
);

const MATRIX_DIR = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/live-operations/matrix',
);

const POSITIONS_PATH = path.join(MATRIX_DIR, 'positions', 'active.json');
const TRADES_DIR = path.join(MATRIX_DIR, 'trades');

// ─── Helpers ─────────────────────────────────────────────────────────────────

function todayTradesPath(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return path.join(TRADES_DIR, `${date}.json`);
}

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class IcMatrixExecutorService {
  private readonly logger = new Logger(IcMatrixExecutorService.name);

  constructor(
    private readonly executor: ExecutorService,
    private readonly guard: IcMatrixGuardService,
  ) {}

  // ─── API pública ───────────────────────────────────────────────────────────

  async execute(signal: EntryReadySignal): Promise<void> {
    const { symbol, direction } = signal;

    try {
      // 1. Leer y validar matrix-params
      const params = this.readParams();

      if (!params.global.enabled) {
        logEntryVetoed({
          symbol,
          direction,
          reason: 'Global deshabilitado',
          detail: 'matrix-params.json → global.enabled = false',
        });
        return;
      }

      if (direction === 'LONG' && !params.global.long_enabled) {
        logEntryVetoed({
          symbol,
          direction,
          reason: 'LONGs deshabilitados',
          detail: 'matrix-params.json → global.long_enabled = false',
        });
        return;
      }

      const symParams = params.symbols[symbol];
      if (!symParams) {
        throw new Error(
          `Símbolo ${symbol} no encontrado en matrix-params.json — agregar antes de operar`,
        );
      }
      if (!symParams.enabled) {
        logEntryVetoed({
          symbol,
          direction,
          reason: 'Símbolo deshabilitado',
          detail: `matrix-params.json → symbols.${symbol}.enabled = false`,
        });
        return;
      }

      // 2. Verificar concurrencia
      const positions = this.readPositions();
      const openCount = Object.keys(positions).length;
      if (openCount >= params.global.max_concurrent) {
        logEntryVetoed({
          symbol,
          direction,
          reason: `Límite concurrencia alcanzado (${openCount}/${params.global.max_concurrent})`,
          detail: `Posiciones abiertas: ${Object.keys(positions).join(', ')}`,
        });
        return;
      }

      if (positions[symbol]) {
        logEntryVetoed({
          symbol,
          direction,
          reason: 'Posición ya abierta en este símbolo',
          detail: 'positions/active.json ya registra este símbolo',
        });
        return;
      }

      // 3. Calcular capital
      const maxCapital = symParams.max_capital_usd;
      const capitalUsd = signal.capitalRatio * maxCapital;
      const leverage = params.global.leverage;

      this.logger.log(
        `[${symbol}] capital: ${signal.capitalRatio * 100}% × $${maxCapital} = $${capitalUsd.toFixed(2)} | leverage: ${leverage}x`,
      );

      // 4. Calcular SL/TP centralizados usando slDistAbs y fill price
      const rrRatio = params.global.rr_ratio ?? 1.0;
      let slPct = signal.sl_pct;
      let tpPct = signal.tp_pct;
      if (signal.slDistAbs && signal.slDistAbs > 0 && signal.entryPrice > 0) {
        const atrBased = (signal.slDistAbs / signal.entryPrice) * 100;
        slPct = Math.max(atrBased, 0.5);
        tpPct = slPct * rrRatio;
        this.logger.log(
          `[${symbol}] SL/TP: slDistAbs=${signal.slDistAbs.toFixed(4)} entry=${signal.entryPrice} → SL=${slPct.toFixed(2)}% TP=${tpPct.toFixed(2)}% (RR ${rrRatio})`,
        );
      }

      // 5. Ejecutar en Binance
      const result = await this.executor.execute(symbol, {
        type: 'MARKET',
        side: direction,
        capital: capitalUsd,
        leverage,
        sl_pct: slPct,
        tp_pct: tpPct,
        monitor_params: {
          ob_high: null,
          ob_low: null,
          choch_level: null,
          rsi_entry: signal.icContext.rsi1h,
        },
      });

      const tsOpen = new Date().toISOString();
      let entryPrice =
        result.fill.price > 0
          ? result.fill.price
          : signal.entryPrice > 0
            ? signal.entryPrice
            : 0;
      // Si ambas fuentes fallaron, consultar el último fill real en Binance
      if (entryPrice === 0) {
        this.logger.warn(
          `[${symbol}] fill.price=0 y signal.entryPrice=0 — intentando obtener fill real de Binance`,
        );
        const realFill = await this.executor.getLastFillPrice(symbol);
        if (realFill && realFill > 0) {
          entryPrice = realFill;
          this.logger.log(`[${symbol}] fill real obtenido: $${entryPrice}`);
        } else {
          this.logger.error(
            `[${symbol}] entry_price irrecuperable — PnL quedará null`,
          );
        }
      }

      // 5a. Persistir posición abierta
      const position: IcMatrixPosition = {
        _schema: 'matrix_position_v1',
        trade_id: signal.tradeId,
        symbol,
        direction,
        mechanism: signal.mechanism,
        signal_key: signal.icContext.s1
          ? `IC_${signal.icContext.s1}`
          : 'IC_UNKNOWN',
        ic4h: signal.ic4h,
        icir: signal.icir,
        n: signal.n,
        s1: signal.icContext.s1,
        lupa_score: signal.lupaScore,
        lupa_capital_ratio: signal.capitalRatio,
        entry_price: entryPrice,
        capital_usd: capitalUsd,
        leverage,
        sl_price: result.slPrice,
        tp_price: result.tpPrice,
        sl_pct: slPct,
        tp_pct: tpPct,
        sl_algo_id: result.slAlgoId,
        tp_algo_id: result.tpAlgoId,
        ts_open: tsOpen,
      };
      this.writePosition(symbol, position);

      // 5c. Activar guard de profit-lock (T80→L70 proporcional al ATR)
      this.guard.start({
        symbol,
        side: direction,
        entry: entryPrice,
        tp: result.tpPrice,
        sl: result.slPrice,
        qty: result.fill.qty,
        slAlgoId: result.slAlgoId,
        tpAlgoId: result.tpAlgoId,
        leverage,
        tradeId: signal.tradeId,
        lockTriggerDistFrac: params.global.lock_trigger_dist_frac ?? 0.8,
        lockFloorDistFrac: params.global.lock_floor_dist_frac ?? 0.7,
        onSlMoved: (newSlPrice, newSlAlgoId) => {
          this.updatePositionSl(symbol, newSlPrice, newSlAlgoId);
        },
      });

      // 5b. Crear trade abierto en trades/YYYY-MM-DD.json (cierre pendiente)
      const trade: IcMatrixTradeRecord = {
        _schema: 'matrix_trade_v1',
        trade_id: signal.tradeId,
        symbol,
        direction,
        mechanism: signal.mechanism,
        signal_key: position.signal_key,
        ic4h: signal.ic4h,
        icir: signal.icir,
        n: signal.n,
        s1: signal.icContext.s1,
        lupa_score: signal.lupaScore,
        lupa_capital_ratio: signal.capitalRatio,
        lupa_mechanism:
          signal.lupaMechanism === 'CIMA'
            ? 'CIMA'
            : signal.lupaMechanism === 'A'
              ? 'M1A'
              : null,
        m1_rsi: signal.m1Rsi ?? null,
        m1_ts: signal.m1Ts != null ? new Date(signal.m1Ts).toISOString() : null,
        m1_peak_count: signal.m1PeakCount ?? null,
        rsi1h_at_entry: signal.icContext.rsi1h ?? null,
        anchor_fired: signal.anchorFired ?? null,
        entry_price: entryPrice,
        capital_usd: capitalUsd,
        leverage,
        sl_price: result.slPrice,
        tp_price: result.tpPrice,
        sl_pct: slPct,
        tp_pct: tpPct,
        sl_algo_id: result.slAlgoId,
        tp_algo_id: result.tpAlgoId,
        exit_price: null,
        exit_source: null,
        outcome: null,
        pnl_usd: null,
        fees_usd: null,
        duration_ms: null,
        ts_signal: new Date(signal.signalTs).toISOString(),
        ts_open: tsOpen,
        ts_close: null,
      };
      this.appendTrade(trade);

      // Enriquecer el record ENTERED del history con datos de ejecución reales
      updateHistory(signal.tradeId, {
        entry_price: entryPrice,
        tp_price: result.tpPrice,
        sl_price: result.slPrice,
        capital_usd: capitalUsd,
        leverage,
      });

      logEntryExecuted({
        symbol,
        direction,
        entryPrice: position.entry_price,
        capitalUsd,
        leverage,
        slPrice: result.slPrice,
        tpPrice: result.tpPrice,
        slPct: signal.sl_pct,
        tpPct: signal.tp_pct,
        lupaScore: signal.lupaScore,
        mechanism: signal.mechanism,
        slAlgoId: result.slAlgoId,
        tpAlgoId: result.tpAlgoId,
      });
    } catch (e: unknown) {
      const error = (e as Error).message;
      logExecutionError({ symbol, direction, step: 'EXECUTE', error });
      this.executor.logTradeError(`IC_MATRIX ${symbol} ${direction}`, error);
      throw e;
    }
  }

  /** Cierra posición: actualiza el trade del día con datos de cierre y elimina de active. */
  closePosition(
    symbol: string,
    exitPrice: number,
    outcome: 'TP_HIT' | 'SL_HIT' | 'MANUAL',
    exitSource:
      | 'binance_sl'
      | 'binance_tp'
      | 'reconciler'
      | 'manual' = 'manual',
    feesUsd: number | null = null,
  ): void {
    const positions = this.readPositions();
    const pos = positions[symbol];
    if (!pos) return;

    const tsClose = new Date().toISOString();
    const tsOpenMs = new Date(pos.ts_open).getTime();
    const durationMs = Date.now() - tsOpenMs;

    const grossPnl =
      pos.entry_price > 0
        ? Math.round(
            (pos.direction === 'SHORT'
              ? (pos.entry_price - exitPrice) / pos.entry_price
              : (exitPrice - pos.entry_price) / pos.entry_price) *
              pos.leverage *
              pos.capital_usd *
              100,
          ) / 100
        : null;

    // pnl_usd = gross − fees cuando tenemos fees reales; si no, bruto
    const pnlUsd =
      grossPnl !== null && feesUsd !== null
        ? Math.round((grossPnl - feesUsd) * 100) / 100
        : grossPnl;

    // Actualizar trade en el archivo del día
    this.updateTradeClose(pos.trade_id, {
      exit_price: exitPrice,
      exit_source: exitSource,
      outcome,
      pnl_usd: pnlUsd ?? null,
      fees_usd: feesUsd,
      duration_ms: durationMs,
      ts_close: tsClose,
    });

    delete positions[symbol];
    fs.writeFileSync(POSITIONS_PATH, JSON.stringify(positions, null, 2));

    this.logger.log(
      `[${symbol}] ${outcome} @ $${exitPrice} | PnL: ${pnlUsd != null ? (pnlUsd >= 0 ? '+' : '') + '$' + pnlUsd : 'N/A (entry_price=0)'} | dur: ${Math.round(durationMs / 60000)}min`,
    );

    // Sellar el record de history con el resultado
    updateHistory(pos.trade_id, {
      status: outcome === 'TP_HIT' ? 'TP' : 'SL',
      exit_price: exitPrice,
      outcome,
      pnl_usd: pnlUsd,
      duration_ms: durationMs,
      closed_at: tsClose,
    });
  }

  getOpenPositions(): Record<string, IcMatrixPosition> {
    return this.readPositions();
  }

  /** Actualiza sl_price y sl_algo_id en active.json cuando el guard mueve el SL al lock.
   *  Necesario para que el reconciler clasifique el outcome correctamente. */
  updatePositionSl(
    symbol: string,
    newSlPrice: number,
    newSlAlgoId: number,
  ): void {
    const positions = this.readPositions();
    const pos = positions[symbol];
    if (!pos) return;
    pos.sl_price = newSlPrice;
    pos.sl_algo_id = newSlAlgoId;
    fs.writeFileSync(POSITIONS_PATH, JSON.stringify(positions, null, 2));
  }

  /** Actualiza pnl_usd en active.json sin modificar ningún otro campo. */
  updatePositionPnl(symbol: string, pnlUsd: number): void {
    const positions = this.readPositions();
    const pos = positions[symbol];
    if (!pos) return;
    pos.pnl_usd = Math.round(pnlUsd * 100) / 100;
    pos.pnl_updated_at = new Date().toISOString();
    fs.writeFileSync(POSITIONS_PATH, JSON.stringify(positions, null, 2));
  }

  getTodayTrades(): IcMatrixTradeRecord[] {
    return this.readTodayTrades();
  }

  // ─── Privados ──────────────────────────────────────────────────────────────

  private readParams(): MatrixParams {
    const raw = fs.readFileSync(PARAMS_PATH, 'utf-8');
    return JSON.parse(raw) as MatrixParams;
  }

  private readPositions(): Record<string, IcMatrixPosition> {
    try {
      if (!fs.existsSync(POSITIONS_PATH)) return {};
      const raw = fs.readFileSync(POSITIONS_PATH, 'utf-8');
      return JSON.parse(raw) as Record<string, IcMatrixPosition>;
    } catch {
      return {};
    }
  }

  private writePosition(symbol: string, position: IcMatrixPosition): void {
    const positions = this.readPositions();
    positions[symbol] = position;
    fs.writeFileSync(POSITIONS_PATH, JSON.stringify(positions, null, 2));
  }

  private readTodayTrades(): IcMatrixTradeRecord[] {
    try {
      const p = todayTradesPath();
      if (!fs.existsSync(p)) return [];
      return JSON.parse(fs.readFileSync(p, 'utf-8')) as IcMatrixTradeRecord[];
    } catch {
      return [];
    }
  }

  private appendTrade(trade: IcMatrixTradeRecord): void {
    try {
      const p = todayTradesPath();
      const trades = this.readTodayTrades();
      trades.push(trade);
      fs.writeFileSync(p, JSON.stringify(trades, null, 2));
    } catch (e) {
      this.logger.error(`Error guardando trade: ${(e as Error).message}`);
    }
  }

  private updateTradeClose(
    tradeId: string,
    close: Partial<
      Pick<
        IcMatrixTradeRecord,
        | 'exit_price'
        | 'exit_source'
        | 'outcome'
        | 'pnl_usd'
        | 'fees_usd'
        | 'duration_ms'
        | 'ts_close'
      >
    >,
  ): void {
    try {
      const p = todayTradesPath();
      if (!fs.existsSync(p)) return;
      const trades = this.readTodayTrades();
      const idx = trades.findIndex((t) => t.trade_id === tradeId);
      if (idx >= 0) {
        trades[idx] = { ...trades[idx], ...close };
        fs.writeFileSync(p, JSON.stringify(trades, null, 2));
      }
    } catch (e) {
      this.logger.error(
        `Error actualizando cierre de trade: ${(e as Error).message}`,
      );
    }
  }
}
