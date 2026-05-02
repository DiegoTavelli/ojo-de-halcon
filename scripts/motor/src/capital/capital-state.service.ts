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
  qty: number;
  margin_usdt: number;
  leverage: number;
  sl_algo_id: number;
  tp_algo_id: number;
  ts_algo_id?: number;
  ts_trigger?: number;
  ts_callback_pct?: number;
  note?: string;
}

export interface CapitalState {
  _comment: string;
  fund_target_usdt: number;
  daily_budget_usdt: number;
  wallet_balance_usdt: number;
  margin_in_use_usdt: number;
  available_usdt: number;
  daily_loss_usdt: number;
  daily_loss_date: string;
  last_sync: string;
  operations: CapitalOperation[];
}

export interface PreTradeCheckResult {
  ok: boolean;
  reason?: string;
  max_loss_usdt: number;
  daily_remaining_usdt: number;
  available_usdt: number;
}

@Injectable()
export class CapitalStateService {
  private readonly logger = new Logger(CapitalStateService.name);

  private read(): CapitalState {
    try {
      return JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8')) as CapitalState;
    } catch {
      const today = new Date().toISOString().slice(0, 10);
      return {
        _comment: 'Estado del capital Pilar 2.',
        fund_target_usdt: 500,
        daily_budget_usdt: 20,
        wallet_balance_usdt: 0,
        margin_in_use_usdt: 0,
        available_usdt: 0,
        daily_loss_usdt: 0,
        daily_loss_date: today,
        last_sync: new Date().toISOString(),
        operations: [],
      };
    }
  }

  private write(state: CapitalState): void {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  }

  /** Devuelve snapshot readonly del estado actual */
  getState(): CapitalState {
    return this.read();
  }

  /**
   * Validación pre-trade. Llamar antes de cualquier orden con capital real.
   * Bloquea si no hay suficiente disponible, si ya hay posición en el símbolo,
   * o si el max_loss supera el presupuesto diario restante.
   */
  preTradeCheck(params: {
    symbol: string;
    margin_usdt: number;
    leverage: number;
    sl_pct: number; // distancia al SL como porcentaje (ej: 2.5 para 2.5%)
  }): PreTradeCheckResult {
    const state = this.read();
    const today = new Date().toISOString().slice(0, 10);

    // Reset diario si cambió la fecha
    if (state.daily_loss_date !== today) {
      state.daily_loss_usdt = 0;
      state.daily_loss_date = today;
      this.write(state);
    }

    const max_loss = params.margin_usdt * params.leverage * (params.sl_pct / 100);
    const daily_remaining = state.daily_budget_usdt - state.daily_loss_usdt;

    // ① Capital disponible suficiente
    if (params.margin_usdt > state.available_usdt) {
      return {
        ok: false,
        reason: `Margen requerido $${params.margin_usdt} > disponible $${state.available_usdt.toFixed(2)}`,
        max_loss_usdt: parseFloat(max_loss.toFixed(2)),
        daily_remaining_usdt: parseFloat(daily_remaining.toFixed(2)),
        available_usdt: state.available_usdt,
      };
    }

    // ② No hay posición abierta en el mismo símbolo
    const existing = state.operations.find((op) => op.symbol === params.symbol);
    if (existing) {
      return {
        ok: false,
        reason: `Ya existe posición abierta en ${params.symbol} (${existing.direction}, $${existing.margin_usdt} margin)`,
        max_loss_usdt: parseFloat(max_loss.toFixed(2)),
        daily_remaining_usdt: parseFloat(daily_remaining.toFixed(2)),
        available_usdt: state.available_usdt,
      };
    }

    // ③ Max loss no supera presupuesto diario restante
    if (max_loss > daily_remaining) {
      return {
        ok: false,
        reason: `MAX LOSS $${max_loss.toFixed(2)} > presupuesto diario restante $${daily_remaining.toFixed(2)}`,
        max_loss_usdt: parseFloat(max_loss.toFixed(2)),
        daily_remaining_usdt: parseFloat(daily_remaining.toFixed(2)),
        available_usdt: state.available_usdt,
      };
    }

    return {
      ok: true,
      max_loss_usdt: parseFloat(max_loss.toFixed(2)),
      daily_remaining_usdt: parseFloat(daily_remaining.toFixed(2)),
      available_usdt: state.available_usdt,
    };
  }

