/**
 * EntryFilterModule — Filtros pre-entrada de Colibrí.
 *
 * Para ACTIVAR un filtro:   agregar su instancia al array de ENTRY_FILTERS_TOKEN.
 * Para DESACTIVAR un filtro: comentar la línea correspondiente.
 * Para agregar un filtro nuevo: implementar IEntryFilter e incluirlo aquí.
 *
 * Los filtros corren en orden: el primer ABORT corta la cadena.
 */
import { Module } from '@nestjs/common';
import { EntryFilterService } from './entry-filter.service';
import { MicroMomentumFilter } from './micro-momentum.filter';
import { BtcMomentumFilter } from './btc-momentum.filter';
import { RsiPatternFilter } from './rsi-pattern.filter';
import { ENTRY_FILTERS_TOKEN } from './entry-filter.interface';

@Module({
  providers: [
    BtcMomentumFilter,
    MicroMomentumFilter,
    RsiPatternFilter,
    {
      provide: ENTRY_FILTERS_TOKEN,
      useFactory: (
        btcMomentum: BtcMomentumFilter,
        microMomentum: MicroMomentumFilter,
        rsiPattern: RsiPatternFilter,
      ) => [
        btcMomentum, // 1° — veto macro antes de evaluar microestructura
        rsiPattern, // 2° — patrón RSI 15m: peaked+declining o troughed+rising
        microMomentum, // 3° — confirmación 1m (último gate antes de entrar)
      ],
      inject: [BtcMomentumFilter, MicroMomentumFilter, RsiPatternFilter],
    },
    EntryFilterService,
  ],
  exports: [EntryFilterService],
})
export class EntryFilterModule {}
