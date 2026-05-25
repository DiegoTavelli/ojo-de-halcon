import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
} from '@nestjs/common';
import {
  ColibriGuardService,
  ColibriGuardConfig,
} from './colibri-guard.service';

@Controller('colibri-guard')
export class ColibriGuardController {
  constructor(private readonly guard: ColibriGuardService) {}

  /**
   * GET /colibri-guard/status
   * Estado de todos los guards activos.
   */
  @Get('status')
  getStatus() {
    return this.guard.getStatus();
  }

  /**
   * POST /colibri-guard/start
   * Inicia un nuevo guard para una posición Colibrí abierta.
   * Body: ColibriGuardConfig sin onClose (callback no serializable).
   */
  @Post('start')
  start(
    @Body()
    body: Omit<ColibriGuardConfig, 'onClose'>,
  ) {
    if (!body.symbol || !body.side || !body.entry || !body.tp || !body.qty) {
      throw new BadRequestException(
        'Campos requeridos: symbol, side, entry, tp, qty',
      );
    }
    this.guard.start(body);
    return {
      ok: true,
      message: `ColibriGuard iniciado para ${body.symbol.toUpperCase()}`,
    };
  }

  /**
   * POST /colibri-guard/cascade/:symbol — desactivado.
   * Cascade TS removido de producción. TP fijo + profit-lock step 2 gestionan la salida.
   */
  @Post('cascade/:symbol')
  activateCascade(@Param('symbol') symbol: string) {
    void symbol;
    return { ok: false, message: 'Cascade TS desactivado en producción' };
  }

  /**
   * DELETE /colibri-guard/:symbol
   * Detiene el guard para un símbolo.
   */
  @Delete(':symbol')
  stop(@Param('symbol') symbol: string) {
    this.guard.stop(symbol.toUpperCase());
    return {
      ok: true,
      message: `ColibriGuard detenido para ${symbol.toUpperCase()}`,
    };
  }
}
