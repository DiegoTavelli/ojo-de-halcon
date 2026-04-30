import { Module } from '@nestjs/common';
import { TradesService } from './trades.service';
import { TradesController } from './trades.controller';
import { NotifyModule } from '../notify/notify.module';
import { ExecutorModule } from '../executor/executor.module';

@Module({
  imports: [NotifyModule, ExecutorModule],
  providers: [TradesService],
  controllers: [TradesController],
  exports: [TradesService],
})
export class TradesModule {}
