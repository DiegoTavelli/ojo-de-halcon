/**
 * h133 — RSI Percentile Rank Consensus Score como S2
 *
 * Diseño: 4 lookbacks votan si el RSI_PR cae en la zona favorable.
 * El consenso es más robusto que cualquier bin individual (N fino).
 *
 * Zona favorable SHORT: RSI_PR en p10-30 (RSI relativamente bajo para el símbolo
 * en este momento — la 1h ya empezó a ceder antes de que el 15m confirme).
 * Zona favorable LONG:  RSI_PR en p70-90 (espejo simétrico).
 *
 * rprScore = cuántos lookbacks [100, 200, 300, 500] coinciden en zona favorable.
 * Rango 0-4. Thresholds: ≥1, ≥2, ≥3.
 *
 * Gate base: bare FS + S1_score ≥ 2 (siempre activo).
 * 3 símbolos: SOL, ETH, AVAX.
 * IS: 2024-06-01 | OOS: 2024-12-01 → hoy.
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcWilderRsi, calcRsiPercentileRank } from '../framework/indicators/index';

const SYMBOLS   = ['SOLUSDT', 'ETHUSDT', 'AVAXUSDT'];
const FROM      = Date.UTC(2024, 5, 1);
const TO        = Date.now();
const OOS_FROM  = Date.UTC(2024, 11, 1);
const LOOKBACKS = [100, 200, 300, 500];
const H4        = 14_400_000;
const H1        = 3_600_000;

// Zona favorable según la dirección
const ZONE_SHORT = { lo: 10, hi: 30 };  // RSI_PR p10-30 → SHORT
const ZONE_LONG  = { lo: 70, hi: 90 };  // RSI_PR p70-90 → LONG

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

interface Bucket { n:number; tp:number; sl:number; lock:number; oosN:number; oosTP:number; oosSL:number; oosLOCK:number; }
const nb = (): Bucket => ({n:0,tp:0,sl:0,lock:0,oosN:0,oosTP:0,oosSL:0,oosLOCK:0});
function add(b:Bucket, outcome:string, oos:boolean) {
  b.n++; if(oos) b.oosN++;
  if(outcome==='TP')  {b.tp++;  if(oos)b.oosTP++;}
  if(outcome==='SL')  {b.sl++;  if(oos)b.oosSL++;}
  if(outcome==='LOCK'){b.lock++;if(oos)b.oosLOCK++;}
}
const oosWr = (b:Bucket) => b.oosN ? (b.oosTP+b.oosLOCK)/b.oosN*100 : NaN;
const isWr  = (b:Bucket) => b.n    ? (b.tp+b.lock)/b.n*100           : NaN;

function fmtBucket(label: string, b: Bucket, ref: number) {
  const oos = oosWr(b), is_ = isWr(b);
  const d   = !isNaN(oos) ? ((oos-ref>=0?'+':'')+(oos-ref).toFixed(1)+'pp') : '   ---';
  const ev  = !isNaN(oos) ? ((oos/100 * 1.5 - (1-oos/100)).toFixed(2)) : ' ---';
  console.log(`  ${label.padEnd(30)}: IS N=${String(b.n).padStart(4)} WR=${isNaN(is_)?'  N/A':is_.toFixed(1)+'%'}  │  OOS N=${String(b.oosN).padStart(4)} WR=${isNaN(oos)?'  N/A':oos.toFixed(1)+'%'}  ${d.padStart(8)}  EV=${ev}`);
}

async function runSymbol(symbol: string) {
  console.log(`\n${'═'.repeat(72)}\n ${symbol}\n${'═'.repeat(72)}`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  // Pre-computar RSI 1h y RPR para cada lookback
  const closes1h = c1h.map(c => c.c);
  const rsi1h    = calcWilderRsi(closes1h);
  const rprArrays: Record<number, number[]> = {};
  for (const lb of LOOKBACKS) rprArrays[lb] = calcRsiPercentileRank(rsi1h, lb);

  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

  // Buckets: score 0-4 × dir (SHORT/LONG), plus ALL (merged)
  const base = nb();
  const scoreShort: Bucket[] = [0,1,2,3,4].map(() => nb());
  const scoreLong:  Bucket[] = [0,1,2,3,4].map(() => nb());
  // Thresholds: ≥1, ≥2, ���3
  const thrShort: Record<number, Bucket> = { 1: nb(), 2: nb(), 3: nb() };
  const thrLong:  Record<number, Bucket> = { 1: nb(), 2: nb(), 3: nb() };
  // All directions merged
  const thrAll:   Record<number, Bucket> = { 1: nb(), 2: nb(), 3: nb() };

  let busyBase = 0;
  const busyScore: Record<number, number> = { 0:0, 1:0, 2:0, 3:0, 4:0 };
  const busyThr:   Record<number, number> = { 1:0, 2:0, 3:0 };
  const busyThrAll: Record<number, number> = { 1:0, 2:0, 3:0 };

  for (const sig of signals) {
    if (!sig.anchorFired) continue;
    if (sig.mechanism==='CIMA' && (sig.effectiveDrop??0)<5) continue;
    if (sig.mechanism==='M1A'  && sig.obDistPct!==undefined && sig.obDistPct<0.5) continue;

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    const dir = sig.dir as 'SHORT'|'LONG';
    const oos = sig.ts >= OOS_FROM;
    const s1Score = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir)
                  + emaVote(ctx4h.ema4hDistPct, dir);
    if (s1Score < 2) continue;

    const ts1h  = alignTo1h(sig.ts - H1);
    const idx1h = ts1hToIdx.get(ts1h);
    if (idx1h === undefined) continue;

    // Calcular rprScore
    const zone = dir === 'SHORT' ? ZONE_SHORT : ZONE_LONG;
    let rprScore = 0;
    for (const lb of LOOKBACKS) {
      const pr = rprArrays[lb][idx1h];
      if (!isNaN(pr) && pr >= zone.lo && pr < zone.hi) rprScore++;
    }

    // Cachear simulación
    let simResult: { outcome: string; exitTs: number } | null | undefined = undefined;
    const simulate = async () => {
      if (simResult !== undefined) return simResult;
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (!tr || tr.result!=='ENTERED') { simResult = null; return null; }
      const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
      if (wf.outcome==='OPEN') { simResult = null; return null; }
      simResult = { outcome: wf.outcome, exitTs: wf.exitTs??0 };
      return simResult;
    };

    // Baseline
    if (sig.ts >= busyBase) {
      const r = await simulate();
      if (r) { busyBase = r.exitTs; add(base, r.outcome, oos); }
    }

    // Score exacto
    if (sig.ts >= busyScore[rprScore]) {
      const r = await simulate();
      if (r) {
        busyScore[rprScore] = r.exitTs;
        add(dir==='SHORT' ? scoreShort[rprScore] : scoreLong[rprScore], r.outcome, oos);
      }
    }

    // Thresholds ≥1, ≥2, ≥3
    for (const thr of [1, 2, 3]) {
      if (rprScore >= thr) {
        if (sig.ts >= busyThr[thr]) {
          const r = await simulate();
          if (r) {
            busyThr[thr] = r.exitTs;
            add(dir==='SHORT' ? thrShort[thr] : thrLong[thr], r.outcome, oos);
          }
        }
        if (sig.ts >= busyThrAll[thr]) {
          const r = await simulate();
          if (r) { busyThrAll[thr] = r.exitTs; add(thrAll[thr], r.outcome, oos); }
        }
      }
    }
  }

  const ref = oosWr(base);
  console.log(`\n  BASELINE S1: IS N=${base.n} WR=${isNaN(isWr(base))?'N/A':isWr(base).toFixed(1)+'%'}  │  OOS N=${base.oosN} WR=${isNaN(ref)?'N/A':ref.toFixed(1)+'%'}`);

  console.log('\n  SCORE EXACTO — SHORT (cuántos lookbacks coinciden en p10-30):');
  for (let s = 0; s <= 4; s++) fmtBucket(`score=${s}`, scoreShort[s], ref);

  console.log('\n  SCORE EXACTO — LONG (cuántos lookbacks coinciden en p70-90):');
  for (let s = 0; s <= 4; s++) fmtBucket(`score=${s}`, scoreLong[s], ref);

  console.log('\n  THRESHOLD ≥X — SHORT:');
  for (const thr of [1,2,3]) fmtBucket(`rprScore ≥ ${thr}`, thrShort[thr], ref);

  console.log('\n  THRESHOLD ≥X — LONG:');
  for (const thr of [1,2,3]) fmtBucket(`rprScore ≥ ${thr}`, thrLong[thr], ref);

  console.log('\n  THRESHOLD ≥X — ALL (SHORT+LONG juntos):');
  for (const thr of [1,2,3]) fmtBucket(`rprScore ≥ ${thr}`, thrAll[thr], ref);

  return {
    symbol, ref,
    thr2OosShort: oosWr(thrShort[2]), thr2NShort: thrShort[2].oosN,
    thr3OosShort: oosWr(thrShort[3]), thr3NShort: thrShort[3].oosN,
    thr2OosLong:  oosWr(thrLong[2]),  thr2NLong:  thrLong[2].oosN,
  };
}

(async () => {
  console.log('h133 — RPR Consensus Score como S2 (SHORT p10-30, LONG p70-90)');
  console.log(`Lookbacks votantes: ${LOOKBACKS.join(', ')} barras 1h`);
  console.log('IS: 2024-06-01 | OOS: 2024-12-01 → hoy\n');

  const results = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  console.log('\n\n' + '═'.repeat(72));
  console.log(' RESUMEN 3 SÍMBOLOS — threshold ≥2 (mínimo 2 lookbacks coinciden)');
  console.log('═'.repeat(72));
  console.log(`  ${'Símbolo'.padEnd(10)} │ Baseline │ SHORT ≥2 (Δ) N │ SHORT ≥3 (Δ) N │ LONG ≥2 (��) N`);
  console.log(`  ${'─'.repeat(10)}─┼─${'─'.repeat(8)}─┼─${'─'.repeat(15)}─┼─${'─'.repeat(15)}─┼─${'─'.repeat(15)}`);
  for (const r of results) {
    if (!r) continue;
    const fmt = (wr: number, n: number, ref: number) => {
      if (isNaN(wr)) return '     N/A      ';
      return `${wr.toFixed(1)}%(${(wr-ref>=0?'+':'')+(wr-ref).toFixed(1)}) N=${n}`;
    };
    console.log(`  ${r.symbol.padEnd(10)} │  ${r.ref.toFixed(1)}%   │ ${fmt(r.thr2OosShort, r.thr2NShort, r.ref).padEnd(15)} │ ${fmt(r.thr3OosShort, r.thr3NShort, r.ref).padEnd(15)} │ ${fmt(r.thr2OosLong, r.thr2NLong, r.ref).padEnd(15)}`);
  }
})();
