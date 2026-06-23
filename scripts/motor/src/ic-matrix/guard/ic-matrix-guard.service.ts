/**
 * ic-matrix-guard.service.ts
 *
 * Monitorea posiciones abiertas por IC Matrix y aplica trailing lock T80→L70.
 *
 * Lógica:
 *   - Cuando el precio viaja ≥80% del dist entry→TP → mueve SL al 70% del dist.
 *   - Esto convierte un potencial SL_HIT en un LOCK_HIT (ganancia parcial garantizada).
 *   - Tick cada 60s. Persiste en data/ic-matrix-guard-state.json → sobrevive a reinicios.
 *
 * Activación: IcMatrixExecutorService.execute() llama start() justo después
 * de colocar las órdenes en Binance.
 */

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { FetcherService } from '../../fetcher/fetcher.service';
import { ExecutorService } from '../../executor/executor.service';

// ─── Config pública ───────────────────────────────────────────────────────────

export interface IcMatrixGuardConfig {
  symbol: string;
  side: 'SHORT' | 'LONG';
  entry: number;
  tp: number;
  sl: number;
  qty: number;
  slAlgoId: number;
  tpAlgoId: number;
  leverage: number;
  tradeId: string;
  /** Fracción del dist entry→TP que activa el lock. Default: 0.80 */
  lockTriggerDistFrac?: number;
  /** Fracción del dist entry→TP donde queda el SL tras el lock. Default: 0.70 */
  lockFloorDistFrac?: number;
  /** Callback para sincronizar el nuevo sl_price en positions/active.json tras el lock. */
  onSlMoved?: (newSlPrice: number, newSlAlgoId: number) => void;
}

// ─── Estado interno ───────────────────────────────────────────────────────────

interface GuardState {
  cfg: IcMatrixGuardConfig;
  distTotal: number; // |entry - tp|
  lockSent: boolean; // ya movimos el SL al lock
}

// ─── Persistencia ─────────────────────────────────────────────────────────────

interface PersistedGuard {
  cfg: IcMatrixGuardConfig;
  lockSent: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────

const STATE_PATH = path.resolve(
  __dirname,
  '../../../data/ic-matrix-guard-state.json',
);

const TICK_MS = 60_000;

const _R = '\x1b[0m';
const _B = '\x1b[1m';
const _DIM = '\x1b[2m';
const _GREEN = '\x1b[32m';
const _CYAN = '\x1b[36m';

@Injectable()
export class IcMatrixGuardService implements OnModuleInit {
  private readonly logger = new Logger('IcMatrixGuard');
  private readonly watchers = new Map<string, GuardState>();
  private readonly handles = new Map<string, ReturnType<typeof setInterval>>();

  constructor(
    private readonly fetcher: FetcherService,
    private readonly executor: ExecutorService,
  ) {}

  // ─── Ciclo de vida ─────────────────────────────────────────────────────────

  onModuleInit(): void {
    try {
      if (!fs.existsSync(STATE_PATH)) return;
      const saved = JSON.parse(
        fs.readFileSync(STATE_PATH, 'utf-8'),
      ) as PersistedGuard[];
      for (const s of saved) {
        this.startInternal(s.cfg, s.lockSent);
      }
      if (saved.length > 0) {
        this.logger.log(
          `Restaurados ${saved.length} guard(s) desde estado persistido`,
        );
      }
    } catch (e: unknown) {
      this.logger.error(
        `Error restaurando ic-matrix-guard-state.json: ${(e as Error).message}`,
      );
    }
  }

  // ─── API pública ───────────────────────────────────────────────────────────

