/**
 * h129 — KER (Kaufman Efficiency Ratio) como gate S2
 *
 * Hipótesis: al momento de la señal FS, si kerSlope < 0 para SHORT
 * (eficiencia upward cediendo = divergencia de techo), el FS tiene
 * mayor probabilidad de éxito. Ídem kerSlope > 0 para LONG.
 *
 * Setup: bare FS + kerSlope como único filtro. Sin S1 (bypass).
 * Variantes:
 *   A) kerSlope alineado (corroborando la señal FS)
 *   B) ker level < umbral (no hay trend eficiente en contra)
 *   C) bucket distribution por valor de ker y kerSlope
 *
 * Referencias:
 *   Baseline bare: 53.5% OOS
 *   Baseline S1:   66.9% OOS
 *
 * Símbolo: SOLUSDT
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
const H1       = 3_600_000;
const H4       = 14_400_000;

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

interface Bucket { n: number; tp: number; sl: number; lock: number; oosN: number; oosTP: number; oosSL: number; oosLOCK: number; }
const nb = (): Bucket => ({ n:0, tp:0, sl:0, lock:0, oosN:0, oosTP:0, oosSL:0, oosLOCK:0 });
function add(b: Bucket, outcome: string, oos: boolean) {
  b.n++; if (oos) b.oosN++;
  if (outcome==='TP')  { b.tp++;   if(oos) b.oosTP++;  }
  if (outcome==='SL')  { b.sl++;   if(oos) b.oosSL++;  }
  if (outcome==='LOCK'){ b.lock++; if(oos) b.oosLOCK++; }
}
const wr    = (b:Bucket) => b.n    ? ((b.tp+b.lock)/b.n*100).toFixed(1)          : 'N/A';
const oosWr = (b:Bucket) => b.oosN ? ((b.oosTP+b.oosLOCK)/b.oosN*100).toFixed(1) : 'N/A';

function row(label: string, b: Bucket, ref: number) {
  const oos = b.oosN ? parseFloat(oosWr(b)) : NaN;
  const d   = !isNaN(oos) ? (oos-ref >= 0 ? '+' : '') + (oos-ref).toFixed(1) + 'pp' : '---';
  console.log(`  ${label.padEnd(36)}: N=${String(b.n).padStart(4)} WR=${wr(b).padStart(5)}%  │  OOS N=${String(b.oosN).padStart(4)} WR=${oosWr(b).padStart(5)}%  ${d}`);
}

async function main() {
  console.log(`\n${SYMBOL} — h129 KER S2 gate`);
  console.log('─'.repeat(74));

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
  const bareAll       = nb();
  const s1Valid       = nb();
  const kerSlopeAlign = { all: nb(), short: nb(), long: nb() };  // kerSlope confirma dirección FS
  const kerSlopeOpp   = nb();                                     // kerSlope opuesto (control)
  const kerLevelNeg   = { all: nb(), short: nb(), long: nb() };  // ker < 0 para SHORT, ker > 0 para LONG
  const kerNeutral    = nb();                                     // ker entre -0.3 y +0.3

  // KER buckets por nivel
  const kerBuckets: Record<string, Bucket> = {};
  const getBkt = (k: string) => { if (!kerBuckets[k]) kerBuckets[k] = nb(); return kerBuckets[k]; };

  let busyBare = 0, busyS1 = 0, busyKSA = 0, busyKSO = 0, busyKL = 0, busyKN = 0;

  for (const sig of signals) {
    if (!sig.anchorFired) continue;
    if (sig.mechanism === 'CIMA' && (sig.effectiveDrop ?? 0) < 5) continue;
    if (sig.mechanism === 'M1A'  && sig.obDistPct !== undefined && sig.obDistPct < 0.5) continue;

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    const dir = sig.dir as 'SHORT'|'LONG';
    const oos = sig.ts >= OOS_FROM;

    const ts1h  = alignTo1h(sig.ts - H1);
    const ctx1h = map1h.get(ts1h);
    const ker      = ctx1h?.ker      ?? NaN;
    const kerSlope = ctx1h?.kerSlope ?? NaN;

    // KER dirección respecto al FS:
    // SHORT = quiero ver ker cayendo (kerSlope < 0) = eficiencia upward cediendo
    // LONG  = quiero ver ker subiendo (kerSlope > 0) = eficiencia downward cediendo
    const slopeAligns = !isNaN(kerSlope)
      ? (dir === 'SHORT' ? kerSlope < 0 : kerSlope > 0)
      : null;

    // KER nivel: en SHORT queremos que el mercado NO esté en uptrend eficiente fuerte
    // ker < +0.3 para SHORT = no hay eficiencia alcista fuerte que se oponga
    // ker > -0.3 para LONG  = no hay eficiencia bajista fuerte que se oponga
    const levelAligns = !isNaN(ker)
      ? (dir === 'SHORT' ? ker < 0.3 : ker > -0.3)
      : null;

    const simulate = async (): Promise<{ outcome: string; exitTs: number } | null> => {
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (!tr || tr.result !== 'ENTERED') return null;
      const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
      if (wf.outcome === 'OPEN') return null;
      return { outcome: wf.outcome, exitTs: wf.exitTs ?? 0 };
    };

    // Bare sin filtro
    if (sig.ts >= busyBare) {
      const r = await simulate();
      if (r) { busyBare = r.exitTs; add(bareAll, r.outcome, oos); }
    }

    // S1 válido (referencia)
    const s1Score = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir) + emaVote(ctx4h.ema4hDistPct, dir);
    if (s1Score >= 2 && sig.ts >= busyS1) {
      const r = await simulate();
      if (r) { busyS1 = r.exitTs; add(s1Valid, r.outcome, oos); }
    }

    // KER slope alineado
    if (slopeAligns === true && sig.ts >= busyKSA) {
      const r = await simulate();
      if (r) {
        busyKSA = r.exitTs;
        add(kerSlopeAlign.all, r.outcome, oos);
        add(dir==='SHORT' ? kerSlopeAlign.short : kerSlopeAlign.long, r.outcome, oos);
      }
    }

    // KER slope opuesto (control)
    if (slopeAligns === false && sig.ts >= busyKSO) {
      const r = await simulate();
      if (r) { busyKSO = r.exitTs; add(kerSlopeOpp, r.outcome, oos); }
    }

    // KER level alineado (ker no opuesto al FS)
    if (levelAligns === true && sig.ts >= busyKL) {
      const r = await simulate();
      if (r) {
        busyKL = r.exitTs;
        add(kerLevelNeg.all, r.outcome, oos);
        add(dir==='SHORT' ? kerLevelNeg.short : kerLevelNeg.long, r.outcome, oos);
      }
    }

    // KER neutro (sin dirección clara)
    if (!isNaN(ker) && Math.abs(ker) < 0.3 && sig.ts >= busyKN) {
      const r = await simulate();
      if (r) { busyKN = r.exitTs; add(kerNeutral, r.outcome, oos); }
    }

    // Bucket por nivel KER (sin busyUntil — solo para distribución)
    if (!isNaN(ker)) {
      const bkt = ker < -0.6 ? '<-0.6'
                : ker < -0.3 ? '-0.6/-0.3'
                : ker < 0    ? '-0.3/0'
                : ker < 0.3  ? '0/+0.3'
                : ker < 0.6  ? '+0.3/+0.6'
                :              '>+0.6';
      add(getBkt(`${dir}:${bkt}`), 'SIM_SKIP', oos); // solo cuenta N para distribución
    }
  }

  const refBare = parseFloat(oosWr(bareAll)) || 53.5;
  const refS1   = parseFloat(oosWr(s1Valid)) || 66.9;

  console.log('\n  REFERENCIAS:');
  row('Bare FS (sin filtro)',              bareAll,       refBare);
  row('Bare FS + S1 válido',              s1Valid,       refBare);

  console.log('\n  H129A — KER slope como gate (bypass S1):');
  row('kerSlope alineado con FS',         kerSlopeAlign.all,   refBare);
  row('  SHORT (kerSlope < 0)',           kerSlopeAlign.short, refBare);
  row('  LONG  (kerSlope > 0)',           kerSlopeAlign.long,  refBare);
  row('kerSlope opuesto [control]',       kerSlopeOpp,         refBare);

  console.log('\n  H129B — KER level como gate (ker no opuesto al FS):');
  row('ker level no opuesto',             kerLevelNeg.all,   refBare);
  row('  SHORT (ker < +0.3)',             kerLevelNeg.short, refBare);
  row('  LONG  (ker > -0.3)',             kerLevelNeg.long,  refBare);
  row('ker neutro |ker| < 0.3',          kerNeutral,        refBare);

  console.log('\n  Δ clave:');
  const ksOos = parseFloat(oosWr(kerSlopeAlign.all));
  const klOos = parseFloat(oosWr(kerLevelNeg.all));
  if (!isNaN(ksOos)) console.log(`  kerSlope: ${ksOos}% OOS  (Δ vs bare ${(ksOos-refBare).toFixed(1)}pp, Δ vs S1 ${(ksOos-refS1).toFixed(1)}pp)`);
  if (!isNaN(klOos)) console.log(`  kerLevel: ${klOos}% OOS  (Δ vs bare ${(klOos-refBare).toFixed(1)}pp, Δ vs S1 ${(klOos-refS1).toFixed(1)}pp)`);

  console.log('\n  Distribución señales por bucket KER (SHORT / LONG):');
  for (const [key, b] of Object.entries(kerBuckets).sort()) {
    console.log(`    ${key.padEnd(22)}: ${b.n} señales`);
  }
}

main().catch(console.error);
