/**
 * tests/h123-rsi1h-slope.ts
 *
 * RSI 1h slope (rsi1hSlope4h) como primer indicador S2.
 * Campo: ctx1h.rsi1hSlope4h = rsi[i] - rsi[i-4] (4 barras 1h = variación en 4h)
 * Validado en producción como gate CIMA (checkCimaGateBSlope, h39: +7-11pp OOS).
 *
 * Para SHORT: slope negativo = RSI 1h cayendo = ola cediendo = contexto favorable
 * Para LONG:  slope positivo = RSI 1h subiendo = ola cediendo al alza = contexto favorable
 *
 * Reportes:
 *   A) Tabla por bucket de slope: N IS, WR IS, N OOS, WR OOS, Δbaseline, EV
 *   B) Función voto candidata (-2 a +2): calibración por threshold
 *   C) Threshold analysis: voto≥X — comparar contra baseline
 *   D) Comparativa referencia: MACD+EMA score≥2 (4h) vs slope 1h voto≥X
 *
 * Baseline referencia h119 (MACD+EMA 4h score≥2, 3 símbolos):
 *   SHORT WR=68.1% OOS=67.1% N=977
 *   LONG  WR=67.9% OOS=68.4% N=1157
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

// ── Bucket helpers (idénticos a h119/h122) ────────────────────────────────────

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
  const c = b.tp+b.sl+b.lock; return c>0 ? ((b.tp+b.lock)/c*100).toFixed(1) : 'N/A';
}
function oosWr(b: Bucket): string {
  const c = b.oosTP+b.oosSL+b.oosLOCK;
  return c>0 ? ((b.oosTP+b.oosLOCK)/c*100).toFixed(1) : 'N/A';
}
function evStr(b: Bucket): string {
  const c = b.tp+b.sl+b.lock; return c>0 ? (b.sumPct/c).toFixed(3) : 'N/A';
}

function row(label: string, b: Bucket, base: Bucket): string {
  const wrNum  = parseFloat(wr(b));
  const baseWr = (base.tp+base.lock)/(base.tp+base.sl+base.lock)*100;
  const delta  = isNaN(wrNum) ? '      N/A' : `${wrNum-baseWr>=0?'+':''}${(wrNum-baseWr).toFixed(1)}pp`;
  const pct    = `${(b.n/base.n*100).toFixed(0)}%`;
  return `  ${label.padEnd(34)} N=${String(b.n).padEnd(5)} (${pct.padStart(3)})  WR=${wr(b).padStart(5)}%  OOS=${oosWr(b).padStart(5)}%  Δ=${delta.padStart(8)}  EV=${evStr(b).padStart(7)}%`;
}

// ── Función voto candidata ────────────────────────────────────────────────────
// SHORT: slope negativo (RSI 1h cayendo) = ola cediendo = FAVORABLE
// LONG:  slope positivo (RSI 1h subiendo) = ola cediendo al alza = FAVORABLE
// Los umbrales se calibran en este test.

function slopeVote(slope: number, dir: 'SHORT'|'LONG'): number {
  // Usamos la misma lógica de continuación que validamos en 4h:
  // el momentum cediendo (en la dirección del trade) es señal positiva
  if (dir === 'SHORT') {
    if (slope < -10) return +2;  // RSI 1h cayendo fuerte
    if (slope <  -3) return +1;
    if (slope <   3) return  0;
    if (slope <  10) return -1;
    return -2;                   // RSI 1h subiendo fuerte (contra dirección)
  } else {
    if (slope >  10) return +2;
    if (slope >   3) return +1;
    if (slope >  -3) return  0;
    if (slope >  -10) return -1;
    return -2;
  }
}

function slopeLabel(slope: number): string {
  if (slope < -10) return 'cae_fuerte (<-10)';
  if (slope <  -5) return 'cae_mod (-10/-5)';
  if (slope <  -3) return 'cae_leve (-5/-3)';
  if (slope <   3) return 'plano (-3/+3)';
  if (slope <   5) return 'sube_leve (+3/+5)';
  if (slope <  10) return 'sube_mod (+5/+10)';
  return                  'sube_fuerte (>+10)';
}

// ── Procesamiento por símbolo ────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<{
  baseline: Record<string,Bucket>;
  byBucket: Record<string,Record<string,Bucket>>;
  byVote:   Record<string,Record<string,Bucket>>;
}> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  const baseline: Record<string,Bucket> = { SHORT: nb(), LONG: nb() };
  const byBucket: Record<string,Record<string,Bucket>> = { SHORT: {}, LONG: {} };
  const byVote:   Record<string,Record<string,Bucket>> = { SHORT: {}, LONG: {} };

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

    const ctx1h = sig.ctx1h as any;
    if (!ctx1h || ctx1h.rsi1hSlope4h == null || isNaN(ctx1h.rsi1hSlope4h)) continue;

    const slope  = ctx1h.rsi1hSlope4h as number;
    const label  = slopeLabel(slope);
    const vote   = slopeVote(slope, dir);
    const vKey   = `${vote>=0?'+':''}${vote}`;

    if (!byBucket[dir][label]) byBucket[dir][label] = nb();
    add(byBucket[dir][label], outcome, pnl, isOos);

    if (!byVote[dir][vKey]) byVote[dir][vKey] = nb();
    add(byVote[dir][vKey], outcome, pnl, isOos);
  }

  return { baseline, byBucket, byVote };
}

// ── Merge ─────────────────────────────────────────────────────────────────────

function mergeBMap(dst: Record<string,Record<string,Bucket>>, src: Record<string,Record<string,Bucket>>) {
  for (const dir of ['SHORT','LONG'] as const) {
    for (const [k,b] of Object.entries(src[dir])) {
      if (!dst[dir][k]) dst[dir][k] = nb();
      merge(dst[dir][k], b);
    }
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const agg = {
    baseline: { SHORT: nb(), LONG: nb() } as Record<string,Bucket>,
    byBucket: { SHORT: {}, LONG: {} } as Record<string,Record<string,Bucket>>,
    byVote:   { SHORT: {}, LONG: {} } as Record<string,Record<string,Bucket>>,
  };

  for (const sym of SYMBOLS) {
    console.log(`Cargando ${sym}...`);
    const r = await runSymbol(sym);
    merge(agg.baseline['SHORT'], r.baseline['SHORT']);
    merge(agg.baseline['LONG'],  r.baseline['LONG']);
    mergeBMap(agg.byBucket, r.byBucket);
    mergeBMap(agg.byVote,   r.byVote);
  }

  const SEP  = '═'.repeat(88);
  const SEP2 = '─'.repeat(88);

  // Orden de buckets (slope de más negativo a más positivo)
  const bucketOrderShort = [
    'cae_fuerte (<-10)','cae_mod (-10/-5)','cae_leve (-5/-3)',
    'plano (-3/+3)','sube_leve (+3/+5)','sube_mod (+5/+10)','sube_fuerte (>+10)'
  ];
  const bucketOrderLong = [...bucketOrderShort].reverse(); // para LONG el orden favorable es inverso

  console.log(`\n${SEP}`);
  console.log(' h123 — RSI 1h SLOPE (rsi1hSlope4h) como indicador S2');
  console.log(' Símbolos: ' + SYMBOLS.join(', '));
  console.log(SEP);

  for (const dir of ['SHORT','LONG'] as const) {
    const base = agg.baseline[dir];
    const baseWrNum = (base.tp+base.lock)/(base.tp+base.sl+base.lock)*100;
    const bucketOrder = dir === 'SHORT' ? bucketOrderShort : bucketOrderLong;

    console.log(`\n${SEP2}`);
    console.log(` ${dir}  — baseline N=${base.n}  WR=${wr(base)}%  OOS=${oosWr(base)}%  EV=${evStr(base)}%`);
    console.log(SEP2);

    // ── A) Por bucket de slope ─────────────────────────────────────────────────
    console.log('\n  A) Buckets por pendiente RSI 1h (4 barras)');
    console.log(`  ${'Bucket'.padEnd(26)} ${'N IS'.padStart(6)} ${'%tot'.padStart(5)}  ${'WR IS'.padStart(7)}  ${'WR OOS'.padStart(7)}  ${'Δbaseline'.padStart(10)}  ${'EV'.padStart(8)}`);
    console.log('  ' + '─'.repeat(80));

    for (const lbl of bucketOrder) {
      const b = agg.byBucket[dir][lbl];
      if (!b || b.n === 0) continue;
      const wrNum = parseFloat(wr(b));
      const delta = isNaN(wrNum) ? '      N/A' : `${wrNum-baseWrNum>=0?'+':''}${(wrNum-baseWrNum).toFixed(1)}pp`;
      const pct   = `${(b.n/base.n*100).toFixed(0)}%`;
      console.log(`  ${lbl.padEnd(26)} ${String(b.n).padStart(6)} ${pct.padStart(5)}  ${wr(b).padStart(6)}%  ${oosWr(b).padStart(6)}%  ${delta.padStart(10)}  ${evStr(b).padStart(7)}%`);
    }

    // ── B) Función voto candidata ──────────────────────────────────────────────
    console.log(`\n  B) Voto candidato S2 (-2 a +2) — ¿WR monótono?`);
    console.log(`  ${'Voto'.padEnd(8)} ${'N IS'.padStart(6)} ${'%tot'.padStart(5)}  ${'WR IS'.padStart(7)}  ${'WR OOS'.padStart(7)}  ${'Δbaseline'.padStart(10)}  ${'EV'.padStart(8)}`);
    console.log('  ' + '─'.repeat(70));

    for (const vk of ['+2','+1','+0','-1','-2']) {
      const b = agg.byVote[dir][vk];
      if (!b || b.n === 0) continue;
      const wrNum = parseFloat(wr(b));
      const delta = isNaN(wrNum) ? '      N/A' : `${wrNum-baseWrNum>=0?'+':''}${(wrNum-baseWrNum).toFixed(1)}pp`;
      const pct   = `${(b.n/base.n*100).toFixed(0)}%`;
      console.log(`  ${vk.padEnd(8)} ${String(b.n).padStart(6)} ${pct.padStart(5)}  ${wr(b).padStart(6)}%  ${oosWr(b).padStart(6)}%  ${delta.padStart(10)}  ${evStr(b).padStart(7)}%`);
    }

    // ── C) Threshold analysis: voto ≥ X ──────────────────────────────────────
    console.log(`\n  C) Threshold: voto S2 ≥ X`);
    console.log(`  ${'Thr'.padEnd(6)} ${'N IS'.padStart(6)} ${'%tot'.padStart(5)}  ${'WR IS'.padStart(7)}  ${'WR OOS'.padStart(7)}  ${'Δbaseline'.padStart(10)}  ${'EV'.padStart(8)}`);
    console.log('  ' + '─'.repeat(70));

    for (let thr = 2; thr >= -1; thr--) {
      const acc = nb();
      for (const [vk, b] of Object.entries(agg.byVote[dir])) {
        if (parseFloat(vk) >= thr) merge(acc, b);
      }
      if (acc.n === 0) continue;
      const wrNum = parseFloat(wr(acc));
      const delta = `${wrNum-baseWrNum>=0?'+':''}${(wrNum-baseWrNum).toFixed(1)}pp`;
      const pct   = `${(acc.n/base.n*100).toFixed(0)}%`;
      console.log(`  ≥${thr}     ${String(acc.n).padStart(6)} ${pct.padStart(5)}  ${wr(acc).padStart(6)}%  ${oosWr(acc).padStart(6)}%  ${delta.padStart(10)}  ${evStr(acc).padStart(7)}%`);
    }
  }

  console.log(`\n${SEP}`);
  console.log(' REFERENCIA h119 (MACD+EMA 4h score≥2, 3 símbolos):');
  console.log('   SHORT: WR=68.1% OOS=67.1% N=977  (23%)');
  console.log('   LONG:  WR=67.9% OOS=68.4% N=1157 (26%)');
  console.log(SEP);
}

main().catch(console.error);
