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

// ─── Tipos ────────────────────────────────────────────────────────────────────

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

// ─── Paths ────────────────────────────────────────────────────────────────────

const PARAMS_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/matrix-params.json',
);

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../../scripts/motor/data/ic-matrix-state.json',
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

  /** Cierra la posición del estado local. Llamar cuando Binance reporta cierre (TP/SL/manual). */
  closePosition(symbol: string): void {
    const state = this.readState();
    if (!state[symbol]) return;
    delete state[symbol];
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
    this.logger.log(`[${symbol}] posición removida de ic-matrix-state.json`);
  }

  /** Devuelve las posiciones abiertas actualmente. */
  getOpenPositions(): Record<string, IcMatrixPosition> {
    return this.readState();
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
}
