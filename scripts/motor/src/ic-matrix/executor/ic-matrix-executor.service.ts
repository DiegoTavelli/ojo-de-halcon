/**
 * ic-matrix-executor.service.ts
 *
 * Ejecutor de entradas IC Matrix.
 * Único responsable de convertir un EntryReadySignal en una orden real en Binance.
 *
 * Flujo:
 *   1. Leer matrix-params.json → validar símbolo habilitado
 *   2. Verificar concurrencia vs ic-matrix-state.json
 *   3. Calcular capital = capitalRatio × max_capital_usd  (sin fallback — error si falta)
 *   4. Llamar ExecutorService.execute() → MARKET + SL + TP algo orders
 *   5. Persistir posición abierta en ic-matrix-state.json
 *
 * Lo que NO hace (a diferencia de colibri.receiveIcEntry):
 *   - No activa ColibriGuard
 *   - No escribe en colibri-state.json
 *   - No usa kelly_fraction ni resolvedCapital
 */

import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { ExecutorService } from '../../executor/executor.service';
import type { EntryReadySignal } from '../ic-matrix.types';
import {
  logEntryExecuted,
  logEntryVetoed,
  logExecutionError,
} from '../ic-matrix-user-logger';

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
  };
  symbols: Record<string, MatrixSymbolParams>;
}

export interface IcMatrixPosition {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  entryPrice: number;
  capitalUsd: number;
  leverage: number;
  slPrice: number;
  tpPrice: number;
  slPct: number;
  tpPct: number;
  slAlgoId: number;
  tpAlgoId: number;
  lupaScore: number;
  mechanism: string;
  openedAt: number;
}

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface IcMatrixTradeRecord {
  symbol: string;
  direction: 'SHORT' | 'LONG';
  entryPrice: number;
  exitPrice: number;
  capitalUsd: number;
  leverage: number;
  slPct: number;
  tpPct: number;
  pnlUsd: number;
  pnlPct: number;
  outcome: 'TP' | 'SL' | 'MANUAL';
  lupaScore: number;
  mechanism: string;
  openedAt: number;
  closedAt: number;
  durationMs: number;
}

// ─── Paths ────────────────────────────────────────────────────────────────────

const PARAMS_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/matrix-params.json',
);

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/ic-matrix-state.json',
);

