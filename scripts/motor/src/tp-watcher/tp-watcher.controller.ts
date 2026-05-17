import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
} from '@nestjs/common';
import { TpWatcherService, TpWatcherConfig } from './tp-watcher.service';

@Controller('tp-watcher')
export class TpWatcherController {
  constructor(private readonly tpWatcher: TpWatcherService) {}

  /**
   * GET /tp-watcher/status
   * Estado de todos los watchers activos.
   */
  @Get('status')
  getStatus() {
    return this.tpWatcher.getStatus();
  }

  /**
   * POST /tp-watcher/start
   * Inicia un nuevo watcher (llamado por tp-watcher.cjs thin launcher o por MantisService).
   * Body: TpWatcherConfig sin onClose (callback no serializable).
   */
  @Post('start')
  start(
    @Body()
    body: Omit<TpWatcherConfig, 'onClose'>,
  ) {
    if (!body.symbol || !body.side || !body.entry || !body.tp || !body.qty) {
      throw new BadRequestException(
        'Campos requeridos: symbol, side, entry, tp, qty',
      );
    }
    this.tpWatcher.start(body);
    return {
      ok: true,
      message: `TpWatcher iniciado para ${body.symbol.toUpperCase()}`,
    };
  }

  /**
   * POST /tp-watcher/cascade/:symbol
   * Activa el modo cascade después de que Claude colocó el TS1 manualmente.
   * Body: { ts1Callback: number }
   */
  @Post('cascade/:symbol')
  activateCascade(
    @Param('symbol') symbol: string,
    @Body() body: { ts1Callback: number },
  ) {
    if (!body.ts1Callback || body.ts1Callback <= 0) {
      throw new BadRequestException(
        'ts1Callback requerido y debe ser mayor a 0',
      );
    }
    return this.tpWatcher.activateCascade(symbol, body.ts1Callback);
  }

  /**
   * DELETE /tp-watcher/:symbol
   * Detiene el watcher para un símbolo.
   */
  @Delete(':symbol')
  stop(@Param('symbol') symbol: string) {
    this.tpWatcher.stop(symbol.toUpperCase());
    return {
      ok: true,
      message: `TpWatcher detenido para ${symbol.toUpperCase()}`,
    };
  }
}