  start(cfg: IcMatrixGuardConfig): void {
    const sym = cfg.symbol.toUpperCase();

    if (this.watchers.has(sym)) {
      this.logger.warn(`${sym}: guard ya activo — ignorando start() duplicado`);
      return;
    }

    this.startInternal({ ...cfg, symbol: sym });

    const trigger = (cfg.lockTriggerDistFrac ?? 0.8) * 100;
    const floor = (cfg.lockFloorDistFrac ?? 0.7) * 100;
    const distPct = (Math.abs(cfg.entry - cfg.tp) / cfg.entry) * 100;
    process.stdout.write(
      `${_CYAN}┌─ 🛡  IC MATRIX GUARD — INICIADO ────────────────────┐${_R}\n` +
        `${_CYAN}|${_R}  ${_B}${sym}${_R}  side=${cfg.side}  leverage=${cfg.leverage}x\n` +
        `${_CYAN}|${_R}  entry=${_B}${cfg.entry}${_R}  tp=${_B}${cfg.tp}${_R}  sl=${cfg.sl}  dist=${distPct.toFixed(2)}%\n` +
        `${_CYAN}|${_R}  ${_DIM}lock: cuando viaje ${trigger.toFixed(0)}% → SL a ${floor.toFixed(0)}% del dist${_R}\n` +
        `${_CYAN}|${_R}  ${_DIM}tradeId=${cfg.tradeId}${_R}\n` +
        `${_CYAN}└──────────────────────────────────────────────────┘${_R}\n`,
    );
  }

  stop(symbol: string): void {
    const sym = symbol.toUpperCase();
    const h = this.handles.get(sym);
    if (h) {
      clearInterval(h);
      this.handles.delete(sym);
    }
    this.watchers.delete(sym);
    this.persist();
    this.logger.log(`${sym}: guard detenido`);
  }

  /** Actualiza slAlgoId tras un reemplazo externo (ej: reconciler) */
  updateSlAlgoId(symbol: string, newSlAlgoId: number): void {
    const state = this.watchers.get(symbol.toUpperCase());
    if (state) {
      state.cfg.slAlgoId = newSlAlgoId;
      this.persist();
    }
  }

  isActive(symbol: string): boolean {
    return this.watchers.has(symbol.toUpperCase());
  }

  getStatus(): {
    symbol: string;
    side: string;
    lockSent: boolean;
    pctTraveled?: string;
  }[] {
    return Array.from(this.watchers.entries()).map(([sym, s]) => ({
      symbol: sym,
      side: s.cfg.side,
      lockSent: s.lockSent,
    }));
  }

  // ─── Implementación interna ────────────────────────────────────────────────

  private startInternal(cfg: IcMatrixGuardConfig, lockSent = false): void {
    const distTotal = Math.abs(cfg.entry - cfg.tp);
    const state: GuardState = { cfg, distTotal, lockSent };
    this.watchers.set(cfg.symbol, state);

    const handle = setInterval(() => {
      void this.tick(cfg.symbol).catch((e: unknown) => {
        this.logger.error(`${cfg.symbol} tick fatal: ${(e as Error).message}`);
      });
    }, TICK_MS);

    this.handles.set(cfg.symbol, handle);
    this.persist();
  }

  // ─── Tick 60s ─────────────────────────────────────────────────────────────

  private async tick(symbol: string): Promise<void> {
    const state = this.watchers.get(symbol);
    if (!state) return;
    const { cfg, distTotal } = state;

    // 1. Verificar si la posición ya cerró en Binance
    const openPositions = await this.executor.getOpenPositions();
    const binancePos = openPositions.find((p) => p.symbol === symbol);
    if (!binancePos || Math.abs(binancePos.positionAmt) === 0) {
      this.logger.log(`${symbol}: posición cerrada detectada — guard detenido`);
      this.stop(symbol);
      return;
    }

    // 2. Precio actual
    const { markPrice: price } =
      await this.fetcher.symMarkPriceAndFunding(symbol);

    // 3. TP cruzado (backup por si Binance no cerró aún)
    const tpCrossed = cfg.side === 'SHORT' ? price <= cfg.tp : price >= cfg.tp;
    if (tpCrossed) {
      this.logger.log(`${symbol}: TP cruzado (backup) — guard detenido`);
      this.stop(symbol);
      return;
    }

    // 4. Calcular % del recorrido entry→TP
    const inFavor =
      cfg.side === 'SHORT' ? cfg.entry - price : price - cfg.entry;
    const pctTraveled = distTotal > 0 ? inFavor / distTotal : 0;

    this.logger.debug(
      `${symbol}: price=${price} traveled=${(pctTraveled * 100).toFixed(1)}% lockSent=${state.lockSent}`,
    );

    // 5. Activar lock si alcanza el trigger y no lo enviamos aún
    const triggerFrac = cfg.lockTriggerDistFrac ?? 0.8;
    const floorFrac = cfg.lockFloorDistFrac ?? 0.7;

    // Auto-corrección: qty puede ser 0 o undefined si el fill no fue capturado
    // correctamente o si el estado fue restaurado de una versión anterior sin qty.
    if (!cfg.qty && Math.abs(binancePos.positionAmt) > 0) {
      cfg.qty = Math.abs(binancePos.positionAmt);
      this.logger.warn(
        `${symbol}: qty inválido en cfg — corregido a ${cfg.qty} desde posición Binance`,
      );
      this.persist();
    }

    if (!state.lockSent && pctTraveled >= triggerFrac && inFavor > 0) {
      await this.moveSLtoLock(symbol, state, price, floorFrac);
    }
  }

