/**
 * tests/h118a-ema4h-distance.ts
 *
 * Matriz completa de ema4hDistPct (distancia % del precio al EMA13 4h).
 *
 * Hipótesis: la posición del precio respecto al EMA agrega información
 * distinta al MACD (MACD = velocidad, EMA dist = posición/extensión).
 *
 * Dimensiones:
 *   A) ema4hDistPct en buckets de extensión (separado por DIR)
 *   B) ema4hSlope: EMA subiendo vs bajando (tendencia del EMA mismo)
 *   C) Cruce: distancia × slope × dirección
 *   D) Cruce: voto MACD h117 × distancia (¿la extensión modifica el voto?)
 *
 * Buckets de distancia (precio vs EMA13 4h):
 *   MUY_EXTENDIDO_ABAJO: < -3%
 *   EXTENDIDO_ABAJO:     -3% a -1%
 *   CERCA_ABAJO:         -1% a  0%
 *   CERCA_ARRIBA:         0% a +1%
 *   EXTENDIDO_ARRIBA:    +1% a +3%
 *   MUY_EXTENDIDO_ARRIBA: > +3%
 *
 * Baseline h117: SHORT voto≥1 WR=65.0% OOS=66.2% | LONG voto≥1 WR=66.3% OOS=67.7%
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOL   = 'ETHUSDT';
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const H4       = 14_400_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }

// ── Voto MACD 4h (mismo esquema h117) ────────────────────────────────────────
function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}

// ── Bucket EMA distancia ─────────────────────────────────────────────────────
function emaBucket(distPct: number): string {
  if (distPct < -3)  return 'MUY_EXT_ABAJO';   // precio muy por debajo del EMA
  if (distPct < -1)  return 'EXT_ABAJO';
  if (distPct <  0)  return 'CERCA_ABAJO';
  if (distPct <  1)  return 'CERCA_ARRIBA';
  if (distPct <  3)  return 'EXT_ARRIBA';
  return                    'MUY_EXT_ARRIBA';   // precio muy por encima del EMA
}

const EMA_ORDER = ['MUY_EXT_ABAJO','EXT_ABAJO','CERCA_ABAJO','CERCA_ARRIBA','EXT_ARRIBA','MUY_EXT_ARRIBA'];

// ── Bucket helpers ────────────────────────────────────────────────────────────
interface Bucket { n:number; tp:number; sl:number; lock:number; sumPct:number; oosTP:number; oosSL:number; oosLOCK:number; }
function nb(): Bucket { return {n:0,tp:0,sl:0,lock:0,sumPct:0,oosTP:0,oosSL:0,oosLOCK:0}; }
function wr(b:Bucket): string { const c=b.tp+b.sl+b.lock; return c>0?((b.tp+b.lock)/c*100).toFixed(1):'N/A'; }
function wrO(b:Bucket): string { const c=b.oosTP+b.oosSL+b.oosLOCK; return c>0?((b.oosTP+b.oosLOCK)/c*100).toFixed(1):'N/A'; }
function ev(b:Bucket): string { const c=b.tp+b.sl+b.lock; return c>0?(b.sumPct/c).toFixed(3):'N/A'; }
function row(label:string,b:Bucket): string {
  return `  ${label.padEnd(36)} N=${String(b.n).padEnd(5)} WR=${wr(b).padStart(5)}%  OOS=${wrO(b).padStart(5)}%  EV=${ev(b).padStart(7)}%`;
}
function add(b:Bucket, outcome:string, pnl:number, isOos:boolean) {
  b.n++;
  if(outcome==='TP')  {b.tp++;  if(isOos)b.oosTP++;}
  if(outcome==='SL')  {b.sl++;  if(isOos)b.oosSL++;}
  if(outcome==='LOCK'){b.lock++; if(isOos)b.oosLOCK++;}
  b.sumPct+=pnl;
}
function get(m:Record<string,Bucket>,k:string): Bucket { if(!m[k])m[k]=nb(); return m[k]; }

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n[h118a] EMA4h distancia × dirección — ${SYMBOL}\n`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
    fetch1mWindow(SYMBOL, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  // Estructuras por dirección
  const dirs = ['SHORT','LONG'] as const;
  const byDist:    Record<string, Record<string,Bucket>> = { SHORT:{}, LONG:{} };
  const bySlope:   Record<string, Record<string,Bucket>> = { SHORT:{UP:nb(),DOWN:nb()}, LONG:{UP:nb(),DOWN:nb()} };
  const byDistSlope: Record<string, Record<string,Bucket>> = { SHORT:{}, LONG:{} };
  const byVoteXDist: Record<string, Record<string,Bucket>> = { SHORT:{}, LONG:{} };
  const baseline:  Record<string, Bucket> = { SHORT:nb(), LONG:nb() };

  let busyUntil = 0;
  let processed = 0;

  for (const sig of signals) {
    if (!evaluateM1A(sig).gate && !evaluateCIMA(sig).gate) continue;
    if (sig.ts < busyUntil) continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;

    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;

    const isOos  = sig.ts >= OOS_FROM;
    const outcome = wf.outcome;
    const slPct  = Math.abs(tr.slPrice - tr.fillPrice) / tr.fillPrice * 100;
    const tpPct  = Math.abs(tr.tpPrice - tr.fillPrice) / tr.fillPrice * 100;
    const pnl    = outcome==='TP' ? tpPct : outcome==='LOCK' ? tpPct*DEFAULT_SIM_PARAMS.lockFloorFrac : -slPct;

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.ema4hDistPct)) {
      add(baseline[sig.dir], outcome, pnl, isOos);
      processed++;
      continue;
    }

    const dist  = ctx4h.ema4hDistPct;
    const slope = ctx4h.ema4hSlope > 0 ? 'UP' : 'DOWN';
    const eBkt  = emaBucket(dist);
    const vote  = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, sig.dir);
    const vKey  = vote > 0 ? `voto+${vote}` : vote === 0 ? 'voto0' : `voto${vote}`;
    const dir   = sig.dir as 'SHORT'|'LONG';

    add(baseline[dir], outcome, pnl, isOos);
    add(get(byDist[dir], eBkt), outcome, pnl, isOos);
    add(get(bySlope[dir], slope), outcome, pnl, isOos);
    add(get(byDistSlope[dir], `${eBkt}_${slope}`), outcome, pnl, isOos);
    add(get(byVoteXDist[dir], `${vKey} × ${eBkt}`), outcome, pnl, isOos);

    processed++;
    if (processed % 500 === 0) process.stdout.write(`  ... ${processed}\n`);
  }

  const SEP = '═'.repeat(72);

  for (const dir of dirs) {
    console.log(`\n${SEP}`);
    console.log(` ${dir}`);
    console.log(SEP);
    console.log(row('BASELINE (todos)', baseline[dir]));

    console.log('\n  ── Distancia precio-EMA13 4h ─────────────────────────────');
    console.log('  Negativo = precio bajo EMA | Positivo = precio sobre EMA');
    for (const k of EMA_ORDER) {
      const b = byDist[dir][k]; if(b && b.n>=10) console.log(row(k,b));
    }

    console.log('\n  ── Slope del EMA13 4h ────────────────────────────────────');
    console.log('  UP = EMA subiendo | DOWN = EMA bajando');
    for (const k of ['UP','DOWN']) {
      const b = bySlope[dir][k]; if(b && b.n>=10) console.log(row(k,b));
    }

    console.log('\n  ── Distancia × Slope (N≥20) ──────────────────────────────');
    for (const [k,b] of Object.entries(byDistSlope[dir]).sort((a,b)=>b[1].n-a[1].n))
      if (b.n>=20) console.log(row(k,b));

    console.log('\n  ── Voto MACD × Distancia EMA (N≥15) ─────────────────────');
    console.log('  ¿La extensión del precio modifica el edge del voto MACD?');
    for (const [k,b] of Object.entries(byVoteXDist[dir]).sort((a,b)=>b[1].n-a[1].n))
      if (b.n>=15) console.log(row(k,b));
  }

  console.log(`\n${SEP}\n`);
}

main().catch(console.error);
