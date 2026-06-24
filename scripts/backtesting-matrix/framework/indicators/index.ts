/**
 * framework/indicators/index.ts
 *
 * Fuente única de verdad para todos los indicadores del sistema.
 * - calcWilderRsi y detectFailureSwing: importados directamente del motor productivo.
 * - El resto: extraídos del motor sin modificación.
 *
 * NUNCA duplicar lógica aquí. Si el motor cambia, este módulo refleja el cambio automáticamente.
 */

// ─── Re-exports desde motor productivo ───────────────────────────────────────

export { calcWilderRsi, detectFailureSwing } from '../../../motor/src/rsi/rsi-engine';
export type { FailureSwingResult, RsiEngineConfig } from '../../../motor/src/rsi/rsi-engine';

// ─── Tipos base ───────────────────────────────────────────────────────────────

export interface Candle {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type ImpulseState = 'BULL' | 'BEAR' | 'NEUTRAL';

// ─── EMA ──────────────────────────────────────────────────────────────────────

export function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = [...values];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

// ─── MACD Impulse State (S1) ──────────────────────────────────────────────────
// Idéntico a calcImpulse en ic-matrix.service.ts del motor.
// Returns array paralela a `closes` con el estado en cada barra.

export function calcImpulseArray(closes: number[]): ImpulseState[] {
  const n = closes.length;
  const result: ImpulseState[] = new Array(n).fill('NEUTRAL');
  if (n < 35) return result;

  const e13  = ema(closes, 13);
  const ml12 = ema(closes, 12);
  const ml26 = ema(closes, 26);
  const ml   = ml12.map((v, i) => v - ml26[i]);
  const sig  = ema(ml, 9);
  const hist = ml.map((v, i) => v - sig[i]);

  for (let i = 1; i < n; i++) {
    const bullE = e13[i]  > e13[i - 1];
    const bullH = hist[i] > hist[i - 1];
    if (bullE && bullH)   result[i] = 'BULL';
    else if (!bullE && !bullH) result[i] = 'BEAR';
    else                  result[i] = 'NEUTRAL';
  }
  return result;
}

// ─── MACD histogram values (for extended context) ────────────────────────────

export interface MacdData {
  ema13:    number[];
  macdLine: number[];  // EMA12 - EMA26
  signal:   number[];  // EMA9 of macdLine
  hist:     number[];  // macdLine - signal
}

export function calcMacd(closes: number[]): MacdData {
  const e13    = ema(closes, 13);
  const ml12   = ema(closes, 12);
  const ml26   = ema(closes, 26);
  const macdLine = ml12.map((v, i) => v - ml26[i]);
  const signal   = ema(macdLine, 9);
  const hist     = macdLine.map((v, i) => v - signal[i]);
  return { ema13: e13, macdLine, signal, hist };
}

// ─── ATR (Wilder, period 14) ──────────────────────────────────────────────────

export function calcAtr(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  const atr = new Array<number>(n).fill(NaN);
  if (n < period + 1) return atr;

  // Seed: simple average of first `period` true ranges
  let sum = 0;
  for (let i = 1; i <= period; i++) {
    const tr = Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - candles[i - 1].c),
      Math.abs(candles[i].l - candles[i - 1].c),
    );
    sum += tr;
  }
  atr[period] = sum / period;

  for (let i = period + 1; i < n; i++) {
    const tr = Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - candles[i - 1].c),
      Math.abs(candles[i].l - candles[i - 1].c),
    );
    atr[i] = (atr[i - 1] * (period - 1) + tr) / period;
  }
  return atr;
}

// ─── Bollinger Bands (period 20, stddev mult 2.0) ────────────────────────────

export interface BBValues {
  mid:   number[];   // SMA20
  upper: number[];   // mid + 2σ
  lower: number[];   // mid - 2σ
  bw:    number[];   // bandwidth = (upper - lower) / mid
}

export function calcBB(closes: number[], period = 20, mult = 2.0): BBValues {
  const n   = closes.length;
  const mid   = new Array<number>(n).fill(NaN);
  const upper = new Array<number>(n).fill(NaN);
  const lower = new Array<number>(n).fill(NaN);
  const bw    = new Array<number>(n).fill(NaN);

  for (let i = period - 1; i < n; i++) {
    const slice = closes.slice(i - period + 1, i + 1);
    const mean  = slice.reduce((s, v) => s + v, 0) / period;
    const std   = Math.sqrt(slice.reduce((s, v) => s + (v - mean) ** 2, 0) / period);
    mid[i]   = mean;
    upper[i] = mean + mult * std;
    lower[i] = mean - mult * std;
    bw[i]    = std > 0 ? (upper[i] - lower[i]) / mean : 0;
  }
  return { mid, upper, lower, bw };
}

// ─── ATR rolling ratio ────────────────────────────────────────────────────────
// atrRatio[i] = atr[i] / mean(atr[i-period..i-1])  (volatilidad relativa)

export function calcAtrRatio(atrArr: number[], period = 10): number[] {
  const n   = atrArr.length;
  const out = new Array<number>(n).fill(NaN);
  for (let i = period; i < n; i++) {
    if (isNaN(atrArr[i])) continue;
    const slice = atrArr.slice(i - period, i).filter((v) => !isNaN(v));
    if (slice.length < 3) continue;
    const avg = slice.reduce((s, v) => s + v, 0) / slice.length;
    out[i] = avg > 0 ? atrArr[i] / avg : NaN;
  }
  return out;
}

// ─── Fresh Gate ───────────────────────────────────────────────────────────────
// Espeja la lógica productiva actual (ic-matrix.service.ts línea 568-581).
// BLOQUEA la señal si las últimas 2 velas 1h cerradas tienen S1 OPUESTO a la dirección.
// Para SHORT: bloquea si last=BULL y prev=BULL (transición estructural alcista).
// Para LONG:  bloquea si last=BEAR y prev=BEAR.
// Nota: la versión original (pre-2026) requería 2+ opuestas para PERMITIR — era la inversa.

export function freshGateOk(
  ts15m: number,
  map1h: Map<number, { s1: ImpulseState }>,
  dir: 'SHORT' | 'LONG',
): boolean {
  const SLOT_1H = 3600_000;
  const slotNow = Math.floor(ts15m / SLOT_1H) * SLOT_1H;
  const last = map1h.get(slotNow - SLOT_1H);
  const prev = map1h.get(slotNow - 2 * SLOT_1H);
  if (!last || !prev) return true;  // sin datos suficientes → no bloquear
  const flipTarget = dir === 'SHORT' ? 'BULL' : 'BEAR';
  if (last.s1 === flipTarget && prev.s1 === flipTarget) return false;  // bloqueado
  return true;
}

// ─── H3 check ─────────────────────────────────────────────────────────────────

export function hourIn4hWindow(ts: number): number {
  const SLOT_4H = 14_400_000;
  const floor4h = Math.floor(ts / SLOT_4H) * SLOT_4H;
  return Math.floor((ts - floor4h) / 3_600_000);
}
