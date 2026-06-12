/**
 * smart-grid.module.ts
 */

import { Module } from '@nestjs/common';
import { FetcherModule } from '../fetcher/fetcher.module';
import { CapitalPoolService } from './pool/capital-pool.service';
import { GridStateService } from './state/grid-state.service';
import { RegimeDetectorService } from './regime-detector/regime-detector.service';
import { GridBuilderService } from './grid-builder/grid-builder.service';
import { GridExecutorService } from './grid-executor/grid-executor.service';
import { GridMonitorService } from './grid-monitor/grid-monitor.service';
import { SmartGridService } from './smart-grid.service';

@Module({
  imports: [FetcherModule],
  providers: [
    CapitalPoolService,
    GridStateService,
    RegimeDetectorService,
    GridBuilderService,
    GridExecutorService,
    GridMonitorService,
    SmartGridService,
  ],
  exports: [CapitalPoolService, GridStateService, SmartGridService],
})
export class SmartGridModule {}
