/**
 * tests/mechanism-b-c0-strict.ts
 *
 * Valida el impacto de exigir C0 estricto en Mecanismo B:
 *   SHORT B: S1_4h = BEAR  (no acepta NEUTRAL)
 *   LONG  B: S1_4h = BULL  (no acepta NEUTRAL)
 *
 * Compara tres universos (score≥4 + rsi1h gate en todos):
 *   1. B original  — S1 BEAR o NEUTRAL (SHORT) / BULL o NEUTRAL (LONG)
 *   2. B estricto  — S1 BEAR estricto (SHORT) / BULL estricto (LONG)
 *   3. B bloqueado — señales que solo pasarían con NEUTRAL (las que pierde el estricto)
 *
 * Pregunta clave: ¿las señales B en contexto NEUTRAL son peores que en BEAR?
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';
import type { BarContext4h } from '../framework/data/context-builder';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','BTCUSDT','XRPUSDT','ADAUSDT',
  'AVAXUSDT','LINKUSDT','NEARUSDT','INJUSDT','BNBUSDT',
  'DOTUSDT','ARBUSDT','APTUSDT','LDOUSDT','OPUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;
const SCORE_MIN = 4;

interface Bucket { n: number; tp: number }
const mk = (): Bucket => ({ n: 0, tp: 0 });

async function main() {
  // Baseline A (referencia)
  const baseA = mk();

  // B separado por C0
  const bBear   = mk();  // SHORT con S1 BEAR estricto
  const bNeutralShort = mk();  // SHORT con S1 NEUTRAL (los que pierde el estricto)
  const bBull   = mk();  // LONG  con S1 BULL estricto
  const bNeutralLong  = mk();  // LONG  con S1 NEUTRAL (los que pierde el estricto)

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    // ── Baseline A ────────────────────────────────────────────────────────────
    const signalsA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    for (const sig of signalsA) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft || ft.lupaScoreV3 < 7) continue;
      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;
      baseA.n++;
      if (sim.result === 'TP') baseA.tp++;
    }

    // ── Mecanismo B: todos los picos zona [55-60) SHORT / (40-45] LONG ───────
    const signalsAll55 = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk);  // sin c0Ok — lo aplicamos manualmente abajo

    const signalsB = signalsAll55.filter(s =>
      s.dir === 'SHORT'
        ? s.m1Rsi >= 55 && s.m1Rsi < 60
        : s.m1Rsi >  40 && s.m1Rsi <= 45
    );

    for (const sig of signalsB) {
      // Gate RSI 1h
      const rsi1h = sig.ctx1h.rsi;
      const rsi1hOk = sig.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45;
      if (!rsi1hOk) continue;

      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft || ft.lupaScoreV3 < SCORE_MIN) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;
      const isTP = sim.result === 'TP';

      const s1 = sig.ctx4h.s1;

      if (sig.dir === 'SHORT') {
        if (s1 === 'BEAR') {
          bBear.n++; if (isTP) bBear.tp++;
        } else if (s1 === 'NEUTRAL') {
          bNeutralShort.n++; if (isTP) bNeutralShort.tp++;
        }
        // BULL no se cuenta (c0 inválido para SHORT)
      } else {
        if (s1 === 'BULL') {
          bBull.n++; if (isTP) bBull.tp++;
        } else if (s1 === 'NEUTRAL') {
          bNeutralLong.n++; if (isTP) bNeutralLong.tp++;
        }
      }
    }

    console.log(`done`);
  }

  const wr  = (b: Bucket) => b.n > 0 ? (b.tp / b.n * 100).toFixed(1) + '%' : '  -  ';
  const pct = (a: number, tot: number) => tot > 0 ? (a / tot * 100).toFixed(0) + '%' : '-';

  const bShortTotal = bBear.n + bNeutralShort.n;
  const bLongTotal  = bBull.n + bNeutralLong.n;

  console.log('\n┌──────────────────────────────────────────────────────────────────┐');
  console.log('│  BASELINE A (pico ≥60, score≥7)                                 │');
  console.log(`│    N=${String(baseA.n).padStart(6)}  WR=${wr(baseA)}                                    │`);
  console.log('├──────────────────────────────────────────────────────────────────┤');
  console.log('│  B SHORT (pico 55-60, score≥4, rsi1h≤55)                        │');
  console.log(`│    S1=BEAR    N=${String(bBear.n).padStart(6)}  WR=${wr(bBear)}  (${pct(bBear.n, bShortTotal)} del total B)    │`);
  console.log(`│    S1=NEUTRAL N=${String(bNeutralShort.n).padStart(6)}  WR=${wr(bNeutralShort)}  (${pct(bNeutralShort.n, bShortTotal)} del total B)    │`);
  console.log('├──────────────────────────────────────────────────────────────────┤');
  console.log('│  B LONG (pico 40-45, score≥4, rsi1h≥45)                         │');
  console.log(`│    S1=BULL    N=${String(bBull.n).padStart(6)}  WR=${wr(bBull)}  (${pct(bBull.n, bLongTotal)} del total B)    │`);
  console.log(`│    S1=NEUTRAL N=${String(bNeutralLong.n).padStart(6)}  WR=${wr(bNeutralLong)}  (${pct(bNeutralLong.n, bLongTotal)} del total B)    │`);
  console.log('├──────────────────────────────────────────────────────────────────┤');
  console.log('│  Lectura:                                                        │');
  console.log('│  - WR BEAR > WR NEUTRAL → restricción S1 estricto es válida     │');
  console.log('│  - WR BULL > WR NEUTRAL → ídem para LONG                        │');
  console.log('│  - Si WR similares → NEUTRAL no añade ruido (restricción innec.) │');
  console.log('└──────────────────────────────────────────────────────────────────┘');
}

main().catch(console.error);
