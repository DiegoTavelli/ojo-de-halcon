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
  result:     'TP' | 'SL' | 'LOCK' | 'OPEN';
  bars:       number;      // barras hasta resolución (o MAX_BARS si OPEN)
  entryPrice: number;
  slPrice:    number;
  tpPrice:    number;
  slDistPct:  number;      // % distancia SL desde entry
  exitPct:    number;      // fracción del TP ganada/perdida (+1.0=TP, -1.0=SL, 0.7=LOCK)
}

export interface SimulatorConfig {
  atrMult?:            number;  // multiplier sobre ATR_4h para el SL offset (default 0.20)
  rrRatio?:            number;  // R:R ratio — TP = slDist × ratio (default 1.0 = simétrico)
  maxBars?:            number;  // cap de barras para OPEN (default 192 = 48h)
  lockTriggerFrac?:    number;  // fracción del dist que activa lock (default: sin lock)
  lockFloorFrac?:      number;  // fracción del dist donde queda SL tras lock (default 0.70)
}

// ─── Simulador ────────────────────────────────────────────────────────────────

export function simulateTrade(
  signal:   RawSignal,
  bars15m:  Candle[],
  config:   SimulatorConfig = {},
  /**
   * Override de precio de entrada — usado por el causal trigger (1m) cuando
   * la entrada real ocurrió intra-vela (CIMA: checkCimaGate; M1A: primer tick
   * limpio). Si se omite, se usa el cierre de bars15m[entryIdx] (aproximación
   * 15m, válida solo si no hay simulación de Trigger 1m disponible).
   */
  entryOverridePrice?: number,
): SimResult {
  const { atrMult = 0.05, rrRatio = 1.2, maxBars = 192, lockTriggerFrac, lockFloorFrac = 0.70 } = config;
  const { m1Idx, entryIdx, dir, ctx4h } = signal;

  // Entry = cierre de la vela donde la señal se confirma realmente (entryIdx).
  // VAV: entryIdx = m1Idx+1 (drop directo, 1 vela). ANCHOR: entryIdx puede ser
  // m1Idx+2 o m1Idx+3 (drop acumulado) — usar m1Idx+1 ahí sería look-ahead:
  // entraría con un precio de una vela anterior a la confirmación real del FIRED.
  // SL extreme sigue usando el pico estructural (m1Idx) — ese nivel sí es válido
  // de usar retroactivamente porque es geometría de precio, no una decisión causal.
  const triggerIdx = entryIdx;
  if (triggerIdx >= bars15m.length) {
    return { result: 'OPEN', bars: 0, entryPrice: 0, slPrice: 0, tpPrice: 0, slDistPct: 0, exitPct: 0 };
  }

  const peakBar   = bars15m[m1Idx];
  const entryBar  = bars15m[triggerIdx];
  const entry     = entryOverridePrice ?? entryBar.c;
  const m1Extreme = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist    = Math.abs(m1Extreme - entry) + ctx4h.atr * atrMult;

  if (slDist <= 0) {
    return { result: 'OPEN', bars: 0, entryPrice: entry, slPrice: entry, tpPrice: entry, slDistPct: 0, exitPct: 0 };
  }

  const slBase    = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - slDist * rrRatio : entry + slDist * rrRatio;
  const tpDist    = Math.abs(tpPrice - entry);
  const slDistPct = slDist / entry * 100;

  let currentSL = slBase;
  let lockSent  = false;

  for (let k = 1; k <= maxBars && triggerIdx + k < bars15m.length; k++) {
    const b = bars15m[triggerIdx + k];

    // 1. Verificar SL/TP con el SL actual (ANTES de activar el lock en este bar)
    if (dir === 'SHORT') {
      if (b.h >= currentSL) {
        const exitPct = (entry - currentSL) / tpDist;
        const result  = lockSent && exitPct > 0.05 ? 'LOCK' : 'SL';
        return { result, bars: k, entryPrice: entry, slPrice: currentSL, tpPrice, slDistPct, exitPct: lockSent && exitPct > 0.05 ? exitPct : -1 };
      }
      if (b.l <= tpPrice) return { result: 'TP', bars: k, entryPrice: entry, slPrice: currentSL, tpPrice, slDistPct, exitPct: rrRatio };
    } else {
      if (b.l <= currentSL) {
        const exitPct = (currentSL - entry) / tpDist;
        const result  = lockSent && exitPct > 0.05 ? 'LOCK' : 'SL';
        return { result, bars: k, entryPrice: entry, slPrice: currentSL, tpPrice, slDistPct, exitPct: lockSent && exitPct > 0.05 ? exitPct : -1 };
      }
      if (b.h >= tpPrice) return { result: 'TP', bars: k, entryPrice: entry, slPrice: currentSL, tpPrice, slDistPct, exitPct: rrRatio };
    }

    // 2. Activar lock al cierre del bar — aplica desde el PRÓXIMO bar
    if (lockTriggerFrac != null && !lockSent) {
      const best     = dir === 'SHORT' ? b.l : b.h;
      const progress = dir === 'SHORT' ? (entry - best) / tpDist : (best - entry) / tpDist;
      if (progress >= lockTriggerFrac) {
        const lockSL = dir === 'SHORT' ? entry - tpDist * lockFloorFrac : entry + tpDist * lockFloorFrac;
        if (dir === 'SHORT' && lockSL < currentSL) currentSL = lockSL;
        if (dir === 'LONG'  && lockSL > currentSL) currentSL = lockSL;
        lockSent = true;
      }
    }
  }

  return { result: 'OPEN', bars: maxBars, entryPrice: entry, slPrice: currentSL, tpPrice, slDistPct, exitPct: 0 };
}
