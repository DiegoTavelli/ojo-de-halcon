import { Module } from '@nestjs/common';
import { CapitalStateService } from './capital-state.service';
import { TradeLogService } from './trade-log.service';
import { CapitalReconcilerService } from './capital-reconciler.service';
import { ExecutorModule } from '../executor/executor.module';

@Module({
  imports: [ExecutorModule],
  providers: [CapitalStateService, TradeLogService, CapitalReconcilerService],
  exports: [CapitalStateService, TradeLogService],
})
export class CapitalModule {}
