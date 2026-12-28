/**
 * trigger-1m/framework/trigger-sim.ts
 *
 * Núcleo del framework de simulación del Trigger 1m.
 *
 * Dado una señal 15m detectada (CIMA o M1A) y velas 1m reales,
 * simula el comportamiento del trigger tick a tick dentro de la ventana
 * que va desde el cierre de la vela del drop hasta el cierre de la
 * siguiente vela 15m.
 *
 * RSI fresco: se calcula igual que producción — closes 15m cerradas hasta
 * la señal + close 1m actual como proxy de la vela 15m abierta.
 *
 * NO modifica: SL, TP, capital, sizing — esos los determina el framework 15m.
 * Solo responde: ¿el trigger habría entrado, cancelado, o vencido?
 */

import { calcWilderRsi } from '../../framework/indicators';
import type { Candle }   from '../../framework/indicators';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type TriggerDecision =
  | { type: 'ENTER';     entryPrice: number; entryTs: number; minutesWaited: number }
  | { type: 'CANCELLED'; reason: 'RSI_ABOVE_PIVOT'; rsiAtCancel: number; minutesWaited: number }
  | { type: 'MISS';      reason: 'TIMEOUT' | 'NO_1M_DATA'; minutesWaited: number };

export interface TriggerSimConfig {
  /** pp por encima del pivot que cancela la señal (default: 0.5pp) */
  cancelTolerance?: number;
  /** pp por debajo del pivot necesarios para dar entrada (default: 0.0 = cualquier lectura ≤ pivot) */
  entryBuffer?: number;
  /** Minutos mínimos de espera antes de poder entrar (default: 0) */
  minWaitMinutes?: number;
  /** Minutos máximos antes de cancelar por timeout (default: 15 = una vela 15m) */
  timeoutMinutes?: number;
}

/**
 * Simula el trigger para una señal dada.
 *
 * @param closes15mClosed  Closes de velas 15m cerradas HASTA el drop (inclusive) — array de n valores
 * @param pivotRsi         RSI de la vela del drop (el nivel de referencia)
 * @param dir              Dirección del trade
 * @param b1m              Velas 1m dentro de la ventana del trigger (ya filtradas por timestamp)
 * @param config           Parámetros del gate
 */
export function simulateTrigger(
  closes15mClosed: number[],
  pivotRsi:        number,
  dir:             'SHORT' | 'LONG',
  b1m:             Candle[],
  config:          TriggerSimConfig = {},
): TriggerDecision {
  const {
    cancelTolerance = 0.5,
    entryBuffer     = 0.0,
    minWaitMinutes  = 0,
    timeoutMinutes  = 15,
  } = config;

  if (b1m.length === 0) {
    return { type: 'MISS', reason: 'NO_1M_DATA', minutesWaited: 0 };
  }

  const cancelLevel = pivotRsi + cancelTolerance;   // SHORT: RSI sube sobre esto → cancel
  const entryLevel  = pivotRsi - entryBuffer;        // SHORT: RSI baja bajo esto → enter

  for (let i = 0; i < b1m.length; i++) {
    const bar           = b1m[i];
    const minutesWaited = i + 1;

    if (minutesWaited > timeoutMinutes) {
      return { type: 'MISS', reason: 'TIMEOUT', minutesWaited: timeoutMinutes };
    }

    // RSI fresco: 15m cerradas + close 1m actual como proxy de vela abierta
    const freshCloses = [...closes15mClosed, bar.c];
    const freshRsiArr = calcWilderRsi(freshCloses, 14);
    const freshRsi    = freshRsiArr[freshRsiArr.length - 1];
    if (isNaN(freshRsi)) continue;

    // SHORT: RSI sube sobre cancelLevel → precio recuperó, cancelar
    // LONG:  RSI baja bajo cancelLevel (= pivotRsi - cancelTolerance) → cancelar
    const cancelled = dir === 'SHORT'
      ? freshRsi > cancelLevel
      : freshRsi < (pivotRsi - cancelTolerance);

    if (cancelled) {
      return {
        type:          'CANCELLED',
        reason:        'RSI_ABOVE_PIVOT',
        rsiAtCancel:   freshRsi,
        minutesWaited,
      };
    }

    // Mínimo de espera antes de entrar
    if (minutesWaited < minWaitMinutes) continue;

    // SHORT: RSI bajo entryLevel → confirmó caída adicional → entrar
    // LONG:  RSI sobre entryLevel → confirmó subida adicional → entrar
    const canEnter = dir === 'SHORT'
      ? freshRsi <= entryLevel
      : freshRsi >= (pivotRsi + entryBuffer);

    if (canEnter) {
      return {
        type:         'ENTER',
        entryPrice:   bar.c,
        entryTs:      bar.ts,
        minutesWaited,
      };
    }
  }

  return { type: 'MISS', reason: 'TIMEOUT', minutesWaited: b1m.length };
}

/**
 * Filtra velas 1m dentro de la ventana del trigger.
 *
 * @param b1m       Array completo de velas 1m
 * @param fromTs    Timestamp (ms) de inicio — cierre de vela drop (15m)
 * @param toTs      Timestamp (ms) de fin — cierre de siguiente vela 15m
 */
export function slice1mWindow(b1m: Candle[], fromTs: number, toTs: number): Candle[] {
  // ts en b1m puede estar en segundos o ms — detectar
  const sample = b1m[0]?.ts ?? 0;
  const isMs   = sample > 1e12;
  return b1m.filter((c) => {
    const t = isMs ? c.ts : c.ts * 1000;
    return t > fromTs && t <= toTs;
  });
}
