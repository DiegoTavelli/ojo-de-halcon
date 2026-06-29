/**
 * tests/h82-causal-trigger-3sym.ts
 *
 * Validación causal completa — reemplaza el entry de simulateTrade (cierre de
 * entryIdx) por el Trigger 1m real (framework/engine/trigger-sim.ts):
 *   CIMA → checkCimaGate productivo (cancelTolerance=2.5, entryBuffer=0.5)
 *   M1A  → primer tick 1m limpio (sin PRICE_BREACH_M1H)
 *
 * Si el Trigger cancela (RSI recuperó) o vence sin confirmar → NO HAY TRADE.
 * Esto es lo que el h81 (entry=cierre de vela 15m, sin Trigger) no modela.
 *
 * 3 símbolos, OOS únicamente (2024-06-01 → hoy) — scope reducido a pedido,
 * antes de correr el universo completo.
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/h82-causal-trigger-3sym.ts
 */

import { fetchCandles }                          from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { evaluateCIMA, evaluateM1A }             from '../framework/engine/gates';
import { simulateCimaTrigger, simulateM1ATrigger, slice1mWindow } from '../framework/engine/trigger-sim';
import { calcWilderRsi }                         from '../framework/indicators/index';
import type { Candle }                           from '../framework/indicators/index';

const SYMBOLS = ['SOLUSDT', 'LINKUSDT', 'ETHUSDT'];
const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;
const MS_15M  = 15 * 60_000;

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

interface Bucket { tp: number; sl: number; lock: number; cancelled: number; timeout: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0, cancelled: 0, timeout: 0 });
const n     = (b: Bucket) => b.tp + b.sl + b.lock;
const wr    = (b: Bucket) => n(b) ? ((b.tp + b.lock) / n(b) * 100) : NaN;
const fmt   = (b: Bucket) =>
  `n=${n(b)}  WR=${n(b) ? wr(b).toFixed(1) : '–'}%  (TP=${b.tp} LOCK=${b.lock} SL=${b.sl})  ` +
  `cancelled=${b.cancelled} timeout=${b.timeout}`;

async function main() {
  const cimaCausal = empty(), cimaNaive = empty();
  const m1aCausal  = empty(), m1aNaive  = empty();

  for (const SYMBOL of SYMBOLS) {
    console.log(`\n── ${SYMBOL} ──────────────────────────────────────────────`);

    const [bars4h, bars1h, bars15m, bars1m] = await Promise.all([
      fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false),
      fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false),
      fetchCandles(SYMBOL, '15m', FROM - 8 * 3600_000, TO, false),
      fetchCandles(SYMBOL, '1m',  FROM, TO, true),
    ]);
    console.log(`  velas: 4h=${bars4h.length} 1h=${bars1h.length} 15m=${bars15m.length} 1m=${bars1m.length}`);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c), 14);

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 60, thresholdLong: 40,
    });

    let nCima = 0, nM1a = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      const entryBar = bars15m[sig.entryIdx];
      if (!entryBar) continue;
      const m1High = sig.dir === 'SHORT' ? sig.m1Bar.h : sig.m1Bar.l;

      // Ventana del Trigger: desde el cierre de entryIdx hasta el cierre de la
      // siguiente vela 15m — igual a producción (timeoutAt = próximo cierre 15m).
      const winFrom = entryBar.ts * 1000;
      const winTo   = winFrom + MS_15M;
      const window1m = slice1mWindow(bars1m, winFrom, winTo);

      if (sig.mechanism === 'CIMA') {
        const prevPeak = findPrevPeakRsi1h(bars1h, rsi1hArr, sig.ts, sig.dir);
        const cimaEval = evaluateCIMA(sig, prevPeak);
        if (!cimaEval.gate) continue;
        nCima++;

        // ── Naive (h81): entry = cierre de entryIdx, sin Trigger ──────────────
        const naiveSim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
        if (naiveSim.result !== 'OPEN') {
          if (naiveSim.result === 'TP') cimaNaive.tp++;
          else if (naiveSim.result === 'LOCK') cimaNaive.lock++;
          else cimaNaive.sl++;
        }

        // ── Causal: Trigger 1m real con checkCimaGate productivo ──────────────
        const closes15mClosed = bars15m.slice(0, sig.entryIdx + 1).map(b => b.c);
        const outcome = simulateCimaTrigger(sig.dir, sig.m1Rsi, closes15mClosed, window1m);

        if (outcome.type === 'CANCELLED') { cimaCausal.cancelled++; continue; }
        if (outcome.type === 'TIMEOUT')   { cimaCausal.timeout++;   continue; }

        const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 }, outcome.entryPrice);
        if (sim.result === 'OPEN') continue;
        if (sim.result === 'TP') cimaCausal.tp++;
        else if (sim.result === 'LOCK') cimaCausal.lock++;
        else cimaCausal.sl++;
        continue;
      }

      // ── M1A ──────────────────────────────────────────────────────────────────
      const m1aEval = evaluateM1A(sig);
      if (!m1aEval.gate) continue;
      nM1a++;

      const naiveSim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (naiveSim.result !== 'OPEN') {
        if (naiveSim.result === 'TP') m1aNaive.tp++;
        else if (naiveSim.result === 'LOCK') m1aNaive.lock++;
        else m1aNaive.sl++;
      }

      const outcome = simulateM1ATrigger(sig.dir, m1High, window1m);
      if (outcome.type === 'CANCELLED') { m1aCausal.cancelled++; continue; }
      if (outcome.type === 'TIMEOUT')   { m1aCausal.timeout++;   continue; }

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 }, outcome.entryPrice);
      if (sim.result === 'OPEN') continue;
      if (sim.result === 'TP') m1aCausal.tp++;
      else if (sim.result === 'LOCK') m1aCausal.lock++;
      else m1aCausal.sl++;
    }

    console.log(`  CIMA candidatos (gate ok): ${nCima}  |  M1A candidatos (gate ok): ${nM1a}`);
  }

  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log('  h82 — Trigger 1m causal vs naive (entry=cierre 15m)  — 3 símbolos OOS');
  console.log('═══════════════════════════════════════════════════════════════════\n');
  console.log(`  CIMA naive   (h81, sin Trigger): ${fmt(cimaNaive)}`);
  console.log(`  CIMA causal  (Trigger 1m real):  ${fmt(cimaCausal)}`);
  console.log('');
  console.log(`  M1A  naive   (h81, sin Trigger): ${fmt(m1aNaive)}`);
  console.log(`  M1A  causal  (Trigger 1m real):  ${fmt(m1aCausal)}`);
  console.log('═══════════════════════════════════════════════════════════════════\n');
}

main().catch(e => { console.error(e); process.exit(1); });
