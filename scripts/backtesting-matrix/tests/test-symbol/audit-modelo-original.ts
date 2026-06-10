/**
 * audit-modelo-original.ts
 *
 * ¿Qué números SL/TP usaba el modelo que daba 72% WR?
 * Muestra distribución real de slDistPct, promedio, percentiles.
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

const SYMS = [
  'SOLUSDT','DOTUSDT','LINKUSDT','APTUSDT',
  'ENAUSDT','WIFUSDT','PENDLEUSDT','INJUSDT',
];

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT'|'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.floor(sorted.length * p / 100);
  return sorted[Math.min(idx, sorted.length - 1)];
}

async function main() {
  console.log('=== MODELO ORIGINAL: ¿qué SL/TP se usaba? ===');
  console.log(`atrMult=${ATR_MULT}, simétrico (TP=SL), sin floors\n`);

  const allPcts: number[] = [];
  const allTpWins: { pct: number; result: 'TP'|'SL' }[] = [];

  for (const sym of SYMS) {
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

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    const sigAll55 = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk);
    const sigB = sigAll55.filter(s => {
      const inRange = s.dir === 'SHORT' ? s.m1Rsi >= 55 && s.m1Rsi < 60 : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const rsi1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    const symPcts: number[] = [];
    let n = 0, wins = 0;

    for (const sig of [...sigA, ...sigB]) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;
      const sim = simulateTrade(sig, bars15m, { atrMult: ATR_MULT, rrRatio: 1.0 });
      if (sim.result === 'OPEN') continue;
      symPcts.push(sim.slDistPct);
      allPcts.push(sim.slDistPct);
      allTpWins.push({ pct: sim.slDistPct, result: sim.result });
      n++;
      if (sim.result === 'TP') wins++;
    }

    symPcts.sort((a, b) => a - b);
    const wr = (wins / n * 100).toFixed(1);
    console.log(`${sym.padEnd(14)}  N=${n}  WR=${wr}%  SL avg=${(symPcts.reduce((a,b)=>a+b,0)/n).toFixed(3)}%  p25=${percentile(symPcts,25).toFixed(3)}%  p50=${percentile(symPcts,50).toFixed(3)}%  p75=${percentile(symPcts,75).toFixed(3)}%  p95=${percentile(symPcts,95).toFixed(3)}%`);
  }

  // ── Resumen global ────────────────────────────────────────────────────────
  allPcts.sort((a, b) => a - b);
  const n    = allPcts.length;
  const avg  = allPcts.reduce((a,b)=>a+b,0) / n;
  const wins = allTpWins.filter(t => t.result === 'TP').length;

  console.log('\n' + '═'.repeat(75));
  console.log(`TOTAL  N=${n}  WR=${(wins/n*100).toFixed(1)}%`);
  console.log(`SL/TP promedio: ${avg.toFixed(3)}%  (simétrico: TP = SL)`);
  console.log(`Percentiles SL%:  p10=${percentile(allPcts,10).toFixed(3)}  p25=${percentile(allPcts,25).toFixed(3)}  p50=${percentile(allPcts,50).toFixed(3)}  p75=${percentile(allPcts,75).toFixed(3)}  p90=${percentile(allPcts,90).toFixed(3)}  p95=${percentile(allPcts,95).toFixed(3)}`);
  console.log('═'.repeat(75));

  // ── Distribución en buckets + WR por bucket ───────────────────────────────
  const buckets = [
    { label: '< 0.30%', min: 0,    max: 0.30 },
    { label: '0.30-0.40%', min: 0.30, max: 0.40 },
    { label: '0.40-0.50%', min: 0.40, max: 0.50 },
    { label: '0.50-0.60%', min: 0.50, max: 0.60 },
    { label: '0.60-0.70%', min: 0.60, max: 0.70 },
    { label: '0.70-0.80%', min: 0.70, max: 0.80 },
    { label: '0.80-0.90%', min: 0.80, max: 0.90 },
    { label: '0.90-1.00%', min: 0.90, max: 1.00 },
    { label: '1.00-1.20%', min: 1.00, max: 1.20 },
    { label: '> 1.20%', min: 1.20,  max: Infinity },
  ];

  console.log('\nDistribución SL% y WR por rango (modelo original):');
  console.log('  Rango          N      %total   WR       EV/trade');
  console.log('  ' + '─'.repeat(55));
  for (const b of buckets) {
    const group = allTpWins.filter(t => t.pct >= b.min && t.pct < b.max);
    if (group.length === 0) continue;
    const gWins = group.filter(t => t.result === 'TP').length;
    const gWr   = gWins / group.length;
    const gAvg  = group.reduce((a,t) => a + t.pct, 0) / group.length;
    const gEv   = gWr * gAvg - (1 - gWr) * gAvg;  // simétrico → EV = (2×WR-1) × avg
    const pctTotal = (group.length / n * 100).toFixed(0);
    console.log(`  ${b.label.padEnd(13)}  ${String(group.length).padStart(5)}  (${pctTotal.padStart(2)}%)    ${(gWr*100).toFixed(1)}%    ${gEv >= 0 ? '+' : ''}${gEv.toFixed(3)}%`);
  }

  console.log('\n' + '═'.repeat(75));
  console.log('LECTURA:');
  console.log('  EV/trade = (2×WR - 1) × avgSL  — válido para R:R 1:1 simétrico');
  console.log('  El modelo original usaba TP = SL en cada trade (R:R 1:1)');
  console.log('  Con floor TP > SL: R:R > 1 cuando floor aplica, EV cambia');
  console.log('═'.repeat(75));
}

main().catch(console.error);
