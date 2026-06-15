/**
 * h70-volume-enhanced-robust.ts
 *
 * Backtest robusto: baseline vs modelo con volumeScore integrado en lupa.
 *
 * M1A enhanced: evaluateLupaM1A con volumeRatio (pico bajo = +pts, alto = -pts)
 * CIMA enhanced: evaluateLupaCima con volumeRatioAvg (agresión en lower high = +pts)
 *
 * 49 símbolos productivos. 3 períodos: IS / OOS / OOS_FRESH.
 * Comparación directa: n + WR + variación respecto a baseline.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h70-volume-enhanced-robust.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi, calcBB } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { evaluateLupaM1A } from '../../framework/model/lupa-m1a';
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
const VOL_LOOK  = 20;

interface Trade {
  sym:     string;
  ts:      number;
  win:     boolean;
  period:  'IS' | 'OOS' | 'OOS_FRESH';
  mech:    'M1A' | 'CIMA';
  baseOk:  boolean;
  enhOk:   boolean;
}

function period(ts: number): 'IS' | 'OOS' | 'OOS_FRESH' {
  if (ts >= OOS_FRESH) return 'OOS_FRESH';
  if (ts >= OOS_START) return 'OOS';
  return 'IS';
}

function avgVol(bars: { v: number }[], idx: number): number {
  let s = 0, c = 0;
  for (let k = Math.max(0, idx - VOL_LOOK); k < idx; k++) { s += bars[k].v; c++; }
  return c > 0 ? s / c : NaN;
}

function findPrev1h(ex: Rsi1hExtreme[], ts: number, ms = 16*3_600_000): Rsi1hExtreme | null {
  const cut = ts - ms; let best: Rsi1hExtreme | null = null;
  for (const e of ex) if (e.ts < ts && e.ts >= cut && (!best || e.ts > best.ts)) best = e;
  return best;
}

function wr(arr: { win: boolean }[]): string {
  return arr.length ? (arr.filter(t => t.win).length / arr.length * 100).toFixed(1) + '%' : 'N/A';
}
function nn(arr: unknown[]): string { return String(arr.length).padStart(6); }
function delta(a: string, b: string): string {
  if (a === 'N/A' || b === 'N/A') return '';
  const d = parseFloat(a) - parseFloat(b);
  return (d >= 0 ? '+' : '') + d.toFixed(1) + 'pp';
}

async function processSym(sym: string): Promise<Trade[]> {
  try {
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX,         TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX,         TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3_600_000, TO, false);
    if (bars15m.length < 500) return [];

    const map4h    = build4hContextMap(bars4h);
    const map1h    = build1hContextMap(bars1h);
    const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
    const bb15m    = calcBB(bars15m.map(b => b.c));
    const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
    const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

    const out: Trade[] = [];

    // ── M1A ──────────────────────────────────────────────────────────────────
    const m1aSignals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

    for (const signal of m1aSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (i + 3 >= bars15m.length) continue;
      if (!signal.c0Ok || !signal.h3Ok || !signal.fgOk) continue;

      const rsiNext  = rsi15m[i + 1];
      const rsiNext3 = rsi15m[i + 3];
      if (isNaN(rsiNext) || isNaN(rsiNext3)) continue;
      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext  : rsiNext  - m1Rsi;
      const drop3 = dir === 'SHORT' ? m1Rsi - rsiNext3 : rsiNext3 - m1Rsi;

      const bar   = bars15m[i];
      const range = bar.h - bar.l;
      const wickRatio = range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined;
      const rsiSlope3 = i >= 3 ? Math.abs(rsi15m[i] - rsi15m[i-3]) / 3 : undefined;
      const volAvg    = avgVol(bars15m, i);
      const volumeRatio = isNaN(volAvg) ? undefined : bars15m[i].v / volAvg;

      const commonInput = {
        rsiPeak: m1Rsi, direction: dir,
        peakCount: signal.peakCount, hInWindow: signal.hInWindow,
        drop1, drop3, rsiSlope3, wickRatio,
        rsi4hDirectional: signal.ctx4h.rsiDirectional,
        macdHistSlope4h:  signal.ctx4h.macdHistSlope,
        macdHistSlope1h:  signal.ctx1h.macdHistSlope,
        barsSinceFlip4h:  signal.ctx4h.barsSinceFlip,
        bb15m:            bb15m[i],
        rsi1h:            signal.ctx1h.rsi,
      };

      const baseResult = evaluateLupaM1A({ ...commonInput });
      const enhResult  = evaluateLupaM1A({ ...commonInput, volumeRatio });

      if (!baseResult.enterOnM1 && !enhResult.enterOnM1) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      out.push({
        sym, ts: signal.ts, win: sim.result === 'TP',
        period: period(signal.ts), mech: 'M1A',
        baseOk: baseResult.enterOnM1,
        enhOk:  enhResult.enterOnM1,
      });
    }

    // ── CIMA — modelo h57 (slope + LupaV1 con volumeScore) ───────────────────
    const cimaSignals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 48, thresholdLong: 52, from: FROM, to: TO,
    });

    for (const signal of cimaSignals) {
      const { m1Idx: i, dir, m1Rsi } = signal;
      if (dir === 'SHORT' && (m1Rsi < 48 || m1Rsi >= 62)) continue;
      if (dir === 'LONG'  && (m1Rsi <= 38 || m1Rsi > 52)) continue;
      if (i + 3 >= bars15m.length) continue;

      const rsiNext = rsi15m[i + 1];
      if (isNaN(rsiNext)) continue;
      const drop1 = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

      // slope gate h57
      const slotMs = 4*3_600_000;
      let idxNow = -1, idxPrev = -1;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow === -1 && bars1h[j].ts <= signal.ts)             idxNow  = j;
        if (idxNow !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
      }
      const slope1h = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      if (dir === 'SHORT' ? slope1h >= 0 : slope1h <= 0) continue;

      const prev1h  = dir === 'SHORT' ? findPrev1h(peaks1h, signal.ts) : findPrev1h(troughs1h, signal.ts);
      const bar     = bars15m[i];
      const range   = bar.h - bar.l;
      const wickRatio = range > 0 ? (bar.h - Math.max(bar.o, bar.c)) / range : undefined;
      const volAvg    = avgVol(bars15m, i);
      const volumeRatioAvg = isNaN(volAvg) ? undefined : bars15m[i].v / volAvg;

      const commonCima = {
        rsiPeak: m1Rsi, direction: dir, prev1hExtreme: prev1h,
        rsi1h: signal.ctx1h.rsi, wickRatio,
        macdHistSlope4h: signal.ctx4h.macdHistSlope,
        macdHistSlope1h: signal.ctx1h.macdHistSlope,
      };

      const baseResult = evaluateLupaCima({ ...commonCima });
      const enhResult  = evaluateLupaCima({ ...commonCima, volumeRatioAvg });

      if (!baseResult.enterOnCima && !enhResult.enterOnCima) continue;

      const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
      if (sim.result === 'OPEN') continue;

      out.push({
        sym, ts: signal.ts, win: sim.result === 'TP',
        period: period(signal.ts), mech: 'CIMA',
        baseOk: baseResult.enterOnCima,
        enhOk:  enhResult.enterOnCima,
      });
    }

    return out;
  } catch { return []; }
}

async function main() {
  console.log('\nCargando (49 símbolos) — h70 backtest robusto volume-enhanced...');
  const all: Trade[] = [];
  for (const sym of SYMBOLS) {
    all.push(...await processSym(sym));
    process.stdout.write('.');
  }
  console.log('\n');

  const periods: Array<{ label: string; fn: (t: Trade) => boolean }> = [
    { label: 'IS     (jun24→jun25)', fn: t => t.period === 'IS' },
    { label: 'OOS    (jun25→mar26)', fn: t => t.period === 'OOS' },
    { label: 'FRESCO (mar26→hoy)',   fn: t => t.period === 'OOS_FRESH' },
    { label: 'TOTAL',                fn: _ => true },
  ];

  for (const mech of ['M1A', 'CIMA'] as const) {
    const trades = all.filter(t => t.mech === mech);
    const base   = trades.filter(t => t.baseOk);
    const enh    = trades.filter(t => t.enhOk);
    const gained = trades.filter(t => !t.baseOk && t.enhOk);  // enhanced añade
    const lost   = trades.filter(t => t.baseOk  && !t.enhOk); // enhanced quita

    console.log('═'.repeat(74));
    console.log(` ${mech} — Baseline vs Volume-Enhanced`);
    console.log('═'.repeat(74));
    console.log(`${'Período'.padEnd(26)} ${'Base n'.padStart(7)} ${'Base WR'.padStart(8)} ${'Enh n'.padStart(7)} ${'Enh WR'.padStart(8)} ${'Δ WR'.padStart(8)}`);
    console.log('─'.repeat(66));

    for (const { label, fn } of periods) {
      const b = base.filter(fn);
      const e = enh.filter(fn);
      const bw = wr(b), ew = wr(e);
      console.log(`${label.padEnd(26)} ${nn(b)} ${bw.padStart(8)} ${nn(e)} ${ew.padStart(8)} ${delta(ew, bw).padStart(8)}`);
    }

    console.log(`\n  Trades GANADOS por enhanced (base no entraba):  n=${gained.length}  WR=${wr(gained)}`);
    console.log(`  Trades PERDIDOS por enhanced (base sí entraba):  n=${lost.length}  WR=${wr(lost)}`);
    console.log(`  → Enhanced filtra malos: WR perdidos = ${wr(lost)} (si <80% = buena poda)\n`);
  }

  // ── Estabilidad por símbolo OOS — M1A enhanced ─────────────────────────────
  console.log('═'.repeat(74));
  console.log(' M1A enhanced — WR OOS por símbolo');
  console.log(`${'Símbolo'.padEnd(16)} ${'Base n'.padStart(6)} ${'Base WR'.padStart(8)} ${'Enh n'.padStart(7)} ${'Enh WR'.padStart(8)} ${'Δ'.padStart(7)}`);
  console.log('─'.repeat(56));
  for (const sym of SYMBOLS) {
    const b = all.filter(t => t.sym === sym && t.mech === 'M1A' && t.baseOk && t.period === 'OOS');
    const e = all.filter(t => t.sym === sym && t.mech === 'M1A' && t.enhOk  && t.period === 'OOS');
    if (b.length < 5) continue;
    const bw = wr(b), ew = wr(e);
    console.log(`${sym.padEnd(16)} ${nn(b)} ${bw.padStart(8)} ${nn(e)} ${ew.padStart(8)} ${delta(ew, bw).padStart(7)}`);
  }

  console.log('═'.repeat(74) + '\n');
}

main().catch(console.error);