const TRADES_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/ic-matrix-trades.json',
);

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class IcMatrixExecutorService {
  private readonly logger = new Logger(IcMatrixExecutorService.name);

  constructor(private readonly executor: ExecutorService) {}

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
      const state = this.readState();
      const openCount = Object.keys(state).length;
      if (openCount >= params.global.max_concurrent) {
        logEntryVetoed({
          symbol,
          direction,
          reason: `Límite concurrencia alcanzado (${openCount}/${params.global.max_concurrent})`,
          detail: `Posiciones abiertas: ${Object.keys(state).join(', ')}`,
        });
        return;
      }

      if (state[symbol]) {
        logEntryVetoed({
          symbol,
          direction,
          reason: 'Posición ya abierta en este símbolo',
          detail: `ic-matrix-state.json ya registra ${symbol} como abierto`,
        });
        return;
      }

      // 3. Calcular capital — sin fallback, error si falta
      const maxCapital = symParams.max_capital_usd;
      const capitalUsd = signal.capitalRatio * maxCapital;
      const leverage = params.global.leverage;

      this.logger.log(
        `[${symbol}] capital: ${signal.capitalRatio * 100}% × $${maxCapital} = $${capitalUsd.toFixed(2)} | leverage: ${leverage}x`,
      );

      // 4. Ejecutar en Binance
      const result = await this.executor.execute(symbol, {
        type: 'MARKET',
        side: direction,
        capital: capitalUsd,
        leverage,
        sl_pct: signal.sl_pct,
        tp_pct: signal.tp_pct,
        monitor_params: {
          ob_high: null,
          ob_low: null,
          choch_level: null,
          rsi_entry: signal.icContext.rsi1h,
        },
      });

      // 5. Persistir posición en ic-matrix-state.json
      const position: IcMatrixPosition = {
        symbol,
        direction,
        entryPrice: result.fill.price || signal.entryPrice,
        capitalUsd,
        leverage,
        slPrice: result.slPrice,
        tpPrice: result.tpPrice,
        slPct: signal.sl_pct,
        tpPct: signal.tp_pct,
        slAlgoId: result.slAlgoId,
        tpAlgoId: result.tpAlgoId,
        lupaScore: signal.lupaScore,
        mechanism: signal.mechanism,
        openedAt: Date.now(),
      };

      this.writePosition(symbol, position);

      logEntryExecuted({
        symbol,
        direction,
        entryPrice: position.entryPrice,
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

  /** Cierra la posición del estado local y persiste el trade en ic-matrix-trades.json. */
  closePosition(
    symbol: string,
    exitPrice: number,
    outcome: 'TP' | 'SL' | 'MANUAL',
  ): void {
    const state = this.readState();
    const pos = state[symbol];
    if (!pos) return;

    const closedAt = Date.now();
    const durationMs = closedAt - pos.openedAt;

    // PnL: para SHORT, precio baja = ganancia
    const priceDelta =
      pos.direction === 'SHORT'
        ? (pos.entryPrice - exitPrice) / pos.entryPrice
        : (exitPrice - pos.entryPrice) / pos.entryPrice;
    const pnlPct = priceDelta * pos.leverage * 100;
    const pnlUsd = priceDelta * pos.leverage * pos.capitalUsd;

    const record: IcMatrixTradeRecord = {
      symbol,
      direction: pos.direction,
      entryPrice: pos.entryPrice,
      exitPrice,
      capitalUsd: pos.capitalUsd,
      leverage: pos.leverage,
      slPct: pos.slPct,
      tpPct: pos.tpPct,
      pnlUsd: Math.round(pnlUsd * 100) / 100,
      pnlPct: Math.round(pnlPct * 100) / 100,
      outcome,
      lupaScore: pos.lupaScore,
      mechanism: pos.mechanism,
      openedAt: pos.openedAt,
      closedAt,
      durationMs,
    };

    this.appendTrade(record);

    delete state[symbol];
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
    this.logger.log(
      `[${symbol}] ${outcome} @ $${exitPrice} | PnL: ${pnlPct > 0 ? '+' : ''}${pnlPct.toFixed(2)}% ($${record.pnlUsd > 0 ? '+' : ''}${record.pnlUsd})`,
    );
  }

  /** Devuelve las posiciones abiertas actualmente. */
  getOpenPositions(): Record<string, IcMatrixPosition> {
    return this.readState();
  }

  /** Devuelve el historial completo de trades cerrados. */
  getTradeHistory(): IcMatrixTradeRecord[] {
    return this.readTrades();
  }

  // ─── Privados ──────────────────────────────────────────────────────────────

  private readParams(): MatrixParams {
    const raw = fs.readFileSync(PARAMS_PATH, 'utf-8');
    return JSON.parse(raw) as MatrixParams;
  }

  private readState(): Record<string, IcMatrixPosition> {
    try {
      const raw = fs.readFileSync(STATE_PATH, 'utf-8');
      return JSON.parse(raw) as Record<string, IcMatrixPosition>;
    } catch {
      return {};
    }
  }

  private writePosition(symbol: string, position: IcMatrixPosition): void {
    const state = this.readState();
    state[symbol] = position;
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  }

  private readTrades(): IcMatrixTradeRecord[] {
    try {
      const raw = fs.readFileSync(TRADES_PATH, 'utf-8');
      return JSON.parse(raw) as IcMatrixTradeRecord[];
    } catch {
      return [];
    }
  }

  private appendTrade(record: IcMatrixTradeRecord): void {
    try {
      const trades = this.readTrades();
      trades.push(record);
      fs.writeFileSync(TRADES_PATH, JSON.stringify(trades, null, 2));
    } catch (e) {
      this.logger.error(
        `Error guardando trade en ic-matrix-trades.json: ${(e as Error).message}`,
      );
    }
  }
}
