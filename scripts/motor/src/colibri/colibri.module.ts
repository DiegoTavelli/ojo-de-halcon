import { Module } from '@nestjs/common';
import { ColibriService } from './colibri.service';
import { ColibriController } from './colibri.controller';
import { ExecutorModule } from '../executor/executor.module';
import { TpWatcherModule } from '../tp-watcher/tp-watcher.module';
import { CapitalModule } from '../capital/capital-state.module';
import { EntryFilterModule } from './entry-filters/entry-filter.module';
import { PressureMonitorModule } from '../pressure-monitor/pressure-monitor.module';

@Module({
  imports: [
    ExecutorModule,
    TpWatcherModule,
    CapitalModule,
    EntryFilterModule,
    PressureMonitorModule,
  ],
  controllers: [ColibriController],
  providers: [ColibriService],
  exports: [ColibriService],
})
export class ColibriModule {}
