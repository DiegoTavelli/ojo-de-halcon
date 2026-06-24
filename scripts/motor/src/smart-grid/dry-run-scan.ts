/**
 * dry-run-scan.ts
 * Emula el dailyScan sin ejecutar órdenes.
 * Corre: ts-node --transpile-only scripts/motor/src/smart-grid/dry-run-scan.ts
 */

import axios from 'axios';
import {
  SG_ACTIVE_SYMBOLS,
  SG_SYMBOL_PARAMS,
  SG_ENGINE_CONFIG,
  ATR_SPACING_K,
  ATR_SPACING_MIN,
  ATR_SPACING_MAX,
} from './smart-grid.config';

const BASE = 'https://fapi.binance.com';

interface Candle {
  ts: number;
  o: number;
  h: number;
  l: number;
  c: number;
  vol: number;
}

async function fetchCandles(symbol: string, limit: number): Promise<Candle[]> {
  const url = `${BASE}/fapi/v1/klines?symbol=${symbol}&interval=1d&limit=${limit}`;
  const { data } = await axios.get(url, { timeout: 8000 });
  return data.map((k: any[]) => ({
    ts: k[0],
    o: +k[1],
    h: +k[2],
    l: +k[3],
    c: +k[4],
    vol: +k[5],
  }));
}

function sma(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let s = 0;
    for (let j = i - period + 1; j <= i; j++) s += values[j];
    out[i] = s / period;
  }
  return out;
}

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = [...values];
  for (let i = 1; i < values.length; i++)
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  return out;
}

function calcImpulse(closes: number[]): string[] {
  const n = closes.length;
  const result = new Array<string>(n).fill('NEUTRAL');
  if (n < 35) return result;
  const e13 = ema(closes, 13);
  const ml = ema(closes, 12).map((v, i) => v - ema(closes, 26)[i]);
  const hist = ml.map((v, i) => v - ema(ml, 9)[i]);
  for (let i = 1; i < n; i++) {
    if (e13[i] > e13[i - 1] && hist[i] > hist[i - 1]) result[i] = 'BULL';
    else if (e13[i] < e13[i - 1] && hist[i] < hist[i - 1]) result[i] = 'BEAR';
    else result[i] = 'NEUTRAL';
  }
  return result;
}

function calcAtr(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  const atr = new Array<number>(n).fill(NaN);
  if (n < period + 1) return atr;
  let sum = 0;
  for (let i = 1; i <= period; i++)
    sum += Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - candles[i - 1].c),
      Math.abs(candles[i].l - candles[i - 1].c),
    );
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

