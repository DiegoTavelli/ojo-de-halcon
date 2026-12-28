/**
 * h131 — RSI 1h granular: curva completa WR por nivel (buckets 3pp), average RSI, slope
 *
 * Objetivo: obtener la curva WR vs RSI 1h con alta resolución para:
 *   1. Ver dónde exactamente está el pico por símbolo (SOL vs ETH vs AVAX)
 *   2. Evaluar si el promedio RSI (4h / 8h lookback) es más estable que el punto puntual
 *   3. Ver si la dirección del RSI (subiendo/bajando) al momento de la señal importa
 *
 * Gate: bare FS + S1_score ≥ 2 (siempre activo)
 * 3 símbolos: SOL, ETH, AVAX
 * IS: 2024-06-01 | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOLS  = ['SOLUSDT', 'ETHUSDT', 'AVAXUSDT'];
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

interface Bucket { n:number; tp:number; sl:number; lock:number; oosN:number; oosTP:number; oosSL:number; oosLOCK:number; }
const nb = (): Bucket => ({n:0,tp:0,sl:0,lock:0,oosN:0,oosTP:0,oosSL:0,oosLOCK:0});
function add(b:Bucket, outcome:string, oos:boolean) {
  b.n++; if(oos) b.oosN++;
  if(outcome==='TP')  {b.tp++;  if(oos)b.oosTP++;}
  if(outcome==='SL')  {b.sl++;  if(oos)b.oosSL++;}
  if(outcome==='LOCK'){b.lock++;if(oos)b.oosLOCK++;}
}
const wr    = (b:Bucket) => b.n    ? ((b.tp+b.lock)/b.n*100).toFixed(1)          : '  N/A';
const oosWr = (b:Bucket) => b.oosN ? ((b.oosTP+b.oosLOCK)/b.oosN*100).toFixed(1) : '  N/A';

// Bucketiza RSI en bins de 3pp: [20,23), [23,26), ..., [77,80+)
function rsiBucket(rsi: number): string {
  if (rsi < 20) return '<20';
  if (rsi >= 80) return '≥80';
  const lo = Math.floor((rsi - 20) / 3) * 3 + 20;
  return `${lo}-${lo+3}`;
}

// Average RSI sobre las últimas N barras 1h (excluye la barra actual)
function avgRsi(map1h: Map<number, {rsi:number}>, ts1hCurrent: number, lookback: number): number {
  let sum = 0, cnt = 0;
  for (let i = 1; i <= lookback; i++) {
    const ctx = map1h.get(ts1hCurrent - i * H1);
    if (ctx && !isNaN(ctx.rsi)) { sum += ctx.rsi; cnt++; }
  }
  return cnt > 0 ? sum / cnt : NaN;
}

// Slope RSI: rsi[current] - rsi[current - 3 barras]
function rsiSlope(map1h: Map<number, {rsi:number}>, ts1hCurrent: number): number {
  const cur  = map1h.get(ts1hCurrent)?.rsi ?? NaN;
  const prev = map1h.get(ts1hCurrent - 3 * H1)?.rsi ?? NaN;
  return (isNaN(cur) || isNaN(prev)) ? NaN : cur - prev;
}

async function runSymbol(symbol: string) {
  console.log(`\n${'═'.repeat(70)}\n ${symbol}\n${'═'.repeat(70)}`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  // Buckets finos por nivel RSI (cada 3pp) — separados SHORT/LONG
  const levelBkts: Record<string, { short: Bucket; long: Bucket }> = {};
  const getLvl = (k: string) => { if (!levelBkts[k]) levelBkts[k] = { short: nb(), long: nb() }; return levelBkts[k]; };

  // Average RSI buckets: avg_4h y avg_8h (también bins de 3pp)
  const avg4hBkts: Record<string, { short: Bucket; long: Bucket }> = {};
  const avg8hBkts: Record<string, { short: Bucket; long: Bucket }> = {};
  const getAvg4h = (k: string) => { if (!avg4hBkts[k]) avg4hBkts[k] = { short: nb(), long: nb() }; return avg4hBkts[k]; };
  const getAvg8h = (k: string) => { if (!avg8hBkts[k]) avg8hBkts[k] = { short: nb(), long: nb() }; return avg8hBkts[k]; };

  // Slope buckets: rising / falling / flat
  const slopeBkts = { rising: nb(), flat: nb(), falling: nb() };

  // Baseline
  const base = nb();
  let busyBase = 0;

  // Per-level busy trackers (para no necesitar Map<string,number> costoso usamos un objeto)
  const busyLevel: Record<string, number> = {};
  const busyAvg4h: Record<string, number> = {};
  const busyAvg8h: Record<string, number> = {};
  let busySlope = 0;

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

    const ts1h  = alignTo1h(sig.ts - H1);
    const ctx1h = map1h.get(ts1h);
    const rsi1h = ctx1h?.rsi ?? NaN;
    if (isNaN(rsi1h)) continue;

    const avg4h = avgRsi(map1h as any, ts1h, 4);
    const avg8h = avgRsi(map1h as any, ts1h, 8);
    const slope = rsiSlope(map1h as any, ts1h);

    const simulate = async () => {
      const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
      if (!tr || tr.result!=='ENTERED') return null;
      const wf = walkForward1m(dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
      if (wf.outcome==='OPEN') return null;
      return { outcome: wf.outcome, exitTs: wf.exitTs??0 };
    };

    // Baseline
    if (sig.ts >= busyBase) {
      const r = await simulate();
      if (r) { busyBase = r.exitTs; add(base, r.outcome, oos); }
    }

    // RSI nivel fino
    const lvlKey = rsiBucket(rsi1h);
    if (!busyLevel[lvlKey]) busyLevel[lvlKey] = 0;
    if (sig.ts >= busyLevel[lvlKey]) {
      const r = await simulate();
      if (r) {
        busyLevel[lvlKey] = r.exitTs;
        add(getLvl(lvlKey)[dir === 'SHORT' ? 'short' : 'long'], r.outcome, oos);
      }
    }

    // Average 4h fino
    if (!isNaN(avg4h)) {
      const a4Key = rsiBucket(avg4h);
      if (!busyAvg4h[a4Key]) busyAvg4h[a4Key] = 0;
      if (sig.ts >= busyAvg4h[a4Key]) {
        const r = await simulate();
        if (r) {
          busyAvg4h[a4Key] = r.exitTs;
          add(getAvg4h(a4Key)[dir === 'SHORT' ? 'short' : 'long'], r.outcome, oos);
        }
      }
    }

    // Average 8h fino
    if (!isNaN(avg8h)) {
      const a8Key = rsiBucket(avg8h);
      if (!busyAvg8h[a8Key]) busyAvg8h[a8Key] = 0;
      if (sig.ts >= busyAvg8h[a8Key]) {
        const r = await simulate();
        if (r) {
          busyAvg8h[a8Key] = r.exitTs;
          add(getAvg8h(a8Key)[dir === 'SHORT' ? 'short' : 'long'], r.outcome, oos);
        }
      }
    }

    // Slope
    if (!isNaN(slope) && sig.ts >= busySlope) {
      const r = await simulate();
      if (r) {
        busySlope = r.exitTs;
        const bkt = slope > 2 ? slopeBkts.rising : slope < -2 ? slopeBkts.falling : slopeBkts.flat;
        add(bkt, r.outcome, oos);
      }
    }
  }

  const ref = base.oosN ? parseFloat(oosWr(base)) : 67;

  // ── Tabla RSI nivel fino ──────────────────────────────────────────────────────
  console.log(`\n  BASELINE: N=${base.n} WR=${wr(base)}%  │  OOS N=${base.oosN} WR=${oosWr(base)}%`);

  console.log('\n  RSI 1h NIVEL (buckets 3pp) — WR OOS por dirección:');
  console.log(`  ${'Bucket'.padEnd(8)} │ ${'SHORT N'.padStart(7)} ${'WR%'.padStart(6)} │ ${'LONG N'.padStart(7)} ${'WR%'.padStart(6)} │ ${'SHORT Δ'.padStart(7)} ${'LONG Δ'.padStart(7)}`);
  console.log(`  ${'─'.repeat(8)}─┼─${'─'.repeat(15)}─┼─${'─'.repeat(15)}─┼─${'─'.repeat(15)}`);

  const allBuckets = [...new Set([
    ...[...Array(21)].map((_,i) => rsiBucket(20 + i*3)),
    ...Object.keys(levelBkts)
  ])].sort((a,b) => {
    const n = (s:string) => s==='<20'?0:s==='≥80'?81:parseInt(s);
    return n(a)-n(b);
  });

  for (const k of allBuckets) {
    const bkt = levelBkts[k];
    if (!bkt) continue;
    const sn = bkt.short.oosN, ln = bkt.long.oosN;
    if (sn + ln < 3) continue;
    const sw = sn ? parseFloat(oosWr(bkt.short)) : NaN;
    const lw = ln ? parseFloat(oosWr(bkt.long))  : NaN;
    const sd = !isNaN(sw) ? (sw-ref>=0?'+':'')+(sw-ref).toFixed(1) : '  ---';
    const ld = !isNaN(lw) ? (lw-ref>=0?'+':'')+(lw-ref).toFixed(1) : '  ---';
    console.log(`  ${k.padEnd(8)} │ ${String(sn).padStart(7)} ${(isNaN(sw)?'  N/A':sw.toFixed(1)+'%').padStart(6)} │ ${String(ln).padStart(7)} ${(isNaN(lw)?'  N/A':lw.toFixed(1)+'%').padStart(6)} │ ${sd.padStart(7)} ${ld.padStart(7)}`);
  }

  // ── Tabla Average RSI ─────────────────────────────────────────────────────────
  console.log('\n  AVERAGE RSI 4h (últimas 4 barras 1h = 4h lookback) — SHORT vs LONG OOS WR:');
  const a4keys = Object.keys(avg4hBkts).sort((a,b)=>{ const n=(s:string)=>s==='<20'?0:s==='≥80'?81:parseInt(s); return n(a)-n(b); });
  console.log(`  ${'Bucket'.padEnd(8)} │ ${'SHORT N'.padStart(7)} ${'WR%'.padStart(6)} │ ${'LONG N'.padStart(7)} ${'WR%'.padStart(6)}`);
  for (const k of a4keys) {
    const bkt = avg4hBkts[k];
    const sn = bkt.short.oosN, ln = bkt.long.oosN;
    if (sn + ln < 3) continue;
    console.log(`  ${k.padEnd(8)} │ ${String(sn).padStart(7)} ${(bkt.short.oosN?oosWr(bkt.short)+'%':'  N/A').padStart(6)} │ ${String(ln).padStart(7)} ${(bkt.long.oosN?oosWr(bkt.long)+'%':'  N/A').padStart(6)}`);
  }

  console.log('\n  AVERAGE RSI 8h (últimas 8 barras 1h = 8h lookback) — SHORT vs LONG OOS WR:');
  const a8keys = Object.keys(avg8hBkts).sort((a,b)=>{ const n=(s:string)=>s==='<20'?0:s==='≥80'?81:parseInt(s); return n(a)-n(b); });
  console.log(`  ${'Bucket'.padEnd(8)} │ ${'SHORT N'.padStart(7)} ${'WR%'.padStart(6)} │ ${'LONG N'.padStart(7)} ${'WR%'.padStart(6)}`);
  for (const k of a8keys) {
    const bkt = avg8hBkts[k];
    const sn = bkt.short.oosN, ln = bkt.long.oosN;
    if (sn + ln < 3) continue;
    console.log(`  ${k.padEnd(8)} │ ${String(sn).padStart(7)} ${(bkt.short.oosN?oosWr(bkt.short)+'%':'  N/A').padStart(6)} │ ${String(ln).padStart(7)} ${(bkt.long.oosN?oosWr(bkt.long)+'%':'  N/A').padStart(6)}`);
  }

  // ── Slope ─────────────────────────────────────────────────────────────────────
  const sw = (b:Bucket) => b.oosN ? `${oosWr(b)}% (N=${b.oosN})` : 'N/A';
  console.log(`\n  RSI 1h SLOPE (Δ3 barras):  rising: ${sw(slopeBkts.rising)}  flat: ${sw(slopeBkts.flat)}  falling: ${sw(slopeBkts.falling)}`);

  return { symbol, ref };
}

(async () => {
  console.log('h131 — RSI 1h granular: curva WR × nivel × promedio × slope');
  console.log('IS: 2024-06-01 | OOS: 2024-12-01 → hoy\n');
  for (const sym of SYMBOLS) {
    await runSymbol(sym);
  }
  console.log('\n\nFIN h131');
})();
