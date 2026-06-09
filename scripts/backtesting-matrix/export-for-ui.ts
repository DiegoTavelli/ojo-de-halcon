/**
 * export-for-ui.ts
 *
 * Genera los JSON que consume la UI de backtesting visual:
 *   public/matrix/matrix-backtest-{SYMBOL}.json  — trades con pasos IC→Lupa→FS
 *   public/matrix/matrix-candles-{SYMBOL}.csv    — velas 15m para el chart
 *
 * Uso:
 *   ts-node --transpile-only export-for-ui.ts --symbol=SOLUSDT
 *   ts-node --transpile-only export-for-ui.ts --symbol=SOLUSDT --from=2026-05-01
 *
 * El JSON de trades incluye para cada operación los 4 pasos de la consola:
 *   step 1 — IC Signal (s1, ic4h, icir, n, capital, rsi1h_at_signal)
 *   step 2 — Lupa     (score, threshold, boost, breakdown)
 *   step 3 — Failure Swing (m1Rsi, m1Price, entryVela)
 *   step 4 — Resultado (TP/SL, exitPrice, barras, pnlPct)
 */

import * as fs   from 'fs';
import * as path from 'path';

import { fetchCandles }                  from './framework/data/fetcher';
import { build4hContextMap, build1hContextMap, lookup4h, lookup1h } from './framework/data/context-builder';
import type { BarContext4h }             from './framework/data/context-builder';
import { scanSignals }                   from './framework/engine/signal-scanner';
import { simulateTrade }                 from './framework/engine/trade-simulator';
import { extractFeatures }               from './framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from './framework/indicators/index';
import type { ImpulseState }             from './framework/indicators/index';

// ── CLI args ─────────────────────────────────────────────────────────────────

const args   = Object.fromEntries(process.argv.slice(2).map(a => { const [k,...v]=a.replace('--','').split('='); return [k,v.join('=')]; }));
const SYMBOL = ((args.symbol ?? 'SOLUSDT') as string).toUpperCase();
const FROM   = args.from
  ? new Date(args.from + 'T00:00:00Z').getTime()
  : new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;

// IS/OOS split — primer año IS, resto OOS (igual que los tests)
const IS_END = new Date('2024-06-01T00:00:00Z').getTime() + 365 * 86_400_000; // 2025-06-01

// ── Helpers ───────────────────────────────────────────────────────────────────

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;

interface WS { avgGain: number; avgLoss: number; prevClose: number; }
const wsStep = (s: WS, c: number, p = 14): WS => {
  const d = c - s.prevClose, g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
  return { avgGain: (s.avgGain*(p-1)+g)/p, avgLoss: (s.avgLoss*(p-1)+l)/p, prevClose: c };
};
const wsRsi = (s: WS) => s.avgLoss === 0 ? 100 : 100 - 100/(1+s.avgGain/s.avgLoss);

function calcLiveRsi1hExport(closes15m: number[], period = 14): number[] {
  const n = closes15m.length;
  const out = new Array<number>(n).fill(NaN);
  const c1h: number[] = [], idx1h: number[] = [];
  for (let i = 3; i < n; i += 4) { c1h.push(closes15m[i]); idx1h.push(i); }
  if (c1h.length <= period) return out;
  let sg = 0, sl = 0;
  for (let k = 1; k <= period; k++) { const d = c1h[k]-c1h[k-1]; if (d>0) sg+=d; else sl+=-d; }
  const states: (WS|null)[] = new Array(c1h.length).fill(null);
  states[period] = { avgGain: sg/period, avgLoss: sl/period, prevClose: c1h[period] };
  out[idx1h[period]] = wsRsi(states[period]!);
  for (let k = period+1; k < c1h.length; k++) { states[k] = wsStep(states[k-1]!, c1h[k]); out[idx1h[k]] = wsRsi(states[k]!); }
  let last: WS|null = null;
  for (let i = 0; i < n; i++) {
    if (i%4===3) { const k = Math.floor(i/4); if (states[k]) last = states[k]; }
    else if (last) out[i] = wsRsi(wsStep(last, closes15m[i]));
  }
  return out;
}

