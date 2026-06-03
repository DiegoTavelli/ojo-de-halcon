import { Module } from '@nestjs/common';
import { ColibriService } from './colibri.service';
import { ColibriAnalyticsService } from './colibri-analytics.service';
import { ColibriController } from './colibri.controller';
import { ExecutorModule } from '../executor/executor.module';
import { ColibriGuardModule } from '../colibri-guard/colibri-guard.module';
import { CapitalModule } from '../capital/capital-state.module';
import { EntryFilterModule } from './entry-filters/entry-filter.module';
import { SmcModule } from '../smc/smc.module';
import { RsiModule } from '../rsi/rsi.module';
import { RsiTrendWatcher } from './rsi-trend-watcher';
import { MarketRegimeModule } from '../market-regime/market-regime.module';
import { SignalContextModule } from '../signal-context/signal-context.module';
import { FormingCandleWorkerService } from './forming-candle/forming-candle.worker';
import { ColibriRegimeService } from './colibri-regime/colibri-regime.service';
import { SqueezeModule } from '../squeeze/squeeze.module';
import { ColibribbdualModule } from './colibri-bb-dual/colibri-bb-dual.module';

@Module({
  imports: [
    ExecutorModule,
    ColibriGuardModule,
    CapitalModule,
    EntryFilterModule,
    SmcModule,
    RsiModule,
    MarketRegimeModule,
    SignalContextModule,
    SqueezeModule,
    ColibribbdualModule,
  ],
  controllers: [ColibriController],
  providers: [
    ColibriService,
    ColibriAnalyticsService,
    RsiTrendWatcher,
    FormingCandleWorkerService,
    ColibriRegimeService,
  ],
  exports: [ColibriService],
})
export class ColibriModule {}
