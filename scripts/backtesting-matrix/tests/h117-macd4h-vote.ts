/**
 * tests/h117-macd4h-vote.ts
 *
 * Calibración del voto 4h desde datos h116.
 * Pesos derivados de WR × dirección (no optimizados, leídos directo de h116):
 *
 *   MACD4h estado → voto para SHORT → voto para LONG
 *   BELOW0_DOWN   → +2 (WR SHORT 67%)  → -2 (WR LONG 43%)
 *   ABOVE0_DOWN   → +1 (WR SHORT 62%)  →  0 (WR LONG 47% — activamente contra)
 *   ABOVE0_UP     →  0 (WR SHORT 51%)  → +2 (WR LONG 66%)
 *   BELOW0_UP     → -2 (WR SHORT 44%)  → +2 (WR LONG 68%)
 *
 * Escala: -2 (activamente contrario) a +2 (fuertemente a favor)
 *
 * Umbrales a validar:
 *   voto >= 1  → operar (filtro positivo)
 *   voto == 0  → neutral
 *   voto <= -1 → no operar (veto por datos)
 *
 * Hipótesis: operar solo con voto >= 1 mejora WR y EV vs baseline.
 * Si se confirma → h118 agrega voto 1h encima.
 *
 * Baseline h116: SHORT N=1306 WR=53.9% | LONG N=1300 WR=51.8%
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

// ── Voto 4h derivado de h116 ──────────────────────────────────────────────────
// Escala -2 a +2. Derivado directamente de WR por bucket h116, sin optimización.
function macd4hVote(macdHist: number, macdSlope: number, dir: 'SHORT' | 'LONG'): number {
  const above = macdHist > 0;
  const up    = macdSlope > 0;

  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;   // ABOVE0_UP: LONG +2, SHORT neutro
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;  // ABOVE0_DOWN: SHORT +1, LONG -1
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;  // BELOW0_UP: LONG +2, SHORT -2
  return              dir === 'SHORT' ? +2 : -2;         // BELOW0_DOWN: SHORT +2, LONG -2
}

// ── Bucket ────────────────────────────────────────────────────────────────────
interface Bucket { n:number; tp:number; sl:number; lock:number; sumPct:number; oosTP:number; oosSL:number; oosLOCK:number; }
function nb(): Bucket { return {n:0,tp:0,sl:0,lock:0,sumPct:0,oosTP:0,oosSL:0,oosLOCK:0}; }

function wr(b: Bucket): string {
  const c = b.tp+b.sl+b.lock; return c>0 ? ((b.tp+b.lock)/c*100).toFixed(1) : 'N/A';
}
function wrOos(b: Bucket): string {
  const c = b.oosTP+b.oosSL+b.oosLOCK; return c>0 ? ((b.oosTP+b.oosLOCK)/c*100).toFixed(1) : 'N/A';
}
function ev(b: Bucket): string {
  const c = b.tp+b.sl+b.lock; return c>0 ? (b.sumPct/c).toFixed(3) : 'N/A';
}
function row(label: string, b: Bucket): string {
  return `  ${label.padEnd(38)} N=${String(b.n).padEnd(5)} WR=${wr(b).padStart(5)}%  OOS=${wrOos(b).padStart(5)}%  EV=${ev(b).padStart(7)}%`;
}
function add(b: Bucket, outcome: string, pnl: number, isOos: boolean) {
  b.n++;
  if (outcome==='TP')   { b.tp++;   if(isOos) b.oosTP++; }
  if (outcome==='SL')   { b.sl++;   if(isOos) b.oosSL++; }
  if (outcome==='LOCK') { b.lock++;  if(isOos) b.oosLOCK++; }
  b.sumPct += pnl;
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n[h117] Voto MACD4h calibrado desde h116 — ${SYMBOL}\n`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
    fetch1mWindow(SYMBOL, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  // Buckets por dirección × voto
  // voto: -2, -1, 0, +1, +2
  const byVote: Record<string, Record<string, Bucket>> = {
    SHORT: { '-2': nb(), '-1': nb(), '0': nb(), '+1': nb(), '+2': nb() },
    LONG:  { '-2': nb(), '-1': nb(), '0': nb(), '+1': nb(), '+2': nb() },
  };
  // Umbrales: voto >= 1 vs resto
  const byThreshold: Record<string, Record<string, Bucket>> = {
    SHORT: { 'voto_ge1': nb(), 'voto_lt1': nb() },
    LONG:  { 'voto_ge1': nb(), 'voto_lt1': nb() },
  };
  // Baseline total por dirección
  const baseline: Record<string, Bucket> = { SHORT: nb(), LONG: nb() };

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
    const vote  = ctx4h && !isNaN(ctx4h.macdHist)
      ? macd4hVote(ctx4h.macdHist, ctx4h.macdHistSlope, sig.dir)
      : 0;

    const dir = sig.dir as 'SHORT' | 'LONG';
    const vKey = vote > 0 ? `+${vote}` : vote === 0 ? '0' : `${vote}`;

    add(baseline[dir], outcome, pnl, isOos);
    add(byVote[dir][vKey], outcome, pnl, isOos);
    add(byThreshold[dir][vote >= 1 ? 'voto_ge1' : 'voto_lt1'], outcome, pnl, isOos);

    processed++;
    if (processed % 500 === 0) process.stdout.write(`  ... ${processed}\n`);
  }

  const SEP = '═'.repeat(72);

  for (const dir of ['SHORT', 'LONG'] as const) {
    console.log(`\n${SEP}`);
    console.log(` ${dir} — Voto MACD4h calibrado`);
    console.log(SEP);
    console.log(row('BASELINE (sin filtro)', baseline[dir]));

    console.log('\n  ── Por valor de voto ──────────────────────────────────────');
    console.log('  voto +2 = fuertemente a favor | -2 = activamente contrario');
    for (const v of ['+2', '+1', '0', '-1', '-2']) {
      const b = byVote[dir][v];
      if (b.n >= 5) console.log(row(`voto ${v}`, b));
    }

    console.log('\n  ── Umbral voto >= 1 ───────────────────────────────────────');
    console.log(row('voto >= 1 (operar)', byThreshold[dir]['voto_ge1']));
    console.log(row('voto < 1  (evitar)', byThreshold[dir]['voto_lt1']));

    // Delta vs baseline
    const b1 = byThreshold[dir]['voto_ge1'];
    const base = baseline[dir];
    const wrBase = (base.tp+base.lock)/(base.tp+base.sl+base.lock)*100;
    const wrFiltered = (b1.tp+b1.lock)/(b1.tp+b1.sl+b1.lock)*100;
    const evBase = base.sumPct/(base.tp+base.sl+base.lock);
    const evFiltered = b1.sumPct/(b1.tp+b1.sl+b1.lock);
    console.log(`\n  Δ WR vs baseline:  ${(wrFiltered-wrBase).toFixed(1)}pp`);
    console.log(`  Δ EV vs baseline:  ${(evFiltered-evBase).toFixed(3)}%`);
    console.log(`  N retenido:        ${b1.n}/${base.n} (${(b1.n/base.n*100).toFixed(0)}%)`);
  }

  console.log(`\n${SEP}`);
  console.log('\n  Esquema de votos usado (derivado de h116, sin optimización):');
  console.log('  MACD4h estado    SHORT  LONG');
  console.log('  BELOW0_DOWN       +2    -2   (SHORT 67%, LONG 43%)');
  console.log('  ABOVE0_DOWN       +1    -1   (SHORT 62%, LONG 47%)');
  console.log('  ABOVE0_UP          0    +2   (SHORT 51%, LONG 66%)');
  console.log('  BELOW0_UP         -2    +2   (SHORT 44%, LONG 68%)');
  console.log(`${SEP}\n`);
}

main().catch(console.error);
