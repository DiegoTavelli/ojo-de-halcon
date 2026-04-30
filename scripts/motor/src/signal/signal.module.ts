import { Module } from '@nestjs/common';
import { SignalService } from './signal.service';
import { SignalController } from './signal.controller';
import { FetcherModule } from '../fetcher/fetcher.module';
import { SessionModule } from '../session/session.module';
import { TradesModule } from '../trades/trades.module';
import { ExecutorModule } from '../executor/executor.module';
import { NotifyModule } from '../notify/notify.module';

@Module({
  imports: [FetcherModule, SessionModule, TradesModule, ExecutorModule, NotifyModule],
  providers: [SignalService],
  controllers: [SignalController],
  exports: [SignalService],
})
export class SignalModule {}
