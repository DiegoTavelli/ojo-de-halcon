import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { SessionModule } from './session/session.module';
import { SignalModule } from './signal/signal.module';
import { FetcherModule } from './fetcher/fetcher.module';
import { TradesModule } from './trades/trades.module';
import { ExecutorModule } from './executor/executor.module';
import { MonitorModule } from './monitor/monitor.module';
import { NotifyModule } from './notify/notify.module';
// import { MantisModule } from './mantis/mantis.module'; // desactivado — bug -1102 BE en Halcón + foco en Colibrí
// import { HalconModule } from './halcon/halcon.module'; // desactivado — bug -1102 BE activo en producción
import { CapitalModule } from './capital/capital-state.module';
import { AlertModule } from './alert/alert.module';
import { BinanceGatewayModule } from './binance-gateway/binance-gateway.module';
import { ColibriGuardModule } from './colibri-guard/colibri-guard.module';
import { ColibriModule } from './colibri/colibri.module';
import { PriceModule } from './price/price.module';
import { SmcModule } from './smc/smc.module';
import { SignalContextModule } from './signal-context/signal-context.module';
// import { EmaScannerModule } from './ema-scanner/ema-scanner.module'; // reemplazado por ema-scanner-v2 (PM2 externo)
import { MacdModule } from './macd/macd.module';
import { SqueezeModule } from './squeeze/squeeze.module';
import { IcMatrixModule } from './ic-matrix/ic-matrix.module';
import { SmartGridModule } from './smart-grid/smart-grid.module';
import { BackupModule } from './backup/backup.module';

@Module({
  imports: [
    PriceModule,
    SessionModule,
    SignalModule,
    FetcherModule,
    TradesModule,
    ExecutorModule,
    MonitorModule,
    NotifyModule,
    // MantisModule,  // desactivado
    CapitalModule,
    AlertModule,
    BinanceGatewayModule,
    ColibriGuardModule,
    ColibriModule,
    // HalconModule,  // desactivado
    SmcModule,
    SignalContextModule,
    // EmaScannerModule,  // reemplazado por ema-scanner-v2 (PM2 externo)
    MacdModule,
    SqueezeModule,
    IcMatrixModule,
    // SmartGridModule,  // desactivado — IC Matrix $100 mode
    BackupModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
