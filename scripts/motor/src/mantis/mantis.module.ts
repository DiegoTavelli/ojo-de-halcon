import { Module } from '@nestjs/common';
import { MantisService } from './mantis.service';
import { MantisController } from './mantis.controller';
import { FetcherModule } from '../fetcher/fetcher.module';
import { ExecutorModule } from '../executor/executor.module';
import { NotifyModule } from '../notify/notify.module';
import { CapitalModule } from '../capital/capital-state.module';

@Module({
  imports: [FetcherModule, ExecutorModule, NotifyModule, CapitalModule],
  providers: [MantisService],
  controllers: [MantisController],
  exports: [MantisService],
})
export class MantisModule {}
