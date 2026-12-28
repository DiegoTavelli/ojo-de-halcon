/**
 * h128 — NONE + ciRegime TRENDING + TSI como dirección
 *
 * h127 mostró que CI TRENDING solo da 54% OOS — no tiene dirección.
 * Hipótesis: agregar TSI (tsiAboveSignal) como co-piloto direccional
 * dentro del unlock NONE+TRENDING mejora el WR.
 *
 * Lógica:
 *   - S1 = NONE (4h no detecta dirección)
 *   - ciRegime 1h = TRENDING (mercado moviéndose eficientemente)
 *   - tsiAboveSignal 1h = true → señal LONG válida
 *   - tsiAboveSignal 1h = false → señal SHORT válida
 *   - Si la dirección del FS 15m no coincide con TSI → descartar
 *
 * Comparación directa con h127 para ver el delta de agregar dirección TSI.
 *
 * También prueba variante: NONE + ciRegime=TRENDING + ciRegime=GRIS_NOISY (expandido)
 * para ver si abrir más el universo mantiene el WR.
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

function isNone(macdHist: number, macdHistSlope: number, ema4hDistPct: number): boolean {
  const sS = macdVote(macdHist, macdHistSlope, 'SHORT') + emaVote(ema4hDistPct, 'SHORT');
  const lS = macdVote(macdHist, macdHistSlope, 'LONG')  + emaVote(ema4hDistPct, 'LONG');
  return sS < 2 && lS < 2;
}

interface Bucket {
  n: number; tp: number; sl: number; lock: number;
  oosN: number; oosTP: number; oosSL: number; oosLOCK: number;
}
const nb = (): Bucket => ({ n:0, tp:0, sl:0, lock:0, oosN:0, oosTP:0, oosSL:0, oosLOCK:0 });

function add(b: Bucket, outcome: string, oos: boolean) {
  b.n++; if (oos) b.oosN++;
  if (outcome === 'TP')   { b.tp++;   if (oos) b.oosTP++; }
  if (outcome === 'SL')   { b.sl++;   if (oos) b.oosSL++; }
  if (outcome === 'LOCK') { b.lock++; if (oos) b.oosLOCK++; }
}

const wr    = (b: Bucket) => b.n    ? ((b.tp + b.lock) / b.n * 100).toFixed(1)          : 'N/A';
const oosWr = (b: Bucket) => b.oosN ? ((b.oosTP + b.oosLOCK) / b.oosN * 100).toFixed(1) : 'N/A';

function row(label: string, b: Bucket, refOos: number) {
  const oosPct = b.oosN ? parseFloat(oosWr(b)) : NaN;
  const delta  = !isNaN(oosPct) ? (oosPct - refOos >= 0 ? '+' : '') + (oosPct - refOos).toFixed(1) + 'pp' : '  ---  ';
  console.log(`  ${label.padEnd(34)}: N=${String(b.n).padStart(4)} WR=${wr(b).padStart(5)}%  │  OOS N=${String(b.oosN).padStart(4)} WR=${oosWr(b).padStart(5)}%  ${delta}`);
}

async function main() {
  console.log(`\n${SYMBOL} — h128 NONE + TRENDING + TSI dirección`);
  console.log('─'.repeat(72));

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
  const refS1Valid       = { all: nb(), short: nb(), long: nb() };  // referencia: S1 válido
  const h127Baseline     = { all: nb(), short: nb(), long: nb() };  // h127: NONE+TRENDING sin dirección
  const tsiAligned       = { all: nb(), short: nb(), long: nb() };  // NONE+TRENDING+TSI alineado
  const tsiOpposed       = { all: nb(), short: nb(), long: nb() };  // NONE+TRENDING+TSI opuesto (control)
  const expandedTrending = { all: nb(), short: nb(), long: nb() };  // NONE+(TRENDING|GRIS_NOISY)+TSI

  let busyS1   = 0;
  let busyH127 = 0;
  let busyTsiA = 0;
  let busyTsiO = 0;
  let busyExp  = 0;

  for (const sig of signals) {
    // Bare gate
    if (!sig.anchorFired) continue;
    if (sig.mechanism === 'CIMA' && (sig.effectiveDrop ?? 0) < 5) continue;
    if (sig.mechanism === 'M1A'  && sig.obDistPct !== undefined && sig.obDistPct < 0.5) continue;

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    const dir  = sig.dir as 'SHORT'|'LONG';
    const oos  = sig.ts >= OOS_FROM;
    const none = isNone(ctx4h.macdHist, ctx4h.macdHistSlope, ctx4h.ema4hDistPct);

    const ts1h  = alignTo1h(sig.ts - H1);
    const ctx1h = map1h.get(ts1h);
    const regime = ctx1h?.ciRegime ?? null;
    const tsiAbove = ctx1h?.tsiAboveSignal ?? null;  // true = momentum alcista

    // TSI dirección esperada según el FS
    // SHORT signal → esperamos TSI bearish (tsiAboveSignal = false)
    // LONG  signal → esperamos TSI bullish (tsiAboveSignal = true)
    const tsiAligns = tsiAbove !== null
      ? (dir === 'LONG' ? tsiAbove === true : tsiAbove === false)
      : null;

    const isTrending = regime === 'TRENDING';
    const isTrendingOrNoisy = regime === 'TRENDING' || regime === 'GRIS_NOISY';

    // Simular y registrar en cada bucket si corresponde
    const simulate = async (): Promise<{ outcome: string; exitTs: number } | null> => {
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (!tr || tr.result !== 'ENTERED') return null;
      const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
      if (wf.outcome === 'OPEN') return null;
      return { outcome: wf.outcome, exitTs: wf.exitTs ?? 0 };
    };

    // S1 válido (referencia)
    const s1Score = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir) + emaVote(ctx4h.ema4hDistPct, dir);
    if (s1Score >= 2 && sig.ts >= busyS1) {
      const r = await simulate();
      if (r) { busyS1 = r.exitTs; add(refS1Valid.all, r.outcome, oos); add(dir==='SHORT'?refS1Valid.short:refS1Valid.long, r.outcome, oos); }
    }

    if (!none) continue;  // los siguientes son solo NONE

    // h127: NONE + TRENDING (sin dirección)
    if (isTrending && sig.ts >= busyH127) {
      const r = await simulate();
      if (r) { busyH127 = r.exitTs; add(h127Baseline.all, r.outcome, oos); add(dir==='SHORT'?h127Baseline.short:h127Baseline.long, r.outcome, oos); }
    }

    // NONE + TRENDING + TSI alineado
    if (isTrending && tsiAligns === true && sig.ts >= busyTsiA) {
      const r = await simulate();
      if (r) { busyTsiA = r.exitTs; add(tsiAligned.all, r.outcome, oos); add(dir==='SHORT'?tsiAligned.short:tsiAligned.long, r.outcome, oos); }
    }

    // NONE + TRENDING + TSI opuesto (control — señal vs tendencia TSI)
    if (isTrending && tsiAligns === false && sig.ts >= busyTsiO) {
      const r = await simulate();
      if (r) { busyTsiO = r.exitTs; add(tsiOpposed.all, r.outcome, oos); add(dir==='SHORT'?tsiOpposed.short:tsiOpposed.long, r.outcome, oos); }
    }

    // Expandido: NONE + (TRENDING|GRIS_NOISY) + TSI alineado
    if (isTrendingOrNoisy && tsiAligns === true && sig.ts >= busyExp) {
      const r = await simulate();
      if (r) { busyExp = r.exitTs; add(expandedTrending.all, r.outcome, oos); add(dir==='SHORT'?expandedTrending.short:expandedTrending.long, r.outcome, oos); }
    }
  }

  const refOos = parseFloat(oosWr(refS1Valid));
  const h127Oos = parseFloat(oosWr(h127Baseline));

  console.log('\n  Referencia: S1 válido');
  console.log('  ─────────────────────────────────────────────────────────────────');
  row('Bare FS + S1 válido (ref)', refS1Valid.all, refOos);
  row('  SHORT', refS1Valid.short, refOos);
  row('  LONG',  refS1Valid.long,  refOos);

  console.log('\n  h127 baseline (NONE+TRENDING, sin dirección):');
  console.log('  ─────────────────────────────────────────────────────────────────');
  row('NONE + TRENDING (h127)', h127Baseline.all, refOos);
  row('  SHORT', h127Baseline.short, refOos);
  row('  LONG',  h127Baseline.long,  refOos);

  console.log('\n  h128 — TSI como copiloto direccional:');
  console.log('  ─────────────────────────────────────────────────────────────────');
  row('NONE + TRENDING + TSI alineado', tsiAligned.all, refOos);
  row('  SHORT (TSI bearish)', tsiAligned.short, refOos);
  row('  LONG  (TSI bullish)', tsiAligned.long,  refOos);

  console.log('\n  Control — TSI opuesto (señal vs momentum):');
  console.log('  ─────────────────────────────────────────────────────────────────');
  row('NONE + TRENDING + TSI opuesto', tsiOpposed.all, refOos);

  console.log('\n  Expandido — TRENDING + GRIS_NOISY + TSI alineado:');
  console.log('  ─────────────────────────────────────────────────────────────────');
  row('NONE + (TRENDING|NOISY) + TSI', expandedTrending.all, refOos);
  row('  SHORT', expandedTrending.short, refOos);
  row('  LONG',  expandedTrending.long,  refOos);

  console.log('\n  Lectura:');
  console.log(`  h127 OOS baseline: ${h127Oos}% (sin dirección)`);
  console.log('  Si TSI alineado > h127 baseline: TSI agrega dirección real');
  console.log('  Si TSI opuesto  < TSI alineado:  la alineación importa (no es ruido)');
  console.log('  Si expandido mantiene WR: podemos ampliar el universo de unlock');
}

main().catch(console.error);
