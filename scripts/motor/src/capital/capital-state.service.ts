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
  margin_usd: number;
  leverage: number;
  sl_algo_id: number;
  tp_algo_id: number;
  note?: string;
}

export interface StrategyState {
  /** Moneda real usada por esta estrategia (USDT, USDC). Informativo — no afecta lógica. */
  currency?: string;
  /** Capital asignado manualmente a esta estrategia. No cambia automáticamente. */
  capital_usd: number;
  /** Tamaño por operación configurado en la estrategia. */
  op_size_usd: number;
  /** Piso dinámico: si available cae por debajo, no entrar aunque op_size lo permita. */
  min_available_usd: number;
  /** capital_usd + pnl_net_usd - margin_in_use_usd — se recalcula en cada cambio. */
  available_usd: number;
  margin_in_use_usd: number;
  /** P&L neto acumulado desde el último reset manual. */
  pnl_net_usd: number;
  /** P&L del día en curso. Se resetea al cambiar de fecha. */
  pnl_today_usd: number;
  pnl_date: string;
  /** Presupuesto diario de riesgo máximo (max_loss acumulado). */
  daily_risk_budget_usd?: number;
  /** Riesgo usado hoy (suma de max_loss de trades abiertos/cerrados). Se resetea con pnl_date. */
  daily_risk_used_usd?: number;
  operations: CapitalOperation[];
}

export interface CapitalState {
  _comment: string;
  /** Balance total USDT + USDC combinados — actualizado por el reconciler cada 2 min. */
  wallet_balance_usd: number;
  last_sync: string;
  strategies: Record<string, StrategyState>;
  /** Posiciones detectadas por el reconciler que no coinciden con ninguna estrategia. */
  orphaned_operations: CapitalOperation[];
}

