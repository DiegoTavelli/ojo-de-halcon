import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ExecutorService } from '../executor/executor.service';
import { IcMatrixExecutorService } from '../ic-matrix/executor/ic-matrix-executor.service';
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
    private readonly icMatrixExecutor: IcMatrixExecutorService,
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
      const [positions, usdtBalance, usdcBalance] = await Promise.all([
        this.executor.getOpenPositions(),
        this.executor.getUsdtBalance(),
        this.executor.getUsdcBalance(),
      ]);
      // Sumar USDT + USDC — estrategias pueden operar en cualquiera de las dos stablecoins
      const balance = parseFloat((usdtBalance + usdcBalance).toFixed(2));

      const allOps = this.capital.getAllOperations();

      // Clave compuesta symbol:positionSide para Hedge Mode.
      // Evita falsos negativos cuando el mismo símbolo tiene LONG en una estrategia y SHORT en otra.
      const jsonKeys = new Set(
        allOps.map((e) => `${e.op.symbol}:${e.op.direction}`),
      );
      const binanceKeys = new Set(
        positions.map((p) => `${p.symbol}:${p.positionSide}`),
      );
      // Map para lookup O(1) al actualizar PnL de IC Matrix
      const binancePosByKey = new Map(
        positions.map((p) => [`${p.symbol}:${p.positionSide}`, p]),
      );

      // 1. Posiciones en Binance pero NO en el JSON → orphaned
      for (const pos of positions) {
        const key = `${pos.symbol}:${pos.positionSide}`;
        if (!jsonKeys.has(key)) {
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
            margin_usd: margin,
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

      // 2. Operaciones en JSON pero NO en Binance → cerradas externamente
      for (const { strategy, op } of allOps) {
        const key = `${op.symbol}:${op.direction}`;
        if (!binanceKeys.has(key)) {
          if (strategy === 'orphaned') {
            this.capital.removeOrphaned(op.symbol);
            this.logger.log(
              `Reconciler: ${op.symbol} huérfana cerrada en Binance — removida`,
            );
            continue;
          }

          // Intentar obtener PnL real antes de registrar el cierre
          let realPnl = 0;
          try {
            // op.opened ahora es ISO completo → startTime preciso al momento de apertura
            // El -60s cubre latencia de propagación en Binance
            const openedTs = op.opened
              ? new Date(op.opened).getTime() - 60_000
              : Date.now() - 2 * 60 * 60 * 1000;
            realPnl = await this.executor.getRealizedPnl(op.symbol, openedTs);
          } catch (pnlErr) {
            this.logger.warn(
              `Reconciler: no se pudo obtener PnL real para ${op.symbol}: ${(pnlErr as Error).message}`,
            );
          }

          this.capital.onClose(
            strategy,
            op.symbol,
            realPnl,
            'RECONCILER_CLOSE',
          );
          this.tradeLog.append({
            date: new Date().toISOString().slice(0, 10),
            symbol: op.symbol,
            model: op.model,
            direction: op.direction,
            entry: op.entry_price,
            exit_price: 0,
            qty: op.qty ?? 0,
            margin: op.margin_usd,
            leverage: op.leverage,
            outcome: 'RECONCILER',
            pnl: realPnl,
            note: `Cerrada detectada por reconciler [${strategy}]. PnL real obtenido de Binance.`,
          });
          process.stdout.write(
            `ALERT:CAPITAL_SYNC position_closed=${op.symbol} strategy=${strategy} pnl=${realPnl >= 0 ? '+' : ''}${realPnl.toFixed(2)} — removido del JSON.\n`,
          );
          this.logger.warn(
            `Reconciler: ${op.symbol} [${strategy}] cerrada en Binance pero seguía en JSON — removida`,
          );
        }
      }

      // 3b. IC Matrix — posiciones en positions/active.json vs Binance
      const icOpen = this.icMatrixExecutor.getOpenPositions();
      for (const [symbol, pos] of Object.entries(icOpen)) {
        // positionSide en Binance Hedge Mode es 'SHORT' o 'LONG' (uppercase)
        const key = `${symbol}:${pos.direction}`;
        if (binanceKeys.has(key)) {
          // Sigue abierta en Binance → actualizar PnL no realizado
          const bPos = binancePosByKey.get(key);
          if (bPos) {
            this.icMatrixExecutor.updatePositionPnl(
              symbol,
              bPos.unrealizedProfit,
            );
          }
          continue;
        }

        const openedTs = new Date(pos.ts_open).getTime() - 60_000;
        const [fillPrice, tradeResult] = await Promise.all([
          this.executor.getLastFillPrice(symbol),
          this.executor.getTradeResult(symbol, openedTs).catch(() => null),
        ]);

        const exitPrice = tradeResult?.exitPrice ?? fillPrice ?? pos.tp_price;
        const feesUsd = tradeResult?.fees ?? null;

        const toTp = Math.abs(exitPrice - pos.tp_price) / pos.entry_price;
        const toSl = Math.abs(exitPrice - pos.sl_price) / pos.entry_price;
        const outcome: 'TP_HIT' | 'SL_HIT' | 'MANUAL' = fillPrice
          ? toTp < toSl
            ? 'TP_HIT'
            : 'SL_HIT'
          : 'MANUAL';

        this.icMatrixExecutor.closePosition(
          symbol,
          exitPrice,
          outcome,
          'reconciler',
          feesUsd,
        );
      }

      // 3. Actualizar balance DESPUÉS de reconciliar posiciones para que hadReconcilerClose
      //    llegue correcto a updateWalletBalance y no confunda pérdidas con retiros.
      this.capital.updateWalletBalance(balance);
    } catch (e) {
      this.logger.error(`Reconciler sync error: ${(e as Error).message}`);
    }
  }
}
