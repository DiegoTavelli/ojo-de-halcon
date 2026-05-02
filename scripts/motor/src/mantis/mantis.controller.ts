import {
  Controller,
  Post,
  Get,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  BadRequestException,
} from '@nestjs/common';
import { MantisService } from './mantis.service';

interface ActivateBody {
  symbol: string;
  pump_high: number;
  capital: number;
  leverage: number;
  tp_pct?: number;
  rsi_threshold?: number;
  funding_min?: number;
  alert_pct?: number;
  vol_threshold?: number;
}

interface DecisionBody {
  reason?: string;
}

@Controller('mantis')
export class MantisController {
  constructor(private readonly mantis: MantisService) {}

  /**
   * POST /mantis/activate
   * Activa el scanner para un símbolo.
   *
   * Body: { symbol, pump_high, capital, leverage, tp_pct?, rsi_threshold?, funding_min?, alert_pct? }
   *
   * Ejemplo:
   *   curl -X POST http://localhost:3000/mantis/activate \
   *     -H "Content-Type: application/json" \
   *     -d '{"symbol":"BUSDT","pump_high":0.33,"capital":50,"leverage":5}'
   */
  @Post('activate')
  @HttpCode(HttpStatus.OK)
  activate(@Body() body: ActivateBody) {
    const { symbol, pump_high, capital, leverage, ...options } = body;

    if (!symbol || !pump_high || !capital || !leverage) {
      throw new BadRequestException(
        'Requeridos: symbol, pump_high, capital, leverage',
      );
    }

    this.mantis.activate(symbol, pump_high, capital, leverage, options);

    return { ok: true, message: `Mantis activado: ${symbol.toUpperCase()}` };
  }

  /**
   * DELETE /mantis/deactivate/:symbol
   * Detiene el scanner para un símbolo.
   *
   * Ejemplo:
   *   curl -X DELETE http://localhost:3000/mantis/deactivate/BUSDT
   */
  @Delete('deactivate/:symbol')
  @HttpCode(HttpStatus.OK)
  deactivate(@Param('symbol') symbol: string) {
    if (!symbol) throw new BadRequestException('Se requiere symbol');
    this.mantis.deactivate(symbol);
    return { ok: true, message: `Mantis deactivado: ${symbol.toUpperCase()}` };
  }

  /**
   * GET /mantis/status
   * Estado actual: scanners configurados + posiciones abiertas + señales pendientes.
   *
   * Ejemplo:
   *   curl http://localhost:3000/mantis/status
   */
  @Get('status')
  status() {
    return this.mantis.getStatus();
  }

  /**
   * POST /mantis/confirm/:symbol
   * Claude aprueba la entrada. Ejecuta MARKET SHORT + SL + TP.
   *
   * Body: { reason?: string }
   *
   * Ejemplo:
   *   curl -X POST http://localhost:3000/mantis/confirm/TAGUSDT \
   *     -H "Content-Type: application/json" \
   *     -d '{"reason":"Funding sólido, vol agotado, BTC lateral"}'
   */
  @Post('confirm/:symbol')
  @HttpCode(HttpStatus.OK)
  confirm(@Param('symbol') symbol: string, @Body() body: DecisionBody) {
    const result = this.mantis.confirmEntry(symbol, body.reason);
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }

  /**
   * POST /mantis/skip/:symbol
   * Claude rechaza la entrada. Descarta señal + reinicia scanner.
   *
   * Body: { reason?: string }
   *
   * Ejemplo:
   *   curl -X POST http://localhost:3000/mantis/skip/TAGUSDT \
   *     -H "Content-Type: application/json" \
   *     -d '{"reason":"Hora de baja liquidez, BTC en rebote"}'
   */
  @Post('skip/:symbol')
  @HttpCode(HttpStatus.OK)
  skip(@Param('symbol') symbol: string, @Body() body: DecisionBody) {
    const result = this.mantis.skipEntry(symbol, body.reason);
    if (!result.ok) throw new BadRequestException(result.message);
    return result;
  }
}
