/**
 * framework/data/context-builder.ts
 *
 * Construye Maps de contexto ricos para cada barra 4h y 1h.
 * El scanner de señales 15m consume estos Maps para lookup O(1).
 *
 * Principio: devolver TODO. El consumidor filtra lo que necesita.
 * No hay "solo lo necesario para producción" aquí — este módulo es la biblioteca.
 */

import type { Candle, ImpulseState } from '../indicators/index';
import {
  calcWilderRsi,
  calcImpulseArray,
  calcMacd,
  calcAtr,
  calcChoppiness,
  calcAdx,
  hourIn4hWindow,
} from '../indicators/index';

// ─── Tipos de contexto ────────────────────────────────────────────────────────

export interface BarContext4h {
  ts:           number;
  o: number; h: number; l: number; c: number; v: number;  // OHLCV raw
  rsi:          number;         // Wilder RSI 14
  s1:           ImpulseState;   // MACD impulse (EMA13 + hist)
  atr:          number;         // ATR Wilder 14
  ema13:        number;         // EMA13 (tendencia)
  macdLine:     number;         // EMA12 - EMA26
  macdSignal:   number;         // EMA9 de macdLine
  macdHist:     number;         // macdLine - macdSignal
  macdHistSlope: number;        // hist[i] - hist[i-1]
  hInWindow:    number;         // 0-3: posición de esta barra en ventana 4h
}

export interface BarContext1h {
  ts:           number;
  o: number; h: number; l: number; c: number; v: number;
  rsi:          number;
  s1:           ImpulseState;
  ema13:        number;
  macdLine:     number;
  macdSignal:   number;
  macdHist:     number;
  macdHistSlope: number;
  ci:           number;   // Choppiness Index 14 — <38.2 trending, >61.8 choppy
  adx:          number;   // ADX Wilder 14 — fuerza de tendencia (no discrimina mucho)
  rsi1hSlope4h: number;   // rsi[i] - rsi[i-4] — gate CIMA h39 (+7-11pp OOS), ver checkCimaGateBSlope en producción

  // shape1h está AUSENTE intencionalmente: requiere una serie histórica de RSI
  // (últimas 20-60 barras), no el valor de una sola barra. No puede vivir en
  // un contexto de barra única. En backtesting debe computarse externamente con
  // computeShape1h(rsi1hArr.slice(idx - 60, idx)) — función pura del motor.
  //
  // Cobertura unitaria: scripts/motor/tests/unit/rsi-shape-classifier.test.ts
  //   → 76 tests cubren todos los patrones (FAILURE_SWING, W_BOTTOM, M_TOP,
  //     ASCENDING_VALLEYS, V_BOTTOM, DESCENDING_PEAKS, UNDEFINED).
  //   → ZigZag rules: minReversal=5pp, minBars=2 barras desde extremo.
  //
  // drop1 (caída RSI 15m en primera vela post-pico) tampoco está aquí.
  // En backtesting: b15m[sigIdx + 1].rsi — requiere el array 15m del símbolo.
}

// ─── Build 4h context map ─────────────────────────────────────────────────────

export function build4hContextMap(candles4h: Candle[]): Map<number, BarContext4h> {
  const closes = candles4h.map((c) => c.c);
  const rsiArr  = calcWilderRsi(closes);
  const s1Arr   = calcImpulseArray(closes);
  const atrArr  = calcAtr(candles4h);
  const macd    = calcMacd(closes);

  const map = new Map<number, BarContext4h>();
  for (let i = 1; i < candles4h.length; i++) {
    if (isNaN(rsiArr[i]) || isNaN(atrArr[i])) continue;
    const c = candles4h[i];
    map.set(c.ts, {
      ts:           c.ts,
      o: c.o, h: c.h, l: c.l, c: c.c, v: c.v,
      rsi:          rsiArr[i],
      s1:           s1Arr[i],
      atr:          atrArr[i],
      ema13:        macd.ema13[i],
      macdLine:     macd.macdLine[i],
      macdSignal:   macd.signal[i],
      macdHist:     macd.hist[i],
      macdHistSlope: macd.hist[i] - macd.hist[i - 1],
      hInWindow:    hourIn4hWindow(c.ts),
    });
  }
  return map;
}

// ─── Build 1h context map ─────────────────────────────────────────────────────

export function build1hContextMap(candles1h: Candle[]): Map<number, BarContext1h> {
  const closes = candles1h.map((c) => c.c);
  const rsiArr  = calcWilderRsi(closes);
  const s1Arr   = calcImpulseArray(closes);
  const macd    = calcMacd(closes);
  const ciArr   = calcChoppiness(candles1h);
  const adxArr  = calcAdx(candles1h);

  const map = new Map<number, BarContext1h>();
  for (let i = 1; i < candles1h.length; i++) {
    if (isNaN(rsiArr[i])) continue;
    const c = candles1h[i];
    map.set(c.ts, {
      ts:           c.ts,
      o: c.o, h: c.h, l: c.l, c: c.c, v: c.v,
      rsi:          rsiArr[i],
      s1:           s1Arr[i],
      ema13:        macd.ema13[i],
      macdLine:     macd.macdLine[i],
      macdSignal:   macd.signal[i],
      macdHist:     macd.hist[i],
      macdHistSlope: macd.hist[i] - macd.hist[i - 1],
      ci:           ciArr[i],
      adx:          adxArr[i],
      rsi1hSlope4h: i >= 4 ? rsiArr[i] - rsiArr[i - 4] : NaN,
    });
  }
  return map;
}

// ─── Lookup helpers ───────────────────────────────────────────────────────────

const SLOT_4H = 14_400_000;
const SLOT_1H  =  3_600_000;

/** Devuelve el contexto 4h más reciente cuyo ts ≤ ts15m. */
export function lookup4h(
  ts15m: number,
  map4h: Map<number, BarContext4h>,
): BarContext4h | null {
  const slot = Math.floor(ts15m / SLOT_4H) * SLOT_4H;
  // La vela 4h cierra AL FINAL del slot — buscamos la anterior
  const prev = slot - SLOT_4H;
  return map4h.get(prev) ?? map4h.get(slot) ?? null;
}

/** Devuelve el contexto 1h de la última vela 1h CERRADA antes de ts15m. */
export function lookup1h(
  ts15m: number,
  map1h: Map<number, BarContext1h>,
): BarContext1h | null {
  const slot = Math.floor(ts15m / SLOT_1H) * SLOT_1H;
  // La vela 1h cierra AL FINAL del slot — buscamos la anterior (igual que lookup4h)
  const prev = slot - SLOT_1H;
  return map1h.get(prev) ?? null;
}
