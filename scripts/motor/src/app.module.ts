import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { SessionModule } from './session/session.module';
import { SignalModule } from './signal/signal.module';
import { FetcherModule } from './fetcher/fetcher.module';
import { TradesModule } from './trades/trades.module';

@Module({
  imports: [SessionModule, SignalModule, FetcherModule, TradesModule],
  controllers: [AppController],
})
export class AppModule {}
