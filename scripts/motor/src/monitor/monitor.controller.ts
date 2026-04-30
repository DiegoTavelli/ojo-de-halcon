import { Controller, Post, Body } from '@nestjs/common';
import { TradesService } from '../trades/trades.service';
import { NotifyService } from '../notify/notify.service';
import { ExecutorService } from '../executor/executor.service';

interface MonitorAlert {
  signal_id: string;
  type: string;
  symbol: string;
  side: string;
  price: number;
  pnl: number;
  detail: string;
}

const STRUCTURE_ALERTS = new Set([
  'STRUCTURE:OB_BROKEN',
  'STRUCTURE:RSI_BOUNCE',
  'STRUCTURE:CHOCH_FLIP',
]);

const EMOJI: Record<string, string> = {
  'STRUCTURE:OB_BROKEN': '🧱',
  'STRUCTURE:RSI_BOUNCE': '📈',
  'STRUCTURE:CHOCH_FLIP': '🔄',
  LOSS_EXIT: '🔴',
  PROFIT_EXIT: '🟢',
  POSITION_CLOSED: '✅',
};

@Controller('monitor')
export class MonitorController {
  constructor(
    private readonly trades: TradesService,
    private readonly notify: NotifyService,
    private readonly executor: ExecutorService,
  ) {}

  @Post('alert')
  async receiveAlert(@Body() alert: MonitorAlert) {
    const pnlStr =
      alert.pnl >= 0
        ? `+$${alert.pnl.toFixed(2)}`
        : `-$${Math.abs(alert.pnl).toFixed(2)}`;

    process.stdout.write(
      `[ALERT:MONITOR:${alert.type}] ${alert.signal_id} — ${alert.symbol} ${alert.side} ` +
        `price=${alert.price} pnl=${pnlStr} — ${alert.detail}\n`,
    );

    const trade = alert.signal_id !== 'unknown'
      ? this.trades.all().find((t) => t.signal_id === alert.signal_id)
      : null;

    // ─── POSITION_CLOSED: posición cerrada (TP/SL Binance o cierre manual móvil) ──
    if (alert.type === 'POSITION_CLOSED') {
      // Cancelar AlgoOrders huérfanos (el que no ejecutó)
      if (trade?.symbol) {
        const sym = trade.symbol;
        if (trade.sl_algo_id) await this.executor.cancelAlgoOrder(sym, trade.sl_algo_id).catch(() => {});
        if (trade.tp_algo_id) await this.executor.cancelAlgoOrder(sym, trade.tp_algo_id).catch(() => {});
      }

      // Marcar trade como cerrado en JSON
      if (trade) {
        this.trades.update(alert.signal_id, {
          status: 'CLOSED',
          exit_price: alert.price || undefined,
          pnl: alert.pnl || undefined,
          exit_reason: alert.detail.includes('manual') ? 'MANUAL_CLOSE' : 'BINANCE_TP_SL',
          closed_at: Date.now(),
        });
      }

      await this.notify.send(
        `✅ <b>POSICIÓN CERRADA</b>\n` +
          `${alert.side} ${alert.symbol}\n` +
          `PnL final: ${pnlStr}\n` +
          `${alert.detail}`,
      );

      return { received: true };
    }

    // ─── Invalidación de estructura / alertas de PnL ──────────────────────────
    if (trade) {
      this.trades.update(alert.signal_id, {
        invalidation: {
          type: alert.type,
          detail: alert.detail,
          price: alert.price,
          pnl: alert.pnl,
          ts: Date.now(),
        },
      });
    }

    const emoji = EMOJI[alert.type] ?? '⚠️';
    const isStructure = STRUCTURE_ALERTS.has(alert.type);

    await this.notify.send(
      `${emoji} <b>${alert.type}</b>\n` +
        `${alert.side} ${alert.symbol} @ $${alert.price}\n` +
        `PnL actual: ${pnlStr}\n` +
        `${alert.detail}` +
        (isStructure ? `\n\n→ <b>Revisá en Claude — tesis invalidada</b>` : ''),
    );

    return { received: true };
  }
}
