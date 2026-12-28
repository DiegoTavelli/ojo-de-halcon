/**
 * tests/h115-macd4h-s2-timing.ts
 *
 * Hipótesis: el FS 1h como "setup que madura" tiene valor cuando se mide
 * el timing relativo entre breach S2 y señal S3, no como booleano activo/no activo.
 *
 * Dimensiones:
 *   A) MACD4h ABOVE0_UP (mejor hallazgo h114, OOS 57.6%)
 *   B) Timing relativo del breach S2 al ts de la señal:
 *      - NO_S2:   sin ventana S2 activa
 *      - SAME_1H: breach en la misma hora (0-60min antes) — coincidente, posiblemente redundante
 *      - FRESH:   breach 1-4h antes — setup reciente
 *      - MATURE:  breach 4-8h antes — setup maduro, el más interesante
 *   C) Cruce MACD × timing_S2
 *
 * Baseline h114: N=2606 WR=52.9% OOS=53.6%
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { buildS2Windows, findActiveS2Window } from '../framework/engine/s2-fs-1h';

const SYMBOL   = 'ETHUSDT';
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);

const H1 = 3_600_000;
const H4 = 14_400_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }
function alignTo1h(ts: number): number { return Math.floor(ts / H1) * H1; }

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
  return `  ${label.padEnd(40)} N=${String(b.n).padEnd(5)} WR=${wr(b).padStart(5)}%  OOS=${wrOos(b).padStart(5)}%  EV=${ev(b)}%`;
}

function add(b: Bucket, outcome: string, pnl: number, isOos: boolean) {
  b.n++;
  if (outcome==='TP')   { b.tp++;   if(isOos){b.oosTP++;} }
  if (outcome==='SL')   { b.sl++;   if(isOos){b.oosSL++;} }
  if (outcome==='LOCK') { b.lock++;  if(isOos){b.oosLOCK++;} }
  b.sumPct += pnl;
}

function s2TimingBucket(s2Windows: ReturnType<typeof buildS2Windows>, sigTs: number, dir: 'SHORT'|'LONG'): string {
  const w = findActiveS2Window(s2Windows, sigTs, dir);
  if (!w) return 'NO_S2';
  const horasAntes = (sigTs - w.breachTs) / H1;
  if (horasAntes < 1)  return 'SAME_1H';   // coincidente (0-60min)
  if (horasAntes < 4)  return 'FRESH';      // setup reciente (1-4h)
  return 'MATURE';                           // setup maduro (4-8h)
}

async function main() {
  console.log(`\n[h115] MACD4h × Timing S2 — ${SYMBOL}\n`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
    fetch1mWindow(SYMBOL, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const rsi1hArr = c1h.map(b => map1h.get(b.ts)?.rsi ?? NaN);
  const s2Windows = buildS2Windows(c1h, rsi1hArr, map1h);
  const signals = scanSignals(c15m, map4h, map1h);

  console.log(`Señales: ${signals.length} | S2: ${s2Windows.filter(w=>w.dir==='SHORT').length} SHORT, ${s2Windows.filter(w=>w.dir==='LONG').length} LONG\n`);

  const total = nb();
  // Por MACD4h estado
  const byMacd: Record<string, Bucket> = {};
  // Por timing S2
  const byTiming: Record<string, Bucket> = { NO_S2: nb(), SAME_1H: nb(), FRESH: nb(), MATURE: nb() };
  // Cruce MACD × timing
  const byCross: Record<string, Bucket> = {};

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

    // MACD 4h estado presente
    const ctx4h = map4h.get(alignTo4h(sig.ts));
    const macdKey = !ctx4h || isNaN(ctx4h.macdHist) ? 'MACD_UNKNOWN'
      : ctx4h.macdHist > 0 && ctx4h.macdHistSlope > 0 ? 'ABOVE0_UP'
      : ctx4h.macdHist > 0 && ctx4h.macdHistSlope <= 0 ? 'ABOVE0_DOWN'
      : ctx4h.macdHist <= 0 && ctx4h.macdHistSlope > 0 ? 'BELOW0_UP'
      : 'BELOW0_DOWN';

    // Timing S2
    const timingKey = s2TimingBucket(s2Windows, sig.ts, sig.dir);

    // Cruce
    const crossKey = `${macdKey} × ${timingKey}`;

    add(total, outcome, pnl, isOos);

    if (!byMacd[macdKey]) byMacd[macdKey] = nb();
    add(byMacd[macdKey], outcome, pnl, isOos);

    add(byTiming[timingKey], outcome, pnl, isOos);

    if (!byCross[crossKey]) byCross[crossKey] = nb();
    add(byCross[crossKey], outcome, pnl, isOos);

    processed++;
    if (processed % 500 === 0) process.stdout.write(`  ... ${processed}\n`);
  }

  const SEP = '═'.repeat(80);
  console.log(`\n${SEP}`);
  console.log(' h115 — MACD4h × Timing S2 (horas desde breach hasta señal)');
  console.log(SEP);
  console.log(row('BASELINE (todos)', total));

  console.log('\n── MACD4h estado (vela 4h cerrada al momento de señal) ─────────');
  for (const [k,b] of Object.entries(byMacd).sort((a,b)=>b[1].n-a[1].n))
    if (b.n>=20) console.log(row(k, b));

  console.log('\n── Timing S2: horas desde breach hasta señal ───────────────────');
  console.log('  NO_S2: sin ventana | SAME_1H: 0-1h | FRESH: 1-4h | MATURE: 4-8h');
  for (const k of ['NO_S2','SAME_1H','FRESH','MATURE'])
    if (byTiming[k].n>=10) console.log(row(k, byTiming[k]));

  console.log('\n── MACD4h × Timing S2 (N≥30) ──────────────────────────────────');
  for (const [k,b] of Object.entries(byCross).sort((a,b)=>b[1].n-a[1].n))
    if (b.n>=30) console.log(row(k, b));

  console.log(`\n${SEP}\n`);
}

main().catch(console.error);
