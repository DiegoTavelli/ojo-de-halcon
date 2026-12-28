/**
 * h127 — WR del unlock NONE + ciRegime TRENDING
 *
 * Hipótesis: cuando S1 está en NONE pero ciRegime 1h = TRENDING,
 * el FS 15m sigue teniendo valor predictivo.
 *
 * Setup:
 *   - Gate: bare FS 15m (anchorFired + effectiveDrop≥5 / obDistPct≥0.5)
 *   - Condición de unlock: S1=NONE AND ciRegime1h='TRENDING'
 *   - SIN dirección forzada desde CI (CI no discrimina dirección)
 *   - SIN S1 — esta es la prueba de la puerta abierta
 *
 * Comparación baseline:
 *   - Baseline A: bare FS + S1 válido (lo que ya tenemos, ~66-68% OOS)
 *   - Baseline B: bare FS SIN ningún filtro (el piso, para ver el delta)
 *   - Test:       bare FS + S1=NONE + ciRegime=TRENDING
 *
 * Output: WR IS, WR OOS, N, breakdown SHORT/LONG — igual de crudo que h124.
 * Símbolo: SOLUSDT primero.
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOL   = 'SOLUSDT';
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const H4       = 14_400_000;
const H1       = 3_600_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }
function alignTo1h(ts: number): number { return Math.floor(ts / H1) * H1; }

function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}
function emaVote(distPct: number, dir: 'SHORT'|'LONG'): number {
  if (dir === 'SHORT') {
    if (distPct < -3) return +2; if (distPct < -1) return +1;
    if (distPct <  0) return  0; return -1;
  } else {
    if (distPct >  3) return +2; if (distPct >  1) return +1;
    if (distPct > -1) return  0; if (distPct > -3) return -1; return -2;
  }
}

function getS1State(macdHist: number, macdHistSlope: number, ema4hDistPct: number): 'SHORT_ONLY'|'LONG_ONLY'|'BOTH'|'NONE' {
  const sS = macdVote(macdHist, macdHistSlope, 'SHORT') + emaVote(ema4hDistPct, 'SHORT');
  const lS = macdVote(macdHist, macdHistSlope, 'LONG')  + emaVote(ema4hDistPct, 'LONG');
  if (sS >= 2 && lS >= 2) return 'BOTH';
  if (sS >= 2)             return 'SHORT_ONLY';
  if (lS >= 2)             return 'LONG_ONLY';
  return 'NONE';
}

interface Bucket {
  n: number; tp: number; sl: number; lock: number;
  oosN: number; oosTP: number; oosSL: number; oosLOCK: number;
}
const nb = (): Bucket => ({ n:0, tp:0, sl:0, lock:0, oosN:0, oosTP:0, oosSL:0, oosLOCK:0 });

function add(b: Bucket, outcome: string, oos: boolean) {
  b.n++;
  if (oos) b.oosN++;
  if (outcome === 'TP')   { b.tp++;   if (oos) b.oosTP++; }
  if (outcome === 'SL')   { b.sl++;   if (oos) b.oosSL++; }
  if (outcome === 'LOCK') { b.lock++; if (oos) b.oosLOCK++; }
}

const wr    = (b: Bucket) => b.n    ? ((b.tp + b.lock) / b.n * 100).toFixed(1)    : 'N/A';
const oosWr = (b: Bucket) => b.oosN ? ((b.oosTP + b.oosLOCK) / b.oosN * 100).toFixed(1) : 'N/A';

function printBucket(label: string, b: Bucket) {
  console.log(`  ${label.padEnd(28)}: N=${String(b.n).padStart(4)} WR=${wr(b).padStart(5)}%  │  OOS N=${String(b.oosN).padStart(4)} WR=${oosWr(b).padStart(5)}%`);
}

async function main() {
  console.log(`\n${SYMBOL} — h127 NONE + ciRegime TRENDING unlock`);
  console.log('─'.repeat(70));

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(SYMBOL, '4h',  FROM, TO, true),
    fetchCandles(SYMBOL, '1h',  FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
    fetch1mWindow(SYMBOL, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  // Buckets
  const baseNoFilter  = { all: nb(), short: nb(), long: nb() };  // bare FS, sin ningún filtro
  const baseS1Valid   = { all: nb(), short: nb(), long: nb() };  // bare FS + S1 válido
  const testUnlock    = { all: nb(), short: nb(), long: nb() };  // bare FS + NONE + TRENDING

  // Shared busyUntil por grupo (simulaciones independientes)
  let busyBase = 0;
  let busyS1   = 0;
  let busyTest = 0;

  let countNone = 0;
  let countNoneTrending = 0;

  console.log('\nSimulando...');

  for (const sig of signals) {
    // Bare gate
    if (!sig.anchorFired) continue;
    if (sig.mechanism === 'CIMA' && (sig.effectiveDrop ?? 0) < 5) continue;
    if (sig.mechanism === 'M1A'  && sig.obDistPct !== undefined && sig.obDistPct < 0.5) continue;

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    const s1State = getS1State(ctx4h.macdHist, ctx4h.macdHistSlope, ctx4h.ema4hDistPct);
    const dir     = sig.dir as 'SHORT'|'LONG';

    // ciRegime de la barra 1h anterior a la señal
    const ts1h  = alignTo1h(sig.ts - H1);
    const ctx1h = map1h.get(ts1h);
    const regime = ctx1h?.ciRegime ?? null;

    if (s1State === 'NONE') countNone++;
    if (s1State === 'NONE' && regime === 'TRENDING') countNoneTrending++;

    const oos = sig.ts >= OOS_FROM;

    // ── Baseline sin filtro ──────────────────────────────────────────────
    if (sig.ts >= busyBase) {
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (tr?.result === 'ENTERED') {
        const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
        if (wf.outcome !== 'OPEN') {
          busyBase = wf.exitTs ?? 0;
          add(baseNoFilter.all, wf.outcome, oos);
          add(dir === 'SHORT' ? baseNoFilter.short : baseNoFilter.long, wf.outcome, oos);
        }
      }
    }

    // ── Baseline S1 válido ───────────────────────────────────────────────
    const s1Score = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir) + emaVote(ctx4h.ema4hDistPct, dir);
    if (s1Score >= 2 && sig.ts >= busyS1) {
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (tr?.result === 'ENTERED') {
        const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
        if (wf.outcome !== 'OPEN') {
          busyS1 = wf.exitTs ?? 0;
          add(baseS1Valid.all, wf.outcome, oos);
          add(dir === 'SHORT' ? baseS1Valid.short : baseS1Valid.long, wf.outcome, oos);
        }
      }
    }

    // ── Test: NONE + TRENDING unlock ─────────────────────────────────────
    if (s1State === 'NONE' && regime === 'TRENDING' && sig.ts >= busyTest) {
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (tr?.result === 'ENTERED') {
        const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
        if (wf.outcome !== 'OPEN') {
          busyTest = wf.exitTs ?? 0;
          add(testUnlock.all, wf.outcome, oos);
          add(dir === 'SHORT' ? testUnlock.short : testUnlock.long, wf.outcome, oos);
        }
      }
    }
  }

  console.log(`\nSeñales en NONE (bare gate): ${countNone}`);
  console.log(`  De las cuales TRENDING 1h: ${countNoneTrending} (${(countNoneTrending/countNone*100).toFixed(1)}%)\n`);

  console.log('┌──────────────────────────────────────────────────────────────────┐');
  console.log('│                    IS                    │         OOS             │');
  console.log('│  Grupo                    N    WR        │  N       WR             │');
  console.log('├──────────────────────────────────────────────────────────────────┤');
  printBucket('Bare FS (sin filtro)',    baseNoFilter.all);
  printBucket('  SHORT',                baseNoFilter.short);
  printBucket('  LONG',                 baseNoFilter.long);
  console.log('│');
  printBucket('Bare FS + S1 válido',    baseS1Valid.all);
  printBucket('  SHORT',                baseS1Valid.short);
  printBucket('  LONG',                 baseS1Valid.long);
  console.log('│');
  printBucket('NONE + TRENDING unlock', testUnlock.all);
  printBucket('  SHORT',                testUnlock.short);
  printBucket('  LONG',                 testUnlock.long);
  console.log('└──────────────────────────────────────────────────────────────────┘');

  const delta = testUnlock.oosN
    ? (parseFloat(oosWr(testUnlock)) - parseFloat(oosWr(baseNoFilter))).toFixed(1)
    : 'N/A';
  console.log(`\n  Δ OOS vs bare sin filtro: ${delta}pp`);
  console.log(`  Δ OOS vs S1 válido:       ${testUnlock.oosN ? (parseFloat(oosWr(testUnlock)) - parseFloat(oosWr(baseS1Valid))).toFixed(1) : 'N/A'}pp`);
  console.log('\n  Lectura:');
  console.log('  WR unlock ≥ 60% OOS → la puerta vale la pena explorar');
  console.log('  WR unlock < 55% OOS → CI TRENDING solo no es suficiente sin dirección');
}

main().catch(console.error);
