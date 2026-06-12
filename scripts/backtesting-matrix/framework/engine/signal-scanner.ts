/**
 * framework/engine/signal-scanner.ts
 *
 * Itera velas 15m y detecta señales M1 (pico local RSI).
 * Calcula TODOS los flags de filtro pero no veta por defecto —
 * el template decide qué capas aplicar.
 *
 * Una señal = una vela 15m donde RSI es un máximo/mínimo local
 * que supera el threshold. Todas las señales de un período se devuelven
 * con sus flags para que el template las filtre según la config.
 */

import type { Candle, ImpulseState } from '../indicators/index';
import { calcWilderRsi, freshGateOk, hourIn4hWindow } from '../indicators/index';
import type { BarContext4h, BarContext1h } from '../data/context-builder';
import { lookup4h, lookup1h } from '../data/context-builder';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface RawSignal {
  // Identidad
  ts:      number;         // timestamp de la vela M1 (15m)
  dir:     'SHORT' | 'LONG';
  m1Idx:   number;         // índice en el array bars15m

  // Datos de la vela M1
  m1Bar:   Candle;
  m1Rsi:   number;         // RSI en la vela M1

  // Contexto en el momento de la señal
  ctx4h:   BarContext4h;
  ctx1h:   BarContext1h;

  // Flags de filtro — TODOS calculados, el template decide
  c0Ok:       boolean;    // S1_4h = BEAR (SHORT) o BULL (LONG)
  h3Ok:       boolean;    // NOT en H3 de la ventana 4h
  rsiStrong:  boolean;    // RSI M1 ≥65 (SHORT) o ≤35 (LONG)
  fgOk:       boolean;    // Fresh Gate: 2+ 1h opuestas consecutivas
  hInWindow:  number;     // 0-3

  // Score Lupa (calculado aquí para no duplicar en cada consumidor)
  peakCount: number;      // picos RSI ≥55 en las últimas 20 velas 15m (igual a producción)
  score:     number;      // 0-8: rsiHeight + peakCount + hInWindow≤1
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const SCANNER_WARMUP          = 40;   // warm-up mínimo para RSI estable al iniciar el scan
const PEAK_COUNT_LOOKBACK     = 20;   // igual a producción (countRsiPeaks default=20)
const LOOKBACK_PEAK_THRESHOLD_SHORT = 55;
const LOOKBACK_PEAK_THRESHOLD_LONG  = 45;

function computePeakCount(rsi15m: number[], m1Idx: number, dir: 'SHORT' | 'LONG'): number {
  let count = 0;
  const start = Math.max(0, m1Idx - PEAK_COUNT_LOOKBACK);
  for (let j = start; j < m1Idx - 1; j++) {
    const r = rsi15m[j];
    if (isNaN(r) || isNaN(rsi15m[j - 1]) || isNaN(rsi15m[j + 1])) continue;
    if (dir === 'SHORT' && r >= LOOKBACK_PEAK_THRESHOLD_SHORT &&
        r > rsi15m[j - 1] && r > rsi15m[j + 1]) count++;
    if (dir === 'LONG'  && r <= LOOKBACK_PEAK_THRESHOLD_LONG  &&
        r < rsi15m[j - 1] && r < rsi15m[j + 1]) count++;
  }
  return count;
}

function computeScore(rsiPeak: number, peakCount: number, hInWin: number, dir: 'SHORT' | 'LONG'): number {
  let s = 0;
  // RSI height (Cardwell — cuanto más extremo, más probable techo real)
  if (dir === 'SHORT') {
    if (rsiPeak >= 75) s += 3;
    else if (rsiPeak >= 70) s += 2;
    else if (rsiPeak >= 65) s += 1;
  } else {
    if (rsiPeak <= 25) s += 3;
    else if (rsiPeak <= 30) s += 2;
    else if (rsiPeak <= 35) s += 1;
  }
  // Peak count (distribución múltiple) — igual a producción: Math.min(peakCount, 2)
  s += Math.min(peakCount, 2);
  // Timing en ventana 4h
  if (hInWin <= 1) s += 1;
  return s;
}

// ─── Scanner principal ────────────────────────────────────────────────────────

export interface ScannerOptions {
  /** RSI mínimo para M1 SHORT (default 60) */
  thresholdShort?: number;
  /** RSI máximo para M1 LONG (default 40) */
  thresholdLong?: number;
  /** Solo emitir señales dentro de este rango de tiempo */
  from?: number;
  to?: number;
}

/**
 * Devuelve TODAS las señales M1 detectadas en el período,
 * cada una con sus flags de filtro calculados.
 * El template decide qué flags aplicar como filtro real.
 */
export function scanSignals(
  bars15m:  Candle[],
  map4h:    Map<number, BarContext4h>,
  map1h:    Map<number, BarContext1h>,
  opts:     ScannerOptions = {},
): RawSignal[] {
  const { thresholdShort = 60, thresholdLong = 40, from, to } = opts;
  const closes15m = bars15m.map((b) => b.c);
  const rsi15m    = calcWilderRsi(closes15m);
  const signals: RawSignal[] = [];

  // Margen de seguridad: no operar en las últimas MAX_BARS velas (para simulación)
  const MAX_BARS = 192;
  const limit = bars15m.length - MAX_BARS - 2;

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const ts    = bars15m[i].ts;
    if (from !== undefined && ts < from) continue;
    if (to   !== undefined && ts > to)   continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    const isM1Short = rNow >= thresholdShort && rNow > rPrev && rNow > rNext;
    const isM1Long  = rNow <= thresholdLong  && rNow < rPrev && rNow < rNext;
    if (!isM1Short && !isM1Long) continue;

    const dir: 'SHORT' | 'LONG' = isM1Short ? 'SHORT' : 'LONG';

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    const hInWindow  = hourIn4hWindow(ts);
    const c0Ok       = dir === 'SHORT'
      ? (ctx4h.s1 === 'BEAR' || ctx4h.s1 === 'NEUTRAL')
      : (ctx4h.s1 === 'BULL' || ctx4h.s1 === 'NEUTRAL');
    const h3Ok       = hInWindow < 3;
    const rsiStrong  = dir === 'SHORT' ? rNow >= 65 : rNow <= 35;
    const fgOk       = freshGateOk(ts, map1h, dir);
    const peakCount  = computePeakCount(rsi15m, i, dir);
    const score      = computeScore(rNow, peakCount, hInWindow, dir);

    signals.push({
      ts, dir, m1Idx: i,
      m1Bar: bars15m[i],
      m1Rsi: rNow,
      ctx4h, ctx1h,
      c0Ok, h3Ok, rsiStrong, fgOk, hInWindow,
      peakCount, score,
    });
  }

  return signals;
}
