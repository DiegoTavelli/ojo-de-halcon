import { Controller, Get } from '@nestjs/common';
import * as https from 'https';
import { SessionService } from './session/session.service';
import { SignalService } from './signal/signal.service';
import { TradesService } from './trades/trades.service';
import { NotifyService } from './notify/notify.service';

@Controller()
export class AppController {
  constructor(
    private readonly session: SessionService,
    private readonly signal: SignalService,
    private readonly trades: TradesService,
    private readonly notify: NotifyService,
  ) {}

  @Get('status')
  status() {
    const config = this.session.getConfig();
    let pending: ReturnType<SignalService['getPending']> | null = null;
    try {
      pending = this.signal.getPending();
    } catch {
      pending = null;
    }
    return {
      motor: 'running',
      ts: new Date().toISOString(),
      session: {
        symbol: config.symbol,
        direction_bias: config.direction_bias,
        capital_per_trade: config.capital_per_trade,
        leverage: config.leverage,
        notes: config.notes,
      },
      pending_signal: pending
        ? {
            id: pending.signal.id,
            direction: pending.signal.direction,
            score: pending.signal.snapshot.score,
            age_ms: Date.now() - pending.createdAt,
          }
        : null,
      trades_today: this.trades.countTodayExecuted(),
      trades_open: this.trades.open().length,
      veto_hour: this.session.isVetoHour(),
    };
  }

  @Get('health')
  async health() {
    const config = this.session.getConfig();

    // Check Binance connectivity
    const binanceOk = await new Promise<boolean>((resolve) => {
      const env =
        process.env.BINANCE_ENV === 'testnet'
          ? 'testnet.binancefuture.com'
          : 'fapi.binance.com';
      https
        .get(`https://${env}/fapi/v1/ping`, (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        })
        .on('error', () => resolve(false));
    });

    // Check Telegram
    const telegramOk = await this.notify.check();
    const telegramConfigured = this.notify.enabled;

    // Trades summary
    const openTrades = this.trades.open();
    const todayTrades = this.trades.countTodayExecuted();

    let pending: { id: string; direction: string; age_ms: number } | null =
      null;
    try {
      const p = this.signal.getPending();
      pending = {
        id: p.signal.id,
        direction: p.signal.direction,
        age_ms: Date.now() - p.createdAt,
      };
    } catch {
      pending = null;
    }

    return {
      motor: 'ok',
      ts: new Date().toISOString(),
      env: process.env.BINANCE_ENV ?? 'production',
      binance: binanceOk ? 'ok' : 'error',
      telegram: !telegramConfigured
        ? 'not_configured'
        : telegramOk
          ? 'ok'
          : 'error',
      session: {
        symbol: config.symbol,
        direction_bias: config.direction_bias,
        capital_per_trade: config.capital_per_trade,
        leverage: config.leverage,
        max_trades_day: config.max_trades_day,
        trades_today: todayTrades,
        remaining_today: Math.max(0, config.max_trades_day - todayTrades),
        veto_hour: this.session.isVetoHour(),
      },
      trades: {
        open: openTrades.length,
        open_list: openTrades.map((t) => ({
          signal_id: t.signal_id,
          direction: t.direction,
          entry: t.entry_price,
          max_time_at: t.max_time_at
            ? new Date(t.max_time_at).toISOString()
            : null,
          open_since_h: t.executed_at
            ? Math.round(((Date.now() - t.executed_at) / 3_600_000) * 10) / 10
            : null,
        })),
      },
      pending_signal: pending,
    };
  }
}