function calcAdx(
  candles: Candle[],
  period = 14,
): { adx: number[]; diP: number[]; diN: number[] } {
  const n = candles.length;
  const adx = new Array<number>(n).fill(NaN);
  const diP = new Array<number>(n).fill(NaN);
  const diN = new Array<number>(n).fill(NaN);
  if (n < period * 2 + 2) return { adx, diP, diN };
  const trArr: number[] = [],
    dmP: number[] = [],
    dmN: number[] = [];
  for (let i = 1; i < n; i++) {
    const up = candles[i].h - candles[i - 1].h,
      down = candles[i - 1].l - candles[i].l;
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
  const diPArr: number[] = [],
    diNArr: number[] = [],
    dxArr: number[] = [];
  for (let i = period; i < trArr.length; i++) {
    sTr = sTr - sTr / period + trArr[i];
    sDmP = sDmP - sDmP / period + dmP[i];
    sDmN = sDmN - sDmN / period + dmN[i];
    const pdi = sTr > 0 ? (sDmP / sTr) * 100 : 0,
      ndi = sTr > 0 ? (sDmN / sTr) * 100 : 0;
    diPArr.push(pdi);
    diNArr.push(ndi);
    dxArr.push(pdi + ndi > 0 ? (Math.abs(pdi - ndi) / (pdi + ndi)) * 100 : 0);
  }
  const startIdx = period * 2;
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

function calcCI(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  const ci = new Array<number>(n).fill(NaN);
  const tr: number[] = [NaN];
  for (let i = 1; i < n; i++)
    tr.push(
      Math.max(
        candles[i].h - candles[i].l,
        Math.abs(candles[i].h - candles[i - 1].c),
        Math.abs(candles[i].l - candles[i - 1].c),
      ),
    );
  for (let i = period; i < n; i++) {
    const slice = candles.slice(i - period + 1, i + 1);
    const atrSum = tr
      .slice(i - period + 1, i + 1)
      .reduce((s, v) => s + (isNaN(v) ? 0 : v), 0);
    const range =
      Math.max(...slice.map((c) => c.h)) - Math.min(...slice.map((c) => c.l));
    if (range > 0 && atrSum > 0)
      ci[i] = (100 * Math.log10(atrSum / range)) / Math.log10(period);
  }
  return ci;
}

function classifyRegime(
  adxVal: number,
  diPVal: number,
  diNVal: number,
  ciVal: number,
  s1: string,
): string {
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

async function main() {
  console.log(
    '\n══════════════════════════════════════════════════════════════════',
  );
  console.log(' DRY-RUN SCAN — emulación dailyScan 03:05 UTC');
  console.log(
    '══════════════════════════════════════════════════════════════════',
  );
  console.log(
    `${'Símbolo'.padEnd(18)} ${'Régimen'.padEnd(12)} ${'ADX'.padEnd(7)} ${'ATR%'.padEnd(7)} ${'Spacing'.padEnd(9)} ${'Niveles'.padEnd(8)} Acción`,
  );
  console.log('─'.repeat(80));

  const wouldOpen: string[] = [];
  const wouldSkip: { sym: string; reason: string }[] = [];

  const NEUTRAL_REGIMES = new Set(['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY']);
  const LIMIT = SG_ENGINE_CONFIG.minCandlesRequired + 10;

  for (const symbol of SG_ACTIVE_SYMBOLS) {
    try {
      const candles = await fetchCandles(symbol, LIMIT);
      if (candles.length < SG_ENGINE_CONFIG.minCandlesRequired) {
        wouldSkip.push({ sym: symbol, reason: 'NO_DATA' });
        console.log(
          `${symbol.padEnd(18)} ${'?'.padEnd(12)} ${'—'.padEnd(7)} ${'—'.padEnd(7)} ${'—'.padEnd(9)} ${'—'.padEnd(8)} SKIP_NO_DATA`,
        );
        continue;
      }

      const closes = candles.map((c) => c.c);
      const s1Arr = calcImpulse(closes);
      const { adx, diP, diN } = calcAdx(candles, SG_ENGINE_CONFIG.atrPeriod);
      const ciArr = calcCI(candles, SG_ENGINE_CONFIG.ciPeriod);
      const last = candles.length - 1;

      const regime = classifyRegime(
        adx[last],
        diP[last],
        diN[last],
        ciArr[last],
        s1Arr[last],
      );
      const price = candles[last].c;
      const adxVal = adx[last];

      const atrArr = calcAtr(candles, SG_ENGINE_CONFIG.atrPeriod);
      const atr = atrArr[last];
      const atrPct = atr / price;
      const params = SG_SYMBOL_PARAMS[symbol];
      const spacingPct = Math.min(
        ATR_SPACING_MAX,
        Math.max(ATR_SPACING_MIN, atrPct * ATR_SPACING_K),
      );
      const halfRange = (atr * params.atrMult * 0.8) / 2;
      const numLevels = Math.max(2, Math.floor(halfRange / price / spacingPct));

      let action: string;
      if (!NEUTRAL_REGIMES.has(regime)) {
        action = `SKIP_${regime}`;
        wouldSkip.push({ sym: symbol, reason: regime });
      } else if (atrPct < params.minAtrPct) {
        action = `SKIP_ATR_LOW(${(atrPct * 100).toFixed(2)}%)`;
        wouldSkip.push({ sym: symbol, reason: 'ATR_LOW' });
      } else {
        action = `OPEN ±${((halfRange / price) * 100).toFixed(1)}%`;
        wouldOpen.push(symbol);
      }

      const adxStr = isNaN(adxVal) ? '—' : adxVal.toFixed(1);
      console.log(
        `${symbol.padEnd(18)} ${regime.padEnd(12)} ${adxStr.padEnd(7)} ${(atrPct * 100).toFixed(2).padEnd(7)} ${(spacingPct * 100).toFixed(2).padEnd(9)} ${String(numLevels).padEnd(8)} ${action}`,
      );

      await new Promise((r) => setTimeout(r, 80)); // throttle
    } catch (e) {
      wouldSkip.push({ sym: symbol, reason: 'ERROR' });
      console.log(
        `${symbol.padEnd(18)} ${'ERROR'.padEnd(12)} ${'—'.padEnd(7)} ${'—'.padEnd(7)} ${'—'.padEnd(9)} ${'—'.padEnd(8)} ${(e as Error).message.slice(0, 30)}`,
      );
    }
  }

  console.log(
    '\n══════════════════════════════════════════════════════════════════',
  );
  console.log(` ABRIRÍAN: ${wouldOpen.length} grids`);
  console.log(
    '──────────────────────────────────────────────────────────────────',
  );
  console.log(wouldOpen.join('  '));
  console.log(`\n NO ABREN: ${wouldSkip.length}`);
  const byReason: Record<string, string[]> = {};
  for (const { sym, reason } of wouldSkip) {
    if (!byReason[reason]) byReason[reason] = [];
    byReason[reason].push(sym);
  }
  for (const [reason, syms] of Object.entries(byReason)) {
    console.log(`  ${reason.padEnd(18)} ${syms.length} — ${syms.join(', ')}`);
  }
  console.log(
    '══════════════════════════════════════════════════════════════════\n',
  );
}

main().catch(console.error);
