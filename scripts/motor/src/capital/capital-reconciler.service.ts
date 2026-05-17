import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ExecutorService } from '../executor/executor.service';
import { CapitalStateService, CapitalOperation } from './capital-state.service';
import { TradeLogService } from './trade-log.service';

const SYNC_INTERVAL_MS = 2 * 60 * 1000; // 2 minutos

@Injectable()
export class CapitalReconcilerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CapitalReconcilerService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly executor: ExecutorService,
    private readonly capital: CapitalStateService,
    private readonly tradeLog: TradeLogService,
  ) {}

  onModuleInit(): void {
    setTimeout(() => this.sync(), 5_000);
    this.timer = setInterval(() => this.sync(), SYNC_INTERVAL_MS);
    this.logger.log(
      `CapitalReconciler activo — sincronización cada ${SYNC_INTERVAL_MS / 1000}s`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sync(): Promise<void> {
    try {
      const [positions, balance] = await Promise.all([
        this.executor.getOpenPositions(),
        this.executor.getUsdtBalance(),
      ]);

      // 1. Actualizar balance de wallet (incluye sanity check de discrepancias)
      this.capital.updateWalletBalance(balance);

      // 2. Obtener todas las operaciones registradas en todas las estrategias
      const allOps = this.capital.getAllOperations();
      const jsonSymbols = new Set(allOps.map((e) => e.op.symbol));
      const binanceSymbols = new Set(positions.map((p) => p.symbol));

      // 3. Posiciones en Binance pero NO en ninguna estrategia del JSON → orphaned
      for (const pos of positions) {
        if (!jsonSymbols.has(pos.symbol)) {
          // positionSide de Binance es más fiable que inferir del signo de positionAmt en hedge mode
          const direction: 'LONG' | 'SHORT' =
            pos.positionSide === 'SHORT'
              ? 'SHORT'
              : pos.positionSide === 'LONG'
                ? 'LONG'
                : pos.positionAmt > 0
                  ? 'LONG'
                  : 'SHORT';
          const margin = parseFloat(
            (
              (Math.abs(pos.positionAmt) * pos.entryPrice) /
              pos.leverage
            ).toFixed(2),
          );
          const op: CapitalOperation = {
            symbol: pos.symbol,
            model: 'auto',
            direction,
            opened: new Date().toISOString().slice(0, 10),
            entry_price: pos.entryPrice,
            qty: Math.abs(pos.positionAmt),
            margin_usdt: margin,
            leverage: pos.leverage,
            sl_algo_id: 0,
            tp_algo_id: 0,
            note: `Detectado por reconciler. unrealizedPnl=${pos.unrealizedProfit.toFixed(2)}`,
          };
          this.capital.registerOrphaned(op);
          this.logger.log(
            `Reconciler: ${pos.symbol} ${direction} — no coincide con ninguna estrategia → orphaned`,
          );
        }
      }

      // 4. Operaciones en JSON pero NO en Binance → cerradas externamente
      for (const { strategy, op } of allOps) {
        if (!binanceSymbols.has(op.symbol)) {
          if (strategy === 'orphaned') {
            // Posición huérfana cerrada → solo remover
            this.capital.removeOrphaned(op.symbol);
            this.logger.log(
              `Reconciler: ${op.symbol} huérfana cerrada en Binance — removida`,
            );
            continue;
          }

          // Posición de estrategia cerrada externamente (TP/SL/manual fuera del motor)
          this.capital.onClose(strategy, op.symbol, 0, 'RECONCILER_CLOSE');
          this.tradeLog.append({
            date: new Date().toISOString().slice(0, 10),
            symbol: op.symbol,
            model: op.model,
            direction: op.direction,
            entry: op.entry_price,
            exit_price: 0,
            qty: op.qty ?? 0,
            margin: op.margin_usdt,
            leverage: op.leverage,
            outcome: 'RECONCILER',
            pnl: 0,
            note: `Cerrada detectada por reconciler [${strategy}]. PnL real: verificar en Binance.`,
          });
          process.stdout.write(
            `ALERT:CAPITAL_SYNC position_closed=${op.symbol} strategy=${strategy} — removido del JSON. Verificar PnL en Binance.\n`,
          );
          this.logger.warn(
            `Reconciler: ${op.symbol} [${strategy}] cerrada en Binance pero seguía en JSON — removida`,
          );
        }
      }
    } catch (e) {
      this.logger.error(`Reconciler sync error: ${(e as Error).message}`);
    }
  }
}
