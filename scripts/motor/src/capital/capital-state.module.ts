import { Module } from '@nestjs/common';
import { CapitalStateService } from './capital-state.service';

@Module({
  providers: [CapitalStateService],
  exports: [CapitalStateService],
})
export class CapitalModule {}
