/**
 * framework/engine/m1m2-simulator.ts
 *
 * Emula la máquina de estados productiva de FailureSwingEntryService
 * barra a barra sobre datos 15m históricos.
 *
 * Flujo real del motor productivo:
 *   M1 detectado (RSI ≥60 y declinando)
 *     ├─ score ≥4 → Ruta M1 AGRESIVA: Trigger 1m toma el control
 *     │               (aproximado en backtest: entry en cierre de M1)
 *     └─ score <4 → Ruta M2 CONFIRMADA:
 *           WAITING_PULLBACK  → RSI cae ≥5pp desde M1
 *           WAITING_M2        → RSI sube pero < M1 (si supera M1 → reset + counter)
 *           WAITING_BREAK     → precio rompe nivel del pullback → ENTRADA
 *
 * Ventana máxima: MAX_BARS_WINDOW barras 15m (~10h). Si expira → EXPIRED.
 *
 * Responde las preguntas clave:
 *   - ¿Cuántas señales tomaron M1 vs M2 vs expiraron?
 *   - ¿Cuántas veces M2 superó M1 antes de confirmar (resets)?
 *   - ¿Cuántas barras tardó M1→entrada en cada ruta?
 *   - ¿WR difiere entre rutas?
 */

import type { Candle } from '../indicators/index';
import type { RawSignal } from './signal-scanner';
import { simulateTrade, type SimResult, type SimulatorConfig } from './trade-simulator';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type M1M2Route = 'M1_AGGRESSIVE' | 'M2_CONFIRMED' | 'EXPIRED';

export interface M1M2Record {
  // Identidad
  ts:       number;
  dir:      'SHORT' | 'LONG';
  signal:   RawSignal;

  // Ruta y Lupa
  route:      M1M2Route;
  lupaScore:  number;         // score v1 productivo en el momento de M1

  // M1
  m1BarIdx:   number;
  m1Rsi:      number;
  m1Price:    number;         // close de la barra M1
  m1Extreme:  number;         // high (SHORT) o low (LONG) de la barra M1

  // Secuencia M2 (solo si route === M2_CONFIRMED)
  m2BarsToEntry:   number;    // barras 15m desde M1 hasta la entrada M2
  m2ResetCount:    number;    // veces que M2 superó M1 y se actualizó
  pullbackRsi:     number;    // RSI en el pullback
  pullbackPrice:   number;    // precio en el pullback (nivel que tiene que romper)
  m2Rsi:           number;    // RSI cuando se confirmó M2 (second peak)

  // Entrada real
  entryBarIdx:  number;
  entryPrice:   number;

  // Resultado del trade (simulado desde la entrada real)
  sim: SimResult;
}

// ─── Constantes ───────────────────────────────────────────────────────────────

/** Ventana máxima de espera para M2 desde M1 (40 barras × 15m = 10h) */
const MAX_BARS_WINDOW = 40;

/** Pullback mínimo en puntos RSI para considerar que hubo retroceso */
const PULLBACK_MIN_PTS = 5;

// ─── Simulador M1/M2 ─────────────────────────────────────────────────────────

