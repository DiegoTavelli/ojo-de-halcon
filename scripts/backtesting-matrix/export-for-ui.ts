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
import { build4hContextMap, build1hContextMap } from './framework/data/context-builder';
import type { BarContext4h }             from './framework/data/context-builder';
import { scanSignals, scanCimaSignalsProd } from './framework/engine/signal-scanner';
import { simulateTrade }                   from './framework/engine/trade-simulator';
import { extractFeatures }                 from './framework/engine/feature-extractor';
import { detectCimaProd }                  from './framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio } from './framework/indicators/index';
import type { ImpulseState }               from './framework/indicators/index';
import { calcSmc }                         from './framework/engine/smc-engine';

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

  interface TradeExport {
    id: number;
    isOos: 'IS' | 'OOS';
    direction: 'SHORT' | 'LONG';
    mechanism: 'M1A' | 'CIMA';
    entryTs: number;   // ms
    exitTs: number;
    entryPrice: number;
    tpPrice: number;
    slPrice: number;
    exitPrice: number;
    result: 'TP' | 'SL' | 'LOCK';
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
    if (!sig.c0Ok) continue;  // H3 y FG removidos — espeja producción actual

    // ── Gate PRICE_BREACH_M1H ──────────────────────────────────────────────
    // Réplica del gate de producción: si la vela siguiente al M1 ya superó m1High,
    // el Trigger hubiera detectado el breach antes de entrar → Option B → skip.
    const m1High = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;
    const nextBar = bars15m[sig.m1Idx + 1];
    if (nextBar) {
      const breach = sig.dir === 'SHORT' ? nextBar.h >= m1High : nextBar.l <= m1High;
      if (breach) continue;
    }

    // ── Gate CHOCH_INVALIDATION ────────────────────────────────────────────
    // Corre SMC sobre velas cerradas hasta el M1 (inclusive).
    // Si el último CHoCH tiene bias contrario a la dirección y ocurrió en el M1 → veto.
    if (sig.m1Idx >= 50) {
      const smcCandles = bars15m.slice(0, sig.m1Idx + 1).map((b) => ({
        time: b.ts,
        open: b.o, high: b.h, low: b.l, close: b.c,
      }));
      const smc = calcSmc(smcCandles, 50, 5);
      const lastChoch = smc.lastChoch;
      if (
        lastChoch !== null &&
        lastChoch.time >= sig.ts &&
        (sig.dir === 'SHORT' ? lastChoch.bias === 'BULLISH' : lastChoch.bias === 'BEARISH')
      ) {
        continue;
      }
    }

    const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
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
      mechanism: 'M1A',
      entryTs: sig.ts,
      exitTs,
      entryPrice: sim.entryPrice,
      tpPrice:    sim.tpPrice,
      slPrice:    sim.slPrice,
      exitPrice:  sim.result === 'TP' ? sim.tpPrice : sim.slPrice,
      result:     sim.result as 'TP' | 'SL' | 'LOCK',
      bars:       sim.bars,
      pnlPct:     sim.result === 'TP'
        ? Math.abs(sim.tpPrice - sim.entryPrice) / sim.entryPrice * 100
        : sim.result === 'LOCK'
          ? Math.abs(sim.slPrice - sim.entryPrice) / sim.entryPrice * 100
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

  // ── CIMA — Cardwell Negative/Positive Reversal ───────────────────────────
  // Excluye índices ya capturados por M1A para evitar duplicados.
  const m1aIdxSet = new Set(signals.filter(s => s.c0Ok).map(s => s.m1Idx));

  const cimaSignals = scanCimaSignalsProd(bars15m, map4h, map1h, { from: FROM, to: TO });

  for (const sig of cimaSignals) {
    if (m1aIdxSet.has(sig.m1Idx)) continue;

    // Drop RSI desde peak CIMA hasta siguiente vela
    const dropRsi = sig.m1Rsi - (rsi15m[sig.m1Idx + 1] ?? sig.m1Rsi);
    const cima = detectCimaProd(sig, dropRsi);
    if (!cima || !cima.fires) continue;

    // Gate PRICE_BREACH_M1H (igual que M1A)
    const m1High = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;
    const nextBar = bars15m[sig.m1Idx + 1];
    if (nextBar) {
      const breach = sig.dir === 'SHORT' ? nextBar.h >= m1High : nextBar.l <= m1High;
      if (breach) continue;
    }

    // Gate CHOCH_INVALIDATION (igual que M1A)
    if (sig.m1Idx >= 50) {
      const smcCandles = bars15m.slice(0, sig.m1Idx + 1).map((b) => ({
        time: b.ts, open: b.o, high: b.h, low: b.l, close: b.c,
      }));
      const smc = calcSmc(smcCandles, 50, 5);
      const lastChoch = smc.lastChoch;
      if (
        lastChoch !== null &&
        lastChoch.time >= sig.ts &&
        (sig.dir === 'SHORT' ? lastChoch.bias === 'BULLISH' : lastChoch.bias === 'BEARISH')
      ) continue;
    }

    const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
    if (sim.result === 'OPEN') continue;

    const entryIdx = bars15m.findIndex(b => b.ts >= sig.ts);
    const exitIdx  = Math.min(entryIdx + sim.bars, bars15m.length - 1);
    const exitTs   = bars15m[exitIdx]?.ts ?? sig.ts + sim.bars * 15 * 60_000;

    trades.push({
      id: id++,
      isOos: sig.ts >= IS_END ? 'OOS' : 'IS',
      direction: sig.dir,
      mechanism: 'CIMA',
      entryTs: sig.ts,
      exitTs,
      entryPrice: sim.entryPrice,
      tpPrice:    sim.tpPrice,
      slPrice:    sim.slPrice,
      exitPrice:  sim.result === 'TP' ? sim.tpPrice : sim.slPrice,
      result:     sim.result as 'TP' | 'SL' | 'LOCK',
      bars:       sim.bars,
      pnlPct:     sim.result === 'TP'
        ? Math.abs(sim.tpPrice - sim.entryPrice) / sim.entryPrice * 100
        : sim.result === 'LOCK'
          ? Math.abs(sim.slPrice - sim.entryPrice) / sim.entryPrice * 100
          : -Math.abs(sim.slPrice - sim.entryPrice) / sim.entryPrice * 100,
      icSignal: { s1: sig.ctx4h.s1, ic4h: 0, icir: 0, n: 0, rsi1hAtSignal: sig.ctx1h.rsi, capital: 0 },
      lupa: {
        score: cima.score, threshold: 0, boosted: false, rsi1h: sig.ctx1h.rsi,
        rsiScore: 0, peakScore: 0, timingScore: 0,
        slopeScore: 0, wickScore: 0, rsi4hScore: 0,
        macdComboA: 0, peakFlipPenalty: 0,
      },
      failureSwing: { m1Rsi: sig.m1Rsi, m1Price: sim.entryPrice, m1Ts: sig.ts },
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

  const nTP   = trades.filter(t => t.result === 'TP').length;
  const nLOCK = trades.filter(t => t.result === 'LOCK').length;
  const nSL   = trades.filter(t => t.result === 'SL').length;
  const wr    = trades.length ? ((nTP + nLOCK) / trades.length * 100).toFixed(1) : '0';
  console.log(`  ✅ ${SYMBOL}: ${trades.length} trades | WR=${wr}% (TP=${nTP} LOCK=${nLOCK} SL=${nSL}) | IS_END=${new Date(IS_END).toISOString().slice(0,10)}`);
  console.log(`  → ${tradesPath}`);
  console.log(`  → ${candlesPath}\n`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
