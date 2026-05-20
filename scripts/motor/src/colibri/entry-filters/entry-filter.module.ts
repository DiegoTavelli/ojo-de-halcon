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
// import { RsiDirectionFilter } from './rsi-direction.filter';  // ← DESACTIVADO: net-negativo en AVAX, pendiente revisión
import { ENTRY_FILTERS_TOKEN } from './entry-filter.interface';

@Module({
  providers: [
    BtcMomentumFilter,
    MicroMomentumFilter,
    // RsiDirectionFilter,  // ← DESACTIVADO
    {
      provide: ENTRY_FILTERS_TOKEN,
      useFactory: (
        btcMomentum: BtcMomentumFilter,
        microMomentum: MicroMomentumFilter,
        // rsiDirection: RsiDirectionFilter,
      ) => [
        btcMomentum, // 1° — veto macro antes de evaluar microestructura
        microMomentum, // 2° — confirmación 1m
        // rsiDirection,  // ← DESACTIVADO
      ],
      inject: [
        BtcMomentumFilter,
        MicroMomentumFilter,
        // RsiDirectionFilter,
      ],
    },
    EntryFilterService,
  ],
  exports: [EntryFilterService],
})
export class EntryFilterModule {}
