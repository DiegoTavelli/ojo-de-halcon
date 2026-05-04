import { Module } from '@nestjs/common';
import { BinanceGatewayController } from './binance-gateway.controller';
import { ExecutorModule } from '../executor/executor.module';
import { AlertModule } from '../alert/alert.module';

@Module({
  imports: [ExecutorModule, AlertModule],
  controllers: [BinanceGatewayController],
})
export class BinanceGatewayModule {}
