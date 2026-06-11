/**
 * smart-grids/framework/indicators/index.ts
 *
 * Indicadores autónomos — no importa nada de backtesting-matrix.
 * Timeframe base: diario (1D). Los grids se validan sobre contexto de día.
 *
 * Incluye todo lo necesario para clasificar régimen y parametrizar grids:
 *   ATR, BB, SMA, EMA, ADX+DI, Choppiness Index, MACD Impulse (S1), RSI Wilder
 */

// ─── Tipo base ────────────────────────────────────────────────────────────────

export interface Candle {
  ts: number;
  o:  number;
  h:  number;
  l:  number;
  c:  number;
  v:  number;
}

export type ImpulseState = 'BULL' | 'BEAR' | 'NEUTRAL';

// ─── EMA ──────────────────────────────────────────────────────────────────────

export function ema(values: number[], period: number): number[] {
  const k   = 2 / (period + 1);
  const out = [...values];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

// ─── SMA ──────────────────────────────────────────────────────────────────────

export function sma(values: number[], period: number): number[] {
  const n   = values.length;
  const out = new Array<number>(n).fill(NaN);
  for (let i = period - 1; i < n; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += values[j];
    out[i] = sum / period;
  }
  return out;
}

// ─── ATR (Wilder, period 14) ──────────────────────────────────────────────────

export function calcAtr(candles: Candle[], period = 14): number[] {
  const n   = candles.length;
  const atr = new Array<number>(n).fill(NaN);
  if (n < period + 1) return atr;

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

// ─── Bollinger Bands ──────────────────────────────────────────────────────────

export interface BBValues {
  mid:   number[];
  upper: number[];
  lower: number[];
  bw:    number[];  // bandwidth = (upper - lower) / mid
}

export function calcBB(closes: number[], period = 20, mult = 2.0): BBValues {
  const n     = closes.length;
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
    bw[i]    = mean > 0 ? (upper[i] - lower[i]) / mean : NaN;
  }
  return { mid, upper, lower, bw };
}

// ─── RSI Wilder ───────────────────────────────────────────────────────────────

export function calcRsi(closes: number[], period = 14): number[] {
  const n   = closes.length;
  const out = new Array<number>(n).fill(NaN);
  if (n < period + 1) return out;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff; else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;

  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

// ─── MACD Impulse State (S1) ──────────────────────────────────────────────────
// Idéntico al motor productivo: EMA13 + MACD histograma

export function calcImpulse(closes: number[]): ImpulseState[] {
  const n      = closes.length;
  const result = new Array<ImpulseState>(n).fill('NEUTRAL');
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
    if (bullE && bullH)        result[i] = 'BULL';
    else if (!bullE && !bullH) result[i] = 'BEAR';
    else                       result[i] = 'NEUTRAL';
  }
  return result;
}

// ─── ADX + DI+ / DI- (Wilder, period 14) ─────────────────────────────────────

export interface AdxResult {
  adx: number[];
  diP: number[];   // DI+ (fuerza alcista)
  diN: number[];   // DI- (fuerza bajista)
}

export function calcAdx(candles: Candle[], period = 14): AdxResult {
  const n   = candles.length;
  const adx = new Array<number>(n).fill(NaN);
  const diP = new Array<number>(n).fill(NaN);
  const diN = new Array<number>(n).fill(NaN);
  if (n < period * 2 + 2) return { adx, diP, diN };

  const trArr:  number[] = [];
  const dmPArr: number[] = [];
  const dmNArr: number[] = [];

  for (let i = 1; i < n; i++) {
    const up   = candles[i].h - candles[i - 1].h;
    const down = candles[i - 1].l - candles[i].l;
    trArr.push(Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - candles[i - 1].c),
      Math.abs(candles[i].l - candles[i - 1].c),
    ));
    dmPArr.push(up > down && up > 0 ? up : 0);
    dmNArr.push(down > up && down > 0 ? down : 0);
  }

  let sTr  = trArr.slice(0, period).reduce((a, b) => a + b, 0);
  let sDmP = dmPArr.slice(0, period).reduce((a, b) => a + b, 0);
  let sDmN = dmNArr.slice(0, period).reduce((a, b) => a + b, 0);

  const diPArr: number[] = [];
  const diNArr: number[] = [];
  const dxArr:  number[] = [];

  for (let i = period; i < trArr.length; i++) {
    sTr  = sTr  - sTr  / period + trArr[i];
    sDmP = sDmP - sDmP / period + dmPArr[i];
    sDmN = sDmN - sDmN / period + dmNArr[i];
    const pdi = sTr > 0 ? sDmP / sTr * 100 : 0;
    const ndi = sTr > 0 ? sDmN / sTr * 100 : 0;
    diPArr.push(pdi);
    diNArr.push(ndi);
    dxArr.push((pdi + ndi) > 0 ? Math.abs(pdi - ndi) / (pdi + ndi) * 100 : 0);
  }

  const startIdx = period + period;
  let adxVal = dxArr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  adx[startIdx] = adxVal;
  diP[startIdx] = diPArr[0];
  diN[startIdx] = diNArr[0];

  for (let i = 1; i < diPArr.length; i++) {
    adxVal = (adxVal * (period - 1) + dxArr[period + i - 1]) / period;
    const ci = startIdx + i;
    if (ci < n) { adx[ci] = adxVal; diP[ci] = diPArr[i]; diN[ci] = diNArr[i]; }
  }
  return { adx, diP, diN };
}

