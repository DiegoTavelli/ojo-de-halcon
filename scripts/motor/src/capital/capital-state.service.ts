import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/capital-state.json',
);

export interface CapitalOperation {
  symbol: string;
  model: string;
  direction: 'LONG' | 'SHORT';
  opened: string;
  entry_price: number;
  margin_usdt: number;
  leverage: number;
  sl_algo_id: number;
  tp_algo_id: number;
  note?: string;
}

export interface CapitalState {
  _comment: string;
  fund_target_usdt: number;
  last_updated: string;
  operations: CapitalOperation[];
}

@Injectable()
export class CapitalStateService {
  private readonly logger = new Logger(CapitalStateService.name);

  private read(): CapitalState {
    try {
      return JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8')) as CapitalState;
    } catch {
      return {
        _comment:
          'Metadatos Pilar 2. Números en vivo: BinanceCustomFuturesAccount',
        fund_target_usdt: 500,
        last_updated: new Date().toISOString().slice(0, 10),
        operations: [],
      };
    }
  }

  private write(state: CapitalState): void {
    state.last_updated = new Date().toISOString().slice(0, 10);
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  }

  /**
   * Llamar después de confirmar que la orden MARKET entró y los algo orders
   * (SL/TP) fueron colocados. margin_usdt se calcula a partir de la respuesta
   * de Binance: (qty × entryPrice) / leverage.
   */
  onOpen(params: {
    symbol: string;
    model: string;
    direction: 'LONG' | 'SHORT';
    entry_price: number;
    qty: number;
    leverage: number;
    sl_price: number;
    tp_price: number;
    sl_algo_id: number;
    tp_algo_id: number;
  }): void {
    const state = this.read();

    // Si ya existía una entrada para este símbolo, la reemplazamos
    state.operations = state.operations.filter(
      (op) => op.symbol !== params.symbol,
    );

    const margin_usdt =
      (params.qty * params.entry_price) / params.leverage;

    state.operations.push({
      symbol: params.symbol,
      model: params.model,
      direction: params.direction,
      opened: new Date().toISOString().slice(0, 10),
      entry_price: params.entry_price,
      margin_usdt: parseFloat(margin_usdt.toFixed(2)),
      leverage: params.leverage,
      sl_algo_id: params.sl_algo_id,
      tp_algo_id: params.tp_algo_id,
      note: `SL estructural $${params.sl_price} | TP $${params.tp_price}`,
    });

    this.write(state);
    this.logger.log(
      `capital-state: ${params.symbol} ${params.direction} registrado — margin $${margin_usdt.toFixed(2)}`,
    );
  }

  /**
   * Llamar cuando la posición cierra (TP, SL o cierre por algo orders).
   */
  onClose(symbol: string, pnl: number, outcome: string): void {
    const state = this.read();
    const before = state.operations.length;
    state.operations = state.operations.filter((op) => op.symbol !== symbol);

    if (state.operations.length < before) {
      this.write(state);
      this.logger.log(
        `capital-state: ${symbol} removido — ${outcome} pnl=${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}`,
      );
    } else {
      // Posición no estaba en JSON (ej: abierta manualmente antes del motor)
      this.logger.warn(
        `capital-state: ${symbol} no encontrado en JSON al cerrar — puede ser posición manual`,
      );
    }
  }

  /**
   * Verifica que las posiciones abiertas según el motor coincidan con el JSON.
   * motorSymbols: lista de símbolos con posición abierta según MantisService.positions
   */
  reconcile(motorSymbols: string[]): void {
    const state = this.read();
    const jsonSymbols = state.operations
      .filter((op) => op.model !== 'manual') // entradas manuales se ignoran
      .map((op) => op.symbol);

    const ghosts = jsonSymbols.filter((s) => !motorSymbols.includes(s));
    const untracked = motorSymbols.filter((s) => !jsonSymbols.includes(s));

    if (ghosts.length > 0) {
      process.stdout.write(
        `ALERT:CAPITAL_MISMATCH ghost=${ghosts.join(',')} — en JSON pero el motor no tiene posición\n`,
      );
      this.logger.warn(`capital-state: ghost entries: ${ghosts.join(',')}`);
    }

    if (untracked.length > 0) {
      process.stdout.write(
        `ALERT:CAPITAL_MISMATCH untracked=${untracked.join(',')} — motor tiene posición sin registrar\n`,
      );
      this.logger.warn(
        `capital-state: posiciones sin registrar: ${untracked.join(',')}`,
      );
    }
  }
}
