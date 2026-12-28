/**
 * tests/lupa-full-matrix.ts
 *
 * MATRIZ COMPLETA — todas las variables de Lupa M1A V3 y Lupa CIMA V2
 * más las nuevas variables RSI Shape, analizadas por WR.
 *
 * Objetivo: revalidar que cada variable del score actual sigue siendo
 * predictiva en la ventana OOS extendida, y determinar cuáles variables
 * de shape agregan valor real.
 *
 * Variables M1A (score V3):
 *   A. rsiPeak          → buckets por zona (60-65 / 65-70 / 70-75 / 75+)
 *   B. peakCount        → 0 / 1 / 2+
 *   C. hInWindow        → ≤1 / 2-3
 *   D. rsiSlope3        → <0 / 0-2 / 2-4 / 4+
 *   E. wickRatio        → <0.20 / 0.20-0.35 / 0.35+
 *   F. rsi4hDirectional → <55 / 55-65 / 65+
 *   G. macdComboA       → 0 / 1
 *   H. barsSinceFlip4h  → ≤4 / 5-8 / 9+
 *   I. rsi1h            → <45 / 45-55 / 55+
 *   J. score V3 total   → por punto (0-14)
 *   K. score V3 bucket  → <5 / 5-7 / 7-10 / 10+
 *
 * Variables CIMA (score V2):
 *   A. drop1            → <5pp / 5-8pp / 8+pp
 *   B. ascentSlope3     → <1.5 / 1.5-3 / 3+
 *   C. rsi1hNorm        → ≤40 / 41-45 / 46-50 / 50+
 *   D. score CIMA V2    → 0 / 1 / 2 / 3 / 4
 *
 * Variables RSI Shape (ambos mecanismos):
 *   S1. trajectory
 *   S2. shape
 *   S3. lastToken
 *   S4. isRisingApproach
 *   S5. approachVelocity bucket
 *   S6. necklineDistance bucket
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/lupa-full-matrix.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { extractFeatures }                      from '../framework/engine/feature-extractor';
import { computeRsiShapeContext }               from '../framework/indicators/rsi-shape';
import { calcWilderRsi, calcBB, calcAtrRatio }  from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

// ─── Bucket helpers ────────────────────────────────────────────────────────────

interface Bucket { tp: number; sl: number; open: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, open: 0 });
const add   = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.open++; };
const n     = (b: Bucket) => b.tp + b.sl + b.open;
const wr    = (b: Bucket) => n(b) ? (b.tp / n(b) * 100) : NaN;
const slr   = (b: Bucket) => n(b) ? (b.sl / n(b) * 100) : NaN;
const fmt   = (b: Bucket, base?: Bucket) => {
  if (n(b) < 15) return `─ (n=${n(b)} insuf)`;
  const delta = base && n(base) >= 15 ? wr(b) - wr(base) : NaN;
  const d = isNaN(delta) ? '' : delta >= 0 ? `  \x1b[32m+${delta.toFixed(1)}pp\x1b[0m` : `  \x1b[31m${delta.toFixed(1)}pp\x1b[0m`;
  return `WR ${wr(b).toFixed(1)}%  SL ${slr(b).toFixed(1)}%  n=${n(b)}${d}`;
};

function acc(map: Record<string, Bucket>, key: string, result: string) {
  if (!map[key]) map[key] = empty();
  add(map[key], result);
}

function sortedEntries(map: Record<string, Bucket>) {
  return Object.entries(map).sort((a, b) => {
    // Intentar sort numérico por la clave primero, luego por WR
    const ak = parseFloat(a[0]);
    const bk = parseFloat(b[0]);
    if (!isNaN(ak) && !isNaN(bk)) return ak - bk;
    return wr(b[1]) - wr(a[1]);
  });
}

// ─── Bucket classifiers ────────────────────────────────────────────────────────

const rsiPeakBucket = (r: number, dir: 'SHORT'|'LONG') => {
  const v = dir === 'SHORT' ? r : 100 - r;
  if (v >= 80) return 'A: 80+';
  if (v >= 75) return 'B: 75-80';
  if (v >= 70) return 'C: 70-75';
  if (v >= 65) return 'D: 65-70';
  return           'E: <65';
};
const peakCountBucket  = (p: number) => p === 0 ? 'A: 0' : p === 1 ? 'B: 1' : 'C: 2+';
const hInWinBucket     = (h: number) => h <= 1 ? 'A: ≤1 (timing ok)' : 'B: 2-3 (tarde)';
const slope3Bucket     = (s: number) => s > 4 ? 'A: >4 (rápido)' : s > 2 ? 'B: 2-4' : s > 0 ? 'C: 0-2' : 'D: ≤0 (cayendo)';
const wickBucket       = (w: number) => w < 0.20 ? 'A: <0.20 (rechazo claro)' : w < 0.35 ? 'B: 0.20-0.35' : 'C: 0.35+';
const rsi4hBucket      = (r: number, dir: 'SHORT'|'LONG') => {
  const v = dir === 'SHORT' ? r : 100 - r;
  if (v >= 65) return 'A: ≥65 (overbought 4h)';
  if (v >= 55) return 'B: 55-65';
  return           'C: <55';
};
const macdComboBucket  = (m: number) => m === 1 ? 'A: sí (ambas slopes neg)' : 'B: no';
const flipBucket       = (b: number) => b <= 4 ? 'A: ≤4 (fresh)' : b <= 8 ? 'B: 5-8' : 'C: 9+ (viejo)';
const rsi1hBucket      = (r: number, dir: 'SHORT'|'LONG') => {
  const v = dir === 'SHORT' ? r : 100 - r;
  if (v <= 40) return 'A: ≤40 (extremo)';
  if (v <= 45) return 'B: 41-45';
  if (v <= 50) return 'C: 46-50';
  if (v <= 55) return 'D: 51-55';
  return           'E: >55';
};
const scoreBucket      = (s: number) => s >= 10 ? 'A: 10+' : s >= 7 ? `B: 7-9 (${s})` : s >= 5 ? `C: 5-6 (${s})` : `D: <5 (${s})`;
const drop1Bucket      = (d: number) => d >= 8 ? 'A: ≥8pp' : d >= 5 ? 'B: 5-8pp' : 'C: <5pp';
const slope3CimaBucket = (s: number) => s >= 3 ? 'A: ≥3 (muy rápido)' : s >= 1.5 ? 'B: 1.5-3' : 'C: <1.5';
const rsi1hNormBucket  = (r: number, dir: 'SHORT'|'LONG') => {
  const v = dir === 'SHORT' ? r : 100 - r;
  if (v <= 40) return 'A: ≤40 (+3pts)';
  if (v <= 45) return 'B: 41-45 (+2pts)';
  if (v <= 50) return 'C: 46-50 (+1pt)';
  return           'D: >50 (0pts)';
};
const velBucket = (v: number) => v < -1.5 ? 'A: <-1.5' : v < 0 ? 'B: -1.5-0' : v < 1.5 ? 'C: 0-1.5' : 'D: >1.5';
const neckBucket= (d: number|null) => d === null ? 'A: n/a' : d < 3 ? 'B: <3pp' : d < 6 ? 'C: 3-6pp' : 'D: >6pp';

// ─── Acumuladores ─────────────────────────────────────────────────────────────

function mkM1A() {
  return {
    base: empty(),
    rsiPeak: {} as Record<string,Bucket>, peakCount: {} as Record<string,Bucket>,
    hInWin:  {} as Record<string,Bucket>, slope3:    {} as Record<string,Bucket>,
    wick:    {} as Record<string,Bucket>, rsi4h:     {} as Record<string,Bucket>,
    macd:    {} as Record<string,Bucket>, flip:      {} as Record<string,Bucket>,
    rsi1h:   {} as Record<string,Bucket>, score:     {} as Record<string,Bucket>,
    scoreN:  {} as Record<string,Bucket>,
    // shape
    traj:    {} as Record<string,Bucket>, shape:     {} as Record<string,Bucket>,
    token:   {} as Record<string,Bucket>, rising:    {} as Record<string,Bucket>,
    vel:     {} as Record<string,Bucket>, neck:      {} as Record<string,Bucket>,
  };
}

function mkCIMA() {
  return {
    base: empty(),
    drop1:  {} as Record<string,Bucket>, slope3: {} as Record<string,Bucket>,
    rsi1h:  {} as Record<string,Bucket>, score:  {} as Record<string,Bucket>,
    // shape
    traj:   {} as Record<string,Bucket>, shape:  {} as Record<string,Bucket>,
    token:  {} as Record<string,Bucket>, rising: {} as Record<string,Bucket>,
    vel:    {} as Record<string,Bucket>, neck:   {} as Record<string,Bucket>,
  };
}

const M1A  = mkM1A();
const CIMA = mkCIMA();

// ─── Lupa gates ───────────────────────────────────────────────────────────────

function lupaM1AOk(score: number, rsi1h: number, dir: 'SHORT'|'LONG'): boolean {
  const low = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (low ? 5 : 7);
}

function lupaCimaOk(rsi1h: number, drop1: number, dir: 'SHORT'|'LONG'): boolean {
  const norm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsiScore  = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
  const dropScore = drop1 >= 8 ? 1 : 0;
  return rsiScore + dropScore >= 2;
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

    const closes15m  = b15m.map((c: Candle) => c.c);
    const rsi15m     = calcWilderRsi(closes15m, 14);
    const bb15m      = calcBB(closes15m);

    // Preparar arrays 4h para extractFeatures
    const closes4h   = b4h.map((c: Candle) => c.c);
    const atr4hArr   = calcAtrRatio(new Array(closes4h.length).fill(1)); // dummy — no usamos atrRatio en V3
    const s1Arr4h    = b4h.map((_: Candle, i: number) => {
      const ts = b4h[i].ts;
      return map4h.get(ts - 14_400_000)?.s1 ?? 'NEUTRAL';
    });
    const bars4hTs   = b4h.map((c: Candle) => c.ts);

    for (const sig of sigs) {
      const result = simulateTrade(sig, b15m).result;
      const dir    = sig.dir;

      // ── M1A ──
      if (sig.mechanism === 'M1A') {
        const ft = extractFeatures(sig, b15m, rsi15m, bb15m, atr4hArr, s1Arr4h, bars4hTs);
        if (!ft) continue;
        const rsi1h = sig.ctx1h?.rsi1h ?? 50;
        if (!lupaM1AOk(ft.lupaScoreV3, rsi1h, dir)) continue;

        add(M1A.base, result);
        acc(M1A.rsiPeak,   rsiPeakBucket(sig.m1Rsi, dir),                    result);
        acc(M1A.peakCount, peakCountBucket(sig.peakCount),                    result);
        acc(M1A.hInWin,    hInWinBucket(sig.hInWindow),                       result);
        acc(M1A.slope3,    slope3Bucket(ft.rsiSlope3),                        result);
        acc(M1A.wick,      wickBucket(ft.wickRatio),                          result);
        acc(M1A.rsi4h,     rsi4hBucket(ft.rsi4hDirectional ?? 50, dir),       result);
        acc(M1A.macd,      macdComboBucket(ft.macdComboA ?? 0),               result);
        acc(M1A.flip,      flipBucket(ft.barsSinceFlip4h ?? 0),               result);
        acc(M1A.rsi1h,     rsi1hBucket(rsi1h, dir),                           result);
        acc(M1A.score,     String(ft.lupaScoreV3),                            result);
        acc(M1A.scoreN,    scoreBucket(ft.lupaScoreV3),                       result);

        // Shape
        const sh = computeRsiShapeContext(rsi15m, sig.m1Idx);
        const lastTok = sh.recentTokens[sh.recentTokens.length - 1] ?? 'NONE';
        acc(M1A.traj,   sh.trajectory,                                       result);
        acc(M1A.shape,  sh.shape,                                            result);
        acc(M1A.token,  lastTok,                                             result);
        acc(M1A.rising, sh.isRisingApproach ? 'rising' : 'not_rising',      result);
        acc(M1A.vel,    velBucket(sh.approachVelocity),                      result);
        acc(M1A.neck,   neckBucket(sh.necklineDistance),                     result);
      }

      // ── CIMA ──
      if (sig.mechanism === 'CIMA') {
        const drop1 = sig.effectiveDrop ?? 0;
        const rsi1h = sig.ctx1h?.rsi1h ?? 50;
        if (!lupaCimaOk(rsi1h, drop1, dir)) continue;

        // ascentSlope3 — pendiente de subida al pico
        const r3 = rsi15m[sig.m1Idx - 3];
        const ascentSlope3 = !isNaN(r3) ? (sig.m1Rsi - r3) / 3 : 0;

        add(CIMA.base, result);
        acc(CIMA.drop1,  drop1Bucket(drop1),                    result);
        acc(CIMA.slope3, slope3CimaBucket(ascentSlope3),        result);
        acc(CIMA.rsi1h,  rsi1hNormBucket(rsi1h, dir),           result);

        const norm       = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
        const rsiScore   = norm <= 40 ? 3 : norm <= 45 ? 2 : norm <= 50 ? 1 : 0;
        const dropScore  = drop1 >= 8 ? 1 : 0;
        acc(CIMA.score,  String(rsiScore + dropScore),          result);

        // Shape
        const sh = computeRsiShapeContext(rsi15m, sig.m1Idx);
        const lastTok = sh.recentTokens[sh.recentTokens.length - 1] ?? 'NONE';
        acc(CIMA.traj,   sh.trajectory,                                    result);
        acc(CIMA.shape,  sh.shape,                                         result);
        acc(CIMA.token,  lastTok,                                          result);
        acc(CIMA.rising, sh.isRisingApproach ? 'rising' : 'not_rising',   result);
        acc(CIMA.vel,    velBucket(sh.approachVelocity),                   result);
        acc(CIMA.neck,   neckBucket(sh.necklineDistance),                  result);
      }
    }

    console.log(' ok');
  }

  // ─── Reporte ────────────────────────────────────────────────────────────────

  const section = (
    title: string,
    map: Record<string,Bucket>,
    base: Bucket,
    sortByKey = false,
  ) => {
    console.log(`\n ── ${title}`);
    const entries = sortByKey
      ? Object.entries(map).sort((a, b) => a[0].localeCompare(b[0]))
      : sortedEntries(map);
    for (const [k, b] of entries) {
      console.log(`   ${k.padEnd(42)} ${fmt(b, base)}`);
    }
  };

  // ════ M1A ════
  console.log(`\n${'═'.repeat(76)}`);
  console.log(` LUPA FULL MATRIX — M1A V3 | ${SYMBOLS.length} símbolos | OOS 2024-06-01 → hoy`);
  console.log(`${'═'.repeat(76)}`);
  console.log(` BASELINE: ${fmt(M1A.base)}\n`);

  console.log(' ═══ VARIABLES LUPA V3 (score actual) ═══');
  section('A. RSI PEAK (zona)',           M1A.rsiPeak,   M1A.base, true);
  section('B. PEAK COUNT',                M1A.peakCount, M1A.base, true);
  section('C. H IN WINDOW',               M1A.hInWin,    M1A.base, true);
  section('D. RSI SLOPE 3 (velocidad)',   M1A.slope3,    M1A.base, true);
  section('E. WICK RATIO',                M1A.wick,      M1A.base, true);
  section('F. RSI 4H DIRECTIONAL',        M1A.rsi4h,     M1A.base, true);
  section('G. MACD COMBO A',              M1A.macd,      M1A.base, true);
  section('H. BARS SINCE FLIP 4H',        M1A.flip,      M1A.base, true);
  section('I. RSI 1H (boost variable)',   M1A.rsi1h,     M1A.base, true);
  section('J. SCORE V3 TOTAL (por punto)',M1A.score,     M1A.base, true);
  section('K. SCORE V3 BUCKET',           M1A.scoreN,    M1A.base, true);

  console.log('\n ═══ VARIABLES RSI SHAPE (nuevas) ═══');
  section('S1. TRAJECTORY',              M1A.traj,   M1A.base);
  section('S2. SHAPE',                   M1A.shape,  M1A.base);
  section('S3. LAST TOKEN',              M1A.token,  M1A.base);
  section('S4. RISING APPROACH',         M1A.rising, M1A.base);
  section('S5. APPROACH VELOCITY',       M1A.vel,    M1A.base, true);
  section('S6. NECKLINE DISTANCE',       M1A.neck,   M1A.base, true);

  // ════ CIMA ════
  console.log(`\n${'═'.repeat(76)}`);
  console.log(` LUPA FULL MATRIX — CIMA V2 | ${SYMBOLS.length} símbolos | OOS 2024-06-01 → hoy`);
  console.log(`${'═'.repeat(76)}`);
  console.log(` BASELINE: ${fmt(CIMA.base)}\n`);

  console.log(' ═══ VARIABLES LUPA V2 (score actual) ═══');
  section('A. DROP1 (caída inicial)',      CIMA.drop1,  CIMA.base, true);
  section('B. ASCENT SLOPE 3',            CIMA.slope3, CIMA.base, true);
  section('C. RSI 1H NORM (predictor)',   CIMA.rsi1h,  CIMA.base, true);
  section('D. SCORE CIMA V2 (0-4)',       CIMA.score,  CIMA.base, true);

  console.log('\n ═══ VARIABLES RSI SHAPE (nuevas) ═══');
  section('S1. TRAJECTORY',              CIMA.traj,   CIMA.base);
  section('S2. SHAPE',                   CIMA.shape,  CIMA.base);
  section('S3. LAST TOKEN',              CIMA.token,  CIMA.base);
  section('S4. RISING APPROACH',         CIMA.rising, CIMA.base);
  section('S5. APPROACH VELOCITY',       CIMA.vel,    CIMA.base, true);
  section('S6. NECKLINE DISTANCE',       CIMA.neck,   CIMA.base, true);

  // ════ Resumen ejecutivo ════
  console.log(`\n${'═'.repeat(76)}`);
  console.log(' RESUMEN EJECUTIVO — Variables con delta ≥ ±1.5pp (candidatas a tocar)');
  console.log(`${'═'.repeat(76)}`);

  for (const [label, d, base] of [['M1A', M1A, M1A.base], ['CIMA', CIMA, CIMA.base]] as const) {
    console.log(`\n ${label} baseline: ${fmt(base as Bucket)}`);
    const allMaps = Object.entries(d as object).filter(([k]) => k !== 'base') as [string, Record<string,Bucket>][];
    for (const [mname, map] of allMaps) {
      const valid = Object.entries(map).filter(([, b]) => n(b) >= 15);
      if (valid.length < 2) continue;
      const best  = valid.reduce((a, b) => wr(b[1]) > wr(a[1]) ? b : a);
      const worst = valid.reduce((a, b) => wr(b[1]) < wr(a[1]) ? b : a);
      const dBest  = wr(best[1])  - wr(base as Bucket);
      const dWorst = wr(worst[1]) - wr(base as Bucket);
      if (Math.max(Math.abs(dBest), Math.abs(dWorst)) >= 1.5) {
        const b = dBest  >= 0 ? `+${dBest.toFixed(1)}pp`  : `${dBest.toFixed(1)}pp`;
        const w = dWorst >= 0 ? `+${dWorst.toFixed(1)}pp` : `${dWorst.toFixed(1)}pp`;
        console.log(`   [${mname.padEnd(10)}] mejor: ${best[0].substring(0,35).padEnd(35)} ${b.padStart(8)}  |  peor: ${worst[0].substring(0,35).padEnd(35)} ${w}`);
      }
    }
  }
  console.log('');
}

main().catch(console.error);
