/**
 * h40-expansion-batch1.ts
 *
 * Validación del modelo unificado M1A + CIMA sobre 10 nuevos símbolos candidatos.
 * Batch 1: ADA, DOGE, BCH, LTC, UNI, GRT, VET, ALGO, SAND, MANA
 *
 * Estos símbolos NO están en Matrix producción (29 actuales).
 * Filtrados de los 100 T1 smart grid: 3+ años historia, activos en 2024-2026,
 * sin tokens distributivos/meme/colapsados.
 *
 * Modelo exactamente igual a producción:
 *   M1A  — pico ≥60/≤40, drop≥5pp, Lupa v3 score≥4
 *   CIMA — pico [48,62), Cardwell reversal, score≥5, Gate B slope 1h
 *
 * IS:  2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h40-expansion-batch1.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { buildBar15mIndicators, extractFeatures } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectM1A, detectCima } from '../../framework/model/detector';
import {
  build1hRsiPeaks, build1hRsiTroughs,
  findMostRecentPeak1h, findMostRecentTrough1h,
} from '../../framework/model/rsi-memory-1h';
import {
  mkBucket, addTrade, pIsWr, pOosWr, pDelta, pStab,
  type Bucket, type ModelTrade,
} from '../../framework/model/stats';

// ─── Config ───────────────────────────────────────────────────────────────────

const BATCH_1 = [
  'ADAUSDT', 'DOGEUSDT', 'BCHUSDT', 'LTCUSDT', 'UNIUSDT',
  'GRTUSDT', 'VETUSDT',  'ALGOUSDT','SANDUSDT', 'MANAUSDT',
];

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

// ─── Colector por símbolo ─────────────────────────────────────────────────────

async function collectSymbol(sym: string): Promise<ModelTrade[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

  if (bars15m.length < 200) {
    console.log(`  ${sym}: datos insuficientes — skip`);
    return [];
  }

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);
  const s1Arr4h  = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as string);
  const bars4hTs = bars4h.map(b => b.ts);
  const atrRatioArr: number[] = new Array(bars4h.length).fill(1);

  const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
  const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48,
    thresholdLong:  52,
    from: FROM,
    to:   TO,
  });

  const trades: ModelTrade[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (i + 1 >= bars15m.length) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop  = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;
    const sim   = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const win   = sim.result === 'TP';
    const isOos = signal.ts >= FROM_OOS;

    // ── M1A: pico extremo ≥60 o ≤40 ─────────────────────────────────────────
    if (m1Rsi >= 60 || m1Rsi <= 40) {
      const features = extractFeatures(signal, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h, bars4hTs);
      if (features) {
        const result = detectM1A(signal, features, drop);
        if (result?.fires) {
          trades.push({
            ts: signal.ts, sym, dir, mechanism: 'M1A',
            score: result.score, capitalRatio: result.capitalRatio,
            conviction: result.conviction, isOos, win, validated: true,
          });
          continue;
        }
      }
    }

    // ── CIMA: pico [48,62) — Cardwell reversal + Gate B slope ────────────────
    if (m1Rsi >= 48 && m1Rsi < 62) {
      const prev1h = dir === 'SHORT'
        ? findMostRecentPeak1h(peaks1h, signal.ts)
        : findMostRecentTrough1h(troughs1h, signal.ts);

      const wickRatio = bb15m[i]?.wickRatio;
      const result = detectCima(
        signal, drop, prev1h, wickRatio,
        signal.ctx4h.macdHistSlope,
        signal.ctx1h.macdHistSlope,
      );
      if (!result?.fires) continue;

      // Gate B: slope RSI 1h últimas 4h
      let idxNow = -1, idxPrev = -1;
      const slotMs = 4 * 3_600_000;
      for (let j = bars1h.length - 1; j >= 0; j--) {
        if (idxNow === -1 && bars1h[j].ts <= signal.ts) idxNow = j;
        if (idxNow !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
      }
      const slope = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
      const slopeOk = dir === 'SHORT' ? slope < 0 : slope > 0;
      if (!slopeOk) continue;

      trades.push({
        ts: signal.ts, sym, dir, mechanism: 'CIMA',
        score: result.score, capitalRatio: result.capitalRatio,
        conviction: result.conviction, isOos, win, validated: true,
      });
    }
  }

  return trades;
}

// ─── Helpers de formato ───────────────────────────────────────────────────────

const W = 104;

function bucketFromTrades(trades: ModelTrade[]): Bucket {
  const b = mkBucket();
  trades.forEach(t => addTrade(b, t));
  return b;
}

function row(label: string, b: Bucket, labelW = 14): string {
  if (b.n === 0) return `  ${label.padEnd(labelW)} │    0 │    —   │    —   │    —  │  —  │   —  `;
  const d = pDelta(b);
  return (
    `  ${label.padEnd(labelW)} │` +
    ` ${String(b.n).padStart(4)} │` +
    ` ${pIsWr(b).toFixed(1).padStart(5)}%  │` +
    ` ${pOosWr(b).toFixed(1).padStart(5)}%  │` +
    ` ${String(b.oosN).padStart(5)} │` +
    `  ${pStab(b)}  │` +
    ` ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp`
  );
}

const HDR = '  Mecanismo      │   N  │  IS WR%  │ OOS WR%  │ N OOS │ Stab │ ΔIS→OOS';
const SEP = '─'.repeat(W);

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('═'.repeat(W));
  console.log(' H40 — Expansión Matrix: Batch 1 (10 nuevos candidatos)');
  console.log(' Modelo: M1A (score≥4) + CIMA (score≥5, Gate B slope)');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log('═'.repeat(W));

  // Recolectar trades por símbolo
  const bySymbol: Record<string, ModelTrade[]> = {};

  for (const sym of BATCH_1) {
    process.stdout.write(`  Procesando ${sym}...\r`);
    const trades = await collectSymbol(sym);
    bySymbol[sym] = trades;
    process.stdout.write(`  ${sym.padEnd(14)} M1A=${trades.filter(t=>t.mechanism==='M1A').length} CIMA=${trades.filter(t=>t.mechanism==='CIMA').length}\n`);
  }

  // ─── Tabla por símbolo ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' RESULTADOS POR SÍMBOLO');
  console.log('═'.repeat(W));

  for (const sym of BATCH_1) {
    const trades = bySymbol[sym];
    const m1a  = bucketFromTrades(trades.filter(t => t.mechanism === 'M1A'));
    const cima = bucketFromTrades(trades.filter(t => t.mechanism === 'CIMA'));
    const comb = bucketFromTrades(trades);

    console.log(`\n  ── ${sym} ${'─'.repeat(Math.max(0, W - sym.length - 6))}`);
    console.log(HDR);
    console.log(SEP);
    console.log(row('M1A', m1a));
    console.log(row('CIMA', cima));
    console.log(row('COMBINADO', comb));
  }

  // ─── Resumen global batch ─────────────────────────────────────────────────

  const allTrades = Object.values(bySymbol).flat();
  const gM1a  = bucketFromTrades(allTrades.filter(t => t.mechanism === 'M1A'));
  const gCima = bucketFromTrades(allTrades.filter(t => t.mechanism === 'CIMA'));
  const gComb = bucketFromTrades(allTrades);

  console.log('\n\n' + '═'.repeat(W));
  console.log(' RESUMEN GLOBAL BATCH 1 (10 símbolos)');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);
  console.log(row('M1A global', gM1a, 16));
  console.log(row('CIMA global', gCima, 16));
  console.log(row('COMBINADO', gComb, 16));

  // ─── Ranking por OOS WR% (N OOS ≥ 10) ───────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' RANKING POR OOS WR% — combinado, N OOS ≥ 10');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  const ranked = BATCH_1
    .map(sym => ({ sym, b: bucketFromTrades(bySymbol[sym]) }))
    .filter(({ b }) => b.oosN >= 10)
    .sort((a, b) => pOosWr(b.b) - pOosWr(a.b));

  if (ranked.length === 0) {
    console.log('  Sin símbolos con N OOS ≥ 10');
  } else {
    for (const { sym, b } of ranked) {
      console.log(row(sym.replace('USDT', ''), b));
    }
  }

  console.log('\n' + '═'.repeat(W));
  console.log(' FIN H40 BATCH 1');
  console.log('═'.repeat(W) + '\n');
}

run().catch(console.error);
