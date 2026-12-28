/**
 * h132 — RSI Percentile Rank (RPR) como S2
 *
 * Hipótesis: normalizar el RSI 1h dentro de su propia distribución reciente
 * (percentile rank) permite un umbral universal entre símbolos, eliminando la
 * dependencia de zonas absolutas (SOL en 50-56, ETH en 38-41, etc).
 *
 * Fundamento: Constance Brown (1999) — en bull market el RSI rebota en 40-50,
 * en bear rebota en 20-30. El mismo percentile (p65) corresponde a zonas absolutas
 * distintas según el régimen del símbolo.
 *
 * Diseño:
 *   - 6 lookbacks: 100, 200, 300, 500, 700, 1000 barras 1h
 *   - Bins de 5pp cubriendo rango completo 0-100 (sin asumir zona óptima a priori)
 *   - SHORT y LONG separados
 *   - 3 símbolos: SOL, ETH, AVAX
 *   - Gate base: bare FS + S1_score ≥ 2
 *
 * IS: 2024-06-01 | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcWilderRsi, calcRsiPercentileRank } from '../framework/indicators/index';

const SYMBOLS   = ['SOLUSDT', 'ETHUSDT', 'AVAXUSDT'];
const FROM      = Date.UTC(2024, 5, 1);
const TO        = Date.now();
const OOS_FROM  = Date.UTC(2024, 11, 1);
const LOOKBACKS = [100, 200, 300, 500, 700, 1000];
const H4        = 14_400_000;
const H1        = 3_600_000;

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

// Bin de 5pp: 0→"0-5", 5→"5-10", ... , 95→"95-100"
function pBin(pr: number): string {
  const lo = Math.floor(pr / 5) * 5;
  return `${lo}-${lo + 5}`;
}

interface Bucket { n:number; tp:number; sl:number; lock:number; oosN:number; oosTP:number; oosSL:number; oosLOCK:number; }
const nb = (): Bucket => ({n:0,tp:0,sl:0,lock:0,oosN:0,oosTP:0,oosSL:0,oosLOCK:0});
function add(b:Bucket, outcome:string, oos:boolean) {
  b.n++; if(oos) b.oosN++;
  if(outcome==='TP')  {b.tp++;  if(oos)b.oosTP++;}
  if(outcome==='SL')  {b.sl++;  if(oos)b.oosSL++;}
  if(outcome==='LOCK'){b.lock++;if(oos)b.oosLOCK++;}
}
const oosWr = (b:Bucket) => b.oosN ? (b.oosTP+b.oosLOCK)/b.oosN*100 : NaN;
const wr    = (b:Bucket) => b.n    ? (b.tp+b.lock)/b.n*100           : NaN;

async function runSymbol(symbol: string) {
  console.log(`\n${'═'.repeat(80)}\n ${symbol}\n${'═'.repeat(80)}`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  // Pre-computar RSI 1h y todos los lookbacks
  const closes1h = c1h.map(c => c.c);
  const rsi1h    = calcWilderRsi(closes1h);

  // rprMaps[lb][i] = RSI_PR en la barra i con lookback lb
  const rprArrays: Record<number, number[]> = {};
  for (const lb of LOOKBACKS) {
    rprArrays[lb] = calcRsiPercentileRank(rsi1h, lb);
  }

  // Índice ts→posición en c1h para lookup O(1)
  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

  // Estructura de buckets: [lookback][bin][dir] → Bucket
  type BinMap = Record<string, { short: Bucket; long: Bucket }>;
  const bkts: Record<number, BinMap> = {};
  for (const lb of LOOKBACKS) bkts[lb] = {};
  const getBkt = (lb: number, bin: string) => {
    if (!bkts[lb][bin]) bkts[lb][bin] = { short: nb(), long: nb() };
    return bkts[lb][bin];
  };

  // Baseline S1
  const base = nb();
  let busyBase = 0;
  // Busy por lookback (cada lookback selecciona señales independientemente)
  const busy: Record<number, number> = {};
  for (const lb of LOOKBACKS) busy[lb] = 0;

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
    if (s1Score < 2) continue;

    // Índice 1h de la barra anterior a la señal
    const ts1h = alignTo1h(sig.ts - H1);
    const idx1h = ts1hToIdx.get(ts1h);
    if (idx1h === undefined) continue;

    // Simular una vez y cachear el resultado — se reutiliza en todos los lookbacks
    let simResult: { outcome: string; exitTs: number } | null | undefined = undefined;
    const simulate = async () => {
      if (simResult !== undefined) return simResult;
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (!tr || tr.result!=='ENTERED') { simResult = null; return null; }
      const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
      if (wf.outcome==='OPEN') { simResult = null; return null; }
      simResult = { outcome: wf.outcome, exitTs: wf.exitTs??0 };
      return simResult;
    };

    // Baseline
    if (sig.ts >= busyBase) {
      const r = await simulate();
      if (r) { busyBase = r.exitTs; add(base, r.outcome, oos); }
    }

    // Por lookback
    for (const lb of LOOKBACKS) {
      const pr = rprArrays[lb][idx1h];
      if (isNaN(pr)) continue;

      if (sig.ts >= busy[lb]) {
        const r = await simulate();
        if (r) {
          busy[lb] = r.exitTs;
          const bin = pBin(pr);
          add(getBkt(lb, bin)[dir === 'SHORT' ? 'short' : 'long'], r.outcome, oos);
        }
      }
    }
  }

  const refOos = oosWr(base);
  console.log(`\n  BASELINE S1: N=${base.n} WR=${isNaN(wr(base))?'N/A':wr(base).toFixed(1)}%  │  OOS N=${base.oosN} WR=${isNaN(refOos)?'N/A':refOos.toFixed(1)}%`);

  // Imprimir tabla por lookback
  for (const lb of LOOKBACKS) {
    console.log(`\n  ── Lookback ${lb} barras (~${Math.round(lb/24)}d) ──`);
    console.log(`  ${'Bin'.padEnd(7)} │ ${'SHORT N'.padStart(7)} ${'WR%'.padStart(5)} ${'ΔOOS'.padStart(6)} │ ${'LONG N'.padStart(7)} ${'WR%'.padStart(5)} ${'ΔOOS'.padStart(6)}`);
    console.log(`  ${'─'.repeat(7)}─┼─${'─'.repeat(21)}─┼─${'─'.repeat(21)}`);

    const bins = [...new Set(Object.keys(bkts[lb]))].sort((a,b) => parseInt(a) - parseInt(b));
    for (const bin of bins) {
      const { short: s, long: l } = bkts[lb][bin];
      if (s.oosN + l.oosN < 3) continue;

      const sw  = oosWr(s), lw = oosWr(l);
      const sd  = isNaN(sw) ? '   ---' : ((sw-refOos)>=0?'+':'')+((sw-refOos)).toFixed(1)+'pp';
      const ld  = isNaN(lw) ? '   ---' : ((lw-refOos)>=0?'+':'')+((lw-refOos)).toFixed(1)+'pp';
      const swS = isNaN(sw) ? '  N/A' : sw.toFixed(1)+'%';
      const lwS = isNaN(lw) ? '  N/A' : lw.toFixed(1)+'%';

      console.log(`  ${bin.padEnd(7)} │ ${String(s.oosN).padStart(7)} ${swS.padStart(6)} ${sd.padStart(6)} │ ${String(l.oosN).padStart(7)} ${lwS.padStart(6)} ${ld.padStart(6)}`);
    }

    // Resumen: top 3 bins por WR OOS para SHORT y LONG
    const topShort = bins
      .map(b => ({ bin: b, wr: oosWr(bkts[lb][b].short), n: bkts[lb][b].short.oosN }))
      .filter(x => x.n >= 10 && !isNaN(x.wr))
      .sort((a,b) => b.wr - a.wr)
      .slice(0, 3);
    const topLong = bins
      .map(b => ({ bin: b, wr: oosWr(bkts[lb][b].long), n: bkts[lb][b].long.oosN }))
      .filter(x => x.n >= 10 && !isNaN(x.wr))
      .sort((a,b) => b.wr - a.wr)
      .slice(0, 3);

    const fmt = (x: { bin:string; wr:number; n:number }) => `p${x.bin} ${x.wr.toFixed(1)}%(N=${x.n})`;
    console.log(`  → SHORT top (N≥10): ${topShort.map(fmt).join('  |  ') || 'insuf. N'}`);
    console.log(`  → LONG  top (N≥10): ${topLong.map(fmt).join('  |  ')  || 'insuf. N'}`);
  }

  return { symbol, refOos };
}

(async () => {
  console.log('h132 — RSI Percentile Rank (RPR) como S2');
  console.log(`Lookbacks: ${LOOKBACKS.join(', ')} barras 1h | Bins: 5pp full range`);
  console.log('IS: 2024-06-01 | OOS: 2024-12-01 → hoy\n');

  const results: Array<{ symbol: string; refOos: number }> = [];
  for (const sym of SYMBOLS) {
    const r = await runSymbol(sym);
    if (r) results.push(r);
  }

  console.log('\n\n' + '═'.repeat(80));
  console.log(' RESUMEN — baseline OOS por símbolo');
  console.log('═'.repeat(80));
  for (const r of results) {
    console.log(`  ${r.symbol}: ${r.refOos.toFixed(1)}% baseline OOS`);
  }
  console.log('\nFIN h132');
})();
