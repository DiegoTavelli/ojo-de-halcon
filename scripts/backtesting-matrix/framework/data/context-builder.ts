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
  calcTsa,
  calcTsiBlau,
  calcKER,
  hourIn4hWindow,
} from '../indicators/index';
import { buildShapeIndex }    from '../indicators/rsi-shape/precompute';
import type { ShapePivot }    from '../indicators/rsi-shape/precompute';
import type { ShapeType }     from '../indicators/rsi-shape/shape-classifier';
import type { Trajectory }    from '../indicators/rsi-shape/trajectory';

// ─── Tipos de contexto ────────────────────────────────────────────────────────

export interface BarContext4h {
  ts:           number;
  o: number; h: number; l: number; c: number; v: number;  // OHLCV raw
  rsi:          number;         // Wilder RSI 14
  s1:           ImpulseState;   // MACD impulse (EMA13 + hist)
  atr:          number;         // ATR Wilder 14
  ema13:        number;         // EMA13 (fast — tendencia corta)
  ema26:        number;         // EMA26 (slow — nivel macro Elder, soporte/resistencia)
  /**
   * Distancia % del precio de cierre al EMA13: (close - ema13) / ema13 * 100.
   * Positivo = precio sobre EMA (tendencia alcista). Negativo = precio bajo EMA.
   * Gate Elder: SHORT óptimo cuando precio retrocede al EMA desde arriba (ema4hDistPct cerca de 0).
   */
  ema4hDistPct: number;
  /**
   * Slope del EMA13 en pp/barra: ema13[i] - ema13[i-1].
   * Positivo = EMA subiendo. Negativo = EMA bajando.
   * Permite detectar aceleración/desaceleración de la tendencia 4h.
   */
  ema4hSlope:   number;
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
  ema13:        number;   // EMA13 1h (tendencia corta)
  ema26:        number;   // EMA26 1h (slow — complemento EMA 4h para Elder)
  macdLine:     number;
  macdSignal:   number;
  macdHist:     number;
  macdHistSlope: number;
  ci:           number;   // Choppiness Index 14 — <38.2 trending, >61.8 choppy
  adx:          number;   // ADX Wilder 14 — fuerza de tendencia (no discrimina mucho)
  rsi1hSlope4h: number;   // rsi[i] - rsi[i-4] — gate CIMA h39 (+7-11pp OOS), ver checkCimaGateBSlope en producción
  /**
   * Distancia % del precio de cierre al EMA13 1h: (close - ema13) / ema13 * 100.
   * Refleja cuánto se alejó el precio de la EMA en la escala intermedia.
   * Gate Elder: precio 1h acercándose al EMA 4h desde abajo (corto retroceso) → entrada ideal.
   */
  ema1hDistPct: number;
  /** Slope del EMA13 1h: ema13[i] - ema13[i-1]. Positivo = sube, negativo = baja. */
  ema1hSlope:   number;

  /**
   * Régimen CI — portado de getCiRegime() en ic-matrix.service.ts (producción).
   * Usado para construir la clave IC_TABLES lookup: `${s1}+${ciRegime}+${rsiZone}`.
   * null = zona ambigua (CI 62-50 con ADX ≥20 no encaja en ningún régimen definido,
   * o CI en rango no clasificado) — igual que producción que devuelve null en ese caso.
   */
  ciRegime: string | null;

  /**
   * Zona RSI 1h — portado de getRsiZone() en ic-matrix.service.ts (producción).
   * Valores: EXTREME_OB / EXTREME_OS / PLATEAU_OB / PLATEAU_OS /
   *          OB_APPROACH / OS_APPROACH / NEUTRAL
   * Crítico para detectar PLATEAU_OB (SHORT extremo) y PLATEAU_OS (LONG reversal).
   */
  rsiZone: string;

  /**
   * TSA — Trend Strength Analysis (Pearson correlation close vs bar_index, period=14).
   * Rango: -1 a +1. +1 = últimas 14 barras subieron linealmente, -1 = bajaron linealmente.
   * Para S2: valor alto (+0.7) indica pullback activo. tsaSlope negativo = pullback terminando.
   */
  tsa:          number;
  /** Cambio del TSA en las últimas 3 barras 1h. Negativo = pullback cediendo → SHORT inminente. */
  tsaSlope:     number;

  /**
   * TSI — True Strength Index (Blau, params 13,7,7 para 1H cripto).
   * Momentum normalizado, rango aproximado ±100. Positivo = momentum alcista.
   */
  tsi:          number;
  /** Signal line del TSI = EMA(TSI, 7). Cruce TSI sobre signal = cambio de momentum. */
  tsiSignal:    number;
  /** true si TSI > tsiSignal (momentum positivo, como cruce MACD). */
  tsiAboveSignal: boolean;
  /** Cambio del TSI en las últimas 3 barras. Negativo = momentum cediendo. */
  tsiSlope:     number;

