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
  ema26:    number[];  // EMA26 — "slow" EMA de Elder, nivel de soporte/resistencia macro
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
  return { ema13: e13, ema26: ml26, macdLine, signal, hist };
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

// ─── Force Index (Elder S2 real) ─────────────────────────────────────────────
// Force Index = (close - close_prev) × volume.
// Suavizado con EMA(2) para timing preciso y EMA(13) para dirección intermedia.
// En Triple Screen: FI(2) → detecta cuándo el retroceso (ola S2) ha terminado.
//   SHORT: FI(2) sube sobre cero (rebote activo), esperar que vuelva a cero → entrar.
//   LONG:  FI(2) cae bajo cero (retroceso activo), esperar que vuelva a cero → entrar.
// Requiere campo `v` (volumen) en las velas — disponible en Binance Futures klines.
// Documentación: docs/arquitectura/ic-matrix/teoria/indicadores/force-index.md

export interface ForceIndexData {
  raw:  number[];  // (close - close_prev) × volume, no suavizado
  fi2:  number[];  // EMA(2) — timing S2 de Elder
  fi13: number[];  // EMA(13) — dirección intermedia
}

export function calcForceIndex(candles: Candle[]): ForceIndexData {
  const n   = candles.length;
  const raw = new Array<number>(n).fill(NaN);
  for (let i = 1; i < n; i++) {
    raw[i] = (candles[i].c - candles[i - 1].c) * candles[i].v;
  }
  const fi2  = ema(raw.map((v, i) => isNaN(v) ? 0 : v), 2);
  const fi13 = ema(raw.map((v, i) => isNaN(v) ? 0 : v), 13);
  // Restaurar NaN en el warm-up
  fi2[0]  = NaN;
  fi13[0] = NaN;
  return { raw, fi2, fi13 };
}

// ─── Stochastic Oscillator (Lane) ─────────────────────────────────────────────
// %K mide la posición del cierre relativa al rango (HH - LL) del período.
// Complementa RSI: RSI mide velocidad del momentum; Stochastic mide posición en rango.
// En Triple Screen (S2 alternativo): %K > 80 en 1h = rebote en sobrecompra → SHORT.
//   %K < 20 en 1h = retroceso en sobreventa → LONG.
// Documentación: docs/arquitectura/ic-matrix/teoria/indicadores/stochastic.md

export interface StochasticData {
  k: number[];  // %K = (close - LL_n) / (HH_n - LL_n) × 100
  d: number[];  // %D = SMA(dPeriod) de %K — línea de señal
}

export function calcStochastic(
  candles:  Candle[],
  kPeriod = 14,
  dPeriod = 3,
): StochasticData {
  const n = candles.length;
  const k = new Array<number>(n).fill(NaN);
  const d = new Array<number>(n).fill(NaN);

  for (let i = kPeriod - 1; i < n; i++) {
    const slice = candles.slice(i - kPeriod + 1, i + 1);
    const hh = Math.max(...slice.map(c => c.h));
    const ll = Math.min(...slice.map(c => c.l));
    k[i] = hh !== ll ? (candles[i].c - ll) / (hh - ll) * 100 : 50;
  }

  for (let i = kPeriod + dPeriod - 2; i < n; i++) {
    const slice: number[] = [];
    for (let j = i - dPeriod + 1; j <= i; j++) {
      if (!isNaN(k[j])) slice.push(k[j]);
    }
    if (slice.length === dPeriod) {
      d[i] = slice.reduce((a, b) => a + b, 0) / dPeriod;
    }
  }

  return { k, d };
}

// ─── Trend Strength Analysis (TSA) — Pearson correlation(close, bar_index, n) ──
// Mide qué tan lineal fue el movimiento de precio en las últimas n barras.
// +1 = subida perfectamente lineal | 0 = sin tendencia | -1 = bajada perfectamente lineal
//
// Para S2 (timing de pullback):
//   SHORT: TSA 1h sube hacia +1 (pullback alcista en progreso) → cuando empieza a caer → entrar
//   LONG:  TSA 1h baja hacia -1 (retroceso bajista en progreso) → cuando empieza a subir → entrar
//
// Ventaja vs Force Index: puro precio, sin volumen, rango siempre [-1, +1].
// Equivale al R de una regresión lineal sobre las últimas n velas.
// Documentación: docs/arquitectura/ic-matrix/teoria/indicadores/tsa.md

