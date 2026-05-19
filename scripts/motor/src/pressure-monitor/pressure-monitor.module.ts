import { Module } from '@nestjs/common';
import { PressureMonitorService } from './pressure-monitor.service';

@Module({
  providers: [PressureMonitorService],
  exports: [PressureMonitorService],
})
export class PressureMonitorModule {}
