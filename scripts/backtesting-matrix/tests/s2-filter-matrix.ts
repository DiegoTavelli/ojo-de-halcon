/**
 * tests/s2-filter-matrix.ts
 *
 * Matriz comparativa APEX-SINGLE vs ZONE con filtros S2 (1h context).
 *
 * Objetivo: ver con datos qué combinaciones de filtros S2 mejoran WR,
 * para decidir cuáles van a producción como gates o modificadores de sizing.
 *
 * Filtros validados en tests previos (a confirmar aquí en combinación):
 *   APEX:  rsi1hNorm ≤45 → +8pp  |  shape1h DESCENDING_PEAKS → +4.7pp  |  CI <38.2 → -4.7pp
 *   ZONE:  score ≥3 → +5.1pp  |  shape1h ASCENDING_VALLEYS → -9pp
 *
 * Output:
 *   Sección 1 — APEX-SINGLE: tabla por bucket de rsi1hNorm
 *   Sección 2 — APEX-SINGLE: tabla por shape1h
 *   Sección 3 — APEX-SINGLE: cross-matrix rsi1hNorm × shape1h (combinaciones)
 *   Sección 4 — ZONE: tabla por score (confirma validación previa en 16 syms)
 *   Sección 5 — ZONE: tabla por shape1h
 *   Sección 6 — Resumen: mejores filtros de cada mecanismo, n y WR
 *
 * 16 símbolos, OOS 2024-06-01 → hoy
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { computeZoneLupa }                      from '../framework/engine/apex-zone-lupa';
import { buildShapeIndex }                      from '../framework/indicators/rsi-shape/precompute';
import { calcWilderRsi }                        from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import type { ShapeType }                       from '../framework/indicators/rsi-shape/shape-classifier';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;
const SLOT_1H = 3_600_000;

// ─── Tipos ─────────────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc | undefined, r: string) => { if (!a) return; if (r === 'TP') a.tp++; else if (r === 'SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;
const slrA  = (a: Acc) => nA(a) ? a.sl / nA(a) * 100 : NaN;

// ─── Acumuladores APEX ─────────────────────────────────────────────────────────

// Por bucket de rsi1hNorm (rsi1h para SHORT, 100-rsi1h para LONG)
// ≤35, ≤40, ≤45, ≤50, ≤55, >55
const RSI1H_BUCKETS = [35, 40, 45, 50, 55, 999] as const;
const apexByRsi1h: Acc[]  = RSI1H_BUCKETS.map(mkAcc);
const apexRsi1hCum: Acc[] = RSI1H_BUCKETS.map(mkAcc); // acumulado ≤X

// Por shape1h
const SHAPES: ShapeType[] = [
  'DESCENDING_PEAKS', 'ASCENDING_VALLEYS', 'W_BOTTOM', 'V_BOTTOM', 'M_TOP', 'FAILURE_SWING', 'UNDEFINED'
];
const apexByShape: Map<string, Acc> = new Map(SHAPES.map(s => [s, mkAcc()]));

// Cross-matrix: rsi1hNorm bucket × shape1h (4 buckets × 4 shapes)
type Rsi1hBucket = '≤40' | '≤45' | '≤50' | '>50';
type ShapeGroup  = 'DESC' | 'ASC' | 'W' | 'V' | 'OTHER';

function getRsi1hBucket(norm: number): Rsi1hBucket {
  if (norm <= 40) return '≤40';
  if (norm <= 45) return '≤45';
  if (norm <= 50) return '≤50';
  return '>50';
}
function getShapeGroup(s: ShapeType): ShapeGroup {
  if (s === 'DESCENDING_PEAKS')  return 'DESC';
  if (s === 'ASCENDING_VALLEYS') return 'ASC';
  if (s === 'W_BOTTOM')          return 'W';
  if (s === 'V_BOTTOM')          return 'V';
  return 'OTHER';
}

const RSI1H_BUCKETS_CROSS: Rsi1hBucket[] = ['≤40', '≤45', '≤50', '>50'];
const SHAPE_GROUPS: ShapeGroup[]          = ['DESC', 'ASC', 'W', 'V', 'OTHER'];
const apexCross: Map<string, Acc> = new Map(
  RSI1H_BUCKETS_CROSS.flatMap(r => SHAPE_GROUPS.map(s => [`${r}_${s}`, mkAcc()]))
);

// CI buckets para APEX
const apexCiTrending   = mkAcc(); // CI < 38.2
const apexCiNeutral    = mkAcc(); // 38.2 ≤ CI < 61.8
const apexCiChoppy     = mkAcc(); // CI ≥ 61.8

const apexAll = mkAcc();

// ─── Acumuladores ZONE ─────────────────────────────────────────────────────────

// Por score ZONE (0-5)
const MAX_ZONE_SCORE = 6;
const zoneByScore: Acc[] = Array.from({ length: MAX_ZONE_SCORE + 1 }, mkAcc);
const zoneScoreCum: Acc[] = Array.from({ length: MAX_ZONE_SCORE + 1 }, mkAcc); // acumulado ≥X

// Por shape1h
const zoneByShape: Map<string, Acc> = new Map(SHAPES.map(s => [s, mkAcc()]));

const zoneAll = mkAcc();

// ─── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log('skip'); continue; }

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);

    const closes1h  = b1h.map((c: Candle) => c.c);
    const rsi1hArr  = calcWilderRsi(closes1h, 14);

    // Precomputar shape 1h una vez
    const shapeIdx1h = buildShapeIndex(rsi1hArr, {
      zigzagMinReversal:  5.0,
      zigzagMinBars:      2,
      overboughtThresh:   60,
      oversoldThresh:     40,
      trajectoryLookback: 20,
    });

    const ts1hToIdx = new Map<number, number>();
    b1h.forEach((c: Candle, i: number) => ts1hToIdx.set(c.ts, i));

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

    for (const sig of sigs) {
      const { result } = simulateTrade(sig, b15m);

      // Contexto 1h del momento de la señal
      const ctx1h      = sig.ctx1h as any;
      const rsi1h      = ctx1h?.rsi ?? 50;
      const ci1h       = ctx1h?.ci  ?? NaN;
      const rsi1hNorm  = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
      const effectiveDrop = (sig as any).effectiveDrop ?? 0;

      // Shape 1h en el momento del pico
      const ts15m  = b15m[(sig as any).m1Idx]?.ts ?? 0;
      const slot1h = Math.floor(ts15m / SLOT_1H) * SLOT_1H;
      const idx1h  = ts1hToIdx.get(slot1h) ?? -1;
      const shape1h = (idx1h >= 20 ? shapeIdx1h(idx1h).shape : 'UNDEFINED') as ShapeType;

      // ── APEX-SINGLE ────────────────────────────────────────────────────
      if (sig.mechanism === 'M1A') {
        addR(apexAll, result);

        // Por bucket rsi1hNorm
        for (let i = 0; i < RSI1H_BUCKETS.length; i++) {
          if (rsi1hNorm <= RSI1H_BUCKETS[i]) {
            addR(apexByRsi1h[i], result);
            break;
          }
        }
        // Acumulados ≤X
        for (let i = 0; i < RSI1H_BUCKETS.length; i++) {
          if (rsi1hNorm <= RSI1H_BUCKETS[i]) addR(apexRsi1hCum[i], result);
        }

        // Por shape1h
        const shapeAcc = apexByShape.get(shape1h) ?? apexByShape.get('UNDEFINED')!;
        addR(shapeAcc, result);

        // Cross-matrix
        const rb  = getRsi1hBucket(rsi1hNorm);
        const sg  = getShapeGroup(shape1h);
        const acc = apexCross.get(`${rb}_${sg}`);
        if (acc) addR(acc, result);

        // CI buckets
        if (!isNaN(ci1h)) {
          if (ci1h < 38.2)       addR(apexCiTrending, result);
          else if (ci1h < 61.8)  addR(apexCiNeutral, result);
          else                    addR(apexCiChoppy, result);
        }
      }

      // ── ZONE ──────────────────────────────────────────────────────────
      if (sig.mechanism === 'CIMA') {
        addR(zoneAll, result);

        // Score ZONE
        const shapeCtx = {
          shape15m: 'UNDEFINED' as ShapeType,
          traj15m:  'NEUTRAL' as const,
          shape1h,
          traj1h:   'NEUTRAL' as const,
          ci1h,
        };
        const { score } = computeZoneLupa(rsi1h, effectiveDrop, sig.dir, shapeCtx);
        const sc = Math.min(score, MAX_ZONE_SCORE);

        addR(zoneByScore[sc], result);
        // Acumulados ≥X
        for (let i = 0; i <= sc; i++) addR(zoneScoreCum[i], result);

        // Por shape1h
        const shapeAcc = zoneByShape.get(shape1h) ?? zoneByShape.get('UNDEFINED')!;
        addR(shapeAcc, result);
      }
    }

    console.log('ok');
  }

  // ─── OUTPUT ───────────────────────────────────────────────────────────────────

  const SEP  = '─'.repeat(76);
  const SEP2 = '═'.repeat(76);
  const baseApex = wrA(apexAll);
  const baseZone = wrA(zoneAll);

  // ── Sección 1: APEX por rsi1hNorm ─────────────────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` APEX-SINGLE — base: WR ${baseApex.toFixed(1)}%  SL ${slrA(apexAll).toFixed(1)}%  n=${nA(apexAll)}`);
  console.log(`${SEP2}`);

  console.log(`\n── S1: RSI 1h normalizado (bucket exacto + acumulado) ──`);
  console.log(` bucket     │    n  │  WR    SL  │  delta  │ acum ≤X   │    n   │  WR    SL  │  delta`);
  console.log(SEP);
  const rsi1hLabels = ['≤35', '≤40', '≤45', '≤50', '≤55', '>55'];
  for (let i = 0; i < RSI1H_BUCKETS.length; i++) {
    const a = apexByRsi1h[i];
    const c = apexRsi1hCum[i];
    if (nA(a) < 10 && nA(c) < 10) continue;
    const fmtA = (acc: Acc) => nA(acc) < 10 ? '  —  ' :
      `${wrA(acc).toFixed(1)}%  ${slrA(acc).toFixed(1)}%`;
    const delta = (acc: Acc) => {
      if (nA(acc) < 10) return '   —  ';
      const d = wrA(acc) - baseApex;
      return `${d >= 0 ? '+' : ''}${d.toFixed(1)}pp${Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  '}`;
    };
    console.log(
      ` ${rsi1hLabels[i].padEnd(10)}│ ${String(nA(a)).padStart(5)} │ ${fmtA(a)} │ ${delta(a)}│` +
      ` ${String(nA(c)).padStart(6)} │ ${fmtA(c)} │ ${delta(c)}`
    );
  }

  // ── Sección 2: APEX por shape1h ────────────────────────────────────────────
  console.log(`\n── S2: Shape 1h en el momento del pico 15m ──`);
  console.log(` shape1h             │    n  │   WR    SL   │  delta vs base`);
  console.log(SEP);
  const shapeLabelOrder: ShapeType[] = [
    'DESCENDING_PEAKS', 'W_BOTTOM', 'M_TOP', 'UNDEFINED', 'V_BOTTOM', 'ASCENDING_VALLEYS', 'FAILURE_SWING'
  ];
  for (const sh of shapeLabelOrder) {
    const a = apexByShape.get(sh)!;
    if (nA(a) < 20) continue;
    const d = wrA(a) - baseApex;
    const mk = Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  ';
    console.log(
      ` ${sh.padEnd(20)}│ ${String(nA(a)).padStart(5)} │  ${wrA(a).toFixed(1)}%  ${slrA(a).toFixed(1)}%  │  ${d >= 0 ? '+' : ''}${d.toFixed(1)}pp${mk}`
    );
  }

  // ── Sección 3: APEX CI ─────────────────────────────────────────────────────
  console.log(`\n── S3: CI 1h ──`);
  console.log(` CI bucket        │    n  │   WR    SL   │  delta`);
  console.log(SEP);
  for (const [label, acc] of [
    ['Trending  <38.2', apexCiTrending],
    ['Neutral   38-62', apexCiNeutral],
    ['Choppy   ≥61.8',  apexCiChoppy],
  ] as [string, Acc][]) {
    if (nA(acc) < 20) continue;
    const d = wrA(acc) - baseApex;
    const mk = Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  ';
    console.log(` ${label.padEnd(17)}│ ${String(nA(acc)).padStart(5)} │  ${wrA(acc).toFixed(1)}%  ${slrA(acc).toFixed(1)}%  │  ${d >= 0 ? '+' : ''}${d.toFixed(1)}pp${mk}`);
  }

  // ── Sección 4: APEX cross-matrix rsi1hNorm × shape1h ──────────────────────
  console.log(`\n── S4: Cross-matrix RSI1h bucket × Shape1h (APEX) ──`);
  const crossHeader = SHAPE_GROUPS.map(s => s.padStart(7)).join(' │');
  console.log(` bucket  │ ${crossHeader}`);
  console.log(SEP);
  for (const rb of RSI1H_BUCKETS_CROSS) {
    const cells = SHAPE_GROUPS.map(sg => {
      const acc = apexCross.get(`${rb}_${sg}`)!;
      if (nA(acc) < 20) return '   —  ';
      const d = wrA(acc) - baseApex;
      const s = `${wrA(acc).toFixed(0)}%(${d >= 0 ? '+' : ''}${d.toFixed(0)})`;
      return s.padStart(7);
    }).join(' │');
    console.log(` ${rb.padEnd(7)} │ ${cells}`);
  }
  console.log(` (formato: WR%(delta)  base=${baseApex.toFixed(0)}%)`);

  // ── Sección 5: ZONE por score ───────────────────────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` ZONE — base: WR ${baseZone.toFixed(1)}%  SL ${slrA(zoneAll).toFixed(1)}%  n=${nA(zoneAll)}`);
  console.log(`${SEP2}`);

  console.log(`\n── S5: Score ZONE (acumulado ≥X) ──`);
  console.log(` score  │  ese score n / WR  │  acum ≥X  n / WR  │  delta  │ cov`);
  console.log(SEP);
  for (let sc = 0; sc <= MAX_ZONE_SCORE; sc++) {
    const exact = zoneByScore[sc];
    const cum   = zoneScoreCum[sc];
    if (nA(exact) < 5 && nA(cum) < 5) continue;
    const fmtE = nA(exact) < 5 ? '     —      ' : `${String(nA(exact)).padStart(5)} ${wrA(exact).toFixed(1)}%`;
    const fmtC = nA(cum)   < 5 ? '     —      ' : `${String(nA(cum)).padStart(5)} ${wrA(cum).toFixed(1)}%`;
    const d    = nA(cum) >= 5 ? wrA(cum) - baseZone : NaN;
    const dk   = isNaN(d) ? '   —  ' : `${d >= 0 ? '+' : ''}${d.toFixed(1)}pp${Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  '}`;
    const cov  = nA(zoneAll) > 0 ? `${(nA(cum) / nA(zoneAll) * 100).toFixed(0)}%` : '—';
    console.log(` ≥ ${String(sc).padStart(2)}  │  ${fmtE}  │  ${fmtC}  │  ${dk}│ ${cov}`);
  }

  // ── Sección 6: ZONE por shape1h ────────────────────────────────────────────
  console.log(`\n── S6: Shape 1h en el momento del pico ZONE ──`);
  console.log(` shape1h             │    n  │   WR    SL   │  delta vs base`);
  console.log(SEP);
  for (const sh of shapeLabelOrder) {
    const a = zoneByShape.get(sh)!;
    if (nA(a) < 20) continue;
    const d = wrA(a) - baseZone;
    const mk = Math.abs(d) >= 5 ? ' ◄' : Math.abs(d) >= 3 ? ' ·' : '  ';
    console.log(
      ` ${sh.padEnd(20)}│ ${String(nA(a)).padStart(5)} │  ${wrA(a).toFixed(1)}%  ${slrA(a).toFixed(1)}%  │  ${d >= 0 ? '+' : ''}${d.toFixed(1)}pp${mk}`
    );
  }

  // ── Sección 7: Resumen ejecutivo ───────────────────────────────────────────
  console.log(`\n${SEP2}`);
  console.log(` RESUMEN — mejores filtros para producción`);
  console.log(`${SEP2}`);
  console.log(`\n APEX-SINGLE (base ${baseApex.toFixed(1)}%):`);
  // Mostrar top-3 mejores combinaciones del cross-matrix
  const crossEntries: Array<{key: string; wr: number; n: number; d: number}> = [];
  for (const rb of RSI1H_BUCKETS_CROSS) {
    for (const sg of SHAPE_GROUPS) {
      const acc = apexCross.get(`${rb}_${sg}`)!;
      if (nA(acc) >= 50) crossEntries.push({ key: `rsi1h${rb} + shape1h=${sg}`, wr: wrA(acc), n: nA(acc), d: wrA(acc) - baseApex });
    }
  }
  crossEntries.sort((a, b) => b.wr - a.wr);
  for (const e of crossEntries.slice(0, 5)) {
    const mk = e.d >= 5 ? ' ◄' : e.d >= 3 ? ' ·' : '';
    console.log(`   ${e.key.padEnd(32)}  WR ${e.wr.toFixed(1)}%  n=${e.n}  (${e.d >= 0 ? '+' : ''}${e.d.toFixed(1)}pp${mk})`);
  }

  console.log(`\n ZONE (base ${baseZone.toFixed(1)}%):`);
  for (let sc = MAX_ZONE_SCORE; sc >= 2; sc--) {
    const cum = zoneScoreCum[sc];
    if (nA(cum) < 50) continue;
    const d = wrA(cum) - baseZone;
    const mk = d >= 5 ? ' ◄' : d >= 3 ? ' ·' : '';
    const cov = (nA(cum) / nA(zoneAll) * 100).toFixed(0);
    console.log(`   score ≥${sc}  WR ${wrA(cum).toFixed(1)}%  n=${nA(cum)}  cov=${cov}%  (${d >= 0 ? '+' : ''}${d.toFixed(1)}pp${mk})`);
  }

  console.log(`\n◄ delta ≥5pp vs base  · delta ≥3pp\n`);
}

main().catch(console.error);
