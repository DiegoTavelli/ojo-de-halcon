import { Controller, Get, Param, NotFoundException } from '@nestjs/common';
import { IcMatrixService } from './ic-matrix.service';

@Controller('ic-matrix')
export class IcMatrixController {
  constructor(private readonly icMatrix: IcMatrixService) {}

  @Get('status')
  getLiveStatus() {
    return this.icMatrix.getLiveStatus();
  }

  @Get(':symbol')
  async getSymbolState(@Param('symbol') symbol: string) {
    const state = await this.icMatrix.getSymbolState(symbol);
    if (!state)
      throw new NotFoundException(
        `No hay datos suficientes para ${symbol.toUpperCase()}`,
      );
    return state;
  }
}
