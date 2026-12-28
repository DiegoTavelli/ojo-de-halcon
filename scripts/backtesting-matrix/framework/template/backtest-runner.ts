/**
 * framework/template/backtest-runner.ts
 *
 * Template configurable para correr backtests de IC Matrix.
 *
 * Uso:
 *   1. Definir LayerConfig con los filtros que querés activar.
 *   2. Llamar runBacktest() con los datos ya cargados.
 *   3. El resultado incluye señales resueltas con features y flags.
 *
 * El template NO fetchea datos — eso es responsabilidad del test runner.
 * El template NO imprime — el test runner decide el formato.
 */

import type { Candle, ImpulseState } from '../indicators/index';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../indicators/index';
import type { BarContext4h, BarContext1h } from '../data/context-builder';
import { scanSignals, type RawSignal } from '../engine/signal-scanner';
import { extractFeatures, type SignalFeatures } from '../engine/feature-extractor';
import { simulateTrade, type SimResult, type SimulatorConfig } from '../engine/trade-simulator';

// ─── Configuración de capas ───────────────────────────────────────────────────

export interface LayerConfig {
  /** Capa 0: S1_4h debe matchear la dirección */
  c0:          boolean;
  /** H3 veto: descartar señales en la hora 3 de la ventana 4h */
  h3Veto:      boolean;
  /** RSI ≥65 (SHORT) / ≤35 (LONG) en la vela M1 */
  rsiStrong:   boolean;
  /** Fresh Gate: 2+ velas 1h consecutivas con S1 opuesto */
  freshGate:   boolean;
  /** Score mínimo de Lupa (0-8). 0 = sin filtro de score */
  scoreMin:    number;
  /** Capturar features del M1 (habilitar análisis de features) */
  captureFeatures: boolean;
}

export const LAYERS_ALL: LayerConfig = {
  c0: true, h3Veto: true, rsiStrong: true, freshGate: true,
  scoreMin: 0, captureFeatures: true,
};

export const LAYERS_NONE: LayerConfig = {
  c0: false, h3Veto: false, rsiStrong: false, freshGate: false,
  scoreMin: 0, captureFeatures: false,
};

// ─── Tipos de resultado ───────────────────────────────────────────────────────

export interface TradeRecord {
  ts:       number;
  dir:      'SHORT' | 'LONG';
  result:   'TP' | 'SL' | 'OPEN';
  bars:     number;
  signal:   RawSignal;
  sim:      SimResult;
  features: SignalFeatures | null;
}

export interface BacktestResult {
  period:   { from: number; to: number };
  config:   LayerConfig;
  trades:   TradeRecord[];   // todos (incluyendo OPEN)
  resolved: TradeRecord[];   // solo TP + SL
  skipped: {
    noCtx:     number;   // sin contexto 4h/1h
    noC0:      number;   // no pasa Capa 0
    noH3:      number;   // bloqueado por H3
    noRsi:     number;   // RSI no ≥65/≤35
    noFg:      number;   // Fresh Gate bloqueado
    noScore:   number;   // score < min
    noFeature: number;   // extractFeatures devolvió null
  };
}

// ─── Runner ───────────────────────────────────────────────────────────────────

export function runBacktest(
  bars15m:    Candle[],
  bars4h:     Candle[],
  map4h:      Map<number, BarContext4h>,
  map1h:      Map<number, BarContext1h>,
  from:       number,
  to:         number,
  layerConfig: LayerConfig,
  simConfig:  SimulatorConfig = {},
): BacktestResult {
  // El scanner devuelve TODAS las señales con sus flags — sin filtrar
  const allSignals = scanSignals(bars15m, map4h, map1h, { from, to });

  // Precalcular indicadores 15m y 4h una sola vez
  const closes15m  = bars15m.map((b) => b.c);
  const rsi15m     = calcWilderRsi(closes15m);
  const bb15m      = calcBB(closes15m);

  // Para feature extractor: ATR ratio y S1 como arrays paralelos a bars4h
  const atr4hArr     = Array.from(map4h.values()).map((c) => c.atr);
  const atrRatio4h   = calcAtrRatio(atr4hArr);
  const bars4hTs     = bars4h.map((b) => b.ts);
  const s1Arr4h      = bars4h.map((b) => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

  const trades: TradeRecord[] = [];
  const skipped = { noCtx: 0, noC0: 0, noH3: 0, noRsi: 0, noFg: 0, noScore: 0, noFeature: 0 };

  for (const sig of allSignals) {
    // El scanner ya verificó que ctx4h y ctx1h existen
    // Aplicar capas según config
    if (layerConfig.c0       && !sig.c0Ok)      { skipped.noC0++;  continue; }
    if (layerConfig.h3Veto   && !sig.h3Ok)       { skipped.noH3++;  continue; }
    if (layerConfig.rsiStrong && !sig.rsiStrong)  { skipped.noRsi++; continue; }
    if (layerConfig.freshGate && !sig.fgOk)       { skipped.noFg++;  continue; }
    if (sig.score < layerConfig.scoreMin)          { skipped.noScore++; continue; }

    // Simulación
    const sim = simulateTrade(sig, bars15m, simConfig);

    // Features (opcionales)
    let features: SignalFeatures | null = null;
    if (layerConfig.captureFeatures) {
      features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (features === null) { skipped.noFeature++; continue; }
    }

    const record: TradeRecord = {
      ts:    sig.ts,
      dir:   sig.dir,
      result: sim.result,
      bars:  sim.bars,
      signal: sig,
      sim,
      features,
    };
    trades.push(record);
  }

  const resolved = trades.filter((t) => t.result !== 'OPEN') as TradeRecord[];

  return {
    period: { from, to },
    config: layerConfig,
    trades,
    resolved,
    skipped,
  };
}

// ─── Stats rápido sobre un resultado ─────────────────────────────────────────

export function quickStats(result: BacktestResult, leverage = 5): {
  n: number; wr: number; pnl: number; openPct: number;
} {
  const { resolved, trades } = result;
  const n    = resolved.length;
  const wins = resolved.filter((t) => t.result === 'TP').length;
  const wr   = n > 0 ? wins / n * 100 : 0;
  const pnl  = n > 0 ? ((wins * 1.5 - (n - wins)) * leverage) : 0;
  const openPct = trades.length > 0 ? (trades.length - n) / trades.length * 100 : 0;
  return { n, wr, pnl, openPct };
}
