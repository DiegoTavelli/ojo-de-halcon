import { Module } from '@nestjs/common';
import { IndicatorsService } from './indicators.service';
import { ScreenerService } from './screener.service';
import { TrendFilterService } from './trend-filter.service';
import { DivergenceService } from './divergence.service';
import { ScalpingService } from './scalping.service';
import { SmartMoneyConceptsService } from './smart-money-concepts.service';

@Module({
  providers: [
    IndicatorsService,
    DivergenceService,
    TrendFilterService,
    ScreenerService,
    ScalpingService,
    SmartMoneyConceptsService,
  ],
  exports: [
    IndicatorsService,
    DivergenceService,
    TrendFilterService,
    ScreenerService,
    ScalpingService,
    SmartMoneyConceptsService,
  ],
})
export class StrategyModule {}
