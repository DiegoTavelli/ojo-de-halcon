/**
 * framework/engine/trade-simulator.ts
 *
 * Simula el resultado (TP / SL / OPEN) de una señal M1.
 * Entry = cierre de la vela M1, idéntico al productivo.
 * SL = extremo de la vela M1 + ATR_4h × mult.
 * TP = simétrico (R:R 1:1 por default).
 */

import type { Candle } from '../indicators/index';
import type { RawSignal } from './signal-scanner';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface SimResult {
  result: 'TP' | 'SL' | 'OPEN';
  bars:   number;   // barras hasta resolución (o MAX_BARS si OPEN)
  entryPrice: number;
  slPrice:    number;
  tpPrice:    number;
  slDistPct:  number;  // % distancia SL desde entry
}

export interface SimulatorConfig {
  atrMult?: number;   // multiplier sobre ATR_4h para el SL offset (default 0.20)
  rrRatio?: number;   // R:R ratio — TP = slDist × ratio (default 1.0 = simétrico)
  maxBars?: number;   // cap de barras para OPEN (default 192 = 48h)
}

// ─── Simulador ────────────────────────────────────────────────────────────────

export function simulateTrade(
  signal:   RawSignal,
  bars15m:  Candle[],
  config:   SimulatorConfig = {},
): SimResult {
  const { atrMult = 0.20, rrRatio = 1.0, maxBars = 192 } = config;
  const { m1Idx, dir, ctx4h } = signal;

  const bar       = bars15m[m1Idx];
  const entry     = bar.c;                                          // entry = M1 close
  const m1Extreme = dir === 'SHORT' ? bar.h : bar.l;               // extremo del pico
  const slDist    = Math.abs(m1Extreme - entry) + ctx4h.atr * atrMult;

  if (slDist <= 0) {
    return { result: 'OPEN', bars: 0, entryPrice: entry, slPrice: entry, tpPrice: entry, slDistPct: 0 };
  }

  const slPrice = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice = dir === 'SHORT' ? entry - slDist * rrRatio : entry + slDist * rrRatio;
  const slDistPct = slDist / entry * 100;

  for (let k = 1; k <= maxBars && m1Idx + k < bars15m.length; k++) {
    const b = bars15m[m1Idx + k];
    if (dir === 'SHORT') {
      if (b.h >= slPrice) return { result: 'SL', bars: k, entryPrice: entry, slPrice, tpPrice, slDistPct };
      if (b.l <= tpPrice) return { result: 'TP', bars: k, entryPrice: entry, slPrice, tpPrice, slDistPct };
    } else {
      if (b.l <= slPrice) return { result: 'SL', bars: k, entryPrice: entry, slPrice, tpPrice, slDistPct };
      if (b.h >= tpPrice) return { result: 'TP', bars: k, entryPrice: entry, slPrice, tpPrice, slDistPct };
    }
  }

  return { result: 'OPEN', bars: maxBars, entryPrice: entry, slPrice, tpPrice, slDistPct };
}
