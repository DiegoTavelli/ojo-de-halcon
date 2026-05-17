import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

const STATE_PATH = path.resolve(
  __dirname,
  '../../../../scripts/motor/data/capital-state.json',
);

// ─── Tipos públicos ───────────────────────────────────────────────────────────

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
  note?: string;
}

export interface StrategyState {
  /** Capital asignado manualmente a esta estrategia. No cambia automáticamente. */
  capital_usdt: number;
  /** Tamaño por operación configurado en la estrategia. */
  op_size_usdt: number;
  /** Piso dinámico: si available cae por debajo, no entrar aunque op_size lo permita. */
  min_available_usdt: number;
  /** capital_usdt + pnl_net_usdt - margin_in_use_usdt — se recalcula en cada cambio. */
  available_usdt: number;
  margin_in_use_usdt: number;
  /** P&L neto acumulado desde el último reset manual. */
  pnl_net_usdt: number;
  /** P&L del día en curso. Se resetea al cambiar de fecha. */
  pnl_today_usdt: number;
  pnl_date: string;
  operations: CapitalOperation[];
}

export interface CapitalState {
  _comment: string;
  wallet_balance_usdt: number;
  last_sync: string;
  strategies: Record<string, StrategyState>;
  /** Posiciones detectadas por el reconciler que no coinciden con ninguna estrategia. */
  orphaned_operations: CapitalOperation[];
}

