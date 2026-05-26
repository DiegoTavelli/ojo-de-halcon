/**
 * EntryFilterModule — Filtros pre-entrada de Colibrí.
 *
 * Para ACTIVAR un filtro:   agregar su instancia al array de ENTRY_FILTERS_TOKEN.
 * Para DESACTIVAR un filtro: comentar la línea correspondiente.
 * Para agregar un filtro nuevo: implementar IEntryFilter e incluirlo aquí.
 *
 * Los filtros corren en orden: el primer ABORT corta la cadena.
 *
 * Cadena activa:
 *   1. RsiPatternFilter  — failure swing 15m peaked+declining con stale detection
 */
import { Module } from '@nestjs/common';
import { EntryFilterService } from './entry-filter.service';
import { RsiPatternFilter } from './rsi-pattern.filter';
import { ENTRY_FILTERS_TOKEN } from './entry-filter.interface';
import { RsiModule } from '../../rsi/rsi.module';

@Module({
  imports: [RsiModule],
  providers: [
    RsiPatternFilter,
    {
      provide: ENTRY_FILTERS_TOKEN,
      useFactory: (rsiPattern: RsiPatternFilter) => [rsiPattern],
      inject: [RsiPatternFilter],
    },
    EntryFilterService,
  ],
  exports: [EntryFilterService, RsiPatternFilter],
})
export class EntryFilterModule {}
