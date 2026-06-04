/**
 * ic-matrix.module.ts
 */

import { Module, forwardRef } from '@nestjs/common';
import { IcMatrixService } from './ic-matrix.service';
import { EntryExecutorService } from './entry-executor/entry-executor.service';
import { LpsyEntryService } from './entry-executor/lpsy-entry.service';
import { FailureSwingEntryService } from './entry-executor/failure-swing-entry.service';
import { FetcherModule } from '../fetcher/fetcher.module';
import { ColibriModule } from '../colibri/colibri.module';

@Module({
  imports: [FetcherModule, forwardRef(() => ColibriModule)],
  providers: [
    IcMatrixService,
    EntryExecutorService,
    LpsyEntryService,
    FailureSwingEntryService,
  ],
  exports: [IcMatrixService, EntryExecutorService],
})
export class IcMatrixModule {}
