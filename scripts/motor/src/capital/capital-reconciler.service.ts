import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ExecutorService } from '../executor/executor.service';
import { CapitalStateService } from './capital-state.service';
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
    // Primera sincronización al arrancar (con delay de 5s para que el motor esté listo)
    setTimeout(() => this.sync(), 5_000);
    this.timer = setInterval(() => this.sync(), SYNC_INTERVAL_MS);
    this.logger.log(`CapitalReconciler activo — sincronización cada ${SYNC_INTERVAL_MS / 1000}s`);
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

      // 1. Actualizar balance de wallet
      this.capital.updateWalletBalance(balance);

      const state = this.capital.getState();
      const jsonSymbols = state.operations.map((op) => op.symbol);
      const binanceSymbols = positions.map((p) => p.symbol);

      // 2. Posiciones en Binance pero NO en JSON → onOpen automático
      for (const pos of positions) {
        if (!jsonSymbols.includes(pos.symbol)) {
          const direction: 'LONG' | 'SHORT' = pos.positionAmt > 0 ? 'LONG' : 'SHORT';
          this.capital.onOpen({
            symbol: pos.symbol,
            model: 'auto',
            direction,
            entry_price: pos.entryPrice,
            qty: Math.abs(pos.positionAmt),
            leverage: pos.leverage,
            sl_algo_id: 0,
            tp_algo_id: 0,
            note: `Detectado automáticamente por reconciler. unrealizedPnl=${pos.unrealizedProfit.toFixed(2)}`,
          });
          process.stdout.write(
            `ALERT:CAPITAL_SYNC new_position=${pos.symbol} dir=${direction} margin=${((Math.abs(pos.positionAmt) * pos.entryPrice) / pos.leverage).toFixed(2)}\n`,
          );
          this.logger.log(`Reconciler: ${pos.symbol} registrado automáticamente (estaba en Binance, no en JSON)`);
        }
      }

      // 3. Posiciones en JSON pero NO en Binance → cerradas, remover y loguear
      for (const op of state.operations) {
        if (!binanceSymbols.includes(op.symbol)) {
          // No tenemos el PnL exacto desde Binance en este punto (posición ya cerrada)
          // Lo marcamos como RECONCILER con pnl=0 para que quede en el log
          // El PnL real se registra cuando el motor ejecuta el cierre directamente
          this.capital.onClose(op.symbol, 0, 'RECONCILER_CLOSE');
          this.tradeLog.append({
            date: new Date().toISOString().slice(0, 10),
            symbol: op.symbol,
            model: op.model,
            direction: op.direction,
            entry: op.entry_price,
            exit_price: 0, // Desconocido — posición ya cerrada en Binance
            qty: op.qty ?? 0,
            margin: op.margin_usdt,
            leverage: op.leverage,
            outcome: 'RECONCILER',
            pnl: 0,
            note: `Cerrada detectada por reconciler. PnL real desconocido — verificar en Binance historial.`,
          });
          process.stdout.write(
            `ALERT:CAPITAL_SYNC position_closed=${op.symbol} — removido del JSON. Verificar PnL en Binance.\n`,
          );
          this.logger.warn(`Reconciler: ${op.symbol} cerrada en Binance pero seguía en JSON — removida`);
        }
      }

    } catch (e) {
      this.logger.error(`Reconciler sync error: ${(e as Error).message}`);
    }
  }
}
