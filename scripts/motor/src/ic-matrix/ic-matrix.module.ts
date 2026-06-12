/**
 * ic-matrix.module.ts
 */

import { Module } from '@nestjs/common';
import { IcMatrixService } from './ic-matrix.service';
import { IcMatrixController } from './ic-matrix.controller';
import { EntryExecutorService } from './entry-executor/entry-executor.service';
import { FailureSwingEntryService } from './entry-executor/failure-swing-entry.service';
import { IcMatrixLupaService } from './lupa/ic-matrix-lupa.service';
import { IcMatrixLupaMBService } from './lupa/ic-matrix-lupa-m1b.service';
import { IcMatrixTriggerService } from './trigger/ic-matrix-trigger.service';
import { IcMatrixExecutorService } from './executor/ic-matrix-executor.service';
import { PeakMemoryService } from './peak-memory/peak-memory.service';
import { BtcMomentumService } from '../btc-momentum/btc-momentum.service';
import { FetcherModule } from '../fetcher/fetcher.module';
import { ExecutorModule } from '../executor/executor.module';

@Module({
  imports: [FetcherModule, ExecutorModule],
  controllers: [IcMatrixController],
  providers: [
    IcMatrixService,
    EntryExecutorService,
    FailureSwingEntryService,
    IcMatrixLupaService,
    IcMatrixLupaMBService,
    IcMatrixTriggerService,
    IcMatrixExecutorService,
    PeakMemoryService,
    BtcMomentumService,
  ],
  exports: [
    IcMatrixService,
    EntryExecutorService,
    IcMatrixExecutorService,
    PeakMemoryService,
  ],
})
export class IcMatrixModule {}
