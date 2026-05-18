import { Module } from '@nestjs/common';
import { ExecutorService } from './executor.service';
import { PriceModule } from '../price/price.module';

@Module({
  imports: [PriceModule],
  providers: [ExecutorService],
  exports: [ExecutorService, PriceModule],
})
export class ExecutorModule {}
