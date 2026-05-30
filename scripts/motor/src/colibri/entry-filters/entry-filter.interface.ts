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
  /**
   * Cuando true, PULLBACK_FOUND no es suficiente — el filtro RSI exige PEAK2_FOUND.
   * Se activa cuando el SignalContext detecta recovery post-dump:
   *   oversoldPlateau=true  →  RSI 1h estuvo en zona baja, primera subida es rebote
   *   chochRecent1h=BULLISH →  estructura 1h cambió a alcista, SHORT es counter-trend
   */
  requirePeak2?: boolean;
  /** bid_vol / ask_vol del orderbook al momento de la señal original (<1 = más vendedores) */
  obRatio?: number;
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
