/**
 * h130 — RSI 1h nivel como S2: vote invertida (MEAN-REVERSION confirmada en h124)
 *
 * h124 encontró que para SHORT:
 *   RSI 50-60 → mejor WR (+13.4pp OOS)
 *   RSI 30-40 → segundo mejor (+10.4pp OOS)
 *   RSI <30   → PEOR (-21.8pp OOS)
 *
 * Vote function CORRECTA (mean-reversion, no continuation):
 *   SHORT: RSI 50-60 → +1, RSI 30-40 → +1, RSI 40-50 → 0, RSI >60 → -1, RSI <30 → -1
 *   LONG:  espejo simétrico
 *
 * Setup: bare FS + S1 (score≥2) + RSI 1h vote como scoring aditivo
 * Threshold analysis: total_score ≥ X (S1_score + rsi_vote)
 *
 * 3 símbolos: SOL, ETH, AVAX
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOLS  = ['SOLUSDT', 'ETHUSDT', 'AVAXUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const H4       = 14_400_000;
const H1       = 3_600_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }
function alignTo1h(ts: number): number { return Math.floor(ts / H1) * H1; }

// ── S1 votes (idénticas a h122+) ──────────────────────────────────────────────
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

// ── S2 vote: RSI 1h MEAN-REVERSION (invertida respecto a h124 hypothesis) ─────
// SHORT: queremos RSI 1h en zona media-alta (50-60) — market still somewhat bullish
//        = el FS SHORT ocurre contra momentum, mayor probabilidad
// SHORT: RSI muy bajo (<30) = ya capitulado, riesgo de reversal alcista en contra
function rsi1hVote(rsi: number, dir: 'SHORT'|'LONG'): number {
  if (dir === 'SHORT') {
    if (rsi >= 50 && rsi < 60) return +1;   // zona óptima SHORT (h124: +13.4pp)
    if (rsi >= 30 && rsi < 40) return +1;   // segunda mejor (h124: +10.4pp)
    if (rsi >= 40 && rsi < 50) return  0;   // neutro
    if (rsi >= 60)              return -1;   // OB extremo: FS ya tardío
    return -1;                               // <30: oversold, peligro reversal
  } else {
    // LONG: espejo simétrico
    if (rsi >= 40 && rsi < 50) return +1;   // zona óptima LONG
    if (rsi >= 60 && rsi < 70) return +1;   // segunda mejor
    if (rsi >= 50 && rsi < 60) return  0;   // neutro
    if (rsi < 40)               return -1;  // OS extremo: peligro reversal bajista
    return -1;                              // >70: overbought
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
const wr    = (b:Bucket) => b.n    ?((b.tp+b.lock)/b.n*100).toFixed(1)         :'N/A';
const oosWr = (b:Bucket) => b.oosN ?((b.oosTP+b.oosLOCK)/b.oosN*100).toFixed(1):'N/A';
function row(label:string, b:Bucket, ref:number) {
  const oos = b.oosN ? parseFloat(oosWr(b)) : NaN;
  const d = !isNaN(oos) ? (oos-ref>=0?'+':'')+(oos-ref).toFixed(1)+'pp' : '---';
  console.log(`  ${label.padEnd(36)}: N=${String(b.n).padStart(4)} WR=${wr(b).padStart(5)}%  │  OOS N=${String(b.oosN).padStart(4)} WR=${oosWr(b).padStart(5)}%  ${d}`);
}

async function runSymbol(symbol: string) {
  console.log(`\n${'═'.repeat(65)}\n ${symbol}\n${'═'.repeat(65)}`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  // Buckets por vote RSI 1h
  const base        = nb();   // bare FS + S1 (sin S2)
  const rsiPlus     = { all: nb(), short: nb(), long: nb() };  // S1 + rsiVote ≥ +1
  const rsiNeutral  = nb();   // S1 + rsiVote = 0
  const rsiMinus    = nb();   // S1 + rsiVote ≤ -1
  // Threshold: S1_score + rsiVote ≥ X
  const thr3        = { all: nb(), short: nb(), long: nb() };  // total ≥ 3
  const thr4        = { all: nb(), short: nb(), long: nb() };  // total ≥ 4

  let busyBase=0, busyP=0, busyN=0, busyM=0, busyT3=0, busyT4=0;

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
    if (s1Score < 2) continue;  // S1 gate siempre activo

    const ts1h  = alignTo1h(sig.ts - H1);
    const ctx1h = map1h.get(ts1h);
    const rsi1h = ctx1h?.rsi ?? NaN;
    const rv    = isNaN(rsi1h) ? 0 : rsi1hVote(rsi1h, dir);
    const total = s1Score + rv;

    const simulate = async () => {
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (!tr || tr.result!=='ENTERED') return null;
      const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
      if (wf.outcome==='OPEN') return null;
      return { outcome: wf.outcome, exitTs: wf.exitTs??0 };
    };

    if (sig.ts >= busyBase) { const r=await simulate(); if(r){busyBase=r.exitTs; add(base,r.outcome,oos);} }

    if (rv >= 1 && sig.ts >= busyP) { const r=await simulate(); if(r){busyP=r.exitTs; add(rsiPlus.all,r.outcome,oos); add(dir==='SHORT'?rsiPlus.short:rsiPlus.long,r.outcome,oos);} }
    if (rv === 0 && sig.ts >= busyN) { const r=await simulate(); if(r){busyN=r.exitTs; add(rsiNeutral,r.outcome,oos);} }
    if (rv <= -1 && sig.ts >= busyM) { const r=await simulate(); if(r){busyM=r.exitTs; add(rsiMinus,r.outcome,oos);} }

    if (total >= 3 && sig.ts >= busyT3) { const r=await simulate(); if(r){busyT3=r.exitTs; add(thr3.all,r.outcome,oos); add(dir==='SHORT'?thr3.short:thr3.long,r.outcome,oos);} }
    if (total >= 4 && sig.ts >= busyT4) { const r=await simulate(); if(r){busyT4=r.exitTs; add(thr4.all,r.outcome,oos); add(dir==='SHORT'?thr4.short:thr4.long,r.outcome,oos);} }
  }

  const ref = parseFloat(oosWr(base)) || 67;

  console.log('\n  BASE (bare FS + S1, sin S2):');
  row('S1 válido (baseline)',              base,        ref);

  console.log('\n  S2 — RSI 1h vote (mean-reversion):');
  row('rsiVote ≥ +1 (zonas óptimas)',     rsiPlus.all,    ref);
  row('  SHORT',                           rsiPlus.short,  ref);
  row('  LONG',                            rsiPlus.long,   ref);
  row('rsiVote = 0 (neutro)',              rsiNeutral,     ref);
  row('rsiVote ≤ -1 (zonas adversas)',    rsiMinus,       ref);

  console.log('\n  THRESHOLD total (S1_score + rsiVote):');
  row('total ≥ 3',                         thr3.all,    ref);
  row('  SHORT',                           thr3.short,  ref);
  row('  LONG',                            thr3.long,   ref);
  row('total ≥ 4 (premium)',               thr4.all,    ref);
  row('  SHORT',                           thr4.short,  ref);
  row('  LONG',                            thr4.long,   ref);

  return { symbol, ref, thr3OosWr: parseFloat(oosWr(thr3.all)), thr4OosWr: parseFloat(oosWr(thr4.all)) };
}

(async () => {
  console.log('h130 — RSI 1h vote invertida como S2 sobre S1');
  console.log('IS: 2024-06-01 | OOS: 2024-12-01 → hoy\n');

  const results = [];
  for (const sym of SYMBOLS) {
    results.push(await runSymbol(sym));
  }

  console.log('\n\n' + '═'.repeat(65));
  console.log(' RESUMEN 3 SÍMBOLOS');
  console.log('═'.repeat(65));
  console.log('  Símbolo    │ Baseline OOS │ thr≥3 OOS │ thr≥4 OOS');
  console.log('  ───────────┼──────────────┼───────────┼──────────');
  for (const r of results) {
    if (!r) continue;
    console.log(`  ${r.symbol.padEnd(10)} │   ${r.ref.toFixed(1).padStart(5)}%    │  ${isNaN(r.thr3OosWr)?'N/A':r.thr3OosWr.toFixed(1)+'%'}   │  ${isNaN(r.thr4OosWr)?'N/A':r.thr4OosWr.toFixed(1)+'%'}`);
  }
})();
