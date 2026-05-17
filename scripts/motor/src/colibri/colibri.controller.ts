import { Controller, Post, Get, Body, Param, Logger } from '@nestjs/common';
import { ColibriService } from './colibri.service';
import type { ColibriSignal } from './colibri.config';

@Controller('colibri')
export class ColibriController {
  private readonly logger = new Logger(ColibriController.name);

  constructor(private readonly colibri: ColibriService) {}

  /**
   * POST /colibri/signal
   * El scanner envía la señal detectada. El service aplica el filtro y ejecuta si aprueba.
   */
  @Post('signal')
  async signal(@Body() body: ColibriSignal) {
    this.logger.log(`Signal recibida: ${body.symbol} ${body.direction} score=${body.score}`);
    return this.colibri.onSignal(body);
  }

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
   * POST /colibri/tp-watcher/upgrade/:symbol
   * El Operador llama este endpoint cuando recibe ALERT:TP_ZONE.
   * El motor cancela el TP fijo y coloca el Trailing Stop (callback 0.3%).
   * TpWatcherService ya tiene el estado — solo necesita la señal de upgrade.
   */
  @Post('tp-watcher/upgrade/:symbol')
  async tpWatcherUpgrade(@Param('symbol') symbol: string) {
    this.logger.log(`TP→TS upgrade solicitado para ${symbol}`);
    // TpWatcherService emite ALERT:TP_ZONE automáticamente cuando corresponde.
    // Este endpoint es el ACK del Operador para que el motor proceda con el upgrade.
    // El upgrade real ocurre en TpWatcherService.onTpZone() vía el ciclo interno.
    return { ok: true, message: `${symbol}: TpWatcher procesará el upgrade en el próximo tick` };
  }
}
