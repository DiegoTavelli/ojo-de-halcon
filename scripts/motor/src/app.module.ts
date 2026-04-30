import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { SessionModule } from './session/session.module';
import { SignalModule } from './signal/signal.module';
import { FetcherModule } from './fetcher/fetcher.module';
import { TradesModule } from './trades/trades.module';
import { ExecutorModule } from './executor/executor.module';
import { MonitorModule } from './monitor/monitor.module';
import { NotifyModule } from './notify/notify.module';

@Module({
  imports: [SessionModule, SignalModule, FetcherModule, TradesModule, ExecutorModule, MonitorModule, NotifyModule],
  controllers: [AppController],
})
export class AppModule {}
