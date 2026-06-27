/**
 * tests/shape-sync-matrix.ts
 *
 * Captura la forma del RSI en DOS timeframes simultáneamente:
 *   - RSI shape 1h  → contexto estructural al momento de la señal
 *   - RSI shape 15m → forma detectada en el pico que disparó la señal
 *
 * Sin asumir qué combinaciones son buenas. El objetivo es la matriz completa:
 *   shape1h × shape15m → WR, n  (para APEX y ZONE por separado)
 *
 * También captura trajectory1h × trajectory15m (FROM_ABOVE / FROM_BELOW / NEUTRAL)
 * porque la trayectoria tiene más n que la forma.
 *
 * Performance: 1h shape se computa solo en las timestamps de señales (no en todos los bars).
 * 15m shape se computa en m1Idx de cada señal Lupa-filtrada.
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import { computeRsiShapeContext }               from '../framework/indicators/rsi-shape/context';
import type { ShapeType }                       from '../framework/indicators/rsi-shape/shape-classifier';
import type { Trajectory }                      from '../framework/indicators/rsi-shape/trajectory';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;
const SLOT_1H = 3_600_000;

// Lupa gates (mismos que producción)
function lupaApexOk(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const low = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (low ? 5 : 7);
}
function lupaZoneOk(rsi1h: number, drop1: number, dir: 'SHORT' | 'LONG'): boolean {
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  return (norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0) + (drop1 >= 8 ? 1 : 0) >= 2;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; }
const mkAcc = (): Acc => ({ tp: 0, sl: 0, open: 0 });
const addR  = (a: Acc, r: string) => { if (r==='TP') a.tp++; else if (r==='SL') a.sl++; else a.open++; };
const nA    = (a: Acc) => a.tp + a.sl + a.open;
const wrA   = (a: Acc) => nA(a) ? a.tp / nA(a) * 100 : NaN;

const ALL_SHAPES: ShapeType[]   = ['ASCENDING_VALLEYS','DESCENDING_PEAKS','M_TOP','W_BOTTOM','FAILURE_SWING','V_BOTTOM','UNDEFINED'];
const ALL_TRAJS:  Trajectory[]  = ['FROM_ABOVE','FROM_BELOW','NEUTRAL'];

// shape1h × shape15m
type ShapeMatrix = Record<ShapeType, Record<ShapeType, Acc>>;
const mkShapeMatrix = (): ShapeMatrix => Object.fromEntries(
  ALL_SHAPES.map(s1 => [s1, Object.fromEntries(ALL_SHAPES.map(s2 => [s2, mkAcc()]))])
) as ShapeMatrix;

// traj1h × traj15m
type TrajMatrix = Record<Trajectory, Record<Trajectory, Acc>>;
const mkTrajMatrix = (): TrajMatrix => Object.fromEntries(
  ALL_TRAJS.map(t1 => [t1, Object.fromEntries(ALL_TRAJS.map(t2 => [t2, mkAcc()]))])
) as TrajMatrix;

// traj1h × shape15m (qué entidad 15m se activa bajo cada régimen 1h)
type TrajShapeMatrix = Record<Trajectory, Record<ShapeType, Acc>>;
const mkTrajShapeMatrix = (): TrajShapeMatrix => Object.fromEntries(
  ALL_TRAJS.map(t1 => [t1, Object.fromEntries(ALL_SHAPES.map(s2 => [s2, mkAcc()]))])
) as TrajShapeMatrix;

const apexSM = mkShapeMatrix(), zoneSM = mkShapeMatrix();
const apexTM = mkTrajMatrix(),  zoneTM = mkTrajMatrix();
const apexTS = mkTrajShapeMatrix(), zoneTS = mkTrajShapeMatrix();
const apexAll = mkAcc(), zoneAll = mkAcc();

// ─── Helpers de salida ────────────────────────────────────────────────────────

const MIN_N = 25;
const fmt = (a: Acc, base: number) => {
  if (nA(a) < MIN_N) return `  ─   (n=${String(nA(a)).padStart(3)})`;
  const wr = wrA(a);
  const d  = wr - base;
  const fl = (d >= 0 ? '+' : '') + d.toFixed(1);
  const mk = Math.abs(d) >= 5 ? '◄' : Math.abs(d) >= 3 ? '·' : ' ';
  return `${wr.toFixed(1)}%${mk} ${fl.padStart(6)}pp n=${String(nA(a)).padStart(4)}`;
};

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

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);
    const sigs   = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

    // Arrays necesarios para Lupa
    const closes15m = b15m.map((c: Candle) => c.c);
    const rsi15m    = calcWilderRsi(closes15m, 14);
    const bb15m     = calcBB(closes15m);
    const atr4hArr  = calcAtrRatio(new Array(b4h.length).fill(1));
    const s1Arr4h   = b4h.map((_: Candle, i: number) =>
      map4h.get(b4h[i].ts - 14_400_000)?.s1 ?? 'NEUTRAL');
    const bars4hTs  = b4h.map((c: Candle) => c.ts);

    // RSI 1h series (para shape computation)
    const closes1h  = b1h.map((c: Candle) => c.c);
    const rsi1h     = calcWilderRsi(closes1h, 14);
    // Mapa ts → índice en b1h (para lookup O(1))
    const ts1hToIdx = new Map<number, number>();
    b1h.forEach((c: Candle, i: number) => ts1hToIdx.set(c.ts, i));

    // Cache de shapes 1h ya computados (evitar recalcular si mismo bar)
    const shape1hCache = new Map<number, { shape: ShapeType; traj: Trajectory }>();

    for (const sig of sigs) {
      const ctx1h = sig.ctx1h as any;
      const rsi1hVal = ctx1h?.rsi ?? 50;
      const dir   = sig.dir;
      const m1Idx = (sig as any).m1Idx as number;
      if (m1Idx === undefined || m1Idx < 10) continue;

      // ── Filtro Lupa ──────────────────────────────────────────────────────
      let mechOk = false;
      let isMech: 'APEX' | 'ZONE' | null = null;

      if (sig.mechanism === 'M1A') {
        const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
        if (ft && lupaApexOk(ft.lupaScoreV3, rsi1hVal, dir)) { mechOk = true; isMech = 'APEX'; }
      } else if (sig.mechanism === 'CIMA') {
        if (lupaZoneOk(rsi1hVal, (sig as any).effectiveDrop ?? 0, dir)) { mechOk = true; isMech = 'ZONE'; }
      }
      if (!mechOk || !isMech) continue;

      // ── RSI shape 15m en el pico ──────────────────────────────────────────
      let shape15m: ShapeType = 'UNDEFINED';
      let traj15m:  Trajectory = 'NEUTRAL';
      if (m1Idx >= 20) {
        try {
          const ctx15 = computeRsiShapeContext(rsi15m, m1Idx, {
            zigzagMinReversal: 4.0,
            zigzagMinBars: 3,
            trajectoryLookback: 25,
          });
          shape15m = ctx15.shape;
          traj15m  = ctx15.trajectory;
        } catch { /* skip */ }
      }

      // ── RSI shape 1h — lookup del bar 1h que corresponde a la señal ──────
      // La señal ocurre en ts15m; el bar 1h es el slot que lo contiene
      const ts15m   = b15m[m1Idx].ts;
      const slot1h  = Math.floor(ts15m / SLOT_1H) * SLOT_1H;
      let shape1h: ShapeType  = 'UNDEFINED';
      let traj1h:  Trajectory = 'NEUTRAL';

      if (shape1hCache.has(slot1h)) {
        const cached = shape1hCache.get(slot1h)!;
        shape1h = cached.shape;
        traj1h  = cached.traj;
      } else {
        const idx1h = ts1hToIdx.get(slot1h);
        if (idx1h !== undefined && idx1h >= 20) {
          try {
            const ctx1hShape = computeRsiShapeContext(rsi1h, idx1h, {
              zigzagMinReversal: 5.0,   // threshold mayor en 1h (más ruido)
              zigzagMinBars: 2,
              trajectoryLookback: 20,
              overboughtThresh: 60,
              oversoldThresh:   40,
            });
            shape1h = ctx1hShape.shape;
            traj1h  = ctx1hShape.trajectory;
            shape1hCache.set(slot1h, { shape: shape1h, traj: traj1h });
          } catch { /* skip */ }
        }
      }

      // ── Simular ──────────────────────────────────────────────────────────
      const result = simulateTrade(sig, b15m).result;

      // ── Registrar ────────────────────────────────────────────────────────
      const sm  = isMech === 'APEX' ? apexSM : zoneSM;
      const tm  = isMech === 'APEX' ? apexTM : zoneTM;
      const tsm = isMech === 'APEX' ? apexTS : zoneTS;
      const all = isMech === 'APEX' ? apexAll : zoneAll;

      addR(sm[shape1h][shape15m], result);
      addR(tm[traj1h][traj15m],   result);
      addR(tsm[traj1h][shape15m], result);
      addR(all, result);
    }
    console.log('ok');
  }

  // ─── Output ───────────────────────────────────────────────────────────────

  const SEP = '═'.repeat(80);

  for (const [mechName, sm, tm, tsm, all] of [
    ['APEX (ex-M1A)', apexSM, apexTM, apexTS, apexAll],
    ['ZONE (ex-CIMA)', zoneSM, zoneTM, zoneTS, zoneAll],
  ] as const) {
    const base = wrA(all as Acc);
    console.log(`\n${SEP}`);
    console.log(` ${mechName} — n=${nA(all as Acc)}  baseline WR ${base.toFixed(1)}%`);
    console.log(SEP);

    // ── Matriz: trajectory 1h × trajectory 15m ─────────────────────────────
    console.log('\n  [TRAJ 1h × TRAJ 15m]\n');
    const tM = tm as TrajMatrix;
    const tHeader = ALL_TRAJS.map(t => t.padEnd(14)).join('  ');
    console.log(`  ${'1h ↓  /  15m →'.padEnd(16)}  ${tHeader}`);
    for (const t1 of ALL_TRAJS) {
      const row = ALL_TRAJS.map(t2 => fmt(tM[t1][t2], base)).join('  ');
      console.log(`  ${t1.padEnd(16)}  ${row}`);
    }

    // ── Matriz: trajectory 1h × shape 15m ──────────────────────────────────
    console.log('\n  [TRAJ 1h × SHAPE 15m]\n');
    const tsM = tsm as TrajShapeMatrix;
    const sHeader = ALL_SHAPES.map(s => s.slice(0,14).padEnd(14)).join('  ');
    console.log(`  ${'1h traj ↓'.padEnd(16)}  ${sHeader}`);
    for (const t1 of ALL_TRAJS) {
      const row = ALL_SHAPES.map(s2 => fmt(tsM[t1][s2], base)).join('  ');
      console.log(`  ${t1.padEnd(16)}  ${row}`);
    }

    // ── Matriz: shape 1h × shape 15m — solo celdas con n≥MIN_N ────────────
    console.log('\n  [SHAPE 1h × SHAPE 15m]  (solo celdas con n≥25)\n');
    console.log(`  ${'1h shape ↓  /  15m →'.padEnd(22)}  ${sHeader}`);
    for (const s1 of ALL_SHAPES) {
      const sM = sm as ShapeMatrix;
      const row = ALL_SHAPES.map(s2 => fmt(sM[s1][s2], base)).join('  ');
      const hasData = ALL_SHAPES.some(s2 => nA(sM[s1][s2]) >= MIN_N);
      if (hasData) console.log(`  ${s1.slice(0,22).padEnd(22)}  ${row}`);
    }

    // ── Marginals: cada shape 15m y cada traj 1h por separado ──────────────
    console.log('\n  [MARGINAL shape 15m]\n');
    const sM = sm as ShapeMatrix;
    for (const s2 of ALL_SHAPES) {
      const merged = mkAcc();
      for (const s1 of ALL_SHAPES) { const a = sM[s1][s2]; merged.tp+=a.tp; merged.sl+=a.sl; merged.open+=a.open; }
      if (nA(merged) >= MIN_N) console.log(`  ${s2.padEnd(22)}  ${fmt(merged, base)}`);
    }

    console.log('\n  [MARGINAL traj 1h]\n');
    const tM2 = tm as TrajMatrix;
    for (const t1 of ALL_TRAJS) {
      const merged = mkAcc();
      for (const t2 of ALL_TRAJS) { const a = tM2[t1][t2]; merged.tp+=a.tp; merged.sl+=a.sl; merged.open+=a.open; }
      if (nA(merged) >= MIN_N) console.log(`  ${t1.padEnd(22)}  ${fmt(merged, base)}`);
    }
  }

  console.log(`\n${SEP}`);
  console.log(' ◄ delta ≥5pp  · delta ≥3pp  |  shapes 1h con minReversal=5pts, 15m con 4pts');
  console.log('');
}

main().catch(console.error);