  /**
   * Llamar después de confirmar que la orden entró y los algo orders fueron colocados.
   */
  onOpen(params: {
    symbol: string;
    model: string;
    direction: 'LONG' | 'SHORT';
    entry_price: number;
    qty: number;
    leverage: number;
    sl_algo_id: number;
    tp_algo_id: number;
    note?: string;
  }): void {
    const state = this.read();

    // Idempotente: si ya existe para este símbolo, reemplazar
    state.operations = state.operations.filter((op) => op.symbol !== params.symbol);

    const margin_usdt = (params.qty * params.entry_price) / params.leverage;

    state.operations.push({
      symbol: params.symbol,
      model: params.model,
      direction: params.direction,
      opened: new Date().toISOString().slice(0, 10),
      entry_price: params.entry_price,
      qty: params.qty,
      margin_usdt: parseFloat(margin_usdt.toFixed(2)),
      leverage: params.leverage,
      sl_algo_id: params.sl_algo_id,
      tp_algo_id: params.tp_algo_id,
      note: params.note,
    });

    // Recalcular margin_in_use y available
    state.margin_in_use_usdt = parseFloat(
      state.operations.reduce((s, op) => s + op.margin_usdt, 0).toFixed(2),
    );
    state.available_usdt = parseFloat(
      (state.wallet_balance_usdt - state.margin_in_use_usdt).toFixed(2),
    );

    this.write(state);
    this.logger.log(
      `capital-state: ${params.symbol} ${params.direction} registrado — margin $${margin_usdt.toFixed(2)}`,
    );
  }

  /**
   * Llamar cuando la posición cierra. Actualiza daily_loss_usdt si es pérdida.
   */
  onClose(symbol: string, pnl: number, outcome: string): void {
    const state = this.read();
    const today = new Date().toISOString().slice(0, 10);
    const before = state.operations.length;

    state.operations = state.operations.filter((op) => op.symbol !== symbol);

    if (state.operations.length < before) {
      // Actualizar pérdida diaria (solo si es pérdida real)
      if (pnl < 0) {
        if (state.daily_loss_date !== today) {
          state.daily_loss_usdt = 0;
          state.daily_loss_date = today;
        }
        state.daily_loss_usdt = parseFloat(
          (state.daily_loss_usdt + Math.abs(pnl)).toFixed(2),
        );
      }

      // Recalcular margin_in_use y available
      state.margin_in_use_usdt = parseFloat(
        state.operations.reduce((s, op) => s + op.margin_usdt, 0).toFixed(2),
      );
      state.available_usdt = parseFloat(
        (state.wallet_balance_usdt - state.margin_in_use_usdt).toFixed(2),
      );

      this.write(state);
      this.logger.log(
        `capital-state: ${symbol} removido — ${outcome} pnl=${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}`,
      );
    } else {
      this.logger.warn(
        `capital-state: ${symbol} no encontrado en JSON al cerrar — puede ser posición manual`,
      );
    }
  }

  /**
   * Actualizar wallet_balance desde Binance (llamado por el reconciler).
   * Recalcula available_usdt automáticamente.
   */
  updateWalletBalance(balance: number): void {
    const state = this.read();
    state.wallet_balance_usdt = parseFloat(balance.toFixed(2));
    state.margin_in_use_usdt = parseFloat(
      state.operations.reduce((s, op) => s + op.margin_usdt, 0).toFixed(2),
    );
    state.available_usdt = parseFloat(
      (state.wallet_balance_usdt - state.margin_in_use_usdt).toFixed(2),
    );
    state.last_sync = new Date().toISOString();
    this.write(state);
  }
}
