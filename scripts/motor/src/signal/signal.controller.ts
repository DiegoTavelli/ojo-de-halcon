import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { SignalService } from './signal.service';
import { TradesService } from '../trades/trades.service';
import type { SignalEvent, DecisionEvent } from '../types';

@Controller('signal')
export class SignalController {
  constructor(
    private readonly signal: SignalService,
    private readonly trades: TradesService,
  ) {}

  // Motor (o test manual) registra una señal nueva
  @Post('register')
  async register(@Body() body: SignalEvent) {
    return this.signal.registerSignal(body);
  }

  // Claude llama esto al recibir [ALERT:SIGNAL]
  @Get('pending')
  getPending() {
    return this.signal.getPending();
  }

  // Claude pide datos adicionales
  @Post(':id/fetch')
  async fetch(@Param('id') id: string, @Body() body: { fetch: string[] }) {
    return this.signal.handleFetchRequest(id, body.fetch);
  }

  // Claude envía su decisión
  @Post(':id/decision')
  async decision(@Param('id') id: string, @Body() body: DecisionEvent) {
    const record = await this.signal.handleDecision(id, body);
    this.trades.add(record);
    return record;
  }
}
