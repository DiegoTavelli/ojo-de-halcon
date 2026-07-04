/**
 * tests/h122-triple-score.ts
 *
 * Score compositivo: MACD4h + EMA4h + RSI4h  — 3 símbolos
 * Extiende h119 agregando rsiVote en dirección CONTINUACIÓN (no reversión):
 *   SHORT: RSI<30=+2, 30-40=+1, 40-50=0, 50-60=-1, >60=-2
 *   LONG:  RSI>70=+2, 60-70=+1, 50-60=0, 40-50=-1, <40=-2
 *
 * Score total = macdVote + emaVote + rsiVote → rango -6 a +5
 *
 * Reportes:
 *   A) Tabla por score nivel (-6..+5): N IS, WR IS, N OOS, WR OOS, EV, % total
 *   B) Threshold analysis: score≥X comparado contra baseline
 *   C) Comparativa directa: 2-ind (MACD+EMA score≥2) vs 3-ind (score≥X)
 *
 * Referencia h119 (MACD+EMA score≥2, solo ETHUSDT):
 *   SHORT WR=67.6% OOS=67.4% N=293 (22%)
 *   LONG  WR=67.9% OOS=69.5% N=340 (26%)
 *
 * Símbolos: ETHUSDT, SOLUSDT, AVAXUSDT
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOLS  = ['ETHUSDT', 'SOLUSDT', 'AVAXUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const H4       = 14_400_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }

// ── Votos (idénticos a h119 + rsiVote nuevo) ──────────────────────────────────

function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}

function emaVote(distPct: number, dir: 'SHORT'|'LONG'): number {
  if (dir === 'SHORT') {
    if (distPct < -3) return +2;
    if (distPct < -1) return +1;
    if (distPct <  0) return  0;
    return -1;
  } else {
    if (distPct >  3) return +2;
    if (distPct >  1) return +1;
    if (distPct > -1) return  0;
    if (distPct > -3) return -1;
    return -2;
  }
}

function rsiVote(rsi: number, dir: 'SHORT'|'LONG'): number {
  // Dirección CONTINUACIÓN (validado h121): para SHORT, RSI bajo = estructura bearish confirmada
  if (dir === 'SHORT') {
    if (rsi < 30) return +2;
    if (rsi < 40) return +1;
    if (rsi < 50) return  0;
    if (rsi < 60) return -1;
    return -2;
  } else {
    if (rsi > 70) return +2;
    if (rsi > 60) return +1;
    if (rsi > 50) return  0;
    if (rsi > 40) return -1;
    return -2;
  }
}

// ── Bucket helpers (idénticos a h119) ────────────────────────────────────────

interface Bucket {
  n: number; tp: number; sl: number; lock: number;
  sumPct: number; oosN: number; oosTP: number; oosSL: number; oosLOCK: number;
}
function nb(): Bucket { return {n:0,tp:0,sl:0,lock:0,sumPct:0,oosN:0,oosTP:0,oosSL:0,oosLOCK:0}; }

function add(b: Bucket, outcome: string, pnl: number, isOos: boolean) {
  b.n++;
  if (isOos) b.oosN++;
  if (outcome==='TP')   { b.tp++;   if(isOos) b.oosTP++; }
  if (outcome==='SL')   { b.sl++;   if(isOos) b.oosSL++; }
  if (outcome==='LOCK') { b.lock++; if(isOos) b.oosLOCK++; }
  b.sumPct += pnl;
}

function merge(dst: Bucket, src: Bucket) {
  dst.n+=src.n; dst.tp+=src.tp; dst.sl+=src.sl; dst.lock+=src.lock;
  dst.sumPct+=src.sumPct; dst.oosN+=src.oosN;
  dst.oosTP+=src.oosTP; dst.oosSL+=src.oosSL; dst.oosLOCK+=src.oosLOCK;
}

function wr(b: Bucket): string {
  const c = b.tp+b.sl+b.lock;
  return c>0 ? ((b.tp+b.lock)/c*100).toFixed(1) : 'N/A';
}
function oosWr(b: Bucket): string {
  const c = b.oosTP+b.oosSL+b.oosLOCK;
  return c>0 ? ((b.oosTP+b.oosLOCK)/c*100).toFixed(1) : 'N/A';
}
function evStr(b: Bucket): string {
  const c = b.tp+b.sl+b.lock;
  return c>0 ? (b.sumPct/c).toFixed(3) : 'N/A';
}

// ── Procesamiento por símbolo ────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<{
  baseline: Record<string, Bucket>;
  byScore3: Record<string, Record<string, Bucket>>;
  byScore2: Record<string, Record<string, Bucket>>;
}> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h  = build4hContextMap(c4h);
  const map1h  = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  const baseline:  Record<string, Bucket> = { SHORT: nb(), LONG: nb() };
  const byScore3:  Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };
  const byScore2:  Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };

  let busyUntil = 0;

  for (const sig of signals) {
    if (!evaluateM1A(sig).gate && !evaluateCIMA(sig).gate) continue;
    if (sig.ts < busyUntil) continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;

    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;

    const dir    = sig.dir as 'SHORT'|'LONG';
    const isOos  = sig.ts >= OOS_FROM;
    const outcome = wf.outcome;
    const slPct  = Math.abs(tr.slPrice - tr.fillPrice) / tr.fillPrice * 100;
    const tpPct  = Math.abs(tr.tpPrice - tr.fillPrice) / tr.fillPrice * 100;
    const pnl    = outcome==='TP' ? tpPct : outcome==='LOCK' ? tpPct*DEFAULT_SIM_PARAMS.lockFloorFrac : -slPct;

    add(baseline[dir], outcome, pnl, isOos);

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct) || isNaN(ctx4h.rsi)) continue;

    const mv    = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir);
    const ev_   = emaVote(ctx4h.ema4hDistPct, dir);
    const rv    = rsiVote(ctx4h.rsi, dir);
    const s3    = mv + ev_ + rv;
    const s2    = mv + ev_;

    const s3Key = `${s3>=0?'+':''}${s3}`;
    const s2Key = `${s2>=0?'+':''}${s2}`;
    if (!byScore3[dir][s3Key]) byScore3[dir][s3Key] = nb();
    if (!byScore2[dir][s2Key]) byScore2[dir][s2Key] = nb();
    add(byScore3[dir][s3Key], outcome, pnl, isOos);
    add(byScore2[dir][s2Key], outcome, pnl, isOos);
  }

  return { baseline, byScore3, byScore2 };
}

// ── Merge resultados multi-símbolo ───────────────────────────────────────────

function mergeBucketMap(
  dst: Record<string, Record<string, Bucket>>,
  src: Record<string, Record<string, Bucket>>
) {
  for (const dir of ['SHORT','LONG'] as const) {
    for (const [k, b] of Object.entries(src[dir])) {
      if (!dst[dir][k]) dst[dir][k] = nb();
      merge(dst[dir][k], b);
    }
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const agg = {
    baseline: { SHORT: nb(), LONG: nb() } as Record<string, Bucket>,
    byScore3: { SHORT: {}, LONG: {} } as Record<string, Record<string, Bucket>>,
    byScore2: { SHORT: {}, LONG: {} } as Record<string, Record<string, Bucket>>,
  };

  for (const sym of SYMBOLS) {
    console.log(`Cargando ${sym}...`);
    const r = await runSymbol(sym);
    merge(agg.baseline['SHORT'], r.baseline['SHORT']);
    merge(agg.baseline['LONG'],  r.baseline['LONG']);
    mergeBucketMap(agg.byScore3, r.byScore3);
    mergeBucketMap(agg.byScore2, r.byScore2);
  }

  const SEP  = '═'.repeat(90);
  const SEP2 = '─'.repeat(90);

  console.log(`\n${SEP}`);
  console.log(' h122 — SCORE COMPUESTO 3 INDICADORES: MACD + EMA + RSI (4h)');
  console.log(' Símbolos: ' + SYMBOLS.join(', '));
  console.log(SEP);

  for (const dir of ['SHORT','LONG'] as const) {
    const base = agg.baseline[dir];
    const baseWrNum = (base.tp+base.lock) / (base.tp+base.sl+base.lock) * 100;

    console.log(`\n${SEP2}`);
    console.log(` ${dir}  — baseline N=${base.n}  WR=${wr(base)}%  OOS=${oosWr(base)}%  EV=${evStr(base)}%`);
    console.log(SEP2);

    // ── A) Tabla por score nivel ───────────────────────────────────────────────
    console.log('\n  A) Score 3-ind (macd+ema+rsi) — monotonicidad');
    console.log(`  ${'Score'.padEnd(8)} ${'N IS'.padStart(6)} ${'%tot'.padStart(5)}  ${'WR IS'.padStart(7)}  ${'WR OOS'.padStart(7)}  ${'Δbaseline'.padStart(10)}  ${'EV'.padStart(8)}`);
    console.log('  ' + '─'.repeat(70));

    const scoreKeys3 = Object.keys(agg.byScore3[dir]).sort((a,b)=>parseFloat(b)-parseFloat(a));
    for (const sk of scoreKeys3) {
      const b = agg.byScore3[dir][sk];
      const wrNum = parseFloat(wr(b));
      const delta = isNaN(wrNum) ? '      N/A' : `${wrNum-baseWrNum>=0?'+':''}${(wrNum-baseWrNum).toFixed(1)}pp`;
      const pct   = `${(b.n/base.n*100).toFixed(0)}%`;
      console.log(`  ${sk.padEnd(8)} ${String(b.n).padStart(6)} ${pct.padStart(5)}  ${wr(b).padStart(6)}%  ${oosWr(b).padStart(6)}%  ${delta.padStart(10)}  ${evStr(b).padStart(7)}%`);
    }

    // ── B) Threshold analysis ─────────────────────────────────────────────────
    console.log(`\n  B) Threshold 3-ind — cuánto N queda y qué WR`);
    console.log(`  ${'Thr'.padEnd(6)} ${'N IS'.padStart(6)} ${'%tot'.padStart(5)}  ${'WR IS'.padStart(7)}  ${'WR OOS'.padStart(7)}  ${'Δbaseline'.padStart(10)}  ${'EV'.padStart(8)}`);
    console.log('  ' + '─'.repeat(70));

    for (let thr = 5; thr >= 0; thr--) {
      const acc = nb();
      for (const [sk, b] of Object.entries(agg.byScore3[dir])) {
        if (parseFloat(sk) >= thr) merge(acc, b);
      }
      if (acc.n === 0) continue;
      const wrNum = parseFloat(wr(acc));
      const delta = `${wrNum-baseWrNum>=0?'+':''}${(wrNum-baseWrNum).toFixed(1)}pp`;
      const pct   = `${(acc.n/base.n*100).toFixed(0)}%`;
      const mark  = acc.oosTP+acc.oosSL+acc.oosLOCK > 0 && (acc.oosTP+acc.oosLOCK)/(acc.oosTP+acc.oosSL+acc.oosLOCK) > 0.67 ? ' ✓' : '';
      console.log(`  ≥${thr}     ${String(acc.n).padStart(6)} ${pct.padStart(5)}  ${wr(acc).padStart(6)}%  ${oosWr(acc).padStart(6)}%  ${delta.padStart(10)}  ${evStr(acc).padStart(7)}%${mark}`);
    }

    // ── C) Comparativa 2-ind vs 3-ind ─────────────────────────────────────────
    console.log(`\n  C) Comparativa 2-ind (MACD+EMA) vs 3-ind (MACD+EMA+RSI)`);
    console.log(`  ${'Setup'.padEnd(30)} ${'N IS'.padStart(6)} ${'%tot'.padStart(5)}  ${'WR IS'.padStart(7)}  ${'WR OOS'.padStart(7)}  ${'Δbaseline'.padStart(10)}  ${'EV'.padStart(8)}`);
    console.log('  ' + '─'.repeat(70));

    for (const thr of [2, 3, 4]) {
      const acc = nb();
      for (const [sk, b] of Object.entries(agg.byScore2[dir])) {
        if (parseFloat(sk) >= thr) merge(acc, b);
      }
      if (acc.n === 0) continue;
      const wrNum = parseFloat(wr(acc));
      const delta = `${wrNum-baseWrNum>=0?'+':''}${(wrNum-baseWrNum).toFixed(1)}pp`;
      const pct   = `${(acc.n/base.n*100).toFixed(0)}%`;
      const label = `MACD+EMA score≥${thr}`;
      console.log(`  ${label.padEnd(30)} ${String(acc.n).padStart(6)} ${pct.padStart(5)}  ${wr(acc).padStart(6)}%  ${oosWr(acc).padStart(6)}%  ${delta.padStart(10)}  ${evStr(acc).padStart(7)}%`);
    }

    console.log('  ' + '─'.repeat(70));

    for (const thr of [3, 4, 5]) {
      const acc = nb();
      for (const [sk, b] of Object.entries(agg.byScore3[dir])) {
        if (parseFloat(sk) >= thr) merge(acc, b);
      }
      if (acc.n === 0) continue;
      const wrNum = parseFloat(wr(acc));
      const delta = `${wrNum-baseWrNum>=0?'+':''}${(wrNum-baseWrNum).toFixed(1)}pp`;
      const pct   = `${(acc.n/base.n*100).toFixed(0)}%`;
      const label = `MACD+EMA+RSI score≥${thr}`;
      console.log(`  ${label.padEnd(30)} ${String(acc.n).padStart(6)} ${pct.padStart(5)}  ${wr(acc).padStart(6)}%  ${oosWr(acc).padStart(6)}%  ${delta.padStart(10)}  ${evStr(acc).padStart(7)}%`);
    }
  }

  console.log(`\n${SEP}`);
  console.log(' REFERENCIA h119 (MACD+EMA score≥2, solo ETHUSDT):');
  console.log('   SHORT: WR=67.6% OOS=67.4% N=293');
  console.log('   LONG:  WR=67.9% OOS=69.5% N=340');
  console.log(SEP);
}

main().catch(console.error);
