import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  IEntryFilter,
  EntryFilterResult,
  EntryFilterContext,
} from './entry-filter.interface';
import { ENTRY_FILTERS_TOKEN } from './entry-filter.interface';

export interface Decline5mResult {
  confirmed: boolean;
  path: 'A' | 'B' | null; // A = 3 cerradas consecutivas, B = 2 cerradas + fresca >2pts
  rsi3: number; // c[-3] cerrada
  rsi2: number; // c[-2] cerrada
  rsi1: number; // c[-1] cerrada (última cerrada)
  rsiFresh: number; // vela fresca (formando)
  freshGap: number; // rsi1 - rsiFresh (SHORT) / rsiFresh - rsi1 (LONG) — cuánto cayó la fresca
  volRatio: number; // vol fresca / avg vol últimas 10 cerradas — >1.5 confirma flujo real
  bbPct5m: number; // posición en BB 20p: 0=lower band, 1=upper band — LONG quiere <0.3, SHORT >0.7
  btcRsi5m: number; // RSI 5m de BTC última vela cerrada — contexto macro
}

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

  /** Acelerador 5m: delega a RsiPatternFilter si está activo en la cadena. */
  async check5mDecline(
    symbol: string,
    direction: 'SHORT' | 'LONG',
  ): Promise<Decline5mResult> {
    for (const filter of this.filters) {
      if (
        'check5mDecline' in filter &&
        typeof (filter as any).check5mDecline === 'function'
      ) {
        const result = await (filter as any).check5mDecline(symbol, direction);
        return result as Decline5mResult;
      }
    }
    return {
      confirmed: false,
      path: null,
      rsi3: 0,
      rsi2: 0,
      rsi1: 0,
      rsiFresh: 0,
      freshGap: 0,
      volRatio: 0,
      bbPct5m: 0,
      btcRsi5m: 0,
    };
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
