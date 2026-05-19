import { Body, Controller, Get, Post } from '@nestjs/common';
import { CapitalStateService } from './capital-state.service';

@Controller('capital')
export class CapitalStateController {
  constructor(private readonly capitalState: CapitalStateService) {}

  @Get('state')
  getState() {
    return this.capitalState.getState();
  }

  /**
   * Registra un retiro manual de ganancias desde Binance.
   * Ejemplo: POST /capital/withdraw  { "amount": 9.68, "note": "retiro a spot 2026-05-17" }
   * Esto descuenta el monto del expected en el sanity check y elimina el warning de discrepancia.
   */
  /**
   * POST /capital/withdraw  { "amount": 9.68, "strategy": "colibri", "note": "retiro a spot 2026-05-18" }
   * Descuenta el monto del pnl_net de la estrategia indicada.
   */
  @Post('withdraw')
  registerWithdrawal(
    @Body() body: { amount: number; strategy: string; note?: string },
  ) {
    this.capitalState.registerWithdrawal(body.amount, body.strategy, body.note);
    return {
      ok: true,
      state: this.capitalState.getState(),
    };
  }
}
