import { Module } from '@nestjs/common';
import { ColibribbdualService } from './colibri-bb-dual.service';
import { ExecutorModule } from '../../executor/executor.module';
import { CapitalModule } from '../../capital/capital-state.module';
import { SqueezeModule } from '../../squeeze/squeeze.module';

@Module({
  imports: [ExecutorModule, CapitalModule, SqueezeModule],
  providers: [ColibribbdualService],
  exports: [ColibribbdualService],
})
export class ColibribbdualModule {}
