import { Module } from '@nestjs/common';
import { ColibribbdualService } from './colibri-bb-dual.service';
import { BbDualTradeService } from './bb-dual-trade.service';
import { ExecutorModule } from '../../executor/executor.module';
import { CapitalModule } from '../../capital/capital-state.module';
import { SqueezeModule } from '../../squeeze/squeeze.module';
import { ColibriGuardModule } from '../../colibri-guard/colibri-guard.module';

@Module({
  imports: [ExecutorModule, CapitalModule, SqueezeModule, ColibriGuardModule],
  providers: [ColibribbdualService, BbDualTradeService],
  exports: [ColibribbdualService],
})
export class ColibribbdualModule {}