export interface PreTradeCheckResult {
  ok: boolean;
  reason?: string;
  max_loss_usd: number;
  available_usd: number;
  /** Capital efectivo a usar cuando available < margin_pedido pero >= min_available */
  effective_margin_usd?: number;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class CapitalStateService {
  private readonly logger = new Logger(CapitalStateService.name);
  // Reservas en memoria: capital comprometido entre preTradeCheck y onOpen/releaseReservation.
  // Clave: `${strategy}:${symbol}` → monto reservado en USD.
  private reservations = new Map<string, number>();


  // Throttle discrepancy alert: timestamp + last diff seen
  private lastDiscrepancyAlert = 0;
  private lastDiscrepancyDiff = 0;
  private readonly DISCREPANCY_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6h
  private readonly DISCREPANCY_GROWTH_THRESHOLD = 10; // re-alertar si diff crece >$10

  private read(): CapitalState {
    try {
      return JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8')) as CapitalState;
    } catch {
      return {
        _comment: 'Estado del capital Pilar 2.',
        wallet_balance_usd: 0,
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
    s.margin_in_use_usd = parseFloat(
      s.operations.reduce((sum, op) => sum + op.margin_usd, 0).toFixed(2),
    );
    s.available_usd = parseFloat(
      (s.capital_usd + s.pnl_net_usd - s.margin_in_use_usd).toFixed(2),
    );
  }

  private resetTodayIfNeeded(s: StrategyState): void {
    const today = new Date().toISOString().slice(0, 10);
    if (s.pnl_date !== today) {
      s.pnl_today_usd = 0;
      s.daily_risk_used_usd = 0;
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
      direction: 'LONG' | 'SHORT';
      margin_usd: number;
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
        max_loss_usd: 0,
        available_usd: 0,
      };
    }

    this.resetTodayIfNeeded(s);
    this.recalcStrategy(s);

    const max_loss = parseFloat(
      (params.margin_usd * params.leverage * (params.sl_pct / 100)).toFixed(2),
    );

    // Descontar reservas activas de otras órdenes en vuelo para esta estrategia
    let reservedTotal = 0;
    for (const [key, amt] of this.reservations.entries()) {
      if (key.startsWith(`${strategy}:`)) reservedTotal += amt;
    }
    const effectiveAvailable = parseFloat(
      (s.available_usd - reservedTotal).toFixed(2),
    );

    // ① Piso dinámico — nunca entrar si available < min_available
    if (effectiveAvailable < s.min_available_usd) {
      return {
        ok: false,
        reason: `Capital disponible $${s.available_usd.toFixed(2)} < piso mínimo $${s.min_available_usd} para ${strategy}`,
        max_loss_usd: max_loss,
        available_usd: s.available_usd,
      };
    }

    // ② Capital suficiente para el margen requerido (usando effectiveAvailable).
    if (params.margin_usd > effectiveAvailable) {
      if (effectiveAvailable <= s.min_available_usd) {
        return {
          ok: false,
          reason: `Capital insuficiente tras reservas: $${effectiveAvailable.toFixed(2)} disponible (pedido $${params.margin_usd})`,
          max_loss_usd: max_loss,
          available_usd: effectiveAvailable,
        };
      }
      // Capital reducido: usar lo que queda
      const reserveKey = `${strategy}:${params.symbol}`;
      this.reservations.set(reserveKey, effectiveAvailable);
      return {
        ok: true,
        reason: `Capital reducido: usando $${effectiveAvailable.toFixed(2)} disponible (pedido $${params.margin_usd})`,
        max_loss_usd: max_loss,
        available_usd: effectiveAvailable,
        effective_margin_usd: effectiveAvailable,
      };
    }

    // ③ Sin posición duplicada en el mismo símbolo dentro de esta estrategia
    const existing = s.operations.find((op) => op.symbol === params.symbol);
    if (existing) {
      return {
        ok: false,
        reason: `Ya existe posición ${existing.direction} en ${params.symbol} dentro de ${strategy}`,
        max_loss_usd: max_loss,
        available_usd: effectiveAvailable,
      };
    }

    // ④ Chequeo cross-estrategia
    for (const [name, other] of Object.entries(state.strategies)) {
      if (name === strategy) continue;
      const conflict = other.operations.find(
        (op) =>
          op.symbol === params.symbol && op.direction === params.direction,
      );
      if (conflict) {
        return {
          ok: false,
          reason: `${params.symbol} ${params.direction} ya abierto en estrategia '${name}' — Binance fusionaría posiciones`,
          max_loss_usd: max_loss,
          available_usd: effectiveAvailable,
        };
      }
    }

    // ✅ Reservar el margen inmediatamente — evita race condition con señales simultáneas
    const reserveKey = `${strategy}:${params.symbol}`;
    this.reservations.set(reserveKey, params.margin_usd);

    return {
      ok: true,
      max_loss_usd: max_loss,
      available_usd: effectiveAvailable,
    };
  }

  /**
   * Libera la reserva de capital si la orden falló antes de llegar a onOpen().
   * Llamar desde el catch de ejecutar orden en colibri.service.ts.
   */
  releaseReservation(strategy: string, symbol: string): void {
    const key = `${strategy}:${symbol}`;
    if (this.reservations.has(key)) {
      this.reservations.delete(key);
      this.logger.log(`[${symbol}] Reserva liberada (orden falló) — capital disponible restaurado`);
    }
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

    const margin_usd = parseFloat(
      ((params.qty * params.entry_price) / params.leverage).toFixed(2),
    );

    s.operations.push({
      symbol: params.symbol,
      model: params.model,
      direction: params.direction,
      opened: new Date().toISOString(),
      entry_price: params.entry_price,
      qty: params.qty,
      margin_usd,
      leverage: params.leverage,
      sl_algo_id: params.sl_algo_id,
      tp_algo_id: params.tp_algo_id,
      note: params.note,
    });

    this.recalcStrategy(s);
    this.write(state);

    // Limpiar reserva — la posición ya está registrada en operations
    this.reservations.delete(`${strategy}:${params.symbol}`);

    this.logger.log(
      `[${strategy}] onOpen: ${params.symbol} ${params.direction} margin=$${margin_usd} | available=$${s.available_usd}`,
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
        this.logger.warn(
          `onClose: ${symbol} no encontrado en ninguna estrategia`,
        );
      }
      return;
    }

    this.resetTodayIfNeeded(s);

    const before = s.operations.length;
    s.operations = s.operations.filter((op) => op.symbol !== symbol);

    if (s.operations.length < before) {
      s.pnl_net_usd = parseFloat((s.pnl_net_usd + pnl).toFixed(2));
      s.pnl_today_usd = parseFloat((s.pnl_today_usd + pnl).toFixed(2));
      this.recalcStrategy(s);
      this.write(state);
      this.logger.log(
        `[${strategy}] onClose: ${symbol} ${outcome} pnl=${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} | available=$${s.available_usd} | pnl_net=$${s.pnl_net_usd}`,
      );
    } else {
      this.logger.warn(
        `[${strategy}] onClose: ${symbol} no encontrado en operations — posición manual o ya removida`,
      );
    }
  }

  /**
   * Actualiza el balance real de Binance (llamado por el reconciler cada 2 min).
   * Detecta discrepancias reales. Throttle: no repite alerta por 6h salvo que el diff crezca >$10.
   * Si el diff es negativo: emite ALERT para que el trader llame registerWithdrawal si fue retiro.
   */
  updateWalletBalance(balance: number): void {
    const state = this.read();
    const newBalance = parseFloat(balance.toFixed(2));

    // Solo escribir si el balance cambió — evita modificar el archivo cada 2min por el timestamp
    const balanceChanged = newBalance !== state.wallet_balance_usd;
    state.wallet_balance_usd = newBalance;
    state.last_sync = new Date().toISOString();

    const expectedNet = Object.values(state.strategies).reduce(
      (sum, s) => sum + s.capital_usd + s.pnl_net_usd,
      0,
    );
    const diff = parseFloat((balance - expectedNet).toFixed(2));
    const absDiff = Math.abs(diff);

    if (expectedNet > 0 && absDiff > 5) {
      if (diff < 0) {
        // Balance cayó — siempre alertar para que el trader decida si fue retiro o pérdida.
        // Antes: se auto-registraba como retiro. Nuevo diseño: ALERT y el trader llama
        // registerWithdrawal(amount, strategy) para descontar del pnl_net de la estrategia correcta.
        const now = Date.now();
        const cooldownExpired =
          now - this.lastDiscrepancyAlert > this.DISCREPANCY_COOLDOWN_MS;
        if (
          cooldownExpired ||
          absDiff > this.lastDiscrepancyDiff + this.DISCREPANCY_GROWTH_THRESHOLD
        ) {
          const _R = '\x1b[0m',
            _B = '\x1b[1m',
            _RED = '\x1b[31m',
            _DIM = '\x1b[2m';
          process.stdout.write(
            `${_RED}╔═ 🔴 BALANCE DROP ════════════════════════════════╗${_R}\n` +
              `${_RED}║${_R}  Binance: ${_B}$${balance.toFixed(2)}${_R}  esperado: $${expectedNet.toFixed(2)}  diff: ${_RED}${_B}-$${absDiff.toFixed(2)}${_R}\n` +
              `${_RED}║${_R}  ${_DIM}¿retiro manual o pérdida no registrada?${_R}\n` +
              `${_RED}╚══════════════════════════════════════════════════╝${_R}\n` +
              `${_DIM}  ALERT:CAPITAL:BALANCE_DROP balance_binance=$${balance.toFixed(2)} expected=$${expectedNet.toFixed(2)} diff=-$${absDiff.toFixed(2)}${_R}\n`,
          );
          this.logger.warn(
            `Balance drop: Binance=$${balance.toFixed(2)} expected=$${expectedNet.toFixed(2)} diff=-$${absDiff.toFixed(2)}`,
          );
          this.lastDiscrepancyAlert = now;
          this.lastDiscrepancyDiff = absDiff;
        }
      } else {
        // Surplus inesperado (Binance > expected) — podría ser depósito no registrado
        const now = Date.now();
        const diffGrew =
          absDiff >
          this.lastDiscrepancyDiff + this.DISCREPANCY_GROWTH_THRESHOLD;
        const cooldownExpired =
          now - this.lastDiscrepancyAlert > this.DISCREPANCY_COOLDOWN_MS;
        if (cooldownExpired || diffGrew) {
          const _R2 = '\x1b[0m',
            _B2 = '\x1b[1m',
            _Y2 = '\x1b[33m',
            _DIM2 = '\x1b[2m';
          process.stdout.write(
            `${_Y2}┌─ 🟡 CAPITAL DISCREPANCY ─────────────────────────┐${_R2}\n` +
              `${_Y2}|${_R2}  Binance: ${_B2}$${balance.toFixed(2)}${_R2}  esperado: $${expectedNet.toFixed(2)}  surplus: ${_Y2}${_B2}+$${absDiff.toFixed(2)}${_R2}\n` +
              `${_Y2}|${_R2}  ${_DIM2}¿depósito no registrado?${_R2}\n` +
              `${_Y2}└──────────────────────────────────────────────────┘${_R2}\n` +
              `${_DIM2}  ALERT:CAPITAL:DISCREPANCY balance_binance=$${balance.toFixed(2)} expected=$${expectedNet.toFixed(2)} diff=+$${absDiff.toFixed(2)}${_R2}\n`,
          );
          this.logger.warn(
            `Discrepancia capital: Binance=$${balance.toFixed(2)} expected=$${expectedNet.toFixed(2)} diff=+$${absDiff.toFixed(2)} — surplus inesperado`,
          );
          this.lastDiscrepancyAlert = now;
          this.lastDiscrepancyDiff = absDiff;
        }
      }
    } else if (this.lastDiscrepancyDiff > 0) {
      // Diff resuelto — resetear throttle
      this.logger.log(
        `Discrepancia capital resuelta — diff=$${absDiff.toFixed(2)} (dentro del umbral)`,
      );
      this.lastDiscrepancyDiff = 0;
      this.lastDiscrepancyAlert = 0;
    }

    if (balanceChanged) {
      this.write(state);
    }
  }

  /**
   * Registra un retiro manual de ganancias enviadas a spot.
   * Descuenta del pnl_net de la estrategia indicada, reduciendo su capital disponible.
   * Llamar cuando updateWalletBalance emite ALERT:CAPITAL:BALANCE_DROP por retiro confirmado.
   */
  registerWithdrawal(amount: number, strategy: string, note?: string): void {
    if (amount <= 0) {
      this.logger.warn(`registerWithdrawal: monto inválido $${amount}`);
      return;
    }
    const state = this.read();
    const s = state.strategies[strategy];
    if (!s) {
      this.logger.error(
        `registerWithdrawal: estrategia '${strategy}' no encontrada`,
      );
      return;
    }
    s.pnl_net_usd = parseFloat((s.pnl_net_usd - amount).toFixed(2));
    this.recalcStrategy(s);
    this.write(state);
    this.logger.log(
      `Retiro registrado: $${amount.toFixed(2)} en '${strategy}'${note ? ` (${note})` : ''} — pnl_net=$${s.pnl_net_usd} | available=$${s.available_usd}`,
    );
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
      const _R3 = '\x1b[0m',
        _B3 = '\x1b[1m',
        _Y3 = '\x1b[33m',
        _DIM3 = '\x1b[2m';
      process.stdout.write(
        `${_Y3}┌─ ⚠ CAPITAL ORPHAN ───────────────────────────────┐${_R3}\n` +
          `${_Y3}|${_R3}  ${_B3}${op.symbol}${_R3}  margin=$${op.margin_usd}  sin estrategia registrada\n` +
          `${_Y3}└──────────────────────────────────────────────────┘${_R3}\n` +
          `${_DIM3}  ALERT:CAPITAL:ORPHAN symbol=${op.symbol} margin=$${op.margin_usd}${_R3}\n`,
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
