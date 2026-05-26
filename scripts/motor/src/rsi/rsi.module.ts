import { Module } from '@nestjs/common';
import { RsiService } from './rsi.service';

@Module({
  providers: [RsiService],
  exports: [RsiService],
})
export class RsiModule {}