export function simulateM1M2(
  signal:    RawSignal,
  bars15m:   Candle[],
  rsi15m:    number[],
  simConfig: SimulatorConfig = {},
): M1M2Record {
  const { m1Idx: i, dir, m1Rsi, score } = signal;
  const m1Bar   = bars15m[i];
  const m1High  = dir === 'SHORT' ? m1Bar.h : m1Bar.l;

  // ── Ruta M1 AGRESIVA (score ≥ 4) ────────────────────────────────────────────
  // El Trigger 1m toma el control. En backtest aproximamos la entrada
  // al cierre de la barra M1 (misma lógica que trade-simulator actual).
  if (score >= 4) {
    const sim = simulateTrade(signal, bars15m, simConfig);
    return {
      ts:       signal.ts,
      dir,
      signal,
      route:    'M1_AGGRESSIVE',
      lupaScore: score,
      m1BarIdx:  i,
      m1Rsi,
      m1Price:   m1Bar.c,
      m1Extreme: m1High,
      m2BarsToEntry:  0,
      m2ResetCount:   0,
      pullbackRsi:    NaN,
      pullbackPrice:  NaN,
      m2Rsi:          NaN,
      entryBarIdx:    i,
      entryPrice:     m1Bar.c,
      sim,
    };
  }

  // ── Ruta M2 CONFIRMADA (score < 4) ──────────────────────────────────────────
  // Emulamos la máquina de estados barra a barra desde i+1.

  type Phase = 'WAITING_PULLBACK' | 'WAITING_M2' | 'WAITING_BREAK';

  let phase:         Phase   = 'WAITING_PULLBACK';
  let m1RsiCurrent           = m1Rsi;
  let m1ExtremeCurrent       = m1High;
  let pullbackRsi            = NaN;
  let pullbackPrice          = NaN;
  let m2Rsi                  = NaN;
  let resetCount             = 0;

  for (let j = i + 1; j < bars15m.length && (j - i) <= MAX_BARS_WINDOW; j++) {
    const rsi   = rsi15m[j];
    const bar   = bars15m[j];
    const price = bar.c;

    if (isNaN(rsi)) continue;

    // ── WAITING_PULLBACK ──
    if (phase === 'WAITING_PULLBACK') {
      const pulledBack = dir === 'SHORT'
        ? rsi < m1RsiCurrent - PULLBACK_MIN_PTS
        : rsi > m1RsiCurrent + PULLBACK_MIN_PTS;

      if (pulledBack) {
        pullbackRsi   = rsi;
        pullbackPrice = price;
        phase = 'WAITING_M2';
      }
      continue;
    }

    // ── WAITING_M2 ──
    if (phase === 'WAITING_M2') {
      // M2 superó M1 → actualizar M1 y reiniciar espera de pullback
      const exceededM1 = dir === 'SHORT' ? rsi >= m1RsiCurrent : rsi <= m1RsiCurrent;
      if (exceededM1) {
        m1RsiCurrent     = rsi;
        m1ExtremeCurrent = dir === 'SHORT' ? bar.h : bar.l;
        pullbackRsi      = NaN;
        pullbackPrice    = NaN;
        phase = 'WAITING_PULLBACK';
        resetCount++;
        continue;
      }

      // M2 declinando y por debajo de M1 pero por encima del pullback → confirmado
      const prevRsi   = rsi15m[j - 1];
      const declining = dir === 'SHORT' ? rsi < prevRsi : rsi > prevRsi;
      const inRange   = dir === 'SHORT'
        ? rsi < m1RsiCurrent && rsi >= pullbackRsi
        : rsi > m1RsiCurrent && rsi <= pullbackRsi;

      if (declining && inRange) {
        m2Rsi = rsi;
        phase = 'WAITING_BREAK';
      }
      continue;
    }

    // ── WAITING_BREAK ──
    if (phase === 'WAITING_BREAK') {
      // Si RSI vuelve a superar M1 → invalidar y reiniciar
      const invalidated = dir === 'SHORT' ? rsi >= m1RsiCurrent : rsi <= m1RsiCurrent;
      if (invalidated) {
        m1RsiCurrent     = rsi;
        m1ExtremeCurrent = dir === 'SHORT' ? bar.h : bar.l;
        pullbackRsi      = NaN;
        pullbackPrice    = NaN;
        m2Rsi            = NaN;
        phase = 'WAITING_PULLBACK';
        resetCount++;
        continue;
      }

      // Precio rompe nivel del pullback → ENTRADA M2
      const broke = dir === 'SHORT' ? price < pullbackPrice : price > pullbackPrice;
      if (broke) {
        // Simular trade desde este bar con el precio de entrada real
        const m2Signal: RawSignal = {
          ...signal,
          m1Idx:    j,           // el trade empieza aquí para el simulador
          m1Bar:    bar,
          m1Rsi:    m2Rsi,
          ts:       bar.ts,
        };
        const sim = simulateTrade(m2Signal, bars15m, simConfig);

        return {
          ts:       signal.ts,
          dir,
          signal,
          route:    'M2_CONFIRMED',
          lupaScore: score,
          m1BarIdx:  i,
          m1Rsi,
          m1Price:   m1Bar.c,
          m1Extreme: m1High,
          m2BarsToEntry:  j - i,
          m2ResetCount:   resetCount,
          pullbackRsi,
          pullbackPrice,
          m2Rsi,
          entryBarIdx:    j,
          entryPrice:     price,
          sim,
        };
      }
    }
  }

  // ── EXPIRED — ventana agotada sin entrada ────────────────────────────────────
  return {
    ts:       signal.ts,
    dir,
    signal,
    route:    'EXPIRED',
    lupaScore: score,
    m1BarIdx:  i,
    m1Rsi,
    m1Price:   m1Bar.c,
    m1Extreme: m1High,
    m2BarsToEntry:  -1,
    m2ResetCount:   resetCount,
    pullbackRsi,
    pullbackPrice,
    m2Rsi,
    entryBarIdx:    -1,
    entryPrice:     NaN,
    sim: { result: 'OPEN', bars: 0, entryPrice: NaN, slPrice: NaN, tpPrice: NaN, slDistPct: NaN },
  };
}
