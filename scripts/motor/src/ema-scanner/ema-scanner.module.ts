import { Module } from '@nestjs/common';
import { EmaScannerService } from './ema-scanner.service';
import { SignalEmitter } from './signal-emitter';
import { FetcherModule } from '../fetcher/fetcher.module';
import { RsiModule } from '../rsi/rsi.module';

@Module({
  imports: [FetcherModule, RsiModule],
  providers: [EmaScannerService, SignalEmitter],
})
export class EmaScannerModule {}
