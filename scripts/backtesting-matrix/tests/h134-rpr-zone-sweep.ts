/**
 * h134 — RPR Zone Sweep: barrido completo de zonas percentil 0-100 (de a 10pp)
 *
 * Para cada zona (0-10, 10-20, ..., 90-100):
 *   rprScore = cuántos lookbacks [100, 200, 300, 500] colocan el RSI_PR en esa zona
 *   Threshold: score ≥ 2 (mínimo consenso)
 *
 * Objetivo: encontrar la zona percentil óptima para SHORT y LONG en cada símbolo.
 * Si la hipótesis de universalización es válida, todos los símbolos deberían mostrar
 * el pico en la misma zona. Si no, cada símbolo tendrá su zona propia.
 *
 * 3 símbolos: SOL, ETH, AVAX
 * IS: 2024-06-01 | OOS: 2024-12-01 → hoy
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
// 10 zonas de 10pp cada una
const ZONES     = [0,10,20,30,40,50,60,70,80,90].map(lo => ({ lo, hi: lo+10, label: `p${lo}-${lo+10}` }));
const H4        = 14_400_000;
const H1        = 3_600_000;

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

// Resultado por zona y símbolo para la tabla resumen final
interface ZoneResult { zone: string; shortOos: number; shortN: number; longOos: number; longN: number; }

async function runSymbol(symbol: string): Promise<ZoneResult[]> {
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

  const closes1h = c1h.map(c => c.c);
  const rsi1h    = calcWilderRsi(closes1h);
  const rprArrays: Record<number, number[]> = {};
  for (const lb of LOOKBACKS) rprArrays[lb] = calcRsiPercentileRank(rsi1h, lb);

  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

  // Baseline
  const base = nb();
  let busyBase = 0;

  // Por cada zona: short y long con threshold ≥2
  const zoneShort: Bucket[] = ZONES.map(() => nb());
  const zoneLong:  Bucket[] = ZONES.map(() => nb());
  const busyShort: number[] = ZONES.map(() => 0);
  const busyLong:  number[] = ZONES.map(() => 0);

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

    // Pre-calcular RPR para todos los lookbacks
    const prValues: number[] = LOOKBACKS.map(lb => rprArrays[lb][idx1h] ?? NaN);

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

    // Para cada zona: contar cuántos lookbacks caen en ella
    for (let zi = 0; zi < ZONES.length; zi++) {
      const { lo, hi } = ZONES[zi];
      const score = prValues.filter(pr => !isNaN(pr) && pr >= lo && pr < hi).length;
      if (score < 2) continue;  // threshold ≥ 2

      if (dir === 'SHORT' && sig.ts >= busyShort[zi]) {
        const r = await simulate();
        if (r) { busyShort[zi] = r.exitTs; add(zoneShort[zi], r.outcome, oos); }
      }
      if (dir === 'LONG' && sig.ts >= busyLong[zi]) {
        const r = await simulate();
        if (r) { busyLong[zi] = r.exitTs; add(zoneLong[zi], r.outcome, oos); }
      }
    }
  }

  const ref = oosWr(base);
  console.log(`\n  BASELINE S1: OOS N=${base.oosN} WR=${isNaN(ref)?'N/A':ref.toFixed(1)+'%'}`);
  console.log(`\n  ZONA        │ SHORT OOS WR    Δ      N  │  LONG OOS WR    Δ      N`);
  console.log(`  ${'─'.repeat(11)}─┼─${'─'.repeat(25)}─┼─${'─'.repeat(25)}`);

  const results: ZoneResult[] = [];
  for (let zi = 0; zi < ZONES.length; zi++) {
    const s = zoneShort[zi], l = zoneLong[zi];
    const sw = oosWr(s), lw = oosWr(l);
    const sd = !isNaN(sw) ? ((sw-ref>=0?'+':'')+(sw-ref).toFixed(1)+'pp') : '    ---';
    const ld = !isNaN(lw) ? ((lw-ref>=0?'+':'')+(lw-ref).toFixed(1)+'pp') : '    ---';
    const star_s = !isNaN(sw) && sw > ref + 5 ? ' ◀' : '';
    const star_l = !isNaN(lw) && lw > ref + 5 ? ' ◀' : '';
    console.log(
      `  ${ZONES[zi].label.padEnd(11)} │ ${(isNaN(sw)?'   N/A':sw.toFixed(1)+'%').padStart(7)} ${sd.padStart(8)} ${String(s.oosN).padStart(4)}  │  ${(isNaN(lw)?'   N/A':lw.toFixed(1)+'%').padStart(7)} ${ld.padStart(8)} ${String(l.oosN).padStart(4)}${star_l}${star_s}`
    );
    results.push({ zone: ZONES[zi].label, shortOos: sw, shortN: s.oosN, longOos: lw, longN: l.oosN });
  }

  return results;
}

(async () => {
  console.log('h134 — RPR Zone Sweep: 10 zonas × consenso ≥2 lookbacks');
  console.log(`Lookbacks: ${LOOKBACKS.join(', ')} | Threshold: ≥2 coincidencias`);
  console.log('IS: 2024-06-01 | OOS: 2024-12-01 → hoy');

  const allResults: Record<string, ZoneResult[]> = {};
  for (const sym of SYMBOLS) {
    allResults[sym] = await runSymbol(sym);
  }

  // Tabla comparativa final — SHORT
  console.log('\n\n' + '═'.repeat(80));
  console.log(' TABLA COMPARATIVA — SHORT OOS WR (◀ = +5pp sobre baseline)');
  console.log('═'.repeat(80));
  console.log(`  ${'Zona'.padEnd(10)} │ ${'SOL'.padStart(7)} ${'N'.padStart(4)} │ ${'ETH'.padStart(7)} ${'N'.padStart(4)} │ ${'AVAX'.padStart(7)} ${'N'.padStart(4)}`);
  console.log(`  ${'─'.repeat(10)}─┼─${'─'.repeat(12)}─┼─${'─'.repeat(12)}─┼─${'─'.repeat(12)}`);
  const refs = { SOLUSDT: 67.0, ETHUSDT: 69.6, AVAXUSDT: 70.0 };
  for (let zi = 0; zi < ZONES.length; zi++) {
    const row = SYMBOLS.map(sym => allResults[sym][zi]);
    const fmt = (r: ZoneResult, sym: string) => {
      const ref = refs[sym as keyof typeof refs];
      if (isNaN(r.shortOos) || r.shortN < 5) return '    N/A    -';
      const star = r.shortOos > ref + 5 ? '◀' : ' ';
      return `${r.shortOos.toFixed(1)}% ${String(r.shortN).padStart(4)} ${star}`;
    };
    console.log(`  ${ZONES[zi].label.padEnd(10)} │ ${fmt(row[0],'SOLUSDT')} │ ${fmt(row[1],'ETHUSDT')} │ ${fmt(row[2],'AVAXUSDT')}`);
  }

  // Tabla comparativa final — LONG
  console.log('\n' + '═'.repeat(80));
  console.log(' TABLA COMPARATIVA — LONG OOS WR (◀ = +5pp sobre baseline)');
  console.log('═'.repeat(80));
  console.log(`  ${'Zona'.padEnd(10)} │ ${'SOL'.padStart(7)} ${'N'.padStart(4)} │ ${'ETH'.padStart(7)} ${'N'.padStart(4)} │ ${'AVAX'.padStart(7)} ${'N'.padStart(4)}`);
  console.log(`  ${'─'.repeat(10)}─┼─${'─'.repeat(12)}─┼─${'─'.repeat(12)}─┼─${'─'.repeat(12)}`);
  for (let zi = 0; zi < ZONES.length; zi++) {
    const row = SYMBOLS.map(sym => allResults[sym][zi]);
    const fmt = (r: ZoneResult, sym: string) => {
      const ref = refs[sym as keyof typeof refs];
      if (isNaN(r.longOos) || r.longN < 5) return '    N/A    -';
      const star = r.longOos > ref + 5 ? '◀' : ' ';
      return `${r.longOos.toFixed(1)}% ${String(r.longN).padStart(4)} ${star}`;
    };
    console.log(`  ${ZONES[zi].label.padEnd(10)} │ ${fmt(row[0],'SOLUSDT')} │ ${fmt(row[1],'ETHUSDT')} │ ${fmt(row[2],'AVAXUSDT')}`);
  }

  console.log('\nFIN h134');
})();
