/**
 * regime-detector.service.ts
 *
 * Clasifica el régimen de mercado sobre velas diarias.
 * Puerto directo de framework/engine/regime.ts al motor productivo.
 *
 * Usa ADX(14) + DI+/DI- + Choppiness Index(14) + MACD Impulse (S1) + SMA50.
 * Output: SgRegimeSnapshot con el estado del último bar.
 */

import { Injectable, Logger } from '@nestjs/common';
import { FetcherService } from '../../fetcher/fetcher.service';
import { SG_ENGINE_CONFIG } from '../smart-grid.config';
import type {
  SgRegime,
  SgRegimeSnapshot,
  SgTrendDir,
  SgImpulse,
} from '../smart-grid.types';

interface Candle {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  vol: number;
}

@Injectable()
export class RegimeDetectorService {
  private readonly logger = new Logger(RegimeDetectorService.name);

  constructor(private readonly fetcher: FetcherService) {}

  async detect(symbol: string): Promise<SgRegimeSnapshot | null> {
    try {
      const candles = await this.fetcher.symKlines(
        symbol,
        '1d',
        SG_ENGINE_CONFIG.minCandlesRequired + 10,
      );
      if (candles.length < SG_ENGINE_CONFIG.minCandlesRequired) {
        this.logger.warn(
          `${symbol}: solo ${candles.length} velas diarias — se necesitan ${SG_ENGINE_CONFIG.minCandlesRequired}`,
        );
        return null;
      }

      const closes = candles.map((c) => c.c);
      const s1Arr = this.calcImpulse(closes);
      const { adx, diP, diN } = this.calcAdx(
        candles,
        SG_ENGINE_CONFIG.atrPeriod,
      );
      const ci = this.calcCI(candles, SG_ENGINE_CONFIG.ciPeriod);
      const sma50 = this.sma(closes, SG_ENGINE_CONFIG.smaPeriod);

      const last = candles.length - 1;
      const regime = this.classifyRegime(
        adx[last],
        diP[last],
        diN[last],
        ci[last],
        s1Arr[last],
      );

      let trendDir: SgTrendDir | null = null;
      if (regime === 'TRENDING') {
        trendDir = diP[last] > diN[last] ? 'LONG' : 'SHORT';
      }

      return {
        symbol,
        regime,
        trendDir,
        adx: adx[last],
        diP: diP[last],
        diN: diN[last],
        ci: ci[last],
        s1: s1Arr[last] as SgImpulse,
        sma50: sma50[last],
        price: candles[last].c,
        ts: candles[last].ts,
      };
    } catch (e) {
      this.logger.error(
        `${symbol}: error detectando régimen — ${(e as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Calcula el ATR para los límites del grid.
   * Retorna el ATR del último bar.
   */
  async getAtr(symbol: string): Promise<number | null> {
    try {
      const candles = await this.fetcher.symKlines(symbol, '1d', 30);
      const atr = this.calcAtr(candles, SG_ENGINE_CONFIG.atrPeriod);
      const last = candles.length - 1;
      return isNaN(atr[last]) ? null : atr[last];
    } catch {
      return null;
    }
  }

  // ─── Indicadores (iguales al framework, sin dependencias externas) ────────────

  private sma(values: number[], period: number): number[] {
    const n = values.length;
    const out = new Array<number>(n).fill(NaN);
    for (let i = period - 1; i < n; i++) {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += values[j];
      out[i] = sum / period;
    }
    return out;
  }

  private ema(values: number[], period: number): number[] {
    const k = 2 / (period + 1);
    const out = [...values];
    for (let i = 1; i < values.length; i++) {
      out[i] = values[i] * k + out[i - 1] * (1 - k);
    }
    return out;
  }

  private calcImpulse(closes: number[]): SgImpulse[] {
    const n = closes.length;
    const result = new Array<SgImpulse>(n).fill('NEUTRAL');
    if (n < 35) return result;

    const e13 = this.ema(closes, 13);
    const ml12 = this.ema(closes, 12);
    const ml26 = this.ema(closes, 26);
    const ml = ml12.map((v, i) => v - ml26[i]);
    const sig = this.ema(ml, 9);
    const hist = ml.map((v, i) => v - sig[i]);

    for (let i = 1; i < n; i++) {
      const bullE = e13[i] > e13[i - 1];
      const bullH = hist[i] > hist[i - 1];
      if (bullE && bullH) result[i] = 'BULL';
      else if (!bullE && !bullH) result[i] = 'BEAR';
      else result[i] = 'NEUTRAL';
    }
    return result;
  }

  private calcAtr(candles: Candle[], period = 14): number[] {
    const n = candles.length;
    const atr = new Array<number>(n).fill(NaN);
    if (n < period + 1) return atr;

    let sum = 0;
    for (let i = 1; i <= period; i++) {
      sum += Math.max(
        candles[i].h - candles[i].l,
        Math.abs(candles[i].h - candles[i - 1].c),
        Math.abs(candles[i].l - candles[i - 1].c),
      );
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

  private calcAdx(
    candles: Candle[],
    period = 14,
  ): { adx: number[]; diP: number[]; diN: number[] } {
    const n = candles.length;
    const adx = new Array<number>(n).fill(NaN);
    const diP = new Array<number>(n).fill(NaN);
    const diN = new Array<number>(n).fill(NaN);
    if (n < period * 2 + 2) return { adx, diP, diN };

    const trArr: number[] = [];
    const dmP: number[] = [];
    const dmN: number[] = [];

    for (let i = 1; i < n; i++) {
      const up = candles[i].h - candles[i - 1].h;
      const down = candles[i - 1].l - candles[i].l;
      trArr.push(
        Math.max(
          candles[i].h - candles[i].l,
          Math.abs(candles[i].h - candles[i - 1].c),
          Math.abs(candles[i].l - candles[i - 1].c),
        ),
      );
      dmP.push(up > down && up > 0 ? up : 0);
      dmN.push(down > up && down > 0 ? down : 0);
    }

    let sTr = trArr.slice(0, period).reduce((a, b) => a + b, 0);
    let sDmP = dmP.slice(0, period).reduce((a, b) => a + b, 0);
    let sDmN = dmN.slice(0, period).reduce((a, b) => a + b, 0);

    const diPArr: number[] = [];
    const diNArr: number[] = [];
    const dxArr: number[] = [];

    for (let i = period; i < trArr.length; i++) {
      sTr = sTr - sTr / period + trArr[i];
      sDmP = sDmP - sDmP / period + dmP[i];
      sDmN = sDmN - sDmN / period + dmN[i];
      const pdi = sTr > 0 ? (sDmP / sTr) * 100 : 0;
      const ndi = sTr > 0 ? (sDmN / sTr) * 100 : 0;
      diPArr.push(pdi);
      diNArr.push(ndi);
      dxArr.push(pdi + ndi > 0 ? (Math.abs(pdi - ndi) / (pdi + ndi)) * 100 : 0);
    }

    const startIdx = period + period;
    let adxVal = dxArr.slice(0, period).reduce((a, b) => a + b, 0) / period;
    adx[startIdx] = adxVal;
    diP[startIdx] = diPArr[0];
    diN[startIdx] = diNArr[0];

    for (let i = 1; i < diPArr.length; i++) {
      adxVal = (adxVal * (period - 1) + dxArr[period + i - 1]) / period;
      const ci = startIdx + i;
      if (ci < n) {
        adx[ci] = adxVal;
        diP[ci] = diPArr[i];
        diN[ci] = diNArr[i];
      }
    }
    return { adx, diP, diN };
  }

  private calcCI(candles: Candle[], period = 14): number[] {
    const n = candles.length;
    const ci = new Array<number>(n).fill(NaN);
    const tr: number[] = [NaN];

    for (let i = 1; i < n; i++) {
      tr.push(
        Math.max(
          candles[i].h - candles[i].l,
          Math.abs(candles[i].h - candles[i - 1].c),
          Math.abs(candles[i].l - candles[i - 1].c),
        ),
      );
    }

    for (let i = period; i < n; i++) {
      const slice = candles.slice(i - period + 1, i + 1);
      const trSlice = tr.slice(i - period + 1, i + 1);
      const atrSum = trSlice.reduce((s, v) => s + (isNaN(v) ? 0 : v), 0);
      const range =
        Math.max(...slice.map((c) => c.h)) - Math.min(...slice.map((c) => c.l));
      if (range > 0 && atrSum > 0) {
        ci[i] = (100 * Math.log10(atrSum / range)) / Math.log10(period);
      }
    }
    return ci;
  }

  private classifyRegime(
    adxVal: number,
    diPVal: number,
    diNVal: number,
    ciVal: number,
    s1: SgImpulse,
  ): SgRegime {
    if (isNaN(adxVal) || isNaN(ciVal)) return 'NO_GRID';
    if (adxVal > 40) return 'NO_GRID';

    if (adxVal > 25) {
      if (diPVal > diNVal && s1 === 'BULL') return 'TRENDING';
      if (diNVal > diPVal && s1 === 'BEAR') return 'TRENDING';
      return 'NO_GRID';
    }

    if (adxVal < 20 && ciVal > 61.8) return 'LATERAL';
    if (adxVal < 20) return 'GRIS_CLEAN';
    return 'GRIS_NOISY';
  }
}
