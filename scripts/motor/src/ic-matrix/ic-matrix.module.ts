/**
 * ic-matrix.module.ts
 */

import { Module } from '@nestjs/common';
import { IcMatrixService } from './ic-matrix.service';
import { IcMatrixController } from './ic-matrix.controller';
import { EntryExecutorService } from './entry-executor/entry-executor.service';
import { FailureSwingEntryService } from './entry-executor/failure-swing-entry.service';
import { IcMatrixLupaService } from './lupa/ic-matrix-lupa.service';
import { IcMatrixLupaCimaService } from './lupa/ic-matrix-lupa-cima.service';
import { IcMatrixTriggerService } from './trigger/ic-matrix-trigger.service';
import { IcMatrixExecutorService } from './executor/ic-matrix-executor.service';
import { IcMatrixGuardService } from './guard/ic-matrix-guard.service';
import { BtcMomentumService } from '../btc-momentum/btc-momentum.service';
import { FetcherModule } from '../fetcher/fetcher.module';
import { ExecutorModule } from '../executor/executor.module';
import { NotifyModule } from '../notify/notify.module';

@Module({
  imports: [FetcherModule, ExecutorModule, NotifyModule],
  controllers: [IcMatrixController],
  providers: [
    IcMatrixService,
    EntryExecutorService,
    FailureSwingEntryService,
    IcMatrixLupaService,
    IcMatrixLupaCimaService,
    IcMatrixTriggerService,
    IcMatrixExecutorService,
    IcMatrixGuardService,
    BtcMomentumService,
  ],
  exports: [IcMatrixService, EntryExecutorService, IcMatrixExecutorService],
})
export class IcMatrixModule {}
