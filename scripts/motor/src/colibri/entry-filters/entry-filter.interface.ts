// Contrato que implementa cada filtro pre-entrada de Colibrí.
// Para agregar un filtro: implementar esta interface y agregarlo en entry-filter.module.ts.
// Para desactivar un filtro: comentarlo en el array de providers del módulo.

export interface EntryFilterResult {
  pass: boolean;
  tag: 'PASS' | 'ABORT';
  reason?: string;
  meta?: Record<string, unknown>;
}

export interface EntryFilterContext {
  /** Score del filtro per-símbolo (para ajustes de threshold en modo SCORE). */
  score?: number;
  /** Threshold mínimo del filtro per-símbolo activo. */
  threshold?: number;
  /** Precio de la señal BB+SMC original — para veto de stale adverso. */
  signalPrice?: number;
  /** Precio del PRIMER toque BB de este ciclo — para veto de stale favorable (drift >1.5% en dirección). */
  originalSignalPrice?: number;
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
