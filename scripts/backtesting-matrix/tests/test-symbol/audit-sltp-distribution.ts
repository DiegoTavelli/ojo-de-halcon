/**
 * audit-sltp-distribution.ts
 *
 * Diagnóstico: distribución real de slDistPct con el modelo original (atrMult=0.20)
 * vs el nuevo (atrMult=0.50 + floors 0.8%/1.0%).
 *
 * Pregunta central: ¿el WR 72% original era real alpha o artifact de TP muy pequeño?
 *
 * USO:
 *   ts-node --transpile-only tests/test-symbol/audit-sltp-distribution.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// Símbolos representativos para el diagnóstico
const SYMS = ['SOLUSDT', 'DOTUSDT', 'APTUSDT', 'LINKUSDT', 'AVAXUSDT'];

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

interface Bucket { n: number; tp: number }

function wr(b: Bucket): string {
  return b.n > 0 ? (b.tp / b.n * 100).toFixed(1) + '%' : '-';
}

const DIST_KEYS = ['<0.3%', '0.3-0.5%', '0.5-0.8%', '0.8-1.0%', '1.0-1.5%', '≥1.5%'];

function distKey(pct: number): string {
  if (pct < 0.3)  return '<0.3%';
  if (pct < 0.5)  return '0.3-0.5%';
  if (pct < 0.8)  return '0.5-0.8%';
  if (pct < 1.0)  return '0.8-1.0%';
  if (pct < 1.5)  return '1.0-1.5%';
  return '≥1.5%';
}

async function auditSymbol(sym: string) {
  process.stdout.write(`\n${sym}\n`);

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

  const sigA = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  }).filter(s => s.c0Ok && s.fgOk);

  // Por cada SL% bucket: WR con modelo 0.20 simétrico
  const dist020: Record<string, Bucket> = {};
  DIST_KEYS.forEach(k => { dist020[k] = { n: 0, tp: 0 }; });

  // Totales para 3 modelos
  const tot020sym: Bucket = { n: 0, tp: 0 };   // 0.20, simétrico (original)
  const tot050sym: Bucket = { n: 0, tp: 0 };   // 0.50, simétrico
  const tot050fl:  Bucket = { n: 0, tp: 0 };   // 0.50, floors 0.8/1.0 (producción actual)

  let sumPct020 = 0;

  for (const sig of sigA) {
    const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;
    if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;

    const sim020 = simulateTrade(sig, bars15m, { atrMult: 0.20, rrRatio: 1.0 });
    if (sim020.result === 'OPEN') continue;

    const key = distKey(sim020.slDistPct);
    dist020[key].n++;
    if (sim020.result === 'TP') dist020[key].tp++;
    tot020sym.n++;
    if (sim020.result === 'TP') tot020sym.tp++;
    sumPct020 += sim020.slDistPct;

    // Modelo 0.50 simétrico
    const sim050s = simulateTrade(sig, bars15m, { atrMult: 0.50, rrRatio: 1.0 });
    if (sim050s.result !== 'OPEN') {
      tot050sym.n++;
      if (sim050s.result === 'TP') tot050sym.tp++;
    }

    // Modelo 0.50 con floors 0.8/1.0 (producción)
    const slPct050  = Math.max(sim050s.slDistPct, 0.8);
    const tpPct050  = Math.max(sim050s.slDistPct, 1.0);
    const rr050fl   = tpPct050 / slPct050;
    const sim050fl  = simulateTrade(sig, bars15m, { atrMult: 0.50, rrRatio: rr050fl });
    if (sim050fl.result !== 'OPEN') {
      tot050fl.n++;
      if (sim050fl.result === 'TP') tot050fl.tp++;
    }
  }

  const avgPct = tot020sym.n > 0 ? (sumPct020 / tot020sym.n).toFixed(3) : '-';

  console.log(`  Modelo ORIGINAL (0.20 simétrico) — N=${tot020sym.n} WR=${wr(tot020sym)}  avg SL%=${avgPct}`);
  console.log(`  Modelo 0.50 simétrico             — N=${tot050sym.n} WR=${wr(tot050sym)}`);
  console.log(`  Modelo 0.50 floors 0.8/1.0        — N=${tot050fl.n}  WR=${wr(tot050fl)}`);
  console.log(`\n  Distribución SL% (modelo original):`);
  for (const k of DIST_KEYS) {
    const b = dist020[k];
    if (b.n === 0) continue;
    const pct = (b.n / tot020sym.n * 100).toFixed(0);
    console.log(`    ${k.padEnd(10)}  N=${String(b.n).padStart(4)} (${pct}%)  WR=${wr(b)}`);
  }
}

async function main() {
  console.log('=== DIAGNÓSTICO SL/TP — comparativa 3 modelos ===');
  console.log('Período OOS: 2024-06-01 → hoy\n');

  for (const sym of SYMS) {
    await auditSymbol(sym);
  }

  console.log('\n\nInterpretación:');
  console.log('  Si WR(original) >> WR(0.50 simétrico) → el 72% era artifact de TP chico');
  console.log('  Si distribución concentrada en <0.5%  → confirma TP microscópico era el driver');
}

main().catch(console.error);
