import { Module } from '@nestjs/common';
import { ColibriService } from './colibri.service';
import { ColibriController } from './colibri.controller';
import { ExecutorModule } from '../executor/executor.module';
import { TpWatcherModule } from '../tp-watcher/tp-watcher.module';

@Module({
  imports: [ExecutorModule, TpWatcherModule],
  controllers: [ColibriController],
  providers: [ColibriService],
  exports: [ColibriService],
})
export class ColibriModule {}
