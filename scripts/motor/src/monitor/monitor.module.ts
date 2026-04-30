import { Module } from '@nestjs/common';
import { MonitorController } from './monitor.controller';
import { TradesModule } from '../trades/trades.module';
import { NotifyModule } from '../notify/notify.module';
import { ExecutorModule } from '../executor/executor.module';

@Module({
  imports: [TradesModule, NotifyModule, ExecutorModule],
  controllers: [MonitorController],
})
export class MonitorModule {}
