import { Module } from '@nestjs/common';
import { SqueezeController } from './squeeze.controller';
import { SqueezeService } from './squeeze.service';

@Module({
  controllers: [SqueezeController],
  providers: [SqueezeService],
  exports: [SqueezeService],
})
export class SqueezeModule {}
