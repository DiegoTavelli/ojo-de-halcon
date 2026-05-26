import { Module } from '@nestjs/common';
import { MarketRegimeService } from './market-regime.service';

@Module({
  providers: [MarketRegimeService],
  exports: [MarketRegimeService],
})
export class MarketRegimeModule {}
