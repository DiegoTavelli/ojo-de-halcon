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
  /**
   * Fuente de la señal: 'T1' | 'ET' | undefined (BB dual legacy).
   * T1 dispara en precio medio-banda (sqzEnd) — stale favorable no aplica.
   * ET dispara en toque de banda — stale favorable aplica igual que BB dual.
   */
  signalSource?: string;
  /** ID único de trazabilidad — fluye a peak2-quality y lpsy JSONL para correlacionar con el trade */
  tradeId?: string;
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

/**
 * Mecanismo de entrada detectado por RsiPatternFilter.
 *   M1_EARLY = Entrada anticipada: PEAK1_FOUND + Delta-RSI < -1.0 + live drop ≥ 5pts
 *              TP 0.6% / SL 0.7% / pressure dinámico. pendingSignal sigue vivo para M1/M2/M3.
 *   M1 = PULLBACK_FOUND directo (peak1 con sell pressure fuerte, 7pts drop en velas cerradas)
 *   M2 = Failure Swing (peak2 confirmado)
 *   M3 = LPSY — Last Point of Supply (Wyckoff Fase D, sin peak2 formal)
 */
export type MechanismTag = 'M1_EARLY' | 'M1' | 'M2' | 'M3';
