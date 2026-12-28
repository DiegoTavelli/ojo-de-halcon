/**
 * tests/h116-regime-by-dir-mech.ts
 *
 * Re-corrida de h114+h115 con las segmentaciones que faltaban:
 *   - Dirección (SHORT / LONG) — fundamental: mezclarlos oculta la señal
 *   - Mecanismo (M1A / CIMA) — WR histórico muy diferente entre ambos
 *
 * Todas las dimensiones de h114/h115 se repiten pero separadas por DIR × MECH.
 *
 * Baseline h114: N=2606 WR=52.9% (SHORT 53.9% | LONG 51.8%)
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
  return `  ${label.padEnd(44)} N=${String(b.n).padEnd(5)} WR=${wr(b).padStart(5)}%  OOS=${wrOos(b).padStart(5)}%  EV=${ev(b)}%`;
}
function add(b: Bucket, outcome: string, pnl: number, isOos: boolean) {
  b.n++;
  if (outcome==='TP')   { b.tp++;   if(isOos) b.oosTP++; }
  if (outcome==='SL')   { b.sl++;   if(isOos) b.oosSL++; }
  if (outcome==='LOCK') { b.lock++;  if(isOos) b.oosLOCK++; }
  b.sumPct += pnl;
}

function macdKey(ctx4h: {macdHist:number; macdHistSlope:number} | undefined): string {
  if (!ctx4h || isNaN(ctx4h.macdHist)) return 'UNKNOWN';
  const z = ctx4h.macdHist > 0;
  const u = ctx4h.macdHistSlope > 0;
  return `${z?'ABOVE0':'BELOW0'}_${u?'UP':'DOWN'}`;
}

function tsiKey(ctx1h: {tsi:number; tsiSignal:number} | undefined): string {
  if (!ctx1h || isNaN(ctx1h.tsi) || isNaN(ctx1h.tsiSignal)) return 'UNKNOWN';
  const z = ctx1h.tsi > 0;
  const s = ctx1h.tsi > ctx1h.tsiSignal;
  if ( z &&  s) return 'BULL_STRONG';
  if ( z && !s) return 'BULL_FADING';
  if (!z && !s) return 'BEAR_STRONG';
  return 'BEAR_FADING';
}

function s2Timing(s2Windows: ReturnType<typeof buildS2Windows>, sigTs: number, dir: 'SHORT'|'LONG'): string {
  const w = findActiveS2Window(s2Windows, sigTs, dir);
  if (!w) return 'NO_S2';
  const h = (sigTs - w.breachTs) / H1;
  if (h < 1) return 'SAME_1H';
  if (h < 4) return 'FRESH';
  return 'MATURE';
}

type DirKey = 'SHORT' | 'LONG';
type MechKey = 'M1A' | 'CIMA';

// Estructura principal: dir → mech → dimensión → bucket
function getOrCreate<T>(map: Record<string, T>, key: string, factory: () => T): T {
  if (!map[key]) map[key] = factory();
  return map[key];
}

async function main() {
  console.log(`\n[h116] Régimen por DIR × MECH — ${SYMBOL}\n`);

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

  // Buckets: [dir][mech][dimensión][key]
  const data: Record<string, Record<string, {
    total: Bucket;
    macd: Record<string, Bucket>;
    tsi: Record<string, Bucket>;
    ci: Record<string, Bucket>;
    s2timing: Record<string, Bucket>;
    macdXtiming: Record<string, Bucket>;
    tsiXci: Record<string, Bucket>;
  }>> = {};

  function getSlot(dir: string, mech: string) {
    if (!data[dir]) data[dir] = {};
    if (!data[dir][mech]) data[dir][mech] = {
      total: nb(),
      macd: {}, tsi: {}, ci: {}, s2timing: {},
      macdXtiming: {}, tsiXci: {},
    };
    return data[dir][mech];
  }

  let busyUntil = 0;
  let processed = 0;

  for (const sig of signals) {
    const m1aPass  = evaluateM1A(sig).gate;
    const cimaPass = evaluateCIMA(sig).gate;
    if (!m1aPass && !cimaPass) continue;
    if (sig.ts < busyUntil) continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;

    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;

    const isOos   = sig.ts >= OOS_FROM;
    const outcome = wf.outcome;
    const slPct   = Math.abs(tr.slPrice - tr.fillPrice) / tr.fillPrice * 100;
    const tpPct   = Math.abs(tr.tpPrice - tr.fillPrice) / tr.fillPrice * 100;
    const pnl     = outcome==='TP' ? tpPct : outcome==='LOCK' ? tpPct*DEFAULT_SIM_PARAMS.lockFloorFrac : -slPct;

    const dir  = sig.dir as DirKey;
    const mech: MechKey = cimaPass ? 'CIMA' : 'M1A';

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    const ctx1h = map1h.get(alignTo1h(sig.ts));
    const mk    = macdKey(ctx4h);
    const tk    = tsiKey(ctx1h);
    const ck    = ctx1h?.ciRegime ?? 'TRENDING';
    const sk    = s2Timing(s2Windows, sig.ts, dir);

    // Registrar en BOTH mechs y en el mech específico
    for (const mechSlot of [mech, 'ALL'] as (MechKey | 'ALL')[]) {
      const slot = getSlot(dir, mechSlot);
      add(slot.total, outcome, pnl, isOos);
      add(getOrCreate(slot.macd, mk, nb), outcome, pnl, isOos);
      add(getOrCreate(slot.tsi, tk, nb), outcome, pnl, isOos);
      add(getOrCreate(slot.ci, ck, nb), outcome, pnl, isOos);
      add(getOrCreate(slot.s2timing, sk, nb), outcome, pnl, isOos);
      add(getOrCreate(slot.macdXtiming, `${mk} × ${sk}`, nb), outcome, pnl, isOos);
      add(getOrCreate(slot.tsiXci, `${tk} × ${ck}`, nb), outcome, pnl, isOos);
    }

    processed++;
    if (processed % 500 === 0) process.stdout.write(`  ... ${processed}\n`);
  }

  // ── Reporte ───────────────────────────────────────────────────────────────
  const SEP = '═'.repeat(80);

  for (const dir of ['SHORT', 'LONG']) {
    for (const mech of ['ALL', 'CIMA', 'M1A']) {
      const slot = data[dir]?.[mech];
      if (!slot || slot.total.n < 10) continue;

      console.log(`\n${SEP}`);
      console.log(` ${dir} | ${mech}`);
      console.log(SEP);
      console.log(row('TOTAL', slot.total));

      console.log('\n  ── MACD 4h ──────────────────────────────────────────────');
      for (const [k,b] of Object.entries(slot.macd).sort((a,b)=>b[1].n-a[1].n))
        if (b.n>=15) console.log(row(k, b));

      console.log('\n  ── TSI 1h ───────────────────────────────────────────────');
      for (const [k,b] of Object.entries(slot.tsi).sort((a,b)=>b[1].n-a[1].n))
        if (b.n>=15) console.log(row(k, b));

      console.log('\n  ── CI Régimen 1h ────────────────────────────────────────');
      for (const [k,b] of Object.entries(slot.ci).sort((a,b)=>b[1].n-a[1].n))
        if (b.n>=15) console.log(row(k, b));

      console.log('\n  ── Timing S2 ────────────────────────────────────────────');
      for (const [k,b] of Object.entries(slot.s2timing).sort((a,b)=>b[1].n-a[1].n))
        if (b.n>=5) console.log(row(k, b));

      if (mech === 'ALL') {
        console.log('\n  ── MACD × Timing S2 (N≥20) ─────────────────────────────');
        for (const [k,b] of Object.entries(slot.macdXtiming).sort((a,b)=>b[1].n-a[1].n))
          if (b.n>=20) console.log(row(k, b));

        console.log('\n  ── TSI × CI (N≥30) ──────────────────────────────────────');
        for (const [k,b] of Object.entries(slot.tsiXci).sort((a,b)=>b[1].n-a[1].n))
          if (b.n>=30) console.log(row(k, b));
      }
    }
  }

  console.log(`\n${SEP}\n`);
}

main().catch(console.error);
