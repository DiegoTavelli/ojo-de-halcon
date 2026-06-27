/**
 * tests/shape-matrix.ts
 *
 * MATRIZ DE VARIABLES RSI SHAPE vs WR — M1A y CIMA separados.
 *
 * Objetivo: descubrir qué variables del RsiShapeContext discriminan WR
 * para poder ajustar el score Lupa con datos reales en vez de hipótesis.
 *
 * Cada variable se divide en buckets y se muestra WR × n por bucket.
 * Un bucket con WR notablemente distinto al baseline = candidato a ajuste de Lupa.
 *
 * Variables analizadas:
 *   1. trajectory          (FROM_ABOVE / FROM_BELOW / NEUTRAL)
 *   2. shape               (M_TOP / V_BOTTOM / FAILURE_SWING / ...)
 *   3. lastToken           (HP / LP / HV / LV — el más reciente)
 *   4. isRisingApproach    (true / false)
 *   5. approachVelocity    (buckets: <-1.5 / -1.5 a 0 / 0 a 1.5 / >1.5)
 *   6. necklineDistance    (null / <3pp / 3-6pp / >6pp)
 *   7. prevPeakBarsAgo     (null / ≤10 / 11-20 / >20)
 *   8. pivotCount          (<3 / 3-5 / >5)
 *   9. trajectory × shape  (combinación — detecta interacciones)
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/shape-matrix.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import type { RawSignal }                       from '../framework/engine/signal-scanner';
import { computeRsiShapeContext }               from '../framework/indicators/rsi-shape';
import { calcWilderRsi }                        from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT','NEARUSDT',
  'DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT','APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// ─── Bucket helper ────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; open: number }
const empty   = (): Bucket => ({ tp: 0, sl: 0, open: 0 });
const add     = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.open++; };
const n       = (b: Bucket) => b.tp + b.sl + b.open;
const wr      = (b: Bucket) => n(b) ? (b.tp / n(b) * 100) : NaN;
const slr     = (b: Bucket) => n(b) ? (b.sl / n(b) * 100) : NaN;
const fmt     = (b: Bucket) => n(b) >= 20
  ? `WR ${wr(b).toFixed(1)}%  SL ${slr(b).toFixed(1)}%  n=${n(b)}`
  : `─ (n=${n(b)} insuf)`;
const delta   = (b: Bucket, base: Bucket) => {
  if (n(b) < 20 || n(base) < 20) return '';
  const d = wr(b) - wr(base);
  return d >= 0 ? ` (+${d.toFixed(1)}pp)` : ` (${d.toFixed(1)}pp)`;
};

// ─── Acumuladores ─────────────────────────────────────────────────────────────

// Por mecanismo
const data: Record<'M1A' | 'CIMA', {
  baseline: Bucket;
  // 1. trajectory
  traj: Record<string, Bucket>;
  // 2. shape
  shape: Record<string, Bucket>;
  // 3. lastToken
  token: Record<string, Bucket>;
  // 4. isRisingApproach
  rising: Record<string, Bucket>;
  // 5. approachVelocity buckets
  vel: Record<string, Bucket>;
  // 6. necklineDistance
  neck: Record<string, Bucket>;
  // 7. prevPeakBarsAgo
  prevPeak: Record<string, Bucket>;
  // 8. pivotCount
  pivots: Record<string, Bucket>;
  // 9. trajectory × shape (top combos)
  combo: Record<string, Bucket>;
}> = {
  M1A:  mkAccum(),
  CIMA: mkAccum(),
};

function mkAccum() {
  return {
    baseline: empty(),
    traj: {} as Record<string, Bucket>,
    shape: {} as Record<string, Bucket>,
    token: {} as Record<string, Bucket>,
    rising: {} as Record<string, Bucket>,
    vel: {} as Record<string, Bucket>,
    neck: {} as Record<string, Bucket>,
    prevPeak: {} as Record<string, Bucket>,
    pivots: {} as Record<string, Bucket>,
    combo: {} as Record<string, Bucket>,
  };
}

function acc(map: Record<string, Bucket>, key: string, result: string) {
  if (!map[key]) map[key] = empty();
  add(map[key], result);
}

// ─── Clasificadores de bucket ─────────────────────────────────────────────────

function velBucket(v: number): string {
  if (v < -1.5)       return 'A: <-1.5 (cayendo rápido)';
  if (v < 0)          return 'B: -1.5 a 0 (cayendo lento)';
  if (v < 1.5)        return 'C: 0 a 1.5 (subiendo lento)';
  return               'D: >1.5 (subiendo rápido)';
}

function neckBucket(d: number | null): string {
  if (d === null)  return 'A: sin pico previo';
  if (d < 3)       return 'B: <3pp (neckline muy cerca)';
  if (d < 6)       return 'C: 3-6pp (neckline normal)';
  return            'D: >6pp (neckline lejano)';
}

function prevPeakBucket(b: number | null): string {
  if (b === null)  return 'A: sin pico previo';
  if (b <= 10)     return 'B: ≤10 velas (reciente)';
  if (b <= 20)     return 'C: 11-20 velas';
  return            'D: >20 velas (lejano)';
}

function pivotBucket(p: number): string {
  if (p < 3)  return 'A: <3 pivotes';
  if (p <= 5) return 'B: 3-5 pivotes';
  return       'C: >5 pivotes';
}

// ─── Lupa gate mínimo (igual que producción) ──────────────────────────────────

function lupaOk(sig: RawSignal): boolean {
  if (sig.mechanism === 'CIMA') {
    const rsi1h = sig.ctx1h?.rsi1h ?? 50;
    const norm  = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;
    const rsi1hScore = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
    const drop1Score = (sig.effectiveDrop ?? 0) >= 8 ? 1 : 0;
    return rsi1hScore + drop1Score >= 2;
  }
  // M1A: score V3 con boost
  const rsi1h = sig.ctx1h?.rsi1h ?? 50;
  const isLow = sig.dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return sig.score >= (isLow ? 5 : 7);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...`);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FROM - CTX, TO),
      fetchCandles(sym, '1h',  FROM - CTX, TO),
      fetchCandles(sym, '4h',  FROM - CTX, TO),
    ]);
    if (b15m.length < 200) { console.log(' skip'); continue; }

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h, map4h);
    const sigs   = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

    // Pre-computar RSI 15m una sola vez para todo el símbolo
    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);

    for (const sig of sigs) {
      if (!lupaOk(sig)) continue;
      // Shape se computa aquí, solo sobre señales filtradas (no en el scanner)
      const sh = computeRsiShapeContext(rsi15m, sig.m1Idx);
      if (!sh) continue;

      const sim    = simulateTrade(sig, b15m);
      const result = sim.result;
      const mech   = sig.mechanism;
      const d      = data[mech];

      // Baseline
      add(d.baseline, result);

      // 1. Trajectory
      acc(d.traj, sh.trajectory, result);

      // 2. Shape
      acc(d.shape, sh.shape, result);

      // 3. Last token
      const lastTok = sh.recentTokens[sh.recentTokens.length - 1] ?? 'NONE';
      acc(d.token, lastTok, result);

      // 4. Rising approach
      acc(d.rising, sh.isRisingApproach ? 'rising (recovery)' : 'not_rising (distrib)', result);

      // 5. Approach velocity bucket
      acc(d.vel, velBucket(sh.approachVelocity), result);

      // 6. Neckline distance
      acc(d.neck, neckBucket(sh.necklineDistance), result);

      // 7. Prev peak bars ago
      acc(d.prevPeak, prevPeakBucket(sh.prevPeakBarsAgo), result);

      // 8. Pivot count
      acc(d.pivots, pivotBucket(sh.pivotCount), result);

      // 9. Trajectory × shape combo
      const comboKey = `${sh.trajectory} × ${sh.shape}`;
      acc(d.combo, comboKey, result);
    }

    console.log(' ok');
  }

  // ─── Reporte ────────────────────────────────────────────────────────────────

  for (const mech of ['M1A', 'CIMA'] as const) {
    const d = data[mech];
    const base = d.baseline;

    console.log(`\n${'═'.repeat(72)}`);
    console.log(` SHAPE MATRIX — ${mech} | OOS 2024-06-01 → hoy | ${SYMBOLS.length} símbolos`);
    console.log(`${'═'.repeat(72)}`);
    console.log(` BASELINE: ${fmt(base)}\n`);

    const section = (title: string, map: Record<string, Bucket>) => {
      console.log(` ── ${title}`);
      const sorted = Object.entries(map).sort((a, b) => wr(b[1]) - wr(a[1]));
      for (const [key, b] of sorted) {
        console.log(`   ${key.padEnd(40)} ${fmt(b)}${delta(b, base)}`);
      }
      console.log('');
    };

    section('1. TRAJECTORY', d.traj);
    section('2. SHAPE', d.shape);
    section('3. LAST TOKEN', d.token);
    section('4. APPROACH (rising vs falling)', d.rising);
    section('5. APPROACH VELOCITY BUCKETS', d.vel);
    section('6. NECKLINE DISTANCE', d.neck);
    section('7. PREV PEAK BARS AGO', d.prevPeak);
    section('8. PIVOT COUNT', d.pivots);

    // Combo: solo los con n≥20 ordenados por WR
    console.log(` ── 9. TRAJECTORY × SHAPE (combos con n≥20)`);
    const comboSorted = Object.entries(d.combo)
      .filter(([, b]) => n(b) >= 20)
      .sort((a, b) => wr(b[1]) - wr(a[1]));
    for (const [key, b] of comboSorted) {
      console.log(`   ${key.padEnd(50)} ${fmt(b)}${delta(b, base)}`);
    }
    console.log('');
  }

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────
  console.log(`${'═'.repeat(72)}`);
  console.log(' RESUMEN — Variables con mayor delta WR (candidatas a ajuste Lupa)');
  console.log(`${'═'.repeat(72)}`);

  for (const mech of ['M1A', 'CIMA'] as const) {
    const d    = data[mech];
    const base = d.baseline;
    console.log(`\n ${mech} baseline: ${fmt(base)}`);

    // Encontrar el bucket con mayor ganancia y mayor pérdida por sección
    const allMaps = [
      ['traj', d.traj], ['shape', d.shape], ['token', d.token],
      ['rising', d.rising], ['vel', d.vel], ['neck', d.neck],
    ] as [string, Record<string, Bucket>][];

    for (const [sname, map] of allMaps) {
      const valid = Object.entries(map).filter(([, b]) => n(b) >= 20);
      if (!valid.length) continue;
      const best  = valid.reduce((a, b) => wr(b[1]) > wr(a[1]) ? b : a);
      const worst = valid.reduce((a, b) => wr(b[1]) < wr(a[1]) ? b : a);
      const dBest  = wr(best[1])  - wr(base);
      const dWorst = wr(worst[1]) - wr(base);
      if (Math.abs(dBest) >= 1.5 || Math.abs(dWorst) >= 1.5) {
        console.log(`   [${sname}] mejor: ${best[0]} ${dBest >= 0 ? '+' : ''}${dBest.toFixed(1)}pp`
          + `  | peor: ${worst[0]} ${dWorst >= 0 ? '+' : ''}${dWorst.toFixed(1)}pp`);
      }
    }
  }
  console.log('');
}

main().catch(console.error);
