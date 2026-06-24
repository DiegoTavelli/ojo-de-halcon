/**
 * h69-volume-ratio-peak.ts
 *
 * Valentini: el trigger es la "agresión visible" en el pico.
 * En nuestro sistema 15m: volumen relativo en la vela M1/CIMA.
 *
 * Para M1A:
 *   volumeRatio = vol[m1Idx] / avgVol(m1Idx-20)
 *   Hipótesis: alto volumeRatio = compradores atrapados = caída más fuerte → mejor WR
 *
 * Para CIMA (Valentini "second drive"):
 *   A) volumeRatio CIMA vs promedio: alto vol en lower high = vendedores agresivos ahí
 *   B) vol[cimaIdx] vs vol[priorPeakIdx]: segundo push más débil que el primero
 *      Busca el bar con RSI máximo en las últimas 24h antes del CIMA como "prior peak"
 *
 * Base: modelo h57 (slope gate + Lupa V1, sin c0/h3/fg).
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h69-volume-ratio-peak.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectM1A } from '../../framework/model/detector';
import { evaluateLupaCima } from '../../framework/model/lupa-cima';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';

const SYMBOLS: string[] = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT','AVAXUSDT','DOTUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT','LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT',
  'TIAUSDT','ENAUSDT','JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT','BCHUSDT',
  'LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT',
  'ETCUSDT','COMPUSDT','SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM      = new Date('2024-06-01T00:00:00Z').getTime();
const OOS_START = new Date('2025-06-01T00:00:00Z').getTime();
const OOS_FRESH = new Date('2026-03-01T00:00:00Z').getTime();
const TO        = Date.now();
const CTX       = 60 * 86_400_000;
const ATR_MULT  = 0.20;
const VOL_LOOKBACK = 20;

interface TradeM1A {
  ts:          number;
  win:         boolean;
  period:      'IS' | 'OOS' | 'OOS_FRESH';
  volumeRatio: number;  // vol[m1] / avgVol(m1-20)
}

interface TradeCima {
  ts:              number;
  win:             boolean;
  period:          'IS' | 'OOS' | 'OOS_FRESH';
  volumeRatioAvg:  number;  // vol[cima] / avgVol(cima-20)
  volumeVsPrior:   number;  // vol[cima] / vol[prior peak RSI en 24h] — NaN si no hay prior
}

function period(ts: number): 'IS' | 'OOS' | 'OOS_FRESH' {
  if (ts >= OOS_FRESH) return 'OOS_FRESH';
  if (ts >= OOS_START) return 'OOS';
  return 'IS';
}

function avgVol(bars: { v: number }[], idx: number, lookback = VOL_LOOKBACK): number {
  let sum = 0, cnt = 0;
  for (let k = Math.max(0, idx - lookback); k < idx; k++) {
    sum += bars[k].v; cnt++;
  }
  return cnt > 0 ? sum / cnt : NaN;
}

function findPrev1h(ex: Rsi1hExtreme[], ts: number, ms = 16*3_600_000): Rsi1hExtreme | null {
  const cut = ts - ms; let best: Rsi1hExtreme | null = null;
  for (const e of ex) if (e.ts < ts && e.ts >= cut && (!best || e.ts > best.ts)) best = e;
  return best;
}

function wr(arr: { win: boolean }[]): string {
  if (!arr.length) return '  N/A';
  return (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%';
}
function n(arr: unknown[]): string { return String(arr.length).padStart(6); }

async function processSym(sym: string): Promise<{ m1a: TradeM1A[]; cima: TradeCima[] }> {
  const empty = { m1a: [], cima: [] };
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,         TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,         TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3_600_000, TO, false);
    if (bars15m.length < 500) return empty;

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    // ── M1A: scanSignals estándar ──────────────────────────────────────────
    const m1aSignals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    const m1aOut: TradeM1A[] = [];

    for (const signal of m1aSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (i + 3 >= bars15m.length) continue;
      if (!signal.c0Ok || !signal.h3Ok || !signal.fgOk) continue;

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;
      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;
      const drop3 = dir === 'SHORT'
        ? m1Rsi - (rsi15m[i+3] ?? NaN)
        : (rsi15m[i+3] ?? NaN) - m1Rsi;

      const bar   = bars15m[i];
      const range = bar.h - bar.l;

      const result = detectM1A(signal, {
        drop1, drop3,
        rsiSlope3:        i >= 3 ? Math.abs(rsi15m[i] - rsi15m[i-3]) / 3 : undefined,
        wickRatio:        range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined,
        rsi4hDirectional: signal.ctx4h.rsiDirectional,
        macdHistSlope4h:  signal.ctx4h.macdHistSlope,
        macdHistSlope1h:  signal.ctx1h.macdHistSlope,
        barsSinceFlip4h:  signal.ctx4h.barsSinceFlip,
        rsi1h:            signal.ctx1h.rsi,
      }, drop1);

      if (!result?.fires) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      const volAvg = avgVol(bars15m, i);
      m1aOut.push({
        ts: signal.ts, win: sim.result === 'TP',
        period: period(signal.ts),
        volumeRatio: isNaN(volAvg) ? NaN : bars15m[i].v / volAvg,
      });
    }

    // ── CIMA: modelo h57 (slope + LupaV1) ────────────────────────────────
    const cimaSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });
    const cimaOut: TradeCima[] = [];

    for (const signal of cimaSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (dir === 'SHORT' && (m1Rsi < 48 || m1Rsi >= 62)) continue;
      if (dir === 'LONG'  && (m1Rsi <= 38 || m1Rsi > 52)) continue;
      if (i + 3 >= bars15m.length) continue;

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;
      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

      // slope gate (h57)
      const slotMs = 4*3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow === -1 && bars1h[j].ts <= signal.ts)             idxNow  = j;
        if (idxNow !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
      }
      const slope1h = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope1h >= 0 : slope1h <= 0) continue;

      // Lupa V1
      const prev1h  = dir === 'SHORT' ? findPrev1h(peaks1h, signal.ts) : findPrev1h(troughs1h, signal.ts);
      const bar     = bars15m[i];
      const range   = bar.h - bar.l;
      const lupa = evaluateLupaCima({
        rsiPeak: m1Rsi, direction: dir, prev1hExtreme: prev1h,
        rsi1h: signal.ctx1h.rsi,
        wickRatio: range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined,
        macdHistSlope4h: signal.ctx4h.macdHistSlope,
        macdHistSlope1h: signal.ctx1h.macdHistSlope,
      });
      if (!lupa.enterOnCima) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      // Volume A: vol[cima] vs promedio
      const volAvg = avgVol(bars15m, i);
      const volumeRatioAvg = isNaN(volAvg) ? NaN : bars15m[i].v / volAvg;

      // Volume B: vol[cima] vs vol del pico RSI previo en 24h (96 velas)
      // Prior peak = bar con RSI máximo (SHORT) o mínimo (LONG) en [i-96, i-2]
      let priorPeakIdx = -1, priorPeakRsi = dir === 'SHORT' ? -Infinity : Infinity;
      for (let k = Math.max(0, i - 96); k < i - 1; k++) {
        const r = rsi15m[k];
        if (isNaN(r)) continue;
        if (dir === 'SHORT' && r > priorPeakRsi) { priorPeakRsi = r; priorPeakIdx = k; }
        if (dir === 'LONG'  && r < priorPeakRsi) { priorPeakRsi = r; priorPeakIdx = k; }
      }
      const volumeVsPrior = priorPeakIdx >= 0
        ? bars15m[i].v / bars15m[priorPeakIdx].v
        : NaN;

      cimaOut.push({
        ts: signal.ts, win: sim.result === 'TP',
        period: period(signal.ts),
        volumeRatioAvg,
        volumeVsPrior,
      });
    }

    return { m1a: m1aOut, cima: cimaOut };
  } catch {
    return empty;
  }
}

// ─── Buckets helper ──────────────────────────────────────────────────────────

function showBuckets<T extends { win: boolean; period: string }>(
  trades: T[],
  label:  string,
  getBucket: (t: T) => string,
  buckets:   string[],
): void {
  console.log(`\n── ${label} ──────────────────────────────────────────────`);
  const header = `${'Bucket'.padEnd(18)} ${'IS_n'.padStart(6)} ${'IS_WR'.padStart(7)} ${'OOS_n'.padStart(7)} ${'OOS_WR'.padStart(7)} ${'FRESH_n'.padStart(8)} ${'FRESH_WR'.padStart(9)}`;
  console.log(header);
  console.log('─'.repeat(65));
  for (const b of buckets) {
    const g     = trades.filter(t => getBucket(t) === b);
    const is_   = g.filter(t => t.period === 'IS');
    const oos   = g.filter(t => t.period === 'OOS');
    const fresh = g.filter(t => t.period === 'OOS_FRESH');
    console.log(
      `${b.padEnd(18)} ${n(is_)} ${wr(is_).padStart(7)} ${n(oos)} ${wr(oos).padStart(7)} ${n(fresh)} ${wr(fresh).padStart(9)}`
    );
  }
}

async function main() {
  console.log('\nCargando (49 símbolos) — volume ratio en pico (Valentini)...');
  const allM1A:  TradeM1A[]  = [];
  const allCima: TradeCima[] = [];

  for (const sym of SYMBOLS) {
    const r = await processSym(sym);
    allM1A.push(...r.m1a);
    allCima.push(...r.cima);
    process.stdout.write('.');
  }
  console.log('\n');

  console.log('═'.repeat(70));
  console.log(' h69 — Volume Ratio en pico (Valentini AMT) — 49 símbolos');
  console.log('═'.repeat(70));

  // ── M1A: volumeRatio buckets ────────────────────────────────────────────
  const m1aBuckets = (t: TradeM1A): string => {
    const r = t.volumeRatio;
    if (isNaN(r))  return 'N/A';
    if (r < 0.5)   return '< 0.5x (muy bajo)';
    if (r < 0.8)   return '0.5-0.8x (bajo)';
    if (r < 1.2)   return '0.8-1.2x (normal)';
    if (r < 1.8)   return '1.2-1.8x (alto)';
    if (r < 3.0)   return '1.8-3.0x (muy alto)';
    return          '> 3.0x (extremo)';
  };
  showBuckets(allM1A, 'M1A — volumeRatio en la vela pico', m1aBuckets,
    ['< 0.5x (muy bajo)', '0.5-0.8x (bajo)', '0.8-1.2x (normal)',
     '1.2-1.8x (alto)', '1.8-3.0x (muy alto)', '> 3.0x (extremo)']);

  // ── CIMA: volumeRatioAvg buckets ────────────────────────────────────────
  const cimaVolAvgBuckets = (t: TradeCima): string => {
    const r = t.volumeRatioAvg;
    if (isNaN(r))  return 'N/A';
    if (r < 0.5)   return '< 0.5x';
    if (r < 0.8)   return '0.5-0.8x';
    if (r < 1.2)   return '0.8-1.2x';
    if (r < 1.8)   return '1.2-1.8x';
    if (r < 3.0)   return '1.8-3.0x';
    return          '> 3.0x';
  };
  showBuckets(allCima, 'CIMA — volumeRatio vs promedio 20 velas', cimaVolAvgBuckets,
    ['< 0.5x', '0.5-0.8x', '0.8-1.2x', '1.2-1.8x', '1.8-3.0x', '> 3.0x']);

  // ── CIMA: volumeVsPrior (second drive) ────────────────────────────────
  const cimaVsPriorBuckets = (t: TradeCima): string => {
    const r = t.volumeVsPrior;
    if (isNaN(r))  return 'N/A (sin prior)';
    if (r < 0.4)   return '< 0.4x (mucho más débil)';
    if (r < 0.7)   return '0.4-0.7x (más débil)';
    if (r < 1.0)   return '0.7-1.0x (algo más débil)';
    if (r < 1.5)   return '1.0-1.5x (similar)';
    return          '> 1.5x (más fuerte que prior)';
  };
  showBuckets(allCima, 'CIMA — vol CIMA / vol prior peak (Valentini second drive)', cimaVsPriorBuckets,
    ['N/A (sin prior)', '< 0.4x (mucho más débil)', '0.4-0.7x (más débil)',
     '0.7-1.0x (algo más débil)', '1.0-1.5x (similar)', '> 1.5x (más fuerte que prior)']);

  console.log('\n' + '═'.repeat(70) + '\n');
}

main().catch(console.error);
