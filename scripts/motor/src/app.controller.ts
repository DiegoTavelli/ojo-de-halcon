import { Controller, Get } from '@nestjs/common';
import { SessionService } from './session/session.service';
import { SignalService } from './signal/signal.service';
import { TradesService } from './trades/trades.service';

@Controller()
export class AppController {
  constructor(
    private readonly session: SessionService,
    private readonly signal: SignalService,
    private readonly trades: TradesService,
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
      veto_hour: this.session.isVetoHour(),
    };
  }
}
