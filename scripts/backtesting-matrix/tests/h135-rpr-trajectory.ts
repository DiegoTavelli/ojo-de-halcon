/**
 * h135 — RSI Percentile Rank Trajectory (cross-lookback pattern)
 *
 * Hipótesis (propuesta del trader): el patrón óptimo para SHORT no es que el RPR esté
 * en una zona específica, sino que tenga una TRAYECTORIA específica a través de escalas:
 *   - RPR(corto=20): alto → hay un pico temporal reciente
 *   - RPR(medio=100): intermedio → no estaba exhausto en medio plazo
 *   - RPR(largo=300): bajo → contexto bajista de largo plazo
 *
 * Fundamento (sección 76 MESA): RSI Range-Momentum (Hill 2018), Cardwell range shift (1999),
 * "MACD del RSI_PR" = spread RPR(corto) - RPR(largo). STT para timing, LTT para régimen.
 *
 * Scoring additive (no binario), umbral ≥2:
 *   +1 si RPR(20)  > 55           // pico temporal reciente
 *   +1 si RPR(100) in [40, 65]    // no exhausto en mediano plazo
 *   +1 si RPR(300) < 45           // contexto bajista de largo plazo
 *   +1 si spread(20-300) > 15     // MACD del RSI_PR confirma declinación
 *
 * También se testa el spread puro como variable continua.
 *
 * 3 símbolos: SOL, ETH, AVAX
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

// Tres lookbacks con roles diferenciados: timing, condición, contexto
const LB_SHORT  = 20;   // pico reciente
const LB_MID    = 100;  // condición de no-exhausto
const LB_LONG   = 300;  // contexto largo plazo

const H4 = 14_400_000;
const H1 =  3_600_000;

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
const oosWr = (b:Bucket) => b.oosN ? (b.oosTP+b.oosLOCK)/b.oosN*100 : NaN;
const isWr  = (b:Bucket) => b.n    ? (b.tp+b.lock)/b.n*100           : NaN;

// Scoring SHORT: +1 por condición cumplida
function trajectoryScore(
  rprShort: number, rprMid: number, rprLong: number,
  dir: 'SHORT'|'LONG'
): { score: number; flags: string[] } {
  const flags: string[] = [];
  let score = 0;

  if (dir === 'SHORT') {
    if (rprShort > 55)                   { score++; flags.push('peak'); }
    if (rprMid >= 40 && rprMid <= 65)    { score++; flags.push('mid_neutral'); }
    if (rprLong < 45)                    { score++; flags.push('long_bear'); }
    if ((rprShort - rprLong) > 15)       { score++; flags.push('spread_pos'); }
  } else {
    // LONG: espejo simétrico
    if (rprShort < 45)                   { score++; flags.push('trough'); }
    if (rprMid >= 35 && rprMid <= 60)    { score++; flags.push('mid_neutral'); }
    if (rprLong > 55)                    { score++; flags.push('long_bull'); }
    if ((rprLong - rprShort) > 15)       { score++; flags.push('spread_pos'); }
  }
  return { score, flags };
}

// Bucket por score (0-4), threshold (≥1, ≥2, ≥3, ≥4)
// También: spread puro en bins de 10pp (-30 a +100)
function spreadBin(spread: number): string {
  const lo = Math.floor(spread / 10) * 10;
  return `${lo}_${lo+10}`;
}

interface SymResult {
  symbol: string; ref: number;
  thr: Record<number, { short: Bucket; long: Bucket }>;
  score: Record<number, { short: Bucket; long: Bucket }>;
  spreadBins: Record<string, { short: Bucket; long: Bucket }>;
}

async function runSymbol(symbol: string): Promise<SymResult> {
  console.log(`\n${'═'.repeat(72)}\n ${symbol}\n${'═'.repeat(72)}`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  const closes1h = c1h.map(c => c.c);
  const rsi1h    = calcWilderRsi(closes1h);
  const rprS  = calcRsiPercentileRank(rsi1h, LB_SHORT);
  const rprM  = calcRsiPercentileRank(rsi1h, LB_MID);
  const rprL  = calcRsiPercentileRank(rsi1h, LB_LONG);

  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

  const base = nb();
  let busyBase = 0;

  // score exacto 0-4 × dir
  const scoreMap: Record<number, { short: Bucket; long: Bucket }> = {};
  for (let s = 0; s <= 4; s++) scoreMap[s] = { short: nb(), long: nb() };
  const busyScore: Record<number, number> = { 0:0, 1:0, 2:0, 3:0, 4:0 };

  // threshold ≥1, ≥2, ≥3, ≥4 × dir
  const thrMap: Record<number, { short: Bucket; long: Bucket }> = {};
  for (const t of [1,2,3,4]) thrMap[t] = { short: nb(), long: nb() };
  const busyThr: Record<number, number> = { 1:0, 2:0, 3:0, 4:0 };

  // spread (rprShort - rprLong) en bins de 10pp para SHORT
  const spreadMap: Record<string, { short: Bucket; long: Bucket }> = {};
  let busySpread = 0;

  for (const sig of signals) {
    if (!sig.anchorFired) continue;
    if (sig.mechanism==='CIMA' && (sig.effectiveDrop??0)<5) continue;
    if (sig.mechanism==='M1A'  && sig.obDistPct!==undefined && sig.obDistPct<0.5) continue;

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    const dir = sig.dir as 'SHORT'|'LONG';
    const oos = sig.ts >= OOS_FROM;
    const s1 = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir)
              + emaVote(ctx4h.ema4hDistPct, dir);
    if (s1 < 2) continue;

    const ts1h  = alignTo1h(sig.ts - H1);
    const idx1h = ts1hToIdx.get(ts1h);
    if (idx1h === undefined) continue;

    const rs = rprS[idx1h], rm = rprM[idx1h], rl = rprL[idx1h];
    if (isNaN(rs) || isNaN(rm) || isNaN(rl)) continue;

    const { score } = trajectoryScore(rs, rm, rl, dir);
    const spread = rs - rl;
    const sbin = spreadBin(spread);

    // cachear simulación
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

    // baseline
    if (sig.ts >= busyBase) {
      const r = await simulate();
      if (r) { busyBase = r.exitTs; add(base, r.outcome, oos); }
    }

    // score exacto
    if (sig.ts >= busyScore[score]) {
      const r = await simulate();
      if (r) {
        busyScore[score] = r.exitTs;
        add(scoreMap[score][dir === 'SHORT' ? 'short' : 'long'], r.outcome, oos);
      }
    }

    // thresholds
    for (const t of [1,2,3,4]) {
      if (score >= t && sig.ts >= busyThr[t]) {
        const r = await simulate();
        if (r) {
          busyThr[t] = r.exitTs;
          add(thrMap[t][dir === 'SHORT' ? 'short' : 'long'], r.outcome, oos);
        }
      }
    }

    // spread bins (solo SHORT para esta tabla)
    if (dir === 'SHORT' && sig.ts >= busySpread) {
      const r = await simulate();
      if (r) {
        busySpread = r.exitTs;
        if (!spreadMap[sbin]) spreadMap[sbin] = { short: nb(), long: nb() };
        add(spreadMap[sbin].short, r.outcome, oos);
      }
    }
  }

  const ref = oosWr(base);
  console.log(`\n  BASELINE S1: IS N=${base.n} WR=${isNaN(isWr(base))?'N/A':isWr(base).toFixed(1)+'%'}  │  OOS N=${base.oosN} WR=${isNaN(ref)?'N/A':ref.toFixed(1)+'%'}`);

  const fmt = (b: Bucket, r: number) => {
    const oos = oosWr(b), is_ = isWr(b);
    const d = !isNaN(oos) ? ((oos-r>=0?'+':'')+(oos-r).toFixed(1)+'pp') : '   ---';
    const ev = !isNaN(oos) ? (oos/100 * 1.5 - (1-oos/100)).toFixed(2) : ' ---';
    return `IS N=${String(b.n).padStart(4)} WR=${isNaN(is_)?'  N/A':is_.toFixed(1)+'%'}  │  OOS N=${String(b.oosN).padStart(4)} WR=${isNaN(oos)?'  N/A':oos.toFixed(1)+'%'}  ${d.padStart(8)}  EV=${ev}`;
  };

  console.log('\n  SCORE EXACTO — SHORT:');
  console.log('  (Condiciones: peak>55 | mid_neutral 40-65 | long_bear<45 | spread>15)');
  for (let s = 0; s <= 4; s++) console.log(`  score=${s}: ${fmt(scoreMap[s].short, ref)}`);

  console.log('\n  SCORE EXACTO — LONG:');
  for (let s = 0; s <= 4; s++) console.log(`  score=${s}: ${fmt(scoreMap[s].long, ref)}`);

  console.log('\n  THRESHOLD ≥X — SHORT:');
  for (const t of [1,2,3,4]) console.log(`  ≥${t}: ${fmt(thrMap[t].short, ref)}`);

  console.log('\n  THRESHOLD ≥X — LONG:');
  for (const t of [1,2,3,4]) console.log(`  ≥${t}: ${fmt(thrMap[t].long, ref)}`);

  // Spread bins para SHORT
  console.log('\n  SPREAD (RPR_short - RPR_long) — SHORT — bins 10pp:');
  const sbins = Object.keys(spreadMap)
    .sort((a, b) => parseInt(a) - parseInt(b));
  console.log(`  ${'Spread'.padEnd(10)} │ ${'OOS N'.padStart(6)} ${'WR%'.padStart(7)} ${'Δ'.padStart(8)}`);
  for (const sb of sbins) {
    const b = spreadMap[sb].short;
    if (b.oosN < 3) continue;
    const wr = oosWr(b);
    const d = !isNaN(wr) ? ((wr-ref>=0?'+':'')+(wr-ref).toFixed(1)+'pp') : '   ---';
    const star = !isNaN(wr) && wr > ref + 5 ? ' ◀' : '';
    console.log(`  ${sb.padEnd(10)} │ ${String(b.oosN).padStart(6)} ${(isNaN(wr)?'  N/A':wr.toFixed(1)+'%').padStart(7)} ${d.padStart(8)}${star}`);
  }

  return { symbol, ref, thr: thrMap, score: scoreMap, spreadBins: spreadMap };
}

(async () => {
  console.log('h135 — RSI PR Trajectory: cross-lookback pattern como S2');
  console.log(`Lookbacks: SHORT=${LB_SHORT}b | MID=${LB_MID}b | LONG=${LB_LONG}b`);
  console.log('Scoring: peak>55(+1) + mid_neutral 40-65(+1) + long_bear<45(+1) + spread>15(+1)');
  console.log('IS: 2024-06-01 | OOS: 2024-12-01 → hoy\n');

  const results: SymResult[] = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  // Tabla comparativa final
  console.log('\n\n' + '═'.repeat(80));
  console.log(' TABLA COMPARATIVA — SHORT threshold ≥X OOS WR');
  console.log('═'.repeat(80));
  const refs = { SOLUSDT: 0, ETHUSDT: 0, AVAXUSDT: 0 };
  for (const r of results) refs[r.symbol as keyof typeof refs] = r.ref;

  console.log(`  ${''.padEnd(8)} │ ${'SOL'.padStart(20)} │ ${'ETH'.padStart(20)} │ ${'AVAX'.padStart(20)}`);
  console.log(`  ${'─'.repeat(8)}─┼─${'─'.repeat(20)}─┼─${'─'.repeat(20)}─┼─${'─'.repeat(20)}`);
  const baseRow = results.map(r => `${r.ref.toFixed(1)}%`.padStart(20));
  console.log(`  ${'baseline'.padEnd(8)} │ ${baseRow.join(' │ ')}`);

  for (const t of [1,2,3,4]) {
    const row = results.map(r => {
      const b = r.thr[t].short;
      const wr = oosWr(b);
      const ref = r.ref;
      if (isNaN(wr) || b.oosN < 5) return '   N/A (insuf.)'.padStart(20);
      const d = (wr-ref>=0?'+':'')+(wr-ref).toFixed(1)+'pp';
      const star = wr > ref + 5 ? '◀' : ' ';
      return `${wr.toFixed(1)}% ${d} N=${b.oosN} ${star}`.padStart(20);
    });
    console.log(`  ${'≥'+t+' SHORT'.padEnd(8)} │ ${row.join(' │ ')}`);
  }

  console.log('\n\n' + '═'.repeat(80));
  console.log(' TABLA COMPARATIVA — LONG threshold ≥X OOS WR');
  console.log('═'.repeat(80));
  console.log(`  ${''.padEnd(8)} │ ${'SOL'.padStart(20)} │ ${'ETH'.padStart(20)} │ ${'AVAX'.padStart(20)}`);
  console.log(`  ${'─'.repeat(8)}─┼─${'─'.repeat(20)}─┼─${'─'.repeat(20)}─┼─${'─'.repeat(20)}`);
  console.log(`  ${'baseline'.padEnd(8)} │ ${baseRow.join(' │ ')}`);
  for (const t of [1,2,3,4]) {
    const row = results.map(r => {
      const b = r.thr[t].long;
      const wr = oosWr(b);
      const ref = r.ref;
      if (isNaN(wr) || b.oosN < 5) return '   N/A (insuf.)'.padStart(20);
      const d = (wr-ref>=0?'+':'')+(wr-ref).toFixed(1)+'pp';
      const star = wr > ref + 5 ? '◀' : ' ';
      return `${wr.toFixed(1)}% ${d} N=${b.oosN} ${star}`.padStart(20);
    });
    console.log(`  ${'≥'+t+' LONG'.padEnd(8)} │ ${row.join(' │ ')}`);
  }

  console.log('\nFIN h135');
})();