export interface PreTradeCheckResult {
  ok: boolean;
  reason?: string;
  max_loss_usdt: number;
  available_usdt: number;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class CapitalStateService {
  private readonly logger = new Logger(CapitalStateService.name);

  private read(): CapitalState {
    try {
      return JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8')) as CapitalState;
    } catch {
      return {
        _comment: 'Estado del capital Pilar 2.',
        wallet_balance_usdt: 0,
        last_sync: new Date().toISOString(),
        strategies: {},
        orphaned_operations: [],
      };
    }
  }

  private write(state: CapitalState): void {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  }

  private recalcStrategy(s: StrategyState): void {
    s.margin_in_use_usdt = parseFloat(
      s.operations.reduce((sum, op) => sum + op.margin_usdt, 0).toFixed(2),
    );
    s.available_usdt = parseFloat(
      (s.capital_usdt + s.pnl_net_usdt - s.margin_in_use_usdt).toFixed(2),
    );
  }

  private resetTodayIfNeeded(s: StrategyState): void {
    const today = new Date().toISOString().slice(0, 10);
    if (s.pnl_date !== today) {
      s.pnl_today_usdt = 0;
      s.pnl_date = today;
    }
  }

  // ─── API pública ──────────────────────────────────────────────────────────

  getState(): CapitalState {
    return this.read();
  }

  getStrategyState(strategy: string): StrategyState | null {
    return this.read().strategies[strategy] ?? null;
  }

  /**
   * Validación pre-trade para una estrategia.
   * Verifica: available >= margin, available >= min_available (piso dinámico),
   * sin posición duplicada en el símbolo dentro de la estrategia.
   */
  preTradeCheck(
    strategy: string,
    params: {
      symbol: string;
      margin_usdt: number;
      leverage: number;
      sl_pct: number;
    },
  ): PreTradeCheckResult {
    const state = this.read();
    const s = state.strategies[strategy];
    if (!s) {
      return {
        ok: false,
        reason: `Estrategia '${strategy}' no registrada en capital-state.json`,
        max_loss_usdt: 0,
        available_usdt: 0,
      };
    }

    this.resetTodayIfNeeded(s);
    this.recalcStrategy(s);

    const max_loss = parseFloat(
      (params.margin_usdt * params.leverage * (params.sl_pct / 100)).toFixed(2),
    );

    // ① Piso dinámico — nunca entrar si available < min_available
    if (s.available_usdt < s.min_available_usdt) {
      return {
        ok: false,
        reason: `Capital disponible $${s.available_usdt.toFixed(2)} < piso mínimo $${s.min_available_usdt} para ${strategy}`,
        max_loss_usdt: max_loss,
        available_usdt: s.available_usdt,
      };
    }

    // ② Capital suficiente para el margen requerido
    if (params.margin_usdt > s.available_usdt) {
      return {
        ok: false,
        reason: `Margen $${params.margin_usdt} > disponible $${s.available_usdt.toFixed(2)} en ${strategy}`,
        max_loss_usdt: max_loss,
        available_usdt: s.available_usdt,
      };
    }

    // ③ Sin posición duplicada en el mismo símbolo dentro de esta estrategia
    const existing = s.operations.find((op) => op.symbol === params.symbol);
    if (existing) {
      return {
        ok: false,
        reason: `Ya existe posición ${existing.direction} en ${params.symbol} dentro de ${strategy}`,
        max_loss_usdt: max_loss,
        available_usdt: s.available_usdt,
      };
    }

    return { ok: true, max_loss_usdt: max_loss, available_usdt: s.available_usdt };
  }

  /**
   * Registra apertura de posición en una estrategia.
   * Llamar inmediatamente después de confirmar que la orden entró y los algo orders
   * fueron colocados. Idempotente: si el símbolo ya existe en la estrategia, reemplaza.
   */
  onOpen(
    strategy: string,
    params: {
      symbol: string;
      model: string;
      direction: 'LONG' | 'SHORT';
      entry_price: number;
      qty: number;
      leverage: number;
      sl_algo_id: number;
      tp_algo_id: number;
      note?: string;
    },
  ): void {
    const state = this.read();
    const s = state.strategies[strategy];
    if (!s) {
      this.logger.error(`onOpen: estrategia '${strategy}' no encontrada`);
      return;
    }

    // Idempotente: eliminar si ya existe (caso retry)
    s.operations = s.operations.filter((op) => op.symbol !== params.symbol);

    const margin_usdt = parseFloat(
      ((params.qty * params.entry_price) / params.leverage).toFixed(2),
    );

    s.operations.push({
      symbol: params.symbol,
      model: params.model,
      direction: params.direction,
      opened: new Date().toISOString().slice(0, 10),
      entry_price: params.entry_price,
      qty: params.qty,
      margin_usdt,
      leverage: params.leverage,
      sl_algo_id: params.sl_algo_id,
      tp_algo_id: params.tp_algo_id,
      note: params.note,
    });

    this.recalcStrategy(s);
    this.write(state);

    this.logger.log(
      `[${strategy}] onOpen: ${params.symbol} ${params.direction} margin=$${margin_usdt} | available=$${s.available_usdt}`,
    );
  }

  /**
   * Registra cierre de posición en una estrategia.
   * Actualiza pnl_net, pnl_today y recalcula available.
   * Llamar desde el cierre del servicio Y desde el reconciler (con pnl=0 si se desconoce).
   */
  onClose(
    strategy: string,
    symbol: string,
    pnl: number,
    outcome: string,
  ): void {
    const state = this.read();
    const s = state.strategies[strategy];
    if (!s) {
      // Intentar buscar en todas las estrategias (caso reconciler sin contexto)
      const found = this.findStrategyBySymbol(state, symbol);
      if (found) {
        this.onClose(found, symbol, pnl, outcome);
      } else {
        this.logger.warn(`onClose: ${symbol} no encontrado en ninguna estrategia`);
      }
      return;
    }

    this.resetTodayIfNeeded(s);

    const before = s.operations.length;
    s.operations = s.operations.filter((op) => op.symbol !== symbol);

    if (s.operations.length < before) {
      s.pnl_net_usdt = parseFloat((s.pnl_net_usdt + pnl).toFixed(2));
      s.pnl_today_usdt = parseFloat((s.pnl_today_usdt + pnl).toFixed(2));
      this.recalcStrategy(s);
      this.write(state);
      this.logger.log(
        `[${strategy}] onClose: ${symbol} ${outcome} pnl=${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} | available=$${s.available_usdt} | pnl_net=$${s.pnl_net_usdt}`,
      );
    } else {
      this.logger.warn(
        `[${strategy}] onClose: ${symbol} no encontrado en operations — posición manual o ya removida`,
      );
    }
  }

  /**
   * Actualiza el balance real de Binance (llamado por el reconciler cada 2 min).
   * También detecta discrepancias entre el JSON y el balance real.
   */
  updateWalletBalance(balance: number): void {
    const state = this.read();
    state.wallet_balance_usdt = parseFloat(balance.toFixed(2));
    state.last_sync = new Date().toISOString();

    // Sanity check: suma de (capital + pnl_net) de todas las estrategias vs balance real
    const expectedTotal = Object.values(state.strategies).reduce(
      (sum, s) => sum + s.capital_usdt + s.pnl_net_usdt,
      0,
    );
    const diff = Math.abs(balance - expectedTotal);
    if (expectedTotal > 0 && diff > 5) {
      process.stdout.write(
        `ALERT:CAPITAL:DISCREPANCY balance_binance=$${balance.toFixed(2)} expected=$${expectedTotal.toFixed(2)} diff=$${diff.toFixed(2)}\n`,
      );
      this.logger.warn(
        `Discrepancia capital: Binance=$${balance.toFixed(2)} JSON=$${expectedTotal.toFixed(2)} diff=$${diff.toFixed(2)}`,
      );
    }

    this.write(state);
  }

  /**
   * Registra posición detectada por el reconciler que no coincide con ninguna estrategia.
   * Se guarda en orphaned_operations para revisión manual.
   */
  registerOrphaned(op: CapitalOperation): void {
    const state = this.read();
    const alreadyOrphaned = state.orphaned_operations.some(
      (o) => o.symbol === op.symbol,
    );
    if (!alreadyOrphaned) {
      state.orphaned_operations.push(op);
      this.write(state);
      process.stdout.write(
        `ALERT:CAPITAL:ORPHAN symbol=${op.symbol} margin=$${op.margin_usdt} — no coincide con ninguna estrategia\n`,
      );
    }
  }

  removeOrphaned(symbol: string): void {
    const state = this.read();
    state.orphaned_operations = state.orphaned_operations.filter(
      (o) => o.symbol !== symbol,
    );
    this.write(state);
  }

  // ─── Helpers internos ─────────────────────────────────────────────────────

  /** Busca en qué estrategia está registrado un símbolo. */
  findStrategyBySymbol(state: CapitalState, symbol: string): string | null {
    for (const [name, s] of Object.entries(state.strategies)) {
      if (s.operations.some((op) => op.symbol === symbol)) return name;
    }
    return null;
  }

  /** Devuelve todas las operaciones activas de todas las estrategias (para el reconciler). */
  getAllOperations(): { strategy: string; op: CapitalOperation }[] {
    const state = this.read();
    const result: { strategy: string; op: CapitalOperation }[] = [];
    for (const [name, s] of Object.entries(state.strategies)) {
      for (const op of s.operations) {
        result.push({ strategy: name, op });
      }
    }
    for (const op of state.orphaned_operations) {
      result.push({ strategy: 'orphaned', op });
    }
    return result;
  }
}
