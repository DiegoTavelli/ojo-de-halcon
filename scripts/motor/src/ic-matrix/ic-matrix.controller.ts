import { Controller, Get, Param, NotFoundException } from '@nestjs/common';
import { IcMatrixService } from './ic-matrix.service';
import { listHistoryDates, readHistoryDay } from './matrix-history';

@Controller('ic-matrix')
export class IcMatrixController {
  constructor(private readonly icMatrix: IcMatrixService) {}

  @Get('status')
  getLiveStatus() {
    return this.icMatrix.getLiveStatus();
  }

  @Get('history')
  getHistory() {
    const dates = listHistoryDates(30);
    const records: Record<string, ReturnType<typeof readHistoryDay>> = {};
    for (const date of dates) {
      records[date] = readHistoryDay(date);
    }
    return { dates, records };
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
