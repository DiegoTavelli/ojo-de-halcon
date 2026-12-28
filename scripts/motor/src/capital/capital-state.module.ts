import { Module } from '@nestjs/common';
import { CapitalStateService } from './capital-state.service';
import { CapitalStateController } from './capital-state.controller';
import { TradeLogService } from './trade-log.service';
import { CapitalReconcilerService } from './capital-reconciler.service';
import { ExecutorModule } from '../executor/executor.module';
import { IcMatrixModule } from '../ic-matrix/ic-matrix.module';

@Module({
  imports: [ExecutorModule, IcMatrixModule],
  controllers: [CapitalStateController],
  providers: [CapitalStateService, TradeLogService, CapitalReconcilerService],
  exports: [CapitalStateService, TradeLogService],
})
export class CapitalModule {}
