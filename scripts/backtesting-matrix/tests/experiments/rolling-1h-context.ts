/**
 * framework/engine/rolling-1h-context.ts
 *
 * Construye contexto 1h "fresco" desde velas 15m.
 *
 * ─── Problema que resuelve ───────────────────────────────────────────────────
 *
 * El sistema actual usa ctx1h basado en velas 1h CERRADAS.
 * Si un pico aparece a las 09:47, el RSI y MACD que evalúa C1 corresponden
 * a la vela que cerró a las 09:00 — hasta 59 min de latencia.
 *
 * ─── Solución: serie 1h sintética con actualización continua ─────────────────
 *
 * En cada vela 15m[i], la "vela 1h sintética actual" usa como cierre
 * el cierre de la última 15m disponible — es decir, bars15m[i].c.
 *
 * La serie 1h sintética que se pasa a RSI y MACD es:
 *   [...todos los cierres 1h reales pasados..., bars15m[i].c]
 *
 * Esto es equivalente a preguntarse: "si la vela 1h cerrara ahora mismo,
 * ¿cuánto sería el RSI y el MACD?"
 *
 * ─── Implementación eficiente ────────────────────────────────────────────────
 *
 * En lugar de recalcular RSI y MACD desde cero en cada barra 15m (O(n²)),
 * se usa actualización incremental (O(n)):
 *
 *   - Se mantiene el estado comprometido de RSI/MACD después de cada cierre 1h real.
 *   - En cada barra 15m dentro de la hora corriente, se aplica UN paso provisional
 *     usando el cierre actual como si fuera el cierre de la vela 1h.
 *   - Cuando cierra la vela 1h real, el estado provisional se "compromete".
 *
 * ─── Resultado ───────────────────────────────────────────────────────────────
 *
 * Arrays paralelos a bars15m.
 * Cada posición [i] refleja el estado del contexto 1h en el momento exacto
 * en que cierra bars15m[i] — sin esperar el cierre de la vela 1h real.
 */

import type { Candle } from '../indicators/index';

// ─── Tipos exportados ─────────────────────────────────────────────────────────

export interface Fresh1hContext {
  rsi:           number;
  macdHist:      number;
  macdHistSlope: number;
}

export interface Rolling1hArrays {
  rsi:           number[];
  macdHist:      number[];
  macdHistSlope: number[];
  at(idx: number): Fresh1hContext;
}

// ─── Estado incremental RSI Wilder ────────────────────────────────────────────

interface RsiState {
  avgGain:   number;
  avgLoss:   number;
  prevClose: number;
  ready:     boolean;   // true cuando hay ≥ 14 períodos comprometidos
}

function rsiStep(state: RsiState, price: number, period = 14): number {
  if (!state.ready) return NaN;
  const change  = price - state.prevClose;
  const gain    = Math.max(0,  change);
  const loss    = Math.max(0, -change);
  const avgGain = (state.avgGain * (period - 1) + gain) / period;
  const avgLoss = (state.avgLoss * (period - 1) + loss) / period;
  return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
}

function commitRsiStep(state: RsiState, price: number, period = 14): void {
  if (!state.ready) return;
  const change    = price - state.prevClose;
  state.avgGain   = (state.avgGain * (period - 1) + Math.max(0,  change)) / period;
  state.avgLoss   = (state.avgLoss * (period - 1) + Math.max(0, -change)) / period;
  state.prevClose = price;
}

// ─── Estado incremental MACD (12, 26, 9) ─────────────────────────────────────

interface MacdState {
  ema12:   number;
  ema26:   number;
  signal:  number;
  ready:   boolean;
  prevHist: number;
}

const K12  = 2 / (12 + 1);
const K26  = 2 / (26 + 1);
const KSIG = 2 / (9  + 1);

function macdStep(state: MacdState, price: number): { hist: number; slope: number } {
  if (!state.ready) return { hist: NaN, slope: NaN };
  const e12   = price * K12  + state.ema12   * (1 - K12);
  const e26   = price * K26  + state.ema26   * (1 - K26);
  const line  = e12 - e26;
  const sig   = line * KSIG + state.signal   * (1 - KSIG);
  const hist  = line - sig;
  const slope = isNaN(state.prevHist) ? NaN : hist - state.prevHist;
  return { hist, slope };
}

function commitMacdStep(state: MacdState, price: number): void {
  if (!state.ready) return;
  const { hist } = macdStep(state, price);
  state.ema12    = price * K12  + state.ema12   * (1 - K12);
  state.ema26    = price * K26  + state.ema26   * (1 - K26);
  const line     = state.ema12 - state.ema26;
  state.signal   = line * KSIG + state.signal   * (1 - KSIG);
  state.prevHist = hist;
}

// ─── Función principal ────────────────────────────────────────────────────────

