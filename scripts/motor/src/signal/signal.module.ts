import { Module } from '@nestjs/common';
import { SignalService } from './signal.service';
import { SignalController } from './signal.controller';
import { FetcherModule } from '../fetcher/fetcher.module';
import { SessionModule } from '../session/session.module';
import { TradesModule } from '../trades/trades.module';

@Module({
  imports: [FetcherModule, SessionModule, TradesModule],
  providers: [SignalService],
  controllers: [SignalController],
  exports: [SignalService],
})
export class SignalModule {}
