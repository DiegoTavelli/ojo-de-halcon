/**
 * h124 — RSI 1h NIVEL como candidato S2
 *
 * Baseline: Bare FS 15m + S1 (MACD+EMA 4h score≥2)
 *   - Bare FS = solo lo que es genuinamente 15m:
 *     · anchorFired (RSI 15m en zona correcta en el pico M1)
 *     · effectiveDrop ≥ 5 para CIMA (zona [48,62) — 15m)
 *     · obDistPct ≥ 0.5 para M1A (OB gate 15m — h40)
 *     · SIN rsi1hNorm, SIN cimaSlopeOk, SIN Lupa score numérico
 *   - S1: macdVote(macdHist, macdHistSlope, dir) + emaVote(ema4hDistPct, dir) ≥ 2
 *
 * Variable S2 testeada: RSI 1h en el momento de la señal (ctx1h.rsi)
 *
 * Salida:
 *   A) Buckets por nivel RSI 1h (zonas de 10pp)
 *   B) Función voto candidata (-2 a +2) — ¿monotonía?
 *   C) Threshold analysis: voto ≥ X
 *
 * Símbolo: SOLUSDT (único para velocidad)
 * IS: 2024-06-01 → 2024-12-01 | OOS: 2024-12-01 → now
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

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }

// ── S1 votes (idénticos a h119/h122 — campo correcto: macdHistSlope) ──────────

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

// ── S2 — RSI 1h nivel: voto candidato ────────────────────────────────────────
//
// Hipótesis CONTINUATION (validada en h121 para 4h, replicada en 1h):
//   SHORT: RSI 1h bajo = estructura bearish confirmada = señal SHORT de mejor calidad
//   LONG:  RSI 1h alto = estructura bullish confirmada = señal LONG de mejor calidad
//
// Alternativa MEAN-REVERSION (Elder Screen 2 clásico):
//   SHORT: RSI 1h alto (OB) = pullback dentro del downtrend = entrada SHORT óptima
//   LONG:  RSI 1h bajo (OS) = pullback dentro del uptrend = entrada LONG óptima
//
// Los buckets revelan cuál hipótesis domina en este universo.

function rsi1hLevelVote(rsi: number, dir: 'SHORT'|'LONG'): number {
  // Voto CONTINUATION (a validar contra los buckets)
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

function rsi1hBucket(rsi: number): string {
  if (rsi < 20) return '<20';
  if (rsi < 30) return '20-30';
  if (rsi < 40) return '30-40';
  if (rsi < 50) return '40-50';
  if (rsi < 60) return '50-60';
  if (rsi < 70) return '60-70';
  if (rsi < 80) return '70-80';
  return '≥80';
}

// ── Bucket types ─────────────────────────────────────────────────────────────

interface Bucket {
  n: number; tp: number; sl: number; lock: number;
  oosN: number; oosTP: number; oosSL: number; oosLOCK: number;
  sumPct: number;
}
const nb = (): Bucket => ({ n:0,tp:0,sl:0,lock:0,oosN:0,oosTP:0,oosSL:0,oosLOCK:0,sumPct:0 });

function add(b: Bucket, outcome: string, pnl: number, oos: boolean) {
  b.n++; if (oos) b.oosN++;
  if (outcome==='TP')   { b.tp++;   if(oos) b.oosTP++; }
  if (outcome==='SL')   { b.sl++;   if(oos) b.oosSL++; }
  if (outcome==='LOCK') { b.lock++; if(oos) b.oosLOCK++; }
  b.sumPct += pnl;
}

const wr    = (b:Bucket) => b.n    ?((b.tp+b.lock)/b.n*100).toFixed(1):'N/A';
const oosWr = (b:Bucket) => b.oosN ?((b.oosTP+b.oosLOCK)/b.oosN*100).toFixed(1):'N/A';
const ev    = (b:Bucket) => b.n    ?(b.sumPct/b.n).toFixed(3):'N/A';

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nCargando ${SYMBOL}...`);
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(SYMBOL, '4h',  FROM, TO, true),
    fetchCandles(SYMBOL, '1h',  FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
    fetch1mWindow(SYMBOL, FROM, TO),
  ]);

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  const baseline: Record<string, Bucket> = { SHORT: nb(), LONG: nb() };
  const byBucket: Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };
  const byVote:   Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };
  const byThr:    Record<string, Record<string, Bucket>> = { SHORT: {}, LONG: {} };

  let busyUntil = 0;

  for (const sig of signals) {
    // ── Bare FS gate (15m-only, sin 1h) ─────────────────────────────────
    // anchorFired = RSI 15m en zona ≥60 (SHORT) ó ≤40 (LONG) en el pico M1
    if (!sig.anchorFired) continue;

    // CIMA: effectiveDrop ≥ 5 (zona [48,62), caída RSI 15m — puro 15m)
    if (sig.mechanism === 'CIMA') {
      if ((sig.effectiveDrop ?? 0) < 5) continue;
    }

    // M1A: OB gate (SMC sobre 60 velas 15m — puro 15m)
    if (sig.mechanism === 'M1A') {
      if (sig.obDistPct !== undefined && sig.obDistPct < 0.5) continue;
    }

    // No-overlap
    if (sig.ts < busyUntil) continue;

    // ── S1 gate (4h) ──────────────────────────────────────────────────────
    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;
    const s1 = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, sig.dir)
             + emaVote(ctx4h.ema4hDistPct, sig.dir);
    if (s1 < 2) continue;

    // ── Simulación 1m ────────────────────────────────────────────────────
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;

    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;

    const dir    = sig.dir as 'SHORT'|'LONG';
    const oos    = sig.ts >= OOS_FROM;
    const outcome = wf.outcome;
    const slPct  = Math.abs(tr.slPrice - tr.fillPrice) / tr.fillPrice * 100;
    const tpPct  = Math.abs(tr.tpPrice - tr.fillPrice) / tr.fillPrice * 100;
    const pnl    = outcome==='TP' ? tpPct : outcome==='LOCK' ? tpPct*DEFAULT_SIM_PARAMS.lockFloorFrac : -slPct;

    add(baseline[dir], outcome, pnl, oos);

    // ── S2 variable: RSI 1h nivel ────────────────────────────────────────
    const rsi1h = (sig.ctx1h as any)?.rsi as number;
    if (rsi1h === undefined || isNaN(rsi1h)) continue;

    const bkt  = rsi1hBucket(rsi1h);
    const vote = rsi1hLevelVote(rsi1h, dir);
    const vKey = `${vote >= 0 ? '+' : ''}${vote}`;

    if (!byBucket[dir][bkt]) byBucket[dir][bkt] = nb();
    add(byBucket[dir][bkt], outcome, pnl, oos);

    if (!byVote[dir][vKey]) byVote[dir][vKey] = nb();
    add(byVote[dir][vKey], outcome, pnl, oos);

    for (const thr of [-2,-1,0,1,2]) {
      if (vote >= thr) {
        const tk = `≥${thr >= 0 ? '+' : ''}${thr}`;
        if (!byThr[dir][tk]) byThr[dir][tk] = nb();
        add(byThr[dir][tk], outcome, pnl, oos);
      }
    }
  }

  // ── Output ──────────────────────────────────────────────────────────────────

  const W = 90;
  const SEP  = '═'.repeat(W);
  const SEP2 = '─'.repeat(W);

  console.log(`\n${SEP}`);
  console.log(` h124 — RSI 1h NIVEL como S2 (bare FS 15m + S1 score≥2)`);
  console.log(` Símbolo: ${SYMBOL} | IS: 2024-06-01 → 2024-12-01 | OOS: 2024-12-01 → ${new Date(TO).toISOString().slice(0,10)}`);
  console.log(` Baseline: anchorFired + effectiveDrop≥5(CIMA) + obDist≥0.5(M1A) + S1≥2`);
  console.log(SEP);

  const BUCKET_ORDER = ['<20','20-30','30-40','40-50','50-60','60-70','70-80','≥80'];
  const VOTE_ORDER   = ['+2','+1','+0','0','-1','-2'];
  const THR_ORDER    = ['≥+2','≥+1','≥+0','≥0','≥-1','≥-2'];

  for (const dir of ['SHORT','LONG'] as const) {
    const base = baseline[dir];
    const bwr  = base.n ? (base.tp+base.lock)/base.n*100 : 0;

    console.log(`\n${SEP2}`);
    console.log(` ${dir}  — baseline N=${base.n}  IS_WR=${wr(base)}%  OOS_N=${base.oosN}  OOS_WR=${oosWr(base)}%  EV=${ev(base)}`);
    console.log(SEP2);

    // A) Buckets por nivel
    console.log(`\n  A) Buckets por nivel RSI 1h`);
    console.log(`  ${'Bucket'.padEnd(10)}  ${'N_IS'.padStart(6)}  ${'%tot'.padStart(5)}  ${'WR_IS'.padStart(6)}  ${'N_OOS'.padStart(6)}  ${'WR_OOS'.padStart(7)}  ${'Δbaseline'.padStart(10)}  ${'EV'.padStart(8)}`);
    console.log(`  ${'-'.repeat(80)}`);

    const orderedBuckets = BUCKET_ORDER.filter(k => byBucket[dir][k]);
    for (const k of orderedBuckets) {
      const b    = byBucket[dir][k];
      const pct  = base.n ? (b.n / base.n * 100).toFixed(0) : '0';
      const oosW = b.oosN ? (b.oosTP+b.oosLOCK)/b.oosN*100 : NaN;
      const delta = isNaN(oosW) ? '     N/A' : `${(oosW - bwr) >= 0 ? '+' : ''}${(oosW - bwr).toFixed(1)}pp`;
      const oosWrStr = isNaN(oosW) ? '   N/A' : `${oosW.toFixed(1)}%`;
      console.log(`  ${k.padEnd(10)}  ${String(b.n).padStart(6)}  ${pct.padStart(4)}%  ${wr(b).padStart(5)}%  ${String(b.oosN).padStart(6)}  ${oosWrStr.padStart(7)}  ${delta.padStart(10)}  ${ev(b).padStart(8)}`);
    }

    // B) Voto candidato (-2 a +2)
    console.log(`\n  B) Voto candidato (CONTINUATION direction)`);
    console.log(`  ${'Voto'.padEnd(6)}  ${'N_IS'.padStart(6)}  ${'%tot'.padStart(5)}  ${'WR_IS'.padStart(6)}  ${'N_OOS'.padStart(6)}  ${'WR_OOS'.padStart(7)}  ${'Δbaseline'.padStart(10)}  ${'EV'.padStart(8)}`);
    console.log(`  ${'-'.repeat(80)}`);

    for (const vk of ['+2','+1','+0','-1','-2']) {
      const b = byVote[dir][vk] ?? byVote[dir][vk.replace('+0','0')];
      if (!b) continue;
      const pct  = base.n ? (b.n / base.n * 100).toFixed(0) : '0';
      const oosW = b.oosN ? (b.oosTP+b.oosLOCK)/b.oosN*100 : NaN;
      const delta = isNaN(oosW) ? '     N/A' : `${(oosW - bwr) >= 0 ? '+' : ''}${(oosW - bwr).toFixed(1)}pp`;
      const oosWrStr = isNaN(oosW) ? '   N/A' : `${oosW.toFixed(1)}%`;
      console.log(`  ${vk.padEnd(6)}  ${String(b.n).padStart(6)}  ${pct.padStart(4)}%  ${wr(b).padStart(5)}%  ${String(b.oosN).padStart(6)}  ${oosWrStr.padStart(7)}  ${delta.padStart(10)}  ${ev(b).padStart(8)}`);
    }

    // C) Threshold analysis
    console.log(`\n  C) Threshold analysis — voto ≥ X`);
    console.log(`  ${'Thr'.padEnd(6)}  ${'N_IS'.padStart(6)}  ${'%ret'.padStart(5)}  ${'WR_IS'.padStart(6)}  ${'N_OOS'.padStart(6)}  ${'WR_OOS'.padStart(7)}  ${'Δbaseline'.padStart(10)}  ${'EV'.padStart(8)}`);
    console.log(`  ${'-'.repeat(80)}`);

    for (const tk of ['≥+2','≥+1','≥+0','≥-1','≥-2']) {
      const b = byThr[dir][tk];
      if (!b || b.n === 0) continue;
      const pct  = base.n ? (b.n / base.n * 100).toFixed(0) : '0';
      const oosW = b.oosN ? (b.oosTP+b.oosLOCK)/b.oosN*100 : NaN;
      const delta = isNaN(oosW) ? '     N/A' : `${(oosW - bwr) >= 0 ? '+' : ''}${(oosW - bwr).toFixed(1)}pp`;
      const oosWrStr = isNaN(oosW) ? '   N/A' : `${oosW.toFixed(1)}%`;
      console.log(`  ${tk.padEnd(6)}  ${String(b.n).padStart(6)}  ${pct.padStart(4)}%  ${wr(b).padStart(5)}%  ${String(b.oosN).padStart(6)}  ${oosWrStr.padStart(7)}  ${delta.padStart(10)}  ${ev(b).padStart(8)}`);
    }
  }

  console.log(`\n${SEP}`);
  console.log(` Referencia h122 (con Lupa + S1≥2, 3 síms): SHORT OOS=67.1% | LONG OOS=68.4%`);
  console.log(` Instrumento siguiente (h125): RSI 1h slope (mismo instrumento, distinta dimensión)`);
  console.log(SEP + '\n');
}

main().catch(e => { console.error(e.message); process.exit(1); });
