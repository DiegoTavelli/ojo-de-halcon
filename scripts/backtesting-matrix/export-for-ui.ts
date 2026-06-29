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
import { scanSignals }                      from './framework/engine/signal-scanner';
import { simulateTrade }                   from './framework/engine/trade-simulator';
import { evaluateCIMA, evaluateM1A, M1A_CAPITAL_RATIO } from './framework/engine/gates';
import { calcWilderRsi }                   from './framework/indicators/index';
import { calcSmc }                         from './framework/engine/smc-engine';

/** Prev local peak/trough en RSI 1h antes del timestamp de señal — usado por evaluateCIMA */
function findPrevPeakRsi1h(
  b1h:   { ts: number }[],
  rsi1h: number[],
  sigTs: number,
  dir:   'SHORT' | 'LONG',
): number | null {
  let idx = -1;
  for (let i = 0; i < b1h.length; i++) {
    if (b1h[i].ts <= sigTs) idx = i; else break;
  }
  if (idx < 3) return null;
  for (let i = idx - 1; i >= 2; i--) {
    const r = rsi1h[i];
    if (isNaN(r) || isNaN(rsi1h[i - 1]) || isNaN(rsi1h[i + 1])) continue;
    if (dir === 'SHORT' && r > rsi1h[i - 1] && r > rsi1h[i + 1]) return r;
    if (dir === 'LONG'  && r < rsi1h[i - 1] && r < rsi1h[i + 1]) return r;
  }
  return null;
}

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


// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n  [export-for-ui] ${SYMBOL}  ${new Date(FROM).toISOString().slice(0,10)} → ${new Date(TO).toISOString().slice(0,10)}\n`);

  const bars4h  = await fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(SYMBOL, '15m', FROM - 8*3600_000, TO, false);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c), 14);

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
      breakdown?: string; anchorFired?: boolean; tierLabel?: string;
      capitalRatio?: number; rsi1hNorm?: number;
    };
    failureSwing: {
      m1Rsi: number;
      m1Price: number;
      m1Ts: number;
    };
  }

  const trades: TradeExport[] = [];
  let id = 1;

  // ── Loop unificado M1A + CIMA ─────────────────────────────────────────────
  // scanSignals() ya emite ambos mecanismos con el flag mechanism: 'M1A' | 'CIMA'.
  // CIMA usa LupaCima (detectCimaProd) igual que producción.
  // M1A usa extractFeatures → lupaScoreV3 igual que producción.
  for (const sig of signals) {
    if (!sig.c0Ok) continue;

    // ── Gate PRICE_BREACH_M1H ──────────────────────────────────────────────
    const m1High = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;
    const nextBar = bars15m[sig.m1Idx + 1];
    if (nextBar) {
      const breach = sig.dir === 'SHORT' ? nextBar.h >= m1High : nextBar.l <= m1High;
      if (breach) continue;
    }

    // ── Gate CHOCH_INVALIDATION ────────────────────────────────────────────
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
    const pnlPct   = sim.result === 'TP'
      ? Math.abs(sim.tpPrice - sim.entryPrice) / sim.entryPrice * 100
      : sim.result === 'LOCK'
        ? Math.abs(sim.slPrice - sim.entryPrice) / sim.entryPrice * 100
        : -Math.abs(sim.slPrice - sim.entryPrice) / sim.entryPrice * 100;

    if (sig.mechanism === 'CIMA') {
      // ── CIMA: gate hermético del core (ANCHOR + Lupa score≥3) ────────────
      const prevPeak = findPrevPeakRsi1h(bars1h, rsi1hArr, sig.ts, sig.dir);
      const cimaEval = evaluateCIMA(sig, prevPeak);
      if (!cimaEval.gate) continue;

      trades.push({
        id: id++,
        isOos:      sig.ts >= IS_END ? 'OOS' : 'IS',
        direction:  sig.dir,
        mechanism:  'CIMA',
        entryTs:    sig.ts, exitTs,
        entryPrice: sim.entryPrice, tpPrice: sim.tpPrice, slPrice: sim.slPrice,
        exitPrice:  sim.result === 'TP' ? sim.tpPrice : sim.slPrice,
        result:     sim.result as 'TP' | 'SL' | 'LOCK',
        bars: sim.bars, pnlPct,
        icSignal: { s1: sig.ctx4h.s1, ic4h: 0, icir: 0, n: 0, rsi1hAtSignal: sig.ctx1h.rsi, capital: 0 },
        lupa: {
          score: cimaEval.score, threshold: 3, boosted: cimaEval.tier === 'PREMIUM', rsi1h: sig.ctx1h.rsi,
          rsiScore: 0, peakScore: 0, timingScore: 0,
          slopeScore: 0, wickScore: 0, rsi4hScore: 0,
          macdComboA: 0, peakFlipPenalty: 0,
          breakdown: cimaEval.breakdown,
        },
        failureSwing: { m1Rsi: sig.m1Rsi, m1Price: sim.entryPrice, m1Ts: sig.ts },
      });
      continue;
    }

    // ── M1A: gate hermético del core (ANCHOR + VAV_RESCUE) ────────────────
    const m1aEval = evaluateM1A(sig);
    if (!m1aEval.gate) continue;

    const rsi1h = sig.ctx1h.rsi;
    const dir   = sig.dir;
    const capitalRatio = M1A_CAPITAL_RATIO[m1aEval.tier];
    const tierLabel    = m1aEval.tier === 'VAV_RESCUE' ? 'VAV_RESCUE' : `Tier ${m1aEval.tier}`;

    trades.push({
      id: id++,
      isOos:      sig.ts >= IS_END ? 'OOS' : 'IS',
      direction:  dir,
      mechanism:  'M1A',
      entryTs:    sig.ts, exitTs,
      entryPrice: sim.entryPrice, tpPrice: sim.tpPrice, slPrice: sim.slPrice,
      exitPrice:  sim.result === 'TP' ? sim.tpPrice : sim.slPrice,
      result:     sim.result as 'TP' | 'SL' | 'LOCK',
      bars: sim.bars, pnlPct,
      icSignal: {
        s1: sig.ctx4h.s1, ic4h: sig.ctx4h.macdHist ?? 0,
        icir: 0, n: 0, rsi1hAtSignal: rsi1h, capital: 0,
      },
      lupa: {
        score: 0, threshold: 0, boosted: m1aEval.tier === 'VAV_RESCUE', rsi1h,
        rsiScore: 0, peakScore: 0, timingScore: 0,
        slopeScore: 0, wickScore: 0, rsi4hScore: 0,
        macdComboA: 0, peakFlipPenalty: 0,
        anchorFired: m1aEval.anchorFired, tierLabel, capitalRatio, rsi1hNorm: m1aEval.rsi1hNorm,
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
