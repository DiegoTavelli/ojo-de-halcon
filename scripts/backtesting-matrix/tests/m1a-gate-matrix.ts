/**
 * tests/m1a-gate-matrix.ts
 *
 * Cross-matrix de dos layers independientes para M1A:
 *   Layer A: lupaV3 threshold (5 / 6 / 7 / 8 / 9)
 *   Layer B: rsi1hNorm gate  (≤35 / ≤40 / ≤45 / ≤50 / ≤55 / sin filtro)
 *
 * Para cada combinación muestra WR, n y delta vs base.
 * Referencia: producción actual = lupaV3 ≥7, sin rsi1h gate → WR 54.5% n=37199
 *
 * También:
 *   Sección B — añade FAILURE_SWING_1h como penalización (−1 al lupaV3 efectivo)
 *   para ver si combinado con rsi1h gate mejora aún más
 *
 * 16 símbolos, OOS 2024-06-01 → hoy
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { buildShapeIndex }                      from '../framework/indicators/rsi-shape/precompute';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import type { ShapeType }                       from '../framework/indicators/rsi-shape/shape-classifier';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];
const FROM   = new Date('2024-06-01T00:00:00Z').getTime();
const TO     = Date.now();
const CTX    = 60 * 86_400_000;
const SLOT1H = 3_600_000;

// ─── Parámetros del sweep ──────────────────────────────────────────────────────

const LUPA_THRESHOLDS = [5, 6, 7, 8, 9] as const;
const RSI1H_GATES     = [35, 40, 45, 50, 55, 999] as const; // 999 = sin filtro

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;

// Grid [lupaThreshold][rsi1hGate] — sin y con FAILURE_SWING penalty
const grid:    Acc[][] = LUPA_THRESHOLDS.map(() => RSI1H_GATES.map(mkAcc));
const gridNoFS:Acc[][] = LUPA_THRESHOLDS.map(() => RSI1H_GATES.map(mkAcc)); // excluye FAILURE_SWING_1h

const allM1a   = mkAcc();
const prodBase = mkAcc(); // lupaV3≥7, sin rsi1h

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h   = build4hContextMap(b4h);
    const map1h   = build1hContextMap(b1h);

    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = calcAtrRatio(new Array(b4h.length).fill(1));
    const s1Arr4h   = b4h.map((_: Candle, i: number) => map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL');
    const bars4hTs  = b4h.map((c: Candle) => c.ts);

    const closes1h  = b1h.map((c: Candle) => c.c);
    const rsi1hArr  = calcWilderRsi(closes1h, 14);
    const shapeIdx1h = buildShapeIndex(rsi1hArr, {
      zigzagMinReversal: 5.0, zigzagMinBars: 2,
      overboughtThresh: 60, oversoldThresh: 40, trajectoryLookback: 20,
    });
    const ts1hToIdx = new Map<number, number>();
    b1h.forEach((c: Candle, i: number) => ts1hToIdx.set(c.ts, i));

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'M1A');

    for (const sig of sigs) {
      const { result } = simulateTrade(sig, b15m);
      addR(allM1a, result);

      const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
      if (!ft) continue;

      if (ft.lupaScoreV3 >= 7) addR(prodBase, result);

      // Contexto S2
      const ctx1h     = sig.ctx1h as any;
      const rsi1h     = ctx1h?.rsi ?? 50;
      const rsi1hNorm = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;

      const ts15m  = b15m[sig.m1Idx]?.ts ?? 0;
      const slot1h = Math.floor(ts15m / SLOT1H) * SLOT1H;
      const idx1h  = ts1hToIdx.get(slot1h) ?? -1;
      const shape1h = (idx1h >= 20 ? shapeIdx1h(idx1h).shape : 'UNDEFINED') as ShapeType;
      const isFailureSwing1h = shape1h === 'FAILURE_SWING';

      // Llenar grid
      for (let li = 0; li < LUPA_THRESHOLDS.length; li++) {
        const lupaOk = ft.lupaScoreV3 >= LUPA_THRESHOLDS[li];
        if (!lupaOk) continue;

        for (let ri = 0; ri < RSI1H_GATES.length; ri++) {
          const rsiOk = rsi1hNorm <= RSI1H_GATES[ri];
          if (!rsiOk) continue;

          addR(grid[li][ri], result);
          if (!isFailureSwing1h) addR(gridNoFS[li][ri], result);
        }
      }
    }
    console.log(`ok`);
  }

  // ─── Output ───────────────────────────────────────────────────────────────────
  const SEP  = '─'.repeat(86);
  const SEP2 = '═'.repeat(86);
  const base   = wrA(allM1a);
  const prodWr = wrA(prodBase);

  const rsiLabels = ['rsi1h≤35', 'rsi1h≤40', 'rsi1h≤45', 'rsi1h≤50', 'rsi1h≤55', 'sin filtro'];

  const fmtCell = (acc: Acc, base: number) => {
    if (nA(acc) < 30) return '    —      ';
    const wr = wrA(acc);
    const d  = wr - base;
    const mk = d >= 5 ? '◄' : d >= 3 ? '·' : ' ';
    return `${wr.toFixed(0)}%(${(d >= 0 ? '+' : '')}${d.toFixed(0)}${mk}) n=${String(nA(acc)).padStart(5)}`;
  };

  // ── Sección A: grid base ───────────────────────────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` M1A — Cross-matrix lupaV3 × rsi1hNorm`);
  console.log(` Base total: WR ${base.toFixed(1)}%  n=${nA(allM1a)}`);
  console.log(` Producción actual (lupaV3≥7, sin rsi1h): WR ${prodWr.toFixed(1)}%  n=${nA(prodBase)}`);
  console.log(`${SEP2}`);

  const colW = 22;
  const header = ' lupa \\ rsi1h │ ' + rsiLabels.map(l => l.padEnd(colW)).join(' │ ');
  console.log(header);
  console.log(SEP);

  for (let li = 0; li < LUPA_THRESHOLDS.length; li++) {
    const row = ` lupaV3 ≥ ${LUPA_THRESHOLDS[li]}  │ ` +
      RSI1H_GATES.map((_, ri) => fmtCell(grid[li][ri], base).padEnd(colW)).join(' │ ');
    console.log(row);
  }

  // ── Sección B: mismo grid excluyendo FAILURE_SWING_1h ─────────────────────
  console.log(`\n${SEP2}`);
  console.log(` M1A — mismo grid EXCLUYENDO shape1h=FAILURE_SWING  (−penalización)`);
  console.log(` (muestra qué queda si sacamos ese 20% de señales malas)`);
  console.log(`${SEP2}`);
  console.log(header);
  console.log(SEP);

  for (let li = 0; li < LUPA_THRESHOLDS.length; li++) {
    const row = ` lupaV3 ≥ ${LUPA_THRESHOLDS[li]}  │ ` +
      RSI1H_GATES.map((_, ri) => fmtCell(gridNoFS[li][ri], base).padEnd(colW)).join(' │ ');
    console.log(row);
  }

  // ── Sección C: top combinaciones por WR (n ≥ 200) ─────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` Top combinaciones WR (n ≥ 200) — Grid base`);
  console.log(`${SEP2}`);
  console.log(` combinación                       │    n    │   WR   │  delta vs base  │ vs prod`);
  console.log(SEP);

  type Entry = { label: string; wr: number; n: number; d: number; d2: number };
  const entries: Entry[] = [];
  for (let li = 0; li < LUPA_THRESHOLDS.length; li++) {
    for (let ri = 0; ri < RSI1H_GATES.length; ri++) {
      const acc = grid[li][ri];
      if (nA(acc) < 200) continue;
      const label = `lupaV3≥${LUPA_THRESHOLDS[li]} + rsi1h≤${RSI1H_GATES[ri] === 999 ? '∞' : RSI1H_GATES[ri]}`;
      entries.push({ label, wr: wrA(acc), n: nA(acc), d: wrA(acc) - base, d2: wrA(acc) - prodWr });
    }
  }
  entries.sort((a, b) => b.wr - a.wr);

  for (const e of entries) {
    const mk1 = e.d  >= 5 ? ' ◄' : e.d  >= 3 ? ' ·' : '  ';
    const mk2 = e.d2 >= 5 ? ' ◄' : e.d2 >= 3 ? ' ·' : '  ';
    console.log(
      ` ${e.label.padEnd(34)}│ ${String(e.n).padStart(7)} │ ${e.wr.toFixed(1)}%  │` +
      `  ${(e.d >= 0 ? '+' : '')}${e.d.toFixed(1)}pp${mk1}        │` +
      `  ${(e.d2 >= 0 ? '+' : '')}${e.d2.toFixed(1)}pp${mk2}`
    );
  }

  console.log(`\n ◄ delta ≥5pp  · delta ≥3pp\n`);
}

main().catch(console.error);
