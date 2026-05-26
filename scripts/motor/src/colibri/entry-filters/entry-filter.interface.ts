// Contrato que implementa cada filtro pre-entrada de Colibrí.
// Para agregar un filtro: implementar esta interface y agregarlo en entry-filter.module.ts.
// Para desactivar un filtro: comentarlo en el array de providers del módulo.

import type { SmcContext } from '../colibri.config';

export interface EntryFilterResult {
  pass: boolean;
  tag: 'PASS' | 'ABORT';
  reason?: string;
  meta?: Record<string, unknown>;
}

export interface EntryFilterContext {
  score?: number;
  threshold?: number;
  signalPrice?: number;
  originalSignalPrice?: number;
  tpPrice?: number;
  smcContext?: SmcContext;
}

export interface IEntryFilter {
  readonly name: string;
  evaluate(
    symbol: string,
    direction: 'SHORT' | 'LONG',
    ctx?: EntryFilterContext,
  ): Promise<EntryFilterResult>;
}

export const ENTRY_FILTERS_TOKEN = 'ENTRY_FILTERS';
