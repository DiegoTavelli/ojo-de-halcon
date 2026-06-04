import {
  Controller,
  Post,
  Delete,
  Get,
  Body,
  Param,
  Query,
  Logger,
} from '@nestjs/common';
import { ColibriService } from './colibri.service';
import { ColibriAnalyticsService } from './colibri-analytics.service';
import type { ColibriSignal } from './colibri.config';

@Controller('colibri')
export class ColibriController {
  private readonly logger = new Logger(ColibriController.name);

  constructor(
    private readonly colibri: ColibriService,
    private readonly analyticsService: ColibriAnalyticsService,
  ) {}

  /**
   * POST /colibri/signal
   * DESHABILITADO — señales ahora llegan desde IcMatrixService internamente.
   * Mantener el endpoint para rollback de emergencia si se necesita.
   * TODO: borrar cuando IC Matrix esté validado en producción (≥30 trades).
   */
  // @Post('signal')
  // async signal(@Body() body: ColibriSignal) {
  //   this.logger.log(
  //     `Signal recibida: ${body.symbol} ${body.direction} score=${body.score}`,
  //   );
  //   return this.colibri.onSignal(body);
  // }

  /**
   * GET /colibri/state
   * Retorna el estado actual de todas las posiciones Colibrí.
   */
  @Get('state')
  state() {
    return this.colibri.getState();
  }

  /**
   * POST /colibri/close/:symbol
   * Cierre de emergencia a mercado. Solo si hay posición abierta.
   */
  @Post('close/:symbol')
  async close(@Param('symbol') symbol: string) {
    this.logger.warn(`Cierre de emergencia solicitado para ${symbol}`);
    return this.colibri.closeEmergency(symbol);
  }

  /**
   * GET /colibri/analytics
   * Trades históricos de producción en el mismo schema que SmartChart.
   * Query params: symbol (opcional), from (YYYY-MM-DD), to (YYYY-MM-DD)
   */
  @Get('analytics')
  analytics(
    @Query('symbol') symbol?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.analyticsService.getAnalytics({ symbol, from, to });
  }

  /**
   * DELETE /colibri/pending/:symbol
   * Cancela el pending de un símbolo en memoria + disco.
   * Usar cuando el proceso quedó vivo después de un pm2 restart/delete.
   */
  @Delete('pending/:symbol')
  cancelPending(@Param('symbol') symbol: string) {
    this.colibri.shutdownSymbolTracking(symbol, 'manual_cancel');
    return { ok: true, symbol, message: `Tracking de ${symbol} apagado` };
  }

  /**
   * POST /colibri/colibri-guard/upgrade/:symbol
   * El Operador llama este endpoint cuando recibe ALERT:TP_ZONE.
   * El motor cancela el TP fijo y coloca el Trailing Stop (callback 0.3%).
   * ColibriGuardService ya tiene el estado — solo necesita la señal de upgrade.
   */
  @Post('colibri-guard/upgrade/:symbol')
  colibriGuardUpgrade(@Param('symbol') symbol: string) {
    this.logger.log(`TP→TS upgrade solicitado para ${symbol}`);
    // ColibriGuardService emite ALERT:TP_ZONE automáticamente cuando corresponde.
    // Este endpoint es el ACK del Operador para que el motor proceda con el upgrade.
    // El upgrade real ocurre en ColibriGuardService.onTpZone() vía el ciclo interno.
    return {
      ok: true,
      message: `${symbol}: ColibriGuard procesará el upgrade en el próximo tick`,
    };
  }
}