function enterThreshold(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  if (!hasV3) return score >= 4;
  return score >= (isLow(rsi1h, dir) ? 5 : 7);
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n  [export-for-ui] ${SYMBOL}  ${new Date(FROM).toISOString().slice(0,10)} → ${new Date(TO).toISOString().slice(0,10)}\n`);

  const bars4h  = await fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(SYMBOL, '15m', FROM - 8*3600_000, TO, false);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  const closes15m  = bars15m.map(b => b.c);
  const rsi15m     = calcWilderRsi(closes15m);
  const bb15m      = calcBB(closes15m);
  const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatio4h = calcAtrRatio(atr4hArr);
  const bars4hTs   = bars4h.map(b => b.ts);
  const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

  const signals = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  });

  // ── Live RSI 1h para Mecanismo B ─────────────────────────────────────────
  const liveRsi1h = calcLiveRsi1hExport(closes15m);

  interface TradeExport {
    id: number;
    isOos: 'IS' | 'OOS';
    direction: 'SHORT' | 'LONG';
    mechanism: 'A' | 'B';
    entryTs: number;   // ms
    exitTs: number;
    entryPrice: number;
    tpPrice: number;
    slPrice: number;
    exitPrice: number;
    result: 'TP' | 'SL';
    bars: number;
    pnlPct: number;
    // consola paso a paso
    icSignal: {
      s1: string; s1Btc?: string;
      ic4h: number; icir: number; n: number;
      rsi1hAtSignal: number;
      capital: number;
    };
    lupa: {
      score: number;
      threshold: number;
      boosted: boolean;
      rsi1h: number;
      rsiScore: number; peakScore: number; timingScore: number;
      slopeScore: number; wickScore: number; rsi4hScore: number;
      macdComboA: number; peakFlipPenalty: number;
    };
    failureSwing: {
      m1Rsi: number;
      m1Price: number;
      m1Ts: number;
    };
  }

  const trades: TradeExport[] = [];
  let id = 1;

  for (const sig of signals) {
    if (!sig.c0Ok || !sig.h3Ok || !sig.fgOk) continue;

    const sim = simulateTrade(sig, bars15m, {});
    if (sim.result === 'OPEN') continue;

    const features = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
    if (!features) continue;

    const v3    = features.lupaScoreV3;
    const rsi1h = sig.ctx1h.rsi;
    const dir   = sig.dir;
    const hasV3 = features.wickRatio != null || features.rsiSlope3 != null || features.rsi4hDirectional != null;

    if (!enterThreshold(v3, rsi1h, dir, hasV3)) continue;

    const boosted   = v3 < 7 && isLow(rsi1h, dir);
    const threshold = hasV3 ? (isLow(rsi1h, dir) ? 5 : 7) : 4;

    const entryIdx = bars15m.findIndex(b => b.ts >= sig.ts);
    const exitIdx  = Math.min(entryIdx + sim.bars, bars15m.length - 1);
    const exitTs   = bars15m[exitIdx]?.ts ?? sig.ts + sim.bars * 15 * 60_000;

    // Lupa breakdown — recalcular desde features
    const lupaRsiScore =
      dir === 'SHORT'
        ? features.rsiPeak >= 75 ? 3 : features.rsiPeak >= 70 ? 2 : features.rsiPeak >= 65 ? 1 : 0
        : features.rsiPeak <= 25 ? 3 : features.rsiPeak <= 30 ? 2 : features.rsiPeak <= 35 ? 1 : 0;
    const lupaPeakScore  = Math.min(sig.peakCount, 2);
    const lupaTiming     = sig.hInWindow <= 1 ? 1 : 0;
    const lupaSlope      = features.rsiSlope3 != null ? (features.rsiSlope3 > 4 ? 2 : features.rsiSlope3 > 2 ? 1 : 0) : 0;
    const lupaWick       = features.wickRatio != null ? (features.wickRatio < 0.20 ? 3 : features.wickRatio < 0.35 ? 1 : 0) : 0;
    const lupaRsi4h      = features.rsi4hDirectional != null && features.rsi4hDirectional >= 65 ? 1 : 0;
    const lupaMacd       = features.macdComboA ?? 0;
    const lupaPenalty    = features.peakFlipPenalty ?? 0;

    trades.push({
      id: id++,
      isOos: sig.ts >= IS_END ? 'OOS' : 'IS',
      direction: dir,
      mechanism: 'A',
      entryTs: sig.ts,
      exitTs,
      entryPrice: sim.entryPrice,
      tpPrice:    sim.tpPrice,
      slPrice:    sim.slPrice,
      exitPrice:  sim.result === 'TP' ? sim.tpPrice : sim.slPrice,
      result:     sim.result as 'TP' | 'SL',
      bars:       sim.bars,
      pnlPct:     sim.result === 'TP'
        ? Math.abs(sim.tpPrice - sim.entryPrice) / sim.entryPrice * 100
        : -Math.abs(sim.slPrice - sim.entryPrice) / sim.entryPrice * 100,
      icSignal: {
        s1:             sig.ctx4h.s1,
        ic4h:           sig.ctx4h.macdHist ?? 0,
        icir:           0,
        n:              0,
        rsi1hAtSignal:  rsi1h,
        capital:        0,
      },
      lupa: {
        score: v3, threshold, boosted, rsi1h,
        rsiScore: lupaRsiScore, peakScore: lupaPeakScore, timingScore: lupaTiming,
        slopeScore: lupaSlope, wickScore: lupaWick, rsi4hScore: lupaRsi4h,
        macdComboA: lupaMacd, peakFlipPenalty: lupaPenalty,
      },
      failureSwing: {
        m1Rsi:  sig.m1Rsi,
        m1Price: sim.entryPrice,
        m1Ts:    sig.ts,
      },
    });
  }

  // ── Mecanismo B — señales de pico simultáneo live RSI 1h + RSI 15m ────────

  const baseIdxSet = new Set(signals
    .filter(s => s.c0Ok && s.fgOk)
    .map(s => s.m1Idx));

  const THR_1H = 60;
  const THR_15M = 45;
  const limit = bars15m.length - 3;

  for (let i = 41; i < limit; i++) {
    const ts = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;
    if (baseIdxSet.has(i)) continue;

    const rL = liveRsi1h[i], rLp = liveRsi1h[i-1], rLn = liveRsi1h[i+1];
    if (isNaN(rL) || isNaN(rLp) || isNaN(rLn)) continue;
    const r = rsi15m[i], rp = rsi15m[i-1], rn = rsi15m[i+1];
    if (isNaN(r) || isNaN(rp) || isNaN(rn)) continue;

    const peakS = rL >= THR_1H && rL > rLp && rL > rLn && r >= THR_15M && r > rp && r > rn;
    const peakL = rL <= (100-THR_1H) && rL < rLp && rL < rLn && r <= (100-THR_15M) && r < rp && r < rn;
    if (!peakS && !peakL) continue;

    const dir: 'SHORT' | 'LONG' = peakS ? 'SHORT' : 'LONG';
    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;
    const s1 = ctx4h.s1 as ImpulseState;
    const c0Ok = dir === 'SHORT' ? (s1 === 'BEAR' || s1 === 'NEUTRAL') : (s1 === 'BULL' || s1 === 'NEUTRAL');
    if (!c0Ok) continue;

    const hInWindow = Math.floor(((ts / 3_600_000) % 4));
    let peakCount = 0;
    for (let j = Math.max(0, i - 40); j < i - 1; j++) {
      const rv = rsi15m[j];
      if (isNaN(rv) || isNaN(rsi15m[j-1]) || isNaN(rsi15m[j+1])) continue;
      if (dir === 'SHORT' && rv >= 55 && rv > rsi15m[j-1] && rv > rsi15m[j+1]) peakCount++;
      if (dir === 'LONG'  && rv <= 45 && rv < rsi15m[j-1] && rv < rsi15m[j+1]) peakCount++;
    }
    let score = 0;
    if (dir === 'SHORT') {
      if (r >= 75) score += 3; else if (r >= 70) score += 2; else if (r >= 65) score += 1;
    } else {
      if (r <= 25) score += 3; else if (r <= 30) score += 2; else if (r <= 35) score += 1;
    }
    if (peakCount >= 3) score += 2; else if (peakCount >= 2) score += 1;
    if (hInWindow <= 1) score += 1;
    const synSig = {
      ts, dir, m1Idx: i, m1Bar: bars15m[i], m1Rsi: r,
      ctx4h, ctx1h,
      c0Ok: true, h3Ok: hInWindow < 3, fgOk: true,
      hInWindow, peakCount, score,
      rsiStrong: dir === 'SHORT' ? r >= 65 : r <= 35,
    } as any;

    const ft = extractFeatures(synSig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;
    const v3 = ft.lupaScoreV3;
    if (v3 < (isLow(rL, dir) ? 5 : 7)) continue;

    const sim = simulateTrade(synSig, bars15m, {});
    if (sim.result === 'OPEN') continue;

    const entryIdx = i;
    const exitIdx  = Math.min(entryIdx + sim.bars, bars15m.length - 1);
    const exitTs   = bars15m[exitIdx]?.ts ?? ts + sim.bars * 15 * 60_000;

    trades.push({
      id: id++,
      isOos: ts >= IS_END ? 'OOS' : 'IS',
      direction: dir,
      mechanism: 'B',
      entryTs: ts,
      exitTs,
      entryPrice: sim.entryPrice,
      tpPrice:    sim.tpPrice,
      slPrice:    sim.slPrice,
      exitPrice:  sim.result === 'TP' ? sim.tpPrice : sim.slPrice,
      result:     sim.result as 'TP' | 'SL',
      bars:       sim.bars,
      pnlPct:     sim.result === 'TP'
        ? Math.abs(sim.tpPrice - sim.entryPrice) / sim.entryPrice * 100
        : -Math.abs(sim.slPrice - sim.entryPrice) / sim.entryPrice * 100,
      icSignal: { s1: ctx4h.s1, ic4h: 0, icir: 0, n: 0, rsi1hAtSignal: rL, capital: 0 },
      lupa: {
        score: v3, threshold: isLow(rL, dir) ? 5 : 7, boosted: false, rsi1h: rL,
        rsiScore: 0, peakScore: 0, timingScore: 0,
        slopeScore: 0, wickScore: 0, rsi4hScore: 0,
        macdComboA: 0, peakFlipPenalty: 0,
      },
      failureSwing: { m1Rsi: r, m1Price: sim.entryPrice, m1Ts: ts },
    });
  }

  // Ordenar por timestamp
  trades.sort((a, b) => a.entryTs - b.entryTs);
  trades.forEach((t, i) => { t.id = i + 1; });

  // ── Candles CSV (desde FROM) ──────────────────────────────────────────────

  const relevantBars = bars15m.filter(b => b.ts >= FROM);
  const csvLines = ['timestamp,open,high,low,close,volume'];
  for (const b of relevantBars) {
    csvLines.push(`${b.ts},${b.o},${b.h},${b.l},${b.c},${b.v}`);
  }

  // ── Escribir a public/matrix ──────────────────────────────────────────────

  const outDir = path.resolve(__dirname, '../../../../binance bot/binance-front/public/matrix');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const tradesPath  = path.join(outDir, `matrix-backtest-${SYMBOL}.json`);
  const candlesPath = path.join(outDir, `matrix-candles-${SYMBOL}.csv`);

  const output = {
    symbol: SYMBOL,
    generatedAt: Date.now(),
    fromTs: FROM,
    toTs: TO,
    isEndTs: IS_END,
    trades,
  };

  fs.writeFileSync(tradesPath,  JSON.stringify(output, null, 2));
  fs.writeFileSync(candlesPath, csvLines.join('\n'));

  const wins = trades.filter(t => t.result === 'TP').length;
  const wr   = trades.length ? (wins / trades.length * 100).toFixed(1) : '0';
  console.log(`  ✅ ${SYMBOL}: ${trades.length} trades | WR=${wr}% | IS_END=${new Date(IS_END).toISOString().slice(0,10)}`);
  console.log(`  → ${tradesPath}`);
  console.log(`  → ${candlesPath}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
