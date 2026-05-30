import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  IEntryFilter,
  EntryFilterResult,
  EntryFilterContext,
} from './entry-filter.interface';
import { ENTRY_FILTERS_TOKEN } from './entry-filter.interface';

export interface EntryEvaluation {
  pass: boolean;
  filterName?: string;
  reason?: string;
  meta?: Record<string, unknown>;
}

@Injectable()
export class EntryFilterService {
  private readonly logger = new Logger(EntryFilterService.name);

  constructor(
    @Inject(ENTRY_FILTERS_TOKEN)
    private readonly filters: IEntryFilter[],
  ) {}

  /**
   * Corre todos los filtros activos en orden.
   * Si alguno retorna ABORT → corta y devuelve pass=false.
   * Si todos pasan → pass=true.
   */
  async evaluate(
    symbol: string,
    direction: 'SHORT' | 'LONG',
    ctx?: EntryFilterContext,
  ): Promise<EntryEvaluation> {
    const accMeta: Record<string, unknown> = {};

    for (const filter of this.filters) {
      let result: EntryFilterResult;

      try {
        result = await filter.evaluate(symbol, direction, ctx);
      } catch (err) {
        // Un filtro que rompe no bloquea la entrada — se logea y se sigue
        this.logger.error(
          `[${symbol}] Filtro ${filter.name} lanzó error: ${(err as Error).message} — skipping`,
        );
        continue;
      }

      if (result.tag === 'ABORT') {
        return {
          pass: false,
          filterName: filter.name,
          reason: result.reason,
          meta: result.meta,
        };
      }

      if (result.meta) Object.assign(accMeta, result.meta);
    }

    return { pass: true, meta: Object.keys(accMeta).length ? accMeta : undefined };
  }

  /** Fuerza refresco del buffer 1m para un símbolo — útil en tests manuales. */
  async warmup(symbol: string): Promise<void> {
    for (const filter of this.filters) {
      if (
        'refreshSymbol' in filter &&
        typeof (filter as any).refreshSymbol === 'function'
      ) {
        await (filter as any).refreshSymbol(symbol);
      }
    }
  }
}
