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

@Module({
  imports: [
    ExecutorModule,
    ColibriGuardModule,
    CapitalModule,
    EntryFilterModule,
    SmcModule,
    RsiModule,
  ],
  controllers: [ColibriController],
  providers: [ColibriService, ColibriAnalyticsService, RsiTrendWatcher],
  exports: [ColibriService],
})
export class ColibriModule {}
