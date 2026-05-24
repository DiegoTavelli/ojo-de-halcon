import { Module } from '@nestjs/common';
import { ColibriGuardService } from './colibri-guard.service';
import { ColibriGuardController } from './colibri-guard.controller';
import { FetcherModule } from '../fetcher/fetcher.module';
import { ExecutorModule } from '../executor/executor.module';

@Module({
  imports: [FetcherModule, ExecutorModule],
  controllers: [ColibriGuardController],
  providers: [ColibriGuardService],
  exports: [ColibriGuardService],
})
export class ColibriGuardModule {}
