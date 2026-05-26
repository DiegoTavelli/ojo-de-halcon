/**
 * EntryFilterModule — Filtros pre-entrada de Colibrí.
 *
 * Para ACTIVAR un filtro:   agregar su instancia al array de ENTRY_FILTERS_TOKEN.
 * Para DESACTIVAR un filtro: comentar la línea correspondiente.
 * Para agregar un filtro nuevo: implementar IEntryFilter e incluirlo aquí.
 *
 * Los filtros corren en orden: el primer ABORT corta la cadena.
 *
 * BtcMomentumFilter — REMOVIDO: el RSI del propio par en 15m ya incorpora
 * el contexto macro de BTC. Si BTC empuja el par, peaked+declining no se cumple.
 *
 * MicroMomentumFilter — DESACTIVADO temporalmente: pendiente validación con
 * 50+ trades reales para medir tasa de falsos negativos en mean-reversion.
 */
import { Module } from '@nestjs/common';
import { EntryFilterService } from './entry-filter.service';
import { MicroMomentumFilter } from './micro-momentum.filter';
import { RsiPatternFilter } from './rsi-pattern.filter';
import { ENTRY_FILTERS_TOKEN } from './entry-filter.interface';
import { RsiModule } from '../../rsi/rsi.module';

@Module({
  imports: [RsiModule],
  providers: [
    MicroMomentumFilter, // instanciado pero no inyectado en la cadena activa
    RsiPatternFilter,
    {
      provide: ENTRY_FILTERS_TOKEN,
      useFactory: (rsiPattern: RsiPatternFilter) => [
        rsiPattern, // único gate activo: peaked+declining con auto-invalidation por stale
      ],
      inject: [RsiPatternFilter],
    },
    EntryFilterService,
  ],
  exports: [EntryFilterService, RsiPatternFilter],
})
export class EntryFilterModule {}
