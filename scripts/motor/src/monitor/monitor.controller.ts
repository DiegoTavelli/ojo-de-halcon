import { Controller, Post, Body } from '@nestjs/common';

interface MonitorAlert {
  signal_id: string;
  type: string;
  symbol: string;
  side: string;
  price: number;
  pnl: number;
  detail: string;
}

@Controller('monitor')
export class MonitorController {
  @Post('alert')
  receiveAlert(@Body() alert: MonitorAlert) {
    process.stdout.write(
      `[ALERT:MONITOR:${alert.type}] ${alert.signal_id} — ${alert.symbol} ${alert.side} ` +
      `price=${alert.price} pnl=${alert.pnl >= 0 ? '+' : ''}${alert.pnl.toFixed(2)} — ${alert.detail}\n`,
    );
    return { received: true };
  }
}
