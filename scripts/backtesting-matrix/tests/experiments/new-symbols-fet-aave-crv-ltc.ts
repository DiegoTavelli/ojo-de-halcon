/**
 * tests/new-symbols-fet-aave-crv-ltc.ts
 *
 * Validación OOS — símbolos candidatos a incorporar al motor IC Matrix.
 * Período: 2024-06-01 → hoy (OOS puro, parámetros exactos de producción).
 *
 * Threshold exacto de producción (ic-matrix-lupa.service.ts línea 165):
 *   enterThreshold = hasV3Features ? (rsi1hLow ? 5 : 7) : 4
 *   rsi1hLow = rsi1h < 55 (SHORT) | rsi1h > 45 (LONG)
 *
 * Mecánica A: pico ≥60 SHORT / ≤40 LONG, C0 BEAR|NEUTRAL, threshold ajuste 1A
 * Mecánica B: pico [55-60) SHORT / (40-45] LONG, C0 ESTRICTO, rsi1h gate, threshold ajuste 1A
 *
 * Criterio incorporación: WR combinado ≥ 72%, N ≥ 30 trades cerrados.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';
import type { BarContext4h } from '../framework/data/context-builder';

const SYMBOLS = ['FETUSDT', 'AAVEUSDT', 'CRVUSDT', 'LTCUSDT'];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

interface Bucket { n: number; tp: number }
const mk = (): Bucket => ({ n: 0, tp: 0 });

/** Replica exacta de ic-matrix-lupa.service.ts línea 165 */
function enterThreshold(lupaScoreV3: number, rsi1h: number, direction: 'SHORT' | 'LONG', hasV3: boolean): boolean {
  const rsi1hLow = direction === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  const threshold = hasV3 ? (rsi1hLow ? 5 : 7) : 4;
  return lupaScoreV3 >= threshold;
}

interface SymResult {
  sym:    string;
  a:      Bucket;
  bShort: Bucket;
  bLong:  Bucket;
}

const wr  = (b: Bucket) => b.n > 0 ? (b.tp / b.n * 100).toFixed(1) + '%' : '   -  ';
const pad = (s: string, n: number) => s.padEnd(n);

async function main() {
  const results: SymResult[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(12)}`);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const res: SymResult = { sym, a: mk(), bShort: mk(), bLong: mk() };

    // ── Mecanismo A — pico ≥60/≤40, C0 BEAR|NEUTRAL, threshold ajuste 1A ─────
    const signalsA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    for (const sig of signalsA) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      const rsi1h = sig.ctx1h.rsi;
      const hasV3 = ft.lupaScoreV3 != null; // feature-extractor siempre lo pasa
      if (!enterThreshold(ft.lupaScoreV3, rsi1h, sig.dir, hasV3)) continue;
      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;
      res.a.n++;
      if (sim.result === 'TP') res.a.tp++;
    }

    // ── Mecanismo B — pico [55-60)/(40-45], C0 ESTRICTO, rsi1h gate ─────────
    const signalsAll55 = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk);

    const signalsB = signalsAll55.filter(s =>
      s.dir === 'SHORT'
        ? s.m1Rsi >= 55 && s.m1Rsi < 60
        : s.m1Rsi >  40 && s.m1Rsi <= 45,
    );

    for (const sig of signalsB) {
      const rsi1h   = sig.ctx1h.rsi;
      const rsi1hOk = sig.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45;
      if (!rsi1hOk) continue;

      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!enterThreshold(ft.lupaScoreV3, rsi1h, sig.dir, true)) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const s1 = sig.ctx4h.s1;
      if (sig.dir === 'SHORT' && s1 === 'BEAR') {
        res.bShort.n++; if (sim.result === 'TP') res.bShort.tp++;
      } else if (sig.dir === 'LONG' && s1 === 'BULL') {
        res.bLong.n++;  if (sim.result === 'TP') res.bLong.tp++;
      }
    }

    results.push(res);
    const bN = res.bShort.n + res.bLong.n;
    console.log(`done  A: ${res.a.n} trades  B: ${bN} trades  total: ${res.a.n + bN}`);
  }

  // ── Totales ──────────────────────────────────────────────────────────────────
  const totA: Bucket = { n: 0, tp: 0 };
  const totB: Bucket = { n: 0, tp: 0 };
  for (const r of results) {
    totA.n += r.a.n; totA.tp += r.a.tp;
    totB.n += r.bShort.n + r.bLong.n;
    totB.tp += r.bShort.tp + r.bLong.tp;
  }
  const totComb: Bucket = { n: totA.n + totB.n, tp: totA.tp + totB.tp };

  // ── Output ───────────────────────────────────────────────────────────────────
  const line = '─'.repeat(72);
  console.log('\n┌' + line + '┐');
  console.log('│  NUEVOS SÍMBOLOS — OOS IC Matrix  (threshold exacto producción)        │');
  console.log('│  Período: 2024-06-01 → hoy  |  Ajuste 1A activo  |  Criterio: WR≥72%  │');
  console.log('├' + line + '┤');
  console.log('│  ' + pad('SYM', 12) + pad('MECA A  (≥60 + 1A)', 26) + pad('MECA B  ([55-60) + 1A)', 26) + 'COMBINADO   │');
  console.log('├' + line + '┤');

  for (const r of results) {
    const bTotal: Bucket   = { n: r.bShort.n + r.bLong.n, tp: r.bShort.tp + r.bLong.tp };
    const combined: Bucket = { n: r.a.n + bTotal.n, tp: r.a.tp + bTotal.tp };
    const wrComb = combined.n > 0 ? combined.tp / combined.n * 100 : 0;
    const verdict = combined.n >= 30
      ? wrComb >= 72 ? '✅' : '⚠️ '
      : '❓';
    console.log(
      `│  ${pad(r.sym, 12)}` +
      `${pad(`N=${r.a.n}  ${wr(r.a)}`, 26)}` +
      `${pad(`N=${r.bShort.n}+${r.bLong.n}  ${wr(bTotal)}`, 26)}` +
      `${verdict} N=${combined.n}  ${wr(combined)}  │`,
    );
  }

  console.log('├' + line + '┤');
  console.log(
    `│  TOTAL  A: N=${totA.n} ${wr(totA)}  B: N=${totB.n} ${wr(totB)}  COMB: N=${totComb.n} ${wr(totComb)}`.padEnd(73) + '│',
  );
  console.log('└' + line + '┘');

  console.log('\nVeredicto por símbolo:');
  for (const r of results) {
    const combined: Bucket = { n: r.a.n + r.bShort.n + r.bLong.n, tp: r.a.tp + r.bShort.tp + r.bLong.tp };
    const wrVal = combined.n > 0 ? combined.tp / combined.n * 100 : 0;
    const ok = combined.n >= 30 && wrVal >= 72;
    const label = combined.n < 30 ? '❓ INSUF. DATOS' : ok ? '✅ INCORPORAR' : '⚠️  NO CUMPLE';
    console.log(`  ${r.sym.padEnd(12)} ${label}  (WR=${wr(combined)} N=${combined.n})`);
  }
}

main().catch(console.error);
