import { Controller, Get } from '@nestjs/common';
import { TradesService } from './trades.service';

@Controller('trades')
export class TradesController {
  constructor(private readonly trades: TradesService) {}

  @Get('today')
  today() {
    return {
      count: this.trades.countTodayExecuted(),
      trades: this.trades.today(),
    };
  }

  @Get()
  all() {
    return this.trades.all();
  }
}
