/**
 * framework/engine/trigger-sim.ts
 *
 * Réplica causal del Trigger 1m de producción (ic-matrix-trigger.service.ts).
 * Punto único de verdad — cualquier test que necesite timing de entrada real
 * (no el cierre de la vela 15m de confirmación) debe usar estas funciones.
 *
 * CIMA  → checkCimaGate productivo: cancelTolerance=2.5pp, entryBuffer=0.5pp
 *         sobre pivotRsi = RSI de la vela de confirmación (sig.m1Rsi).
 * M1A   → "entra al primer tick limpio de c1" (sin PRICE_BREACH_M1H). Producción
 *         no aplica buffer/cancel de RSI en M1A — solo invalidación de precio.
 *
 * Ventana: desde el cierre de la vela de confirmación (entryIdx) hasta el
 * cierre de la siguiente vela 15m — igual que producción (timeoutAt = próximo
 * cierre de 15m). TIMEOUT_CONTINUE (c2/c3) NO se modela: producción documenta
 * que la entrada directa ya representa el baseline de la señal (ver comentario
 * en ic-matrix-trigger.service.ts líneas 16-19).
 */

import { calcWilderRsi } from '../indicators/index';
import type { Candle }   from '../indicators/index';

export type TriggerOutcome =
  | { type: 'ENTER';     entryPrice: number; entryTs: number }
  | { type: 'CANCELLED' }
  | { type: 'TIMEOUT' };

export function simulateCimaTrigger(
  dir:              'SHORT' | 'LONG',
  pivotRsi:         number,
  closes15mClosed:  number[],
  b1m:              Candle[],
  cancelTolerance = 2.5,
  entryBuffer     = 0.5,
): TriggerOutcome {
  for (const bar of b1m) {
    const freshCloses = [...closes15mClosed, bar.c];
    const freshRsiArr = calcWilderRsi(freshCloses, 14);
    const freshRsi     = freshRsiArr[freshRsiArr.length - 1];
    if (isNaN(freshRsi)) continue;

    const cancelled = dir === 'SHORT'
      ? freshRsi > pivotRsi + cancelTolerance
      : freshRsi < pivotRsi - cancelTolerance;
    if (cancelled) return { type: 'CANCELLED' };

    const confirmed = dir === 'SHORT'
      ? freshRsi <= pivotRsi - entryBuffer
      : freshRsi >= pivotRsi + entryBuffer;
    if (confirmed) return { type: 'ENTER', entryPrice: bar.c, entryTs: bar.ts };
  }
  return { type: 'TIMEOUT' };
}

export function simulateM1ATrigger(
  dir:     'SHORT' | 'LONG',
  m1High:  number,
  b1m:     Candle[],
): TriggerOutcome {
  for (const bar of b1m) {
    const breach = dir === 'SHORT' ? bar.h >= m1High : bar.l <= m1High;
    if (breach) return { type: 'CANCELLED' };
    return { type: 'ENTER', entryPrice: bar.c, entryTs: bar.ts };
  }
  return { type: 'TIMEOUT' };
}

/** Velas 1m estrictamente dentro de (fromTs, toTs] — ts en ms. */
export function slice1mWindow(b1m: Candle[], fromTs: number, toTs: number): Candle[] {
  const sample = b1m[0]?.ts ?? 0;
  const isMs   = sample > 1e12;
  return b1m.filter((c) => {
    const t = isMs ? c.ts : c.ts * 1000;
    return t > fromTs && t <= toTs;
  });
}
