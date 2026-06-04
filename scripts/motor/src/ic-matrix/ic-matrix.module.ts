/**
 * ic-matrix.module.ts
 *
 * Módulo NestJS del IC Matrix Scanner + Entry Executor.
 * Importar en AppModule para activar el scanner.
 */

import { Module } from '@nestjs/common';
import { IcMatrixService } from './ic-matrix.service';
import { EntryExecutorService } from './entry-executor/entry-executor.service';
import { FetcherModule } from '../fetcher/fetcher.module';
import { ColibriModule } from '../colibri/colibri.module';

@Module({
  imports: [FetcherModule, ColibriModule],
  providers: [IcMatrixService, EntryExecutorService],
  exports: [IcMatrixService, EntryExecutorService],
})
export class IcMatrixModule {}