  /**
   * KER — Kaufman Efficiency Ratio (Directional), período 10.
   * Rango -1 a +1. Positivo = uptrend eficiente. Negativo = downtrend eficiente.
   * Cerca de 0 = chop (precio zigzaguea sin avanzar).
   * Ortogonal a MACD/EMA: mide eficiencia del desplazamiento, no cruce de medias.
   */
  ker:          number;
  /**
   * Cambio del KER en las últimas 3 barras (kerSlope).
   * Negativo en SHORT: eficiencia upward cediendo → confirmación de techo (divergencia).
   * Positivo en LONG: eficiencia downward cediendo → confirmación de suelo.
   */
  kerSlope:     number;

  /**
   * RSI shape en esta barra 1h — clasificado sobre el zigzag de las últimas N barras.
   * Computed once per series via buildShapeIndex (O(n)), stored per bar.
   *
   * Params 1h: zigzagMinReversal=5pp, oversold=40, overbought=60, lookback=20.
   *
   * Valores: W_BOTTOM | V_BOTTOM | ASCENDING_VALLEYS | DESCENDING_PEAKS
   *          | FAILURE_SWING | M_TOP | UNDEFINED
   *
   * Interpretación validada (OOS 2024-12 → 2026-07, 15 símbolos):
   *   LONG:  W_BOTTOM=73.5% N=196, DESCENDING_PEAKS=81% N=42 — gates positivos
   *          ASCENDING_VALLEYS=46.5% N=316 — destruye, no usar
   *   SHORT: pendiente validación (h158+)
   */
  rsiShape:     ShapeType;

  /**
   * Trayectoria RSI en esta barra: RISING | FALLING | NEUTRAL.
   * Derivada de la pendiente de los últimos N valores del RSI.
   * Complementa rsiShape para capturar el estado dinámico del momentum.
   */
  rsiTraj:      Trajectory;

  /**
   * RSI del último peak 1h confirmado por el zigzag antes de esta barra.
   * "Confirmado" = pivot.bar + zigzagMinBars <= barIdx (sin look-ahead).
   * NaN si no hay ningún peak disponible (inicio de serie).
   * Uso: pre-DESCENDING_PEAKS = lastPeakRsi < prevPeakRsi - 2pp
   */
  lastPeakRsi1h: number;

  /**
   * RSI del penúltimo peak 1h confirmado. NaN si hay menos de 2 peaks.
   * Con lastPeakRsi1h: si lastPeakRsi1h < prevPeakRsi1h, hay un peak decreciente
   * confirmado — condición previa a DESCENDING_PEAKS completo.
   */
  prevPeakRsi1h: number;

  /**
   * Pivotes del patrón detectado en esta barra, en orden cronológico.
   * Vacío si rsiShape = UNDEFINED.
   * barIdx es el índice en la serie candles1h → candles1h[barIdx].ts da el timestamp.
   */
  shapePivots1h: ShapePivot[];
}

// ─── Helpers de régimen/zona (portados de ic-matrix.service.ts) ──────────────

function getCiRegimeLocal(ci: number, adx: number): string | null {
  if (ci > 62 && adx < 25)               return 'LATERAL';
  if (ci >= 50 && ci <= 62 && adx < 20)  return 'GRIS_CLEAN';
  if (ci >= 50 && ci <= 62 && adx >= 20) return 'GRIS_NOISY';
  if (ci < 50)                            return 'TRENDING';
  return null;
}

