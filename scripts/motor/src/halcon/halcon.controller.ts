import { Controller, Post, Get, Param, Logger } from '@nestjs/common';
import { HalconService } from './halcon.service';

@Controller('halcon')
export class HalconController {
  private readonly logger = new Logger(HalconController.name);

  constructor(private readonly halcon: HalconService) {}

  /** POST /halcon/enable/:symbol — activa el detector para ese símbolo */
  @Post('enable/:symbol')
  enable(@Param('symbol') symbol: string) {
    this.logger.log(`Enable solicitado: ${symbol}`);
    return this.halcon.enableSymbol(symbol.toUpperCase());
  }

  /** POST /halcon/disable/:symbol — detiene el detector (sin cerrar posición) */
  @Post('disable/:symbol')
  disable(@Param('symbol') symbol: string) {
    this.logger.warn(`Disable solicitado: ${symbol}`);
    return this.halcon.disableSymbol(symbol.toUpperCase());
  }

  /** POST /halcon/close/:symbol — cierre de emergencia a mercado */
  @Post('close/:symbol')
  async close(@Param('symbol') symbol: string) {
    this.logger.warn(`Cierre emergencia: ${symbol}`);
    return this.halcon.closeEmergency(symbol.toUpperCase());
  }

  /** GET /halcon/status — estado actual de todos los símbolos activos */
  @Get('status')
  status() {
    return this.halcon.getStatus();
  }
}
