/**
 * tests/c0-ema-filter.ts
 *
 * Valida el impacto de agregar EMA13 4h como filtro adicional en C0:
 *   SHORT bloqueado si precio > EMA13 4h al momento de la señal
 *   LONG  bloqueado si precio < EMA13 4h al momento de la señal
 *
 * Compara WR y N con y sin el filtro sobre el universo OOS completo.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap, lookup4h } from '../framework/data/context-builder';
import type { BarContext4h } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','BTCUSDT','XRPUSDT','ADAUSDT',
  'AVAXUSDT','LINKUSDT','NEARUSDT','INJUSDT','BNBUSDT',
  'DOTUSDT','ARBUSDT','APTUSDT','LDOUSDT','OPUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

async function main() {
  let base = { n: 0, tp: 0 };
  let withEma = { n: 0, tp: 0 };
  let blocked = { n: 0, tp: 0 };   // señales bloqueadas por EMA — ¿eran buenas?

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

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    let symN = 0, symBlocked = 0;

    for (const sig of signals) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      const thr = sig.ctx1h.rsi < 55 && sig.dir === 'SHORT' || sig.ctx1h.rsi > 45 && sig.dir === 'LONG' ? 5 : 7;
      if (ft.lupaScoreV3 < thr) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const isTP = sim.result === 'TP';
      base.n++;
      if (isTP) base.tp++;
      symN++;

      // Chequeo EMA: precio de la barra M1 vs EMA13 del contexto 4h
      const ctx4h = lookup4h(sig.ts, map4h);
      const price = sig.m1Bar.c;
      const ema13 = ctx4h?.ema13;

      if (ema13 === undefined) {
        // sin contexto 4h → igual que sin filtro
        withEma.n++;
        if (isTP) withEma.tp++;
        continue;
      }

      const passesEma = sig.dir === 'SHORT'
        ? price <= ema13   // SHORT válido solo si precio BAJO la EMA13
        : price >= ema13;  // LONG  válido solo si precio SOBRE la EMA13

      if (passesEma) {
        withEma.n++;
        if (isTP) withEma.tp++;
      } else {
        blocked.n++;
        if (isTP) blocked.tp++;
        symBlocked++;
      }
    }

    console.log(`${symN} trades, ${symBlocked} bloqueados por EMA`);
  }

  const wr  = (s: { n: number; tp: number }) => s.n > 0 ? (s.tp / s.n * 100).toFixed(1) + '%' : '-';
  const pct = (a: number, b: number) => b > 0 ? (a / b * 100).toFixed(1) + '%' : '-';

  console.log('\n┌─────────────────────────────────────────────────────────┐');
  console.log('│  Conjunto          │    N    │   WR    │  % del total  │');
  console.log('├─────────────────────────────────────────────────────────┤');
  console.log(`│  Sin filtro EMA    │ ${String(base.n).padStart(7)} │ ${String(wr(base)).padStart(7)} │               │`);
  console.log(`│  Con filtro EMA    │ ${String(withEma.n).padStart(7)} │ ${String(wr(withEma)).padStart(7)} │ ${String(pct(withEma.n, base.n)).padStart(13)} │`);
  console.log(`│  Bloqueados        │ ${String(blocked.n).padStart(7)} │ ${String(wr(blocked)).padStart(7)} │ ${String(pct(blocked.n, base.n)).padStart(13)} │`);
  console.log('└─────────────────────────────────────────────────────────┘');
  console.log('\n  Lectura:');
  console.log('  - Si WR bloqueados < WR base → el filtro descarta señales malas ✓');
  console.log('  - Si % bloqueados es alto con WR parecido → filtro demasiado agresivo ✗');
}

main().catch(console.error);