function getRsiZoneLocal(rsiArr: number[], idx: number): string {
  const r = rsiArr[idx];
  if (r > 75) return 'EXTREME_OB';
  if (r < 25) return 'EXTREME_OS';
  let obStreak = 0, osStreak = 0;
  for (let j = idx; j >= 0 && rsiArr[j] >= 58 && rsiArr[j] <= 72; j--) obStreak++;
  for (let j = idx; j >= 0 && rsiArr[j] >= 28 && rsiArr[j] <= 42; j--) osStreak++;
  if (obStreak >= 3) return 'PLATEAU_OB';
  if (osStreak >= 3) return 'PLATEAU_OS';
  if (r > 60 && r <= 72) return 'OB_APPROACH';
  if (r >= 28 && r < 40) return 'OS_APPROACH';
  return 'NEUTRAL';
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
      ema26:        macd.ema26[i],
      ema4hDistPct: macd.ema13[i] !== 0 ? (c.c - macd.ema13[i]) / macd.ema13[i] * 100 : NaN,
      ema4hSlope:   i >= 1 ? macd.ema13[i] - macd.ema13[i - 1] : NaN,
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
  const closes  = candles1h.map((c) => c.c);
  const rsiArr  = calcWilderRsi(closes);
  const s1Arr   = calcImpulseArray(closes);
  const macd    = calcMacd(closes);
  const ciArr   = calcChoppiness(candles1h);
  const adxArr  = calcAdx(candles1h);
  const tsaArr  = calcTsa(candles1h, 14);
  const tsiData = calcTsiBlau(candles1h, 13, 7, 7);
  const kerData = calcKER(candles1h, 10, 3);

  // RSI shape — O(n) una sola vez sobre la serie completa
  const getShape1h = buildShapeIndex(rsiArr, {
    zigzagMinReversal:  5.0,
    overboughtThresh:   60,
    oversoldThresh:     40,
    trajectoryLookback: 20,
  });

  const map = new Map<number, BarContext1h>();
  for (let i = 1; i < candles1h.length; i++) {
    if (isNaN(rsiArr[i])) continue;
    const c = candles1h[i];
    const tsaCur = tsaArr[i] ?? NaN;
    const tsaPrev = i >= 3 ? (tsaArr[i - 3] ?? NaN) : NaN;
    const tsiCur = tsiData.tsi[i] ?? NaN;
    const tsiSig = tsiData.signal[i] ?? NaN;
    const tsiPrev = i >= 3 ? (tsiData.tsi[i - 3] ?? NaN) : NaN;
    const shapeAt1h = getShape1h(i);
    map.set(c.ts, {
      ts:           c.ts,
      o: c.o, h: c.h, l: c.l, c: c.c, v: c.v,
      rsi:          rsiArr[i],
      s1:           s1Arr[i],
      ema13:        macd.ema13[i],
      ema26:        macd.ema26[i],
      ema1hDistPct: macd.ema13[i] !== 0 ? (c.c - macd.ema13[i]) / macd.ema13[i] * 100 : NaN,
      ema1hSlope:   i >= 1 ? macd.ema13[i] - macd.ema13[i - 1] : NaN,
      macdLine:     macd.macdLine[i],
      macdSignal:   macd.signal[i],
      macdHist:     macd.hist[i],
      macdHistSlope: macd.hist[i] - macd.hist[i - 1],
      ci:           ciArr[i],
      adx:          adxArr[i],
      rsi1hSlope4h: i >= 4 ? rsiArr[i] - rsiArr[i - 4] : NaN,
      ciRegime:     getCiRegimeLocal(ciArr[i], adxArr[i]),
      rsiZone:      getRsiZoneLocal(rsiArr, i),
      tsa:          tsaCur,
      tsaSlope:     isNaN(tsaPrev) ? NaN : tsaCur - tsaPrev,
      tsi:          tsiCur,
      tsiSignal:    tsiSig,
      tsiAboveSignal: !isNaN(tsiCur) && !isNaN(tsiSig) ? tsiCur > tsiSig : false,
      tsiSlope:     isNaN(tsiPrev) ? NaN : tsiCur - tsiPrev,
      ker:          kerData.ker[i] ?? NaN,
      kerSlope:     kerData.kerSlope[i] ?? NaN,
      rsiShape:      shapeAt1h.shape,
      rsiTraj:       shapeAt1h.trajectory,
      lastPeakRsi1h: shapeAt1h.lastPeakRsi,
      prevPeakRsi1h: shapeAt1h.prevPeakRsi,
      shapePivots1h: shapeAt1h.shapePivots,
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

// ─── Daily context ────────────────────────────────────────────────────────────

const SLOT_DAILY = 86_400_000; // 24h en ms

/**
 * Construye contexto diario. Mismos indicadores que build4hContextMap —
 * BarContext4h es reutilizable porque los campos son idénticos a cualquier timeframe.
 * Campo hInWindow no tiene significado para diario (siempre 0).
 */
export function buildDailyContextMap(candlesD: Candle[]): Map<number, BarContext4h> {
  return build4hContextMap(candlesD);
}

/**
 * Devuelve la última vela daily CERRADA antes de ts.
 * Misma lógica que lookup4h: busca la vela anterior al slot actual.
 */
export function lookupDaily(
  ts: number,
  mapD: Map<number, BarContext4h>,
): BarContext4h | null {
  const slot = Math.floor(ts / SLOT_DAILY) * SLOT_DAILY;
  const prev  = slot - SLOT_DAILY;
  return mapD.get(prev) ?? mapD.get(slot) ?? null;
}
