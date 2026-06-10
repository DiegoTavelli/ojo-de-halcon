/**
 * audit-atr-distribution.ts
 *
 * ¿Qué valores de ATR 4h produce el modelo en las señales reales?
 * Muestra ATR en % del precio (ATR/price × 100) y slDistPct desglosado:
 *   slDistPct = (|m1High - entry| + ATR × 0.20) / entry × 100
 *              = componente_estructural + componente_ATR
 *
 * Responde: ¿cuándo falla el ATR? ¿qué floor tiene sentido?
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const SYMS = ['SOLUSDT', 'DOTUSDT', 'LINKUSDT', 'APTUSDT', 'ENAUSDT', 'WIFUSDT'];

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT'|'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(Math.floor(sorted.length * p / 100), sorted.length - 1);
  return sorted[idx];
}

interface TradeBreakdown {
  atrPct:        number;   // ATR 4h / entry price × 100
  structural:    number;   // |m1High - entry| / entry × 100
  atrComponent:  number;   // ATR × 0.20 / entry × 100
  slDistPct:     number;   // total = structural + atrComponent
}

async function main() {
  console.log('=== ANATOMÍA DEL CÁLCULO SL: ATR vs componente estructural ===\n');
  console.log('Formula: slDist = |m1High - entry| + ATR_4h × 0.20');
  console.log('         slPct  = slDist / entry × 100\n');

  const all: TradeBreakdown[] = [];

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

    const sigs = [
      ...scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40 }).filter(s => s.c0Ok && s.fgOk),
      ...scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45 })
        .filter(s => s.fgOk)
        .filter((s: RawSignal) => {
          const inRange = s.dir === 'SHORT' ? s.m1Rsi >= 55 && s.m1Rsi < 60 : s.m1Rsi > 40 && s.m1Rsi <= 45;
          if (!inRange) return false;
          const rsi1h = s.ctx1h.rsi;
          return (s.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45) &&
                 (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
        }),
    ];

    const symData: TradeBreakdown[] = [];

    for (const sig of sigs) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;

      const bar   = bars15m[sig.m1Idx];
      const entry = bar.c;
      const m1High = sig.dir === 'SHORT' ? bar.h : bar.l;
      const atr4h  = sig.ctx4h.atr;

      const structural   = Math.abs(m1High - entry) / entry * 100;
      const atrComponent = atr4h * 0.20 / entry * 100;
      const atrPct       = atr4h / entry * 100;
      const slDistPct    = structural + atrComponent;

      symData.push({ atrPct, structural, atrComponent, slDistPct });
      all.push({ atrPct, structural, atrComponent, slDistPct });
    }

    const atrPcts = symData.map(d => d.atrPct).sort((a,b)=>a-b);
    const slPcts  = symData.map(d => d.slDistPct).sort((a,b)=>a-b);
    const avgAtr  = atrPcts.reduce((a,b)=>a+b,0)/atrPcts.length;
    const avgSl   = slPcts.reduce((a,b)=>a+b,0)/slPcts.length;

    console.log(`${sym.padEnd(14)} N=${symData.length}  ATR_4h_avg=${avgAtr.toFixed(3)}%  slPct_avg=${avgSl.toFixed(3)}%`);
  }

  // ── Resumen global ─────────────────────────────────────────────────────────
  const atrSorted  = all.map(d => d.atrPct).sort((a,b)=>a-b);
  const slSorted   = all.map(d => d.slDistPct).sort((a,b)=>a-b);
  const strSorted  = all.map(d => d.structural).sort((a,b)=>a-b);
  const atrCSorted = all.map(d => d.atrComponent).sort((a,b)=>a-b);
  const n = all.length;

  console.log('\n' + '═'.repeat(70));
  console.log(`TOTAL N=${n}\n`);

  console.log('ATR_4h como % del precio (la volatilidad de 4h):');
  console.log(`  avg=${(atrSorted.reduce((a,b)=>a+b,0)/n).toFixed(3)}%  p10=${percentile(atrSorted,10).toFixed(3)}%  p25=${percentile(atrSorted,25).toFixed(3)}%  p50=${percentile(atrSorted,50).toFixed(3)}%  p75=${percentile(atrSorted,75).toFixed(3)}%  p90=${percentile(atrSorted,90).toFixed(3)}%  p99=${percentile(atrSorted,99).toFixed(3)}%`);

  console.log('\nComponente ESTRUCTURAL (|m1High - entry| / entry):');
  console.log(`  avg=${(strSorted.reduce((a,b)=>a+b,0)/n).toFixed(3)}%  p10=${percentile(strSorted,10).toFixed(3)}%  p25=${percentile(strSorted,25).toFixed(3)}%  p50=${percentile(strSorted,50).toFixed(3)}%  p75=${percentile(strSorted,75).toFixed(3)}%  p90=${percentile(strSorted,90).toFixed(3)}%`);

  console.log('\nComponente ATR (ATR × 0.20 / entry):');
  console.log(`  avg=${(atrCSorted.reduce((a,b)=>a+b,0)/n).toFixed(3)}%  p10=${percentile(atrCSorted,10).toFixed(3)}%  p25=${percentile(atrCSorted,25).toFixed(3)}%  p50=${percentile(atrCSorted,50).toFixed(3)}%  p75=${percentile(atrCSorted,75).toFixed(3)}%  p90=${percentile(atrCSorted,90).toFixed(3)}%`);

  console.log('\nslDistPct TOTAL (lo que se usaba como SL y TP):');
  console.log(`  avg=${(slSorted.reduce((a,b)=>a+b,0)/n).toFixed(3)}%  p10=${percentile(slSorted,10).toFixed(3)}%  p25=${percentile(slSorted,25).toFixed(3)}%  p50=${percentile(slSorted,50).toFixed(3)}%  p75=${percentile(slSorted,75).toFixed(3)}%  p90=${percentile(slSorted,90).toFixed(3)}%  p99=${percentile(slSorted,99).toFixed(3)}%`);

  // ── Cuántos trades quedan bajo distintos floors ────────────────────────────
  console.log('\n' + '─'.repeat(70));
  console.log('¿Cuántos trades quedan por debajo de cada floor posible?');
  console.log('(= trades donde el floor sería activado)');
  for (const floor of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0]) {
    const below = slSorted.filter(v => v < floor).length;
    const pct   = (below / n * 100).toFixed(1);
    console.log(`  floor ${floor.toFixed(1)}%  →  ${below} trades afectados (${pct}%)`);
  }

  // ── Casos extremos: ATR muy chico ─────────────────────────────────────────
  console.log('\n' + '─'.repeat(70));
  console.log('Casos extremos — ATR_4h < 0.5% del precio:');
  const flatAtr = all.filter(d => d.atrPct < 0.5);
  if (flatAtr.length > 0) {
    const avgSl2 = flatAtr.reduce((a,d)=>a+d.slDistPct,0)/flatAtr.length;
    console.log(`  N=${flatAtr.length} (${(flatAtr.length/n*100).toFixed(1)}%)  slPct_avg=${avgSl2.toFixed(3)}%`);
    console.log(`  → precio muy aplanado. slDistPct min=${Math.min(...flatAtr.map(d=>d.slDistPct)).toFixed(3)}%  max=${Math.max(...flatAtr.map(d=>d.slDistPct)).toFixed(3)}%`);
  } else {
    console.log('  Ninguno en el dataset OOS.');
  }
  console.log('═'.repeat(70));
}

main().catch(console.error);