export function calcTsa(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  const result = new Array<number>(n).fill(NaN);
  const meanX = (period - 1) / 2;  // media de [0,1,...,period-1] = (n-1)/2

  for (let i = period - 1; i < n; i++) {
    const closes = candles.slice(i - period + 1, i + 1).map(c => c.c);
    const meanY = closes.reduce((s, v) => s + v, 0) / period;

    let num = 0, denX = 0, denY = 0;
    for (let j = 0; j < period; j++) {
      const dx = j - meanX;
      const dy = closes[j] - meanY;
      num  += dx * dy;
      denX += dx * dx;
      denY += dy * dy;
    }
    const den = Math.sqrt(denX * denY);
    result[i] = den > 0 ? num / den : 0;
  }
  return result;
}

// ─── True Strength Index (TSI) — William Blau ─────────────────────────────────
// Normaliza el momentum de precio (cambio) por su magnitud absoluta, doble suavizado.
// TSI = 100 × DS(Δclose) / DS(|Δclose|)  donde DS = EMA(EMA(x, long), short)
//
// Signal = EMA(TSI, signalPeriod) — línea de señal (como MACD).
// Cruce TSI sobre signal = cambio de momentum.
// Divergencia TSI/precio = señal de agotamiento.
//
// Configuración para S2 1H en cripto: (13, 7, 7) — menos lag que los defaults (25,13,13).
// Documentación: docs/arquitectura/ic-matrix/teoria/indicadores/tsi.md

export interface TsiData {
  tsi:    number[];
  signal: number[];
}

export function calcTsiBlau(
  candles: Candle[],
  long = 13,
  short = 7,
  signalPeriod = 7,
): TsiData {
  const closes = candles.map(c => c.c);
  const n = closes.length;

  const pc  = new Array<number>(n).fill(0);
  const apc = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    pc[i]  = closes[i] - closes[i - 1];
    apc[i] = Math.abs(pc[i]);
  }

  const dsPC  = ema(ema(pc,  long), short);
  const dsAPC = ema(ema(apc, long), short);

  const tsiArr = dsPC.map((v, i) => dsAPC[i] !== 0 ? 100 * v / dsAPC[i] : 0);
  const sigArr = ema(tsiArr, signalPeriod);

  // Marcar warm-up como NaN
  const warmup = long + short - 1;
  for (let i = 0; i < warmup; i++) { tsiArr[i] = NaN; sigArr[i] = NaN; }

  return { tsi: tsiArr, signal: sigArr };
}

// ─── Choppiness Index (period 14) ─────────────────────────────────────────────
// CI = 100 × log10(ΣTR_n / (HH_n - LL_n)) / log10(n)
// Rango teórico: 0–100. Bandas Fibonacci: <38.2 trending, >61.8 choppy.
// Interpretación opuesta por mecanismo:
//   APEX  (ex-M1A): señales mejores con CI alto (chop → reversión más limpia)
//   ZONE  (ex-CIMA): señales mejores con CI bajo (tendencia → continuación válida)

export function calcChoppiness(candles: Candle[], period = 14): number[] {
  const n  = candles.length;
  const ci = new Array<number>(n).fill(NaN);
  if (n < period + 1) return ci;

  // True Range para cada barra
  const tr = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const c = candles[i], p = candles[i - 1];
    tr[i] = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
  }

  const logN = Math.log10(period);
  for (let i = period; i < n; i++) {
    const slice = candles.slice(i - period + 1, i + 1);
    const hh    = Math.max(...slice.map(c => c.h));
    const ll    = Math.min(...slice.map(c => c.l));
    const rng   = hh - ll;
    if (rng <= 0) continue;
    const sumTr = tr.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0);
    ci[i] = 100 * Math.log10(sumTr / rng) / logN;
  }
  return ci;
}

// ─── ADX (Wilder, period 14) ──────────────────────────────────────────────────
// Average Directional Index — mide fuerza de tendencia (no dirección).
// <20 débil/chop, 20-30 tendencia moderada, ≥30 tendencia fuerte.
// Nota: en las matrices de SOL no discrimina WR. Se incluye para completitud.