  // ─── MECANISMO:PROFIT_LOCK ─────────────────────────────────────────────────

  private async moveSLtoLock(
    symbol: string,
    state: GuardState,
    price: number,
    floorFrac: number,
  ): Promise<void> {
    const { cfg, distTotal } = state;

    // Calcular precio del nuevo SL (floor% del dist desde entry, en dirección favorable)
    const decimals = cfg.entry.toString().includes('.')
      ? cfg.entry.toString().split('.')[1].length
      : 2;

    const rawSlPrice =
      cfg.side === 'SHORT'
        ? cfg.entry - distTotal * floorFrac
        : cfg.entry + distTotal * floorFrac;
    const newSlPrice = parseFloat(rawSlPrice.toFixed(decimals));

    try {
      const newSlId = await this.executor.placeAlgoSL(
        symbol,
        cfg.side,
        cfg.qty,
        newSlPrice,
        cfg.tpAlgoId > 0,
      );

      if (newSlId > 0) {
        const oldSlId = cfg.slAlgoId;
        cfg.slAlgoId = newSlId;
        state.lockSent = true;
        this.persist();
        cfg.onSlMoved?.(newSlPrice, newSlId);

        const gainPct = (
          (Math.abs(cfg.entry - price) / cfg.entry) *
          100
        ).toFixed(2);
        const lockPct = (floorFrac * 100).toFixed(0);

        process.stdout.write(
          `${_GREEN}┌─ 🔒 IC MATRIX GUARD — LOCK ACTIVADO ────────────────┐${_R}\n` +
            `${_GREEN}|${_R}  ${_B}${symbol}${_R}  markPrice=${_B}${price}${_R}  gain=${_GREEN}${_B}+${gainPct}%${_R}\n` +
            `${_GREEN}|${_R}  SL movido a ${_B}${newSlPrice}${_R} (${lockPct}% del dist garantizado)\n` +
            `${_GREEN}|${_R}  ${_DIM}new_sl_id=${newSlId}  old_sl_id=${oldSlId}${_R}\n` +
            `${_GREEN}└──────────────────────────────────────────────────┘${_R}\n` +
            `${_DIM}  ALERT:IC_GUARD:LOCK_ACTIVATED symbol=${symbol} sl_price=${newSlPrice} new_sl_algo=${newSlId} old_sl_algo=${oldSlId} gain=${gainPct}%${_R}\n`,
        );

        // Cancelar SL viejo (best effort — si falla, Binance cierra por el nuevo)
        try {
          await this.executor.cancelAlgoOrder(symbol, oldSlId);
        } catch {
          this.logger.warn(
            `${symbol}: no se pudo cancelar SL viejo algoId=${oldSlId} — cancelar manualmente`,
          );
        }
      } else {
        this.logger.error(
          `${symbol}: placeAlgoSL retornó id=0 — lock NO aplicado`,
        );
      }
    } catch (e: unknown) {
      this.logger.error(
        `${symbol}: error aplicando lock — ${(e as Error).message}`,
      );
    }
  }

  // ─── Persistencia ─────────────────────────────────────────────────────────

  private persist(): void {
    try {
      const data: PersistedGuard[] = Array.from(this.watchers.values()).map(
        (s) => ({
          cfg: s.cfg,
          lockSent: s.lockSent,
        }),
      );
      const dir = path.dirname(STATE_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(STATE_PATH, JSON.stringify(data, null, 2));
    } catch (e: unknown) {
      this.logger.error(`persist error: ${(e as Error).message}`);
    }
  }
}
