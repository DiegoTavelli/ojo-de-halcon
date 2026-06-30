/**
 * tests/h84-entryidx-bug-impact.ts
 *
 * Cuantifica el impacto real del bug de look-ahead de entryIdx: compara,
 * sobre el MISMO set de señales (con el mismo gate ANCHOR/CIMA/M1A vigente),
 * dos formas de simular el resultado:
 *
 *   BUGGY  → entry = cierre de m1Idx+1 SIEMPRE (lo que hacía el código viejo,
 *            antes de que existiera entryIdx — correcto solo para VAV,
 *            look-ahead para ANCHOR porque ese precio es de una vela anterior
 *            a la confirmación real).
 *   FIXED  → entry = cierre de entryIdx (el código actual).
 *
 * SOLUSDT, IS 2023-01→2024-06, OOS 2024-06→2025-12 — mismo rango que h81.
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/h84-entryidx-bug-impact.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals, type RawSignal }          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { evaluateCIMA, evaluateM1A }            from '../framework/engine/gates';
import { calcWilderRsi }                        from '../framework/indicators/index';

const SYMBOL   = 'SOLUSDT';
const IS_FROM  = new Date('2023-01-01').getTime();
const OOS_FROM = new Date('2024-06-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const CTX      = 90 * 86_400_000;

function findPrevPeakRsi1h(
  b1h: { ts: number }[], rsi1h: number[], sigTs: number, dir: 'SHORT' | 'LONG',
): number | null {
  let idx = -1;
  for (let i = 0; i < b1h.length; i++) { if (b1h[i].ts <= sigTs) idx = i; else break; }
  if (idx < 3) return null;
  for (let i = idx - 1; i >= 2; i--) {
    const r = rsi1h[i];
    if (isNaN(r) || isNaN(rsi1h[i - 1]) || isNaN(rsi1h[i + 1])) continue;
    if (dir === 'SHORT' && r > rsi1h[i - 1] && r > rsi1h[i + 1]) return r;
    if (dir === 'LONG'  && r < rsi1h[i - 1] && r < rsi1h[i + 1]) return r;
  }
  return null;
}

interface Bucket { tp: number; sl: number; anchorN: number; vavN: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, anchorN: 0, vavN: 0 });
const wr    = (b: Bucket) => { const n = b.tp + b.sl; return n ? (b.tp / n * 100) : NaN; };
const n     = (b: Bucket) => b.tp + b.sl;

async function main() {
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(SYMBOL, '15m', IS_FROM - CTX, OOS_TO),
    fetchCandles(SYMBOL, '1h',  IS_FROM - CTX, OOS_TO),
    fetchCandles(SYMBOL, '4h',  IS_FROM - CTX, OOS_TO),
  ]);
  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const rsi1hArr = calcWilderRsi(b1h.map(c => c.c), 14);
  const sigs = scanSignals(b15m, map4h, map1h, { from: IS_FROM, to: OOS_TO });

  const buggyIS = empty(), buggyOOS = empty();
  const fixedIS = empty(), fixedOOS = empty();

  const buggyByMech: Record<string, Bucket> = {};
  const fixedByMech: Record<string, Bucket> = {};
  const getB = (rec: Record<string, Bucket>, k: string) => (rec[k] ??= empty());

  for (const sig of sigs as RawSignal[]) {
    let gate = false;
    if (sig.mechanism === 'CIMA') {
      const prevPeak = findPrevPeakRsi1h(b1h, rsi1hArr, sig.ts, sig.dir);
      gate = evaluateCIMA(sig, prevPeak).gate;
    } else {
      gate = evaluateM1A(sig).gate;
    }
    if (!gate) continue;

    const period = sig.ts >= OOS_FROM ? 'OOS' : 'IS';
    const isAnchor = sig.entryIdx !== sig.m1Idx + 1;

    // ── FIXED: usa entryIdx real (código actual, sin override) ──────────────
    const fixedSim = simulateTrade(sig, b15m);

    // ── BUGGY: fuerza entry = m1Idx+1 siempre (comportamiento pre-fix) ───────
    const buggyBar = b15m[sig.m1Idx + 1];
    const buggySim = buggyBar
      ? simulateTrade(sig, b15m, {}, buggyBar.c)
      : { result: 'OPEN' as const };

    const fixedB = period === 'OOS' ? fixedOOS : fixedIS;
    const buggyB = period === 'OOS' ? buggyOOS : buggyIS;

    const mechKey = `${period}_${sig.mechanism}_${isAnchor ? 'ANCHOR' : 'VAV'}`;
    const fixedM  = getB(fixedByMech, mechKey);
    const buggyM  = getB(buggyByMech, mechKey);

    if (fixedSim.result === 'TP' || fixedSim.result === 'SL') {
      if (fixedSim.result === 'TP') { fixedB.tp++; fixedM.tp++; } else { fixedB.sl++; fixedM.sl++; }
      if (isAnchor) fixedB.anchorN++; else fixedB.vavN++;
    }
    if (buggySim.result === 'TP' || buggySim.result === 'SL') {
      if (buggySim.result === 'TP') { buggyB.tp++; buggyM.tp++; } else { buggyB.sl++; buggyM.sl++; }
      if (isAnchor) buggyB.anchorN++; else buggyB.vavN++;
    }
  }

  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(`  h84 — Impacto real del bug de entryIdx — ${SYMBOL}`);
  console.log('═══════════════════════════════════════════════════════════════════\n');

  for (const [label, buggy, fixed] of [
    ['IS  (2023-01 → 2024-06)', buggyIS, fixedIS],
    ['OOS (2024-06 → 2025-12)', buggyOOS, fixedOOS],
  ] as const) {
    console.log(`── ${label} ──────────────────────────────────────────`);
    console.log(`  BUGGY (entry=m1Idx+1 siempre): n=${n(buggy)}  WR=${wr(buggy).toFixed(1)}%  (TP=${buggy.tp} SL=${buggy.sl})  [anchor=${buggy.anchorN} vav=${buggy.vavN}]`);
    console.log(`  FIXED (entry=entryIdx real):   n=${n(fixed)}  WR=${wr(fixed).toFixed(1)}%  (TP=${fixed.tp} SL=${fixed.sl})  [anchor=${fixed.anchorN} vav=${fixed.vavN}]`);
    console.log(`  Δ WR: ${(wr(fixed) - wr(buggy)).toFixed(1)}pp\n`);
  }

  console.log('── Breakdown por mecanismo × ANCHOR/VAV ──────────────────────────────\n');
  const keys = Array.from(new Set([...Object.keys(buggyByMech), ...Object.keys(fixedByMech)])).sort();
  for (const k of keys) {
    const b = getB(buggyByMech, k);
    const f = getB(fixedByMech, k);
    if (n(b) === 0 && n(f) === 0) continue;
    console.log(
      `  ${k.padEnd(22)} BUGGY n=${String(n(b)).padStart(5)} WR=${wr(b).toFixed(1).padStart(5)}%   ` +
      `FIXED n=${String(n(f)).padStart(5)} WR=${wr(f).toFixed(1).padStart(5)}%   ` +
      `Δ=${(wr(f) - wr(b)).toFixed(1).padStart(6)}pp`,
    );
  }

  console.log('\n═══════════════════════════════════════════════════════════════════\n');
}

main().catch(e => { console.error(e); process.exit(1); });
