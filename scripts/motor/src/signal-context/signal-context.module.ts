import { Module } from '@nestjs/common';
import { RsiModule } from '../rsi/rsi.module';
import { SmcModule } from '../smc/smc.module';
import { SignalContextService } from './signal-context.service';

@Module({
  imports: [RsiModule, SmcModule],
  providers: [SignalContextService],
  exports: [SignalContextService],
})
export class SignalContextModule {}
