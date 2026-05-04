import { Module } from '@nestjs/common';
import { TpWatcherService } from './tp-watcher.service';
import { TpWatcherController } from './tp-watcher.controller';
import { FetcherModule } from '../fetcher/fetcher.module';
import { ExecutorModule } from '../executor/executor.module';

@Module({
  imports: [FetcherModule, ExecutorModule],
  controllers: [TpWatcherController],
  providers: [TpWatcherService],
  exports: [TpWatcherService],
})
export class TpWatcherModule {}
