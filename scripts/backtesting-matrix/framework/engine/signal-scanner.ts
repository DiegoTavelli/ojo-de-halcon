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
    const h3Ok       = true;  // H3 veto removido en producción — igual que ic-matrix.service.ts
    const rsiStrong  = dir === 'SHORT' ? rNow >= 65 : rNow <= 35;
    const fgOk       = freshGateOk(ts, map1h, dir);  // bloquea si 2h 1h opuestas consecutivas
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

// ─── CIMA production scanner (dos pasos) ─────────────────────────────────────
//
// Replica la lógica del IC Matrix en producción:
//   Paso 1: detecta cuando RSI 15m entra en zona CIMA ([48,62) SHORT / (38,52] LONG)
//           y captura S1 4h en ese momento (stale, igual a signal.context.s1 en prod.)
//   Paso 2: dentro de la ventana activa busca local peaks CIMA y emite señales
//           con el S1 stale del paso 1.
//
// Diferencia clave vs scanSignals: el S1 refleja el momento del scan del IC Matrix,
// no el momento del peak CIMA — por eso producción puede entrar con S1 que ya cambió.

export interface CimaScannerOptions {
  /** Velas 15m de ventana activa tras zone-entry (default 24 = 6h) */
  windowBars?: number;
  from?: number;
  to?:  number;
}

export function scanCimaSignalsProd(
  bars15m: Candle[],
  map4h:   Map<number, BarContext4h>,
  map1h:   Map<number, BarContext1h>,
  opts:    CimaScannerOptions = {},
): RawSignal[] {
  const { windowBars = 24, from, to } = opts;
  const closes15m = bars15m.map(b => b.c);
  const rsi15m    = calcWilderRsi(closes15m);
  const signals: RawSignal[] = [];

  const MAX_BARS = 192;
  const limit    = bars15m.length - MAX_BARS - 2;

  // Para cada dirección mantenemos el índice hasta el cual ya hay una ventana activa
  // (evita abrir múltiples ventanas solapadas desde la misma entrada a zona)
  let shortWindowEnd = 0;
  let longWindowEnd  = 0;

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const rPrev = rsi15m[i - 1];
    const rNow  = rsi15m[i];
    if (isNaN(rPrev) || isNaN(rNow)) continue;

    // Paso 1: detectar cruce de entrada a zona CIMA
    // SHORT: RSI pasa de < 48 a >= 48 (primera vela que entra en zona)
    // LONG:  RSI pasa de > 52 a <= 52
    const shortEntry = rPrev < 48 && rNow >= 48 && rNow < 62;
    const longEntry  = rPrev > 52 && rNow <= 52 && rNow > 38;

    for (const [isEntry, dir] of [[shortEntry, 'SHORT'], [longEntry, 'LONG']] as const) {
      if (!isEntry) continue;

      // Cooldown: si ya hay ventana activa para esta dirección, saltar
      if (dir === 'SHORT' && i < shortWindowEnd) continue;
      if (dir === 'LONG'  && i < longWindowEnd)  continue;

      const entryTs = bars15m[i].ts;
      if (from !== undefined && entryTs < from) continue;

      // Capturar contexto stale en el momento de entrada a zona
      const ctx4hStale = lookup4h(entryTs, map4h);
      if (!ctx4hStale) continue;

      // Gate S1 stale: SHORT requiere BEAR, LONG requiere BULL
      const s1Ok = dir === 'SHORT' ? ctx4hStale.s1 === 'BEAR' : ctx4hStale.s1 === 'BULL';
      if (!s1Ok) continue;

      const winEnd = Math.min(i + windowBars, limit);
      if (dir === 'SHORT') shortWindowEnd = winEnd;
      else                  longWindowEnd  = winEnd;

      // Paso 2: buscar local peaks CIMA dentro de la ventana
      for (let j = i + 2; j < winEnd; j++) {
        const ts   = bars15m[j].ts;
        if (to !== undefined && ts > to) break;

        const rJ     = rsi15m[j];
        const rJPrev = rsi15m[j - 1];
        const rJNext = rsi15m[j + 1];
        if (isNaN(rJ) || isNaN(rJPrev) || isNaN(rJNext)) continue;

        // Peak local en zona CIMA
        const inZone = dir === 'SHORT' ? rJ >= 48 && rJ < 62 : rJ > 38 && rJ <= 52;
        if (!inZone) continue;
        const isPeak = dir === 'SHORT' ? rJ > rJPrev && rJ > rJNext : rJ < rJPrev && rJ < rJNext;
        if (!isPeak) continue;

        const ctx1hLive = lookup1h(ts, map1h);
        if (!ctx1hLive) continue;

        const hInWindow = hourIn4hWindow(ts);
        const h3Ok      = hInWindow < 3;
        const fgOk      = freshGateOk(ts, map1h, dir);
        const peakCount = computePeakCount(rsi15m, j, dir);
        const score     = computeScore(rJ, peakCount, hInWindow, dir);

        signals.push({
          ts, dir, m1Idx: j,
          m1Bar:     bars15m[j],
          m1Rsi:     rJ,
          ctx4h:     ctx4hStale,   // S1 stale = igual que producción
          ctx1h:     ctx1hLive,
          c0Ok:      s1Ok,
          h3Ok,
          rsiStrong: false,
          fgOk,
          hInWindow,
          peakCount, score,
        });
      }
    }
  }

  return signals;
}
