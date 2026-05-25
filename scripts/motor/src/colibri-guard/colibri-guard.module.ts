import { Module } from '@nestjs/common';
import { ColibriGuardService } from './colibri-guard.service';
import { ColibriGuardController } from './colibri-guard.controller';
import { FetcherModule } from '../fetcher/fetcher.module';
import { ExecutorModule } from '../executor/executor.module';
import { SmcModule } from '../smc/smc.module';
import { BeEntryMechanism } from './mechanisms/be-entry.mechanism';
import { MomentumCheckMechanism } from './mechanisms/momentum-check.mechanism';
import { DangerCheckMechanism } from './mechanisms/danger-check.mechanism';
import { Pressure1mService } from './services/pressure-1m.service';

@Module({
  imports: [FetcherModule, ExecutorModule, SmcModule],
  controllers: [ColibriGuardController],
  providers: [
    ColibriGuardService,
    BeEntryMechanism,
    MomentumCheckMechanism,
    DangerCheckMechanism,
    Pressure1mService,
  ],
  exports: [ColibriGuardService],
})
export class ColibriGuardModule {}
