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
// import { RsiDirectionFilter } from './rsi-direction.filter';  // ← DESACTIVADO: net-negativo en AVAX, pendiente revisión
import { ENTRY_FILTERS_TOKEN } from './entry-filter.interface';

@Module({
  providers: [
    MicroMomentumFilter,
    // RsiDirectionFilter,  // ← DESACTIVADO
    // FuturoFiltro,  ← agregar acá para activar
    {
      provide: ENTRY_FILTERS_TOKEN,
      useFactory: (
        microMomentum: MicroMomentumFilter,
        // rsiDirection: RsiDirectionFilter,
        // futuroFiltro: FuturoFiltro,
      ) => [
        microMomentum,
        // rsiDirection,  // ← DESACTIVADO
        // futuroFiltro,  ← y acá para incluirlo en la cadena
      ],
      inject: [
        MicroMomentumFilter,
        // RsiDirectionFilter,  // ← DESACTIVADO
        // FuturoFiltro,
      ],
    },
    EntryFilterService,
  ],
  exports: [EntryFilterService],
})
export class EntryFilterModule {}
