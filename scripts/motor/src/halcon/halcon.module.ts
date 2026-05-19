import { Module } from '@nestjs/common';
import { HalconService } from './halcon.service';
import { HalconController } from './halcon.controller';
import { ExecutorModule } from '../executor/executor.module';
import { FetcherModule } from '../fetcher/fetcher.module';
import { CapitalModule } from '../capital/capital-state.module';
import { TpWatcherModule } from '../tp-watcher/tp-watcher.module';

@Module({
  imports: [ExecutorModule, FetcherModule, CapitalModule, TpWatcherModule],
  controllers: [HalconController],
  providers: [HalconService],
  exports: [HalconService],
})
export class HalconModule {}