export function buildRolling1hContext(bars15m: Candle[]): Rolling1hArrays {
  const n = bars15m.length;

  const rsiArr   = new Array<number>(n).fill(NaN);
  const histArr  = new Array<number>(n).fill(NaN);
  const slopeArr = new Array<number>(n).fill(NaN);

  // ── Estado incremental RSI ────────────────────────────────────────────────
  // Seed RSI sobre los primeros 14 cierres 1h reales.
  // Una vela 1h = 4 velas 15m consecutivas → cierre real = bar[3], bar[7], bar[11]...
  const RSI_PERIOD  = 14;
  const MACD_WARMUP = 26 + 9;   // emas necesitan ~35 puntos para estabilizarse

  const rsiState: RsiState = { avgGain: 0, avgLoss: 0, prevClose: 0, ready: false };
  const macdState: MacdState = { ema12: 0, ema26: 0, signal: 0, ready: false, prevHist: NaN };

  // Historial de cierres 1h reales para seed inicial
  const seedCloses: number[] = [];

  for (let i = 0; i < n; i++) {
    const is1hClose = (i + 1) % 4 === 0;   // cada 4 barras = cierre de vela 1h sintética

    // ── Fase de seed (antes de tener suficientes 1h comprometidas) ────────
    if (!rsiState.ready || !macdState.ready) {
      if (is1hClose) {
        seedCloses.push(bars15m[i].c);

        // Seed RSI: necesitamos RSI_PERIOD + 1 cierres
        if (!rsiState.ready && seedCloses.length >= RSI_PERIOD + 1) {
          // Inicializar avgGain y avgLoss con SMA de las primeras 14 variaciones
          let sumGain = 0, sumLoss = 0;
          for (let k = 1; k <= RSI_PERIOD; k++) {
            const ch = seedCloses[k] - seedCloses[k - 1];
            sumGain += Math.max(0,  ch);
            sumLoss += Math.max(0, -ch);
          }
          rsiState.avgGain   = sumGain / RSI_PERIOD;
          rsiState.avgLoss   = sumLoss / RSI_PERIOD;
          rsiState.prevClose = seedCloses[RSI_PERIOD];
          rsiState.ready     = true;
          // Actualizar RSI con cualquier cierre 1h posterior al seed
          for (let k = RSI_PERIOD + 1; k < seedCloses.length; k++) {
            commitRsiStep(rsiState, seedCloses[k]);
          }
        }

        // Seed MACD: necesitamos MACD_WARMUP cierres
        if (!macdState.ready && seedCloses.length >= MACD_WARMUP) {
          // Inicializar EMAs con SMA de los primeros N cierres
          const closes = seedCloses;
          let e12 = closes.slice(0, 12).reduce((a, b) => a + b, 0) / 12;
          let e26 = closes.slice(0, 26).reduce((a, b) => a + b, 0) / 26;
          for (let k = 12; k < closes.length; k++) e12 = closes[k] * K12 + e12 * (1 - K12);
          for (let k = 26; k < closes.length; k++) e26 = closes[k] * K26 + e26 * (1 - K26);
          const line0  = e12 - e26;
          let sig = line0;   // seed señal = primera macdLine
          // Avanzar la señal sobre las velas restantes
          for (let k = 26; k < closes.length; k++) {
            const e12k = closes[k] * K12 + e12 * (1 - K12);
            const e26k = closes[k] * K26 + e26 * (1 - K26);
            const lk   = e12k - e26k;
            sig  = lk * KSIG + sig * (1 - KSIG);
            e12  = e12k; e26 = e26k;
          }
          macdState.ema12    = e12;
          macdState.ema26    = e26;
          macdState.signal   = sig;
          macdState.prevHist = NaN;
          macdState.ready    = true;
        }
      }
      continue;   // aún no hay contexto válido para esta barra
    }

    // ── Paso provisional con el cierre actual de 15m ─────────────────────
    // Pregunta: "si la vela 1h cerrara ahora en bars15m[i].c, ¿cuánto sería?"
    const price = bars15m[i].c;
    rsiArr[i]   = rsiStep(rsiState, price);
    const { hist, slope } = macdStep(macdState, price);
    histArr[i]  = hist;
    slopeArr[i] = slope;

    // ── Al cierre real de la vela 1h → comprometer el estado ────────────
    if (is1hClose) {
      commitRsiStep(rsiState, price);
      commitMacdStep(macdState, price);
    }
  }

  function at(idx: number): Fresh1hContext {
    return {
      rsi:           rsiArr[idx]   ?? NaN,
      macdHist:      histArr[idx]  ?? NaN,
      macdHistSlope: slopeArr[idx] ?? NaN,
    };
  }

  return { rsi: rsiArr, macdHist: histArr, macdHistSlope: slopeArr, at };
}
