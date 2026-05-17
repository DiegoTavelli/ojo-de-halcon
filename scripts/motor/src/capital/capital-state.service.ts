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
  /**
   * Suma acumulada de retiros manuales desde Binance (ganancias enviadas a spot, etc.).
   * Se suma al expected para que no dispare falsa discrepancia.
   * Actualizar via POST /capital/withdraw cuando se retire manualmente.
   */
  withdrawn_usdt: number;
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

  // Throttle discrepancy alert: timestamp + last diff seen
  private lastDiscrepancyAlert = 0;
  private lastDiscrepancyDiff = 0;
  private readonly DISCREPANCY_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6h
  private readonly DISCREPANCY_GROWTH_THRESHOLD = 10; // re-alertar si diff crece >$10
  // Tracking de pnl_net entre ciclos — si no cambió y el balance bajó → retiro
  private lastCyclePnlNet: number | null = null;

  private read(): CapitalState {
    try {
      return JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8')) as CapitalState;
    } catch {
      return {
        _comment: 'Estado del capital Pilar 2.',
        wallet_balance_usdt: 0,
        last_sync: new Date().toISOString(),
        withdrawn_usdt: 0,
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
      direction: 'LONG' | 'SHORT';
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

    // ④ Chequeo cross-estrategia: bloquear si otra estrategia ya tiene el mismo símbolo+dirección.
    // En Hedge Mode, Binance fusiona posiciones del mismo lado — dos estrategias en el mismo
    // symbol:direction compartirían posición y sus cierres (TP/SL) se pisarían mutuamente.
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
          max_loss_usdt: max_loss,
          available_usdt: s.available_usdt,
        };
      }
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
   * Detecta discrepancias reales descontando retiros manuales registrados.
   * hadReconcilerClose: si el reconciler ya cerró posiciones con pnl=0 en este ciclo,
   * el diff negativo podría ser PnL real — no auto-registrar como retiro, alertar.
   * Throttle: no repite alerta por 6h salvo que el diff crezca >$10.
   */
  updateWalletBalance(balance: number, hadReconcilerClose = false): void {
    const state = this.read();
    state.wallet_balance_usdt = parseFloat(balance.toFixed(2));
    state.last_sync = new Date().toISOString();

    const withdrawn = state.withdrawn_usdt ?? 0;
    const expectedTotal = Object.values(state.strategies).reduce(
      (sum, s) => sum + s.capital_usdt + s.pnl_net_usdt,
      0,
    );
    const currentPnlNet = Object.values(state.strategies).reduce(
      (sum, s) => sum + s.pnl_net_usdt,
      0,
    );

    // Balance esperado = capital asignado + ganancias acumuladas - retiros registrados
    const expectedNet = expectedTotal - withdrawn;
    const diff = parseFloat((balance - expectedNet).toFixed(2));
    const absDiff = Math.abs(diff);

    if (expectedTotal > 0 && absDiff > 5) {
      if (diff < 0) {
        // Balance cayó. Determinar si fue retiro o pérdida no registrada.
        // Si pnl_net no cambió desde el ciclo anterior → ninguna operación cerró → retiro.
        // Si pnl_net cambió → hubo cierre; el expected ya se ajustó solo; si diff persiste es anómalo.
        const pnlUnchanged =
          this.lastCyclePnlNet === null ||
          Math.abs(currentPnlNet - this.lastCyclePnlNet) < 0.01;

        if (hadReconcilerClose) {
          // El reconciler cerró posición con pnl=0 este ciclo — el diff es PnL real desconocido.
          // No auto-registrar como retiro: alertar para verificación manual en Binance.
          const now = Date.now();
          const cooldownExpired = now - this.lastDiscrepancyAlert > this.DISCREPANCY_COOLDOWN_MS;
          if (cooldownExpired || absDiff > this.lastDiscrepancyDiff + this.DISCREPANCY_GROWTH_THRESHOLD) {
            process.stdout.write(
              `ALERT:CAPITAL:RECONCILER_CLOSE_PNL diff=-$${absDiff.toFixed(2)} — posición cerrada externamente. Verificar PnL real en Binance y ajustar pnl_net manualmente.\n`,
            );
            this.logger.warn(
              `Discrepancia post-RECONCILER_CLOSE: diff=-$${absDiff.toFixed(2)} — el PnL real no fue capturado. Verificar en Binance.`,
            );
            this.lastDiscrepancyAlert = now;
            this.lastDiscrepancyDiff = absDiff;
          }
        } else if (pnlUnchanged) {
          state.withdrawn_usdt = parseFloat((withdrawn + absDiff).toFixed(2));
          this.logger.log(
            `Retiro auto-detectado: $${absDiff.toFixed(2)} — pnl_net sin cambios entre ciclos. withdrawn_total=$${state.withdrawn_usdt}`,
          );
          this.lastDiscrepancyDiff = 0;
          this.lastDiscrepancyAlert = 0;
        } else {
          // pnl_net cambió pero diff persiste → pérdida registrada no alcanza a explicar el gap
          const now = Date.now();
          const diffGrew = absDiff > this.lastDiscrepancyDiff + this.DISCREPANCY_GROWTH_THRESHOLD;
          const cooldownExpired = now - this.lastDiscrepancyAlert > this.DISCREPANCY_COOLDOWN_MS;
          if (cooldownExpired || diffGrew) {
            process.stdout.write(
              `ALERT:CAPITAL:DISCREPANCY balance_binance=$${balance.toFixed(2)} expected=$${expectedNet.toFixed(2)} diff=-$${absDiff.toFixed(2)} — pérdida registrada no explica el gap completo\n`,
            );
            this.logger.warn(
              `Discrepancia capital: Binance=$${balance.toFixed(2)} expected=$${expectedNet.toFixed(2)} diff=-$${absDiff.toFixed(2)} — pérdida registrada no explica el gap completo`,
            );
            this.lastDiscrepancyAlert = now;
            this.lastDiscrepancyDiff = absDiff;
          }
        }
      } else {
        // Surplus inesperado (Binance > expected) — podría ser depósito no registrado
        const now = Date.now();
        const diffGrew = absDiff > this.lastDiscrepancyDiff + this.DISCREPANCY_GROWTH_THRESHOLD;
        const cooldownExpired = now - this.lastDiscrepancyAlert > this.DISCREPANCY_COOLDOWN_MS;
        if (cooldownExpired || diffGrew) {
          process.stdout.write(
            `ALERT:CAPITAL:DISCREPANCY balance_binance=$${balance.toFixed(2)} expected=$${expectedNet.toFixed(2)} diff=+$${absDiff.toFixed(2)} — surplus inesperado (¿depósito no registrado?)\n`,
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
      this.logger.log(`Discrepancia capital resuelta — diff=$${absDiff.toFixed(2)} (dentro del umbral)`);
      this.lastDiscrepancyDiff = 0;
      this.lastDiscrepancyAlert = 0;
    }

    this.lastCyclePnlNet = currentPnlNet;

    this.write(state);
  }

  /**
   * Registra un retiro manual de ganancias desde Binance (e.g. envío a spot).
   * Incrementa withdrawn_usdt para que el sanity check lo descuente del expected.
   */
  registerWithdrawal(amount: number, note?: string): void {
    if (amount <= 0) {
      this.logger.warn(`registerWithdrawal: monto inválido $${amount}`);
      return;
    }
    const state = this.read();
    state.withdrawn_usdt = parseFloat(((state.withdrawn_usdt ?? 0) + amount).toFixed(2));
    this.write(state);
    this.logger.log(
      `Retiro registrado: $${amount.toFixed(2)}${note ? ` (${note})` : ''} — withdrawn_total=$${state.withdrawn_usdt}`,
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