export function calcAdx(candles: Candle[], period = 14): number[] {
  const n   = candles.length;
  const adx = new Array<number>(n).fill(NaN);
  if (n < period * 2) return adx;

  const tr  = new Array<number>(n).fill(0);
  const pdm = new Array<number>(n).fill(0);
  const ndm = new Array<number>(n).fill(0);

  for (let i = 1; i < n; i++) {
    const c = candles[i], p = candles[i - 1];
    tr[i]  = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
    const up   = c.h - p.h;
    const down = p.l - c.l;
    pdm[i] = (up > down && up > 0) ? up : 0;
    ndm[i] = (down > up && down > 0) ? down : 0;
  }

  let tr14 = tr.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let pd14 = pdm.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let nd14 = ndm.slice(1, period + 1).reduce((a, b) => a + b, 0);

  const dxArr: number[] = [];
  for (let i = period + 1; i < n; i++) {
    tr14 = tr14 - tr14 / period + tr[i];
    pd14 = pd14 - pd14 / period + pdm[i];
    nd14 = nd14 - nd14 / period + ndm[i];
    const diP = tr14 > 0 ? 100 * pd14 / tr14 : 0;
    const diN = tr14 > 0 ? 100 * nd14 / tr14 : 0;
    const sum = diP + diN;
    dxArr.push(sum > 0 ? 100 * Math.abs(diP - diN) / sum : 0);
  }

  const offset = period + 1;
  let adxVal = dxArr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  adx[offset + period - 1] = adxVal;
  for (let i = period; i < dxArr.length; i++) {
    adxVal = (adxVal * (period - 1) + dxArr[i]) / period;
    adx[offset + i] = adxVal;
  }
  return adx;
}

// ─── Kaufman Efficiency Ratio (Directional) ───────────────────────────────────
// Mide eficiencia del movimiento de precio. Rango -1 a +1.
// +1 = precio subió perfectamente recto (uptrend eficiente)
// -1 = precio bajó perfectamente recto (downtrend eficiente)
//  0 = precio zigzagueó sin avanzar (chop)
//
// kerSlope = KER[i] - KER[i-slopePeriod]: captura si la eficiencia está
// creciendo (señal en formación) o declinando (momentum cediendo — divergencia).

/**
 * RSI Percentile Rank (RPR) — normalización ordinal del RSI dentro de su propia
 * distribución reciente. Alternativa robusta a StochRSI (usa rank ordinal en lugar
 * de min/max, por lo que no es sensible a outliers extremos en la ventana).
 *
 * Resultado: 0-100 donde 70 = "el RSI actual supera al 70% de los valores recientes".
 * Permite comparar señales entre símbolos con regímenes distintos (bull/bear) sin
 * requerir umbrales absolutos por símbolo. Fundamento teórico: Constance Brown (1999).
 *
 * @param rsiArr   Array de valores RSI pre-calculados (output de calcWilderRsi)
 * @param period   Lookback en barras. Recomendado: 200 (8d), 500 (21d), 1000 (42d)
 */
export function calcRsiPercentileRank(rsiArr: number[], period = 500): number[] {
  const n   = rsiArr.length;
  const out = new Array<number>(n).fill(NaN);
  for (let i = period; i < n; i++) {
    const cur = rsiArr[i];
    if (isNaN(cur)) continue;
    let below = 0;
    for (let j = i - period; j < i; j++) {
      if (!isNaN(rsiArr[j]) && rsiArr[j] < cur) below++;
    }
    out[i] = (below / period) * 100;
  }
  return out;
}

export function calcKER(candles: Candle[], period = 10, slopePeriod = 3): { ker: number[]; kerSlope: number[] } {
  const n        = candles.length;
  const ker      = new Array<number>(n).fill(NaN);
  const kerSlope = new Array<number>(n).fill(NaN);

  for (let i = period; i < n; i++) {
    const netChange  = candles[i].c - candles[i - period].c;
    let   totalTravel = 0;
    for (let j = i - period + 1; j <= i; j++) {
      totalTravel += Math.abs(candles[j].c - candles[j - 1].c);
    }
    ker[i] = totalTravel > 0 ? netChange / totalTravel : 0;
  }

  for (let i = period + slopePeriod; i < n; i++) {
    if (!isNaN(ker[i]) && !isNaN(ker[i - slopePeriod])) {
      kerSlope[i] = ker[i] - ker[i - slopePeriod];
    }
  }

  return { ker, kerSlope };
}
