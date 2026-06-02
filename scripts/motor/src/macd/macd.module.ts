import { Module } from '@nestjs/common';
import { MacdController } from './macd.controller';
import { MacdService } from './macd.service';

@Module({
  controllers: [MacdController],
  providers: [MacdService],
  exports: [MacdService],
})
export class MacdModule {}
