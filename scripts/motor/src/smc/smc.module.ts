import { Module } from '@nestjs/common';
import { SmcService } from './smc.service';
import { SmcController } from './smc.controller';

@Module({
  providers: [SmcService],
  controllers: [SmcController],
  exports: [SmcService],
})
export class SmcModule {}