// ─── Choppiness Index (period 14) ─────────────────────────────────────────────
// > 61.8 = lateral confirmado | < 38.2 = tendencia

export function calcCI(candles: Candle[], period = 14): number[] {
  const n  = candles.length;
  const ci = new Array<number>(n).fill(NaN);

  const tr: number[] = [NaN];
  for (let i = 1; i < n; i++) {
    tr.push(Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - candles[i - 1].c),
      Math.abs(candles[i].l - candles[i - 1].c),
    ));
  }

  for (let i = period; i < n; i++) {
    const slice   = candles.slice(i - period + 1, i + 1);
    const trSlice = tr.slice(i - period + 1, i + 1);
    const atrSum  = trSlice.reduce((s, v) => s + (isNaN(v) ? 0 : v), 0);
    const range   = Math.max(...slice.map((c) => c.h)) - Math.min(...slice.map((c) => c.l));
    if (range > 0 && atrSum > 0) {
      ci[i] = 100 * Math.log10(atrSum / range) / Math.log10(period);
    }
  }
  return ci;
}

// ─── Tipo de régimen ──────────────────────────────────────────────────────────

export type GridRegime = 'LATERAL' | 'GRIS_CLEAN' | 'GRIS_NOISY' | 'TRENDING' | 'NO_GRID';

/**
 * Clasifica el régimen usando ADX, CI y S1.
 * Base del árbol de decisión para seleccionar estrategia de grid.
 */
export function classifyRegime(
  adxVal: number,
  diPVal: number,
  diNVal: number,
  ciVal:  number,
  s1:     ImpulseState,
): GridRegime {
  if (isNaN(adxVal) || isNaN(ciVal)) return 'NO_GRID';
  if (adxVal > 40) return 'NO_GRID';                           // explosivo

  if (adxVal > 25) {
    if (diPVal > diNVal && s1 === 'BULL') return 'TRENDING';  // tendencia alcista
    if (diNVal > diPVal && s1 === 'BEAR') return 'TRENDING';  // tendencia bajista
    return 'NO_GRID';                                          // conflicto ADX vs S1
  }

  if (adxVal < 20 && ciVal > 61.8) return 'LATERAL';          // lateral confirmado
  if (adxVal < 20)                  return 'GRIS_CLEAN';       // suave, oscilaciones limpias
  return 'GRIS_NOISY';                                         // zona gris con ruido
}
