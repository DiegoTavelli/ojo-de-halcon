/**
 * Pure squeeze (TTM) calculation — no I/O, no NestJS dependencies.
 * Mirrors the pattern of rsi-engine.ts / macd-engine.ts.
 */

import type { BollingerState, KeltnerState } from './squeeze.types';

export interface Kline {
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

function calcEMA(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = [...values];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function calcSMA(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let s = 0;
    for (let j = i - period + 1; j <= i; j++) s += values[j];
    out[i] = s / period;
  }
  return out;
}

function calcStdev(values: number[], period: number): number[] {
  const mean = calcSMA(values, period);
  const out = new Array<number>(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let s = 0;
    for (let j = i - period + 1; j <= i; j++) s += (values[j] - mean[i]) ** 2;
    out[i] = Math.sqrt(s / period);
  }
  return out;
}

function calcATR(klines: Kline[], period: number): number[] {
  const tr = klines.map((k, i) =>
    i === 0
      ? k.h - k.l
      : Math.max(
          k.h - k.l,
          Math.abs(k.h - klines[i - 1].c),
          Math.abs(k.l - klines[i - 1].c),
        ),
  );
  return calcEMA(tr, period);
}

function calcCI(klines: Kline[], period: number): number[] {
  const out = new Array<number>(klines.length).fill(50);
  for (let i = period - 1; i < klines.length; i++) {
    let trSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const pv = j === 0 ? klines[j].c : klines[j - 1].c;
      trSum += Math.max(
        klines[j].h - klines[j].l,
        Math.abs(klines[j].h - pv),
        Math.abs(klines[j].l - pv),
      );
    }
    const highSlice = klines.slice(i - period + 1, i + 1).map((k) => k.h);
    const lowSlice = klines.slice(i - period + 1, i + 1).map((k) => k.l);
    const rng = Math.max(...highSlice) - Math.min(...lowSlice);
    out[i] =
      rng > 0
        ? Math.max(
            0,
            Math.min(100, (100 * Math.log10(trSum / rng)) / Math.log10(period)),
          )
        : 50;
  }
  return out;
}

export interface SqueezeEngineResult {
  sqzOn: boolean;
  bb: BollingerState;
  kc: KeltnerState;
  ci14: number;
  ema20: number;
  slope: number;
  volRatio: number;
  s_ci: 0 | 1;
  s_sqz: 0 | 1;
  s_vol: 0 | 1;
}

/**
 * Computes TTM Squeeze state from closed klines.
 * Requires klines.length >= max(bbPeriod, kcPeriod, ciPeriod) + 4.
 */
export function calcSqueeze(
  closedKlines: Kline[],
  bbPeriod = 20,
  bbMult = 2.0,
  kcPeriod = 20,
  kcMult = 1.5,
  ciPeriod = 14,
  ciStrong = 35,
  sqzMinT1 = 5,
  volThr = 1.2,
  sqzDur = 0,
): SqueezeEngineResult | null {
  const minLen = Math.max(bbPeriod, kcPeriod, ciPeriod) + 4;
  if (closedKlines.length < minLen) return null;

  const closes = closedKlines.map((k) => k.c);
  const highs = closedKlines.map((k) => k.h);
  const lows = closedKlines.map((k) => k.l);
  const vols = closedKlines.map((k) => k.v);

  const bbMidArr = calcSMA(closes, bbPeriod);
  const bbDevArr = calcStdev(closes, bbPeriod);
  const bbUpArr = bbMidArr.map((m, i) => m + bbMult * bbDevArr[i]);
  const bbDnArr = bbMidArr.map((m, i) => m - bbMult * bbDevArr[i]);

  const ema20Arr = calcEMA(closes, 20);
  const atrArr = calcATR(closedKlines, kcPeriod);
  const kcUpArr = ema20Arr.map((e, i) => e + kcMult * atrArr[i]);
  const kcDnArr = ema20Arr.map((e, i) => e - kcMult * atrArr[i]);

  const ciArr = calcCI(closedKlines, ciPeriod);
  const volSma = calcSMA(vols, 20);

  const last = closedKlines.length - 1;

  const bbUp = bbUpArr[last];
  const bbDn = bbDnArr[last];
  const bbMid = bbMidArr[last];
  const ema20 = ema20Arr[last];
  const ci14 = ciArr[last];
  const atrV = atrArr[last];

  const kcUp = ema20 + kcMult * atrV;
  const kcDn = ema20 - kcMult * atrV;

  const sqzOn = bbUp <= kcUp && bbDn >= kcDn;
  const slope =
    last >= 3 ? (ema20Arr[last] - ema20Arr[last - 3]) / ema20Arr[last - 3] : 0;
  const volRat = volSma[last] > 0 ? vols[last] / volSma[last] : 1;

  return {
    sqzOn,
    bb: { upper: bbUp, lower: bbDn, mid: bbMid },
    kc: { upper: kcUp, lower: kcDn },
    ci14,
    ema20,
    slope,
    volRatio: volRat,
    s_ci: ci14 < ciStrong ? 1 : 0,
    s_sqz: sqzDur >= sqzMinT1 ? 1 : 0,
    s_vol: volRat >= volThr ? 1 : 0,
  };
}
