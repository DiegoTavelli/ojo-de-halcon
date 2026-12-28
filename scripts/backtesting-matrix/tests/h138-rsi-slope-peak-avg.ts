/**
 * h138 — RSI 1h: slope, distancia desde pico reciente, y RSI promedio
 *
 * Tres instrumentos calculados directo del array rsi1h, sin cambios al framework:
 *
 *   Métrica A — Slope (pendiente): rsi[i] - rsi[i - SLOPE_BARS]
 *     Mide si el RSI 1h viene bajando o subiendo antes de la señal.
 *     Para SHORT esperamos slope negativo (RSI ya cediendo).
 *     Bins: cada 5pp de pendiente, rango -30 a +30.
 *
 *   Métrica B — Peak distance: max(rsi[i-PEAK_BARS..i]) - rsi[i]
 *     Mide cuánto cayó el RSI desde su máximo reciente.
 *     Para SHORT esperamos distancia grande (RSI ya entregó parte del camino).
 *     Bins: cada 5pp, rango 0 a 40.
 *
 *   Métrica C — Average RSI: mean(rsi[i-AVG_BARS..i])
 *     Mide el RSI promedio reciente — más robusto al ruido de una sola barra.
 *     Para SHORT esperamos promedio alto (venía de zona elevada).
 *     Bins: cada 10pp, rango 0-100.
 *
 * Lookback elegidos con lógica temporal del sistema:
 *   SLOPE_BARS = 5  → pendiente de las últimas 5h (~1 sesión)
 *   PEAK_BARS  = 12 → pico de las últimas 12h (~medio día)
 *   AVG_BARS   = 20 → promedio de las últimas 20h (~1 día)
 *
 * 49 símbolos, agregado igual que h137.
 * IS: 2024-06-01 | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcWilderRsi } from '../framework/indicators/index';

const SYMBOLS = [
  '1000PEPEUSDT','AAVEUSDT','ADAUSDT','ALGOUSDT','APTUSDT','ARBUSDT','ATOMUSDT',
  'AVAXUSDT','AXSUSDT','BCHUSDT','BNBUSDT','COMPUSDT','CRVUSDT','DASHUSDT',
  'DOGEUSDT','DOTUSDT','EGLDUSDT','ENAUSDT','ETCUSDT','ETHUSDT','FETUSDT',
  'FILUSDT','GRTUSDT','INJUSDT','JUPUSDT','KSMUSDT','LDOUSDT','LINKUSDT',
  'LTCUSDT','MANAUSDT','NEARUSDT','OPUSDT','PENDLEUSDT','RENDERUSDT','RUNEUSDT',
  'SANDUSDT','SEIUSDT','SOLUSDT','STRKUSDT','SUIUSDT','SUSHIUSDT','TIAUSDT',
  'UNIUSDT','VETUSDT','WIFUSDT','WLDUSDT','XMRUSDT','XRPUSDT','ZECUSDT',
];

const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);

const SLOPE_BARS = 5;   // últimas 5h
const PEAK_BARS  = 12;  // pico de las últimas 12h
const AVG_BARS   = 20;  // promedio de las últimas 20h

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

// ── Cálculo de las 3 métricas sobre el array RSI ──────────────────────────────

function calcSlope(rsi: number[], i: number): number {
  if (i < SLOPE_BARS) return NaN;
  return rsi[i] - rsi[i - SLOPE_BARS];
}

function calcPeakDist(rsi: number[], i: number): number {
  if (i < PEAK_BARS) return NaN;
  let peak = -Infinity;
  for (let j = i - PEAK_BARS; j <= i; j++) {
    if (!isNaN(rsi[j]) && rsi[j] > peak) peak = rsi[j];
  }
  return peak - rsi[i]; // distancia desde el pico (≥0)
}

function calcAvgRsi(rsi: number[], i: number): number {
  if (i < AVG_BARS) return NaN;
  let sum = 0, count = 0;
  for (let j = i - AVG_BARS + 1; j <= i; j++) {
    if (!isNaN(rsi[j])) { sum += rsi[j]; count++; }
  }
  return count > 0 ? sum / count : NaN;
}

// Bins
function slopeBin(s: number): number { return Math.floor(s / 5) * 5; }  // cada 5pp
function peakBin(d: number): number  { return Math.floor(d / 5) * 5; }  // cada 5pp
function avgBin(a: number): number   { return Math.floor(a / 10) * 10; } // cada 10pp

// ── Estructuras ───────────────────────────────────────────────────────────────

interface Bucket { oosN:number; oosTP:number; oosLOCK:number; }
const nb = (): Bucket => ({ oosN:0, oosTP:0, oosLOCK:0 });
function add(b: Bucket, outcome: string, oos: boolean) {
  if (!oos) return;
  b.oosN++;
  if (outcome==='TP')   b.oosTP++;
  if (outcome==='LOCK') b.oosLOCK++;
}
const oosWr = (b: Bucket) => b.oosN ? (b.oosTP+b.oosLOCK)/b.oosN*100 : NaN;

interface AggBin {
  shortN: number; shortWin: number;
  longN:  number; longWin:  number;
  shortHot: number; shortSyms: number;
  longHot:  number; longSyms:  number;
}
const newAgg = (): AggBin => ({ shortN:0,shortWin:0,longN:0,longWin:0,shortHot:0,shortSyms:0,longHot:0,longSyms:0 });

interface MetricAgg { [bin: number]: AggBin }

function getAgg(map: MetricAgg, bin: number): AggBin {
  if (!map[bin]) map[bin] = newAgg();
  return map[bin];
}

// ── Por símbolo ────────────────────────────────────────────────────────────────

async function runSymbol(
  symbol: string,
  aggSlope: MetricAgg,
  aggPeak:  MetricAgg,
  aggAvg:   MetricAgg,
  globalRef: { shortN:number; shortWin:number; longN:number; longWin:number }
): Promise<{ refShort: number; refLong: number } | null> {
  try {
    const [c4h, c1h, c15m, c1m] = await Promise.all([
      fetchCandles(symbol, '4h',  FROM, TO, true),
      fetchCandles(symbol, '1h',  FROM, TO, true),
      fetchCandles(symbol, '15m', FROM, TO, true),
      fetch1mWindow(symbol, FROM, TO),
    ]);

    const map4h   = build4hContextMap(c4h);
    const map1h   = build1hContextMap(c1h);
    const signals = scanSignals(c15m, map4h, map1h);

    const closes1h = c1h.map(c => c.c);
    const rsi1h    = calcWilderRsi(closes1h);

    const ts1hToIdx = new Map<number, number>();
    c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

    // Buckets locales por símbolo (para calcular hot count)
    const locSlope: Record<number, { short: Bucket; long: Bucket }> = {};
    const locPeak:  Record<number, { short: Bucket; long: Bucket }> = {};
    const locAvg:   Record<number, { short: Bucket; long: Bucket }> = {};
    const getLocal = (map: typeof locSlope, b: number) => {
      if (!map[b]) map[b] = { short: nb(), long: nb() };
      return map[b];
    };

    const baseShort = nb(), baseLong = nb();
    let busyBase = 0, busySlope = 0, busyPeak = 0, busyAvg = 0;

    for (const sig of signals) {
      if (!sig.anchorFired) continue;
      if (sig.mechanism==='CIMA' && (sig.effectiveDrop??0)<5) continue;
      if (sig.mechanism==='M1A'  && sig.obDistPct!==undefined && sig.obDistPct<0.5) continue;

      const ctx4h = map4h.get(alignTo4h(sig.ts));
      if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

      const dir = sig.dir as 'SHORT'|'LONG';
      const oos = sig.ts >= OOS_FROM;
      const s1  = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir)
                + emaVote(ctx4h.ema4hDistPct, dir);
      if (s1 < 2) continue;

      const ts1h  = alignTo1h(sig.ts - H1);
      const idx1h = ts1hToIdx.get(ts1h);
      if (idx1h === undefined) continue;

      const slope   = calcSlope(rsi1h, idx1h);
      const peakD   = calcPeakDist(rsi1h, idx1h);
      const avgRsi  = calcAvgRsi(rsi1h, idx1h);
      if (isNaN(slope) || isNaN(peakD) || isNaN(avgRsi)) continue;

      const sb = slopeBin(slope);
      const pb = peakBin(peakD);
      const ab = avgBin(avgRsi);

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

      if (sig.ts >= busyBase) {
        const r = await simulate();
        if (r) { busyBase = r.exitTs; add(dir==='SHORT'?baseShort:baseLong, r.outcome, oos); }
      }
      if (sig.ts >= busySlope) {
        const r = await simulate();
        if (r) { busySlope = r.exitTs; add(getLocal(locSlope, sb)[dir==='SHORT'?'short':'long'], r.outcome, oos); }
      }
      if (sig.ts >= busyPeak) {
        const r = await simulate();
        if (r) { busyPeak = r.exitTs; add(getLocal(locPeak, pb)[dir==='SHORT'?'short':'long'], r.outcome, oos); }
      }
      if (sig.ts >= busyAvg) {
        const r = await simulate();
        if (r) { busyAvg = r.exitTs; add(getLocal(locAvg, ab)[dir==='SHORT'?'short':'long'], r.outcome, oos); }
      }
    }

    const refS = oosWr(baseShort), refL = oosWr(baseLong);
    if (isNaN(refS)) return null;

    // Acumular en global ref
    globalRef.shortN   += baseShort.oosN;
    globalRef.shortWin += baseShort.oosTP + baseShort.oosLOCK;
    globalRef.longN    += baseLong.oosN;
    globalRef.longWin  += baseLong.oosTP + baseLong.oosLOCK;

    // Acumular métricas locales → agg global
    const accum = (
      loc: typeof locSlope,
      agg: MetricAgg,
      refShort: number,
      refLong: number
    ) => {
      for (const [binStr, cell] of Object.entries(loc)) {
        const b = Number(binStr);
        const ag = getAgg(agg, b);
        const sw = oosWr(cell.short), lw = oosWr(cell.long);
        if (cell.short.oosN >= 5) {
          ag.shortN   += cell.short.oosN;
          ag.shortWin += cell.short.oosTP + cell.short.oosLOCK;
          ag.shortSyms++;
          if (!isNaN(sw) && sw > refShort + 5) ag.shortHot++;
        }
        if (cell.long.oosN >= 5) {
          ag.longN   += cell.long.oosN;
          ag.longWin += cell.long.oosTP + cell.long.oosLOCK;
          ag.longSyms++;
          if (!isNaN(lw) && lw > refLong + 5) ag.longHot++;
        }
      }
    };

    accum(locSlope, aggSlope, refS, refL);
    accum(locPeak,  aggPeak,  refS, refL);
    accum(locAvg,   aggAvg,   refS, refL);

    return { refShort: refS, refLong: refL };
  } catch (e) {
    console.error(`  ERROR ${symbol}: ${e}`);
    return null;
  }
}

// ── Output ────────────────────────────────────────────────────────────────────

function printAgg(
  label: string,
  agg: MetricAgg,
  refS: number,
  refL: number,
  binLabel: (b: number) => string
) {
  console.log(`\n${'═'.repeat(80)}`);
  console.log(` ${label}   (baseline SHORT=${refS.toFixed(1)}% LONG=${refL.toFixed(1)}%)`);
  console.log(`${'═'.repeat(80)}`);
  console.log(`  ${'Bin'.padEnd(10)} │ ${'SHORT'.padStart(6)} ${'Δ'.padStart(7)} ${'N'.padStart(5)} ${'S+5'.padStart(8)} │ ${'LONG'.padStart(6)} ${'Δ'.padStart(7)} ${'N'.padStart(5)} ${'S+5'.padStart(8)}`);
  console.log(`  ${'─'.repeat(10)}─┼─${'─'.repeat(31)}─┼─${'─'.repeat(31)}`);

  const bins = Object.keys(agg).map(Number).sort((a,b) => a-b);
  for (const b of bins) {
    const ag = agg[b];
    const sw = ag.shortN ? ag.shortWin/ag.shortN*100 : NaN;
    const lw = ag.longN  ? ag.longWin/ag.longN*100   : NaN;
    const sd = !isNaN(sw) ? (sw-refS>=0?'+':'')+(sw-refS).toFixed(1)+'pp' : '    ---';
    const ld = !isNaN(lw) ? (lw-refL>=0?'+':'')+(lw-refL).toFixed(1)+'pp' : '    ---';
    const starS = !isNaN(sw) && sw > refS+5 ? ' ◀' : '';
    const starL = !isNaN(lw) && lw > refL+5 ? ' ◀' : '';
    console.log(
      `  ${binLabel(b).padEnd(10)} │ ` +
      `${(isNaN(sw)?'  N/A':sw.toFixed(1)+'%').padStart(6)} ${sd.padStart(7)} ${String(ag.shortN).padStart(5)} ${(ag.shortHot+'/'+ag.shortSyms).padStart(8)}${starS.padEnd(3)} │ ` +
      `${(isNaN(lw)?'  N/A':lw.toFixed(1)+'%').padStart(6)} ${ld.padStart(7)} ${String(ag.longN).padStart(5)} ${(ag.longHot+'/'+ag.longSyms).padStart(8)}${starL}`
    );
  }
}

(async () => {
  console.log('h138 — RSI 1h: slope(5b) + peak_dist(12b) + avg_rsi(20b) × 49 símbolos');
  console.log(`Slope: Δ${SLOPE_BARS}h | Peak dist: max${PEAK_BARS}h | Avg RSI: mean${AVG_BARS}h`);
  console.log('IS: 2024-06-01 | OOS: 2024-12-01 → hoy\n');

  const aggSlope: MetricAgg = {};
  const aggPeak:  MetricAgg = {};
  const aggAvg:   MetricAgg = {};
  const globalRef = { shortN:0, shortWin:0, longN:0, longWin:0 };

  let done = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`  [${++done}/${SYMBOLS.length}] ${sym}... `);
    const r = await runSymbol(sym, aggSlope, aggPeak, aggAvg, globalRef);
    if (!r) { console.log('skip'); continue; }
    console.log(`SHORT=${r.refShort.toFixed(1)}% LONG=${r.refLong.toFixed(1)}%`);
  }

  const refS = globalRef.shortN ? globalRef.shortWin/globalRef.shortN*100 : 68;
  const refL = globalRef.longN  ? globalRef.longWin/globalRef.longN*100   : 65;
  console.log(`\nBaseline global: SHORT=${refS.toFixed(1)}% LONG=${refL.toFixed(1)}% (N=${globalRef.shortN}+${globalRef.longN})`);

  printAgg(
    `Métrica A — Slope RSI 1h (Δ${SLOPE_BARS} barras), bins 5pp`,
    aggSlope, refS, refL,
    b => `${b>=0?'+':''}${b}→${b>=0?'+':''}${b+5}`
  );

  printAgg(
    `Métrica B — Distancia desde pico reciente (max ${PEAK_BARS}h), bins 5pp`,
    aggPeak, refS, refL,
    b => `dist ${b}-${b+5}`
  );

  printAgg(
    `Métrica C — RSI promedio (${AVG_BARS}h), bins 10pp`,
    aggAvg, refS, refL,
    b => `avg ${b}-${b+10}`
  );

  // Resumen: zonas con shortHot ≥ 10 en cualquier métrica
  console.log('\n\n' + '═'.repeat(80));
  console.log(' RESUMEN — zonas SHORT con +5pp en ≥10 símbolos');
  console.log('═'.repeat(80));
  const candidates: Array<{ metric:string; bin:number; wr:number; n:number; hot:number; syms:number }> = [];
  const check = (agg: MetricAgg, metric: string, binLbl: (b:number)=>string) => {
    for (const [bStr, ag] of Object.entries(agg)) {
      const b = Number(bStr);
      const wr = ag.shortN ? ag.shortWin/ag.shortN*100 : NaN;
      if (ag.shortSyms >= 10 && !isNaN(wr)) candidates.push({ metric: `${metric} ${binLbl(b)}`, bin:b, wr, n:ag.shortN, hot:ag.shortHot, syms:ag.shortSyms });
    }
  };
  check(aggSlope, 'Slope', b => `${b>=0?'+':''}${b}→${b>=0?'+':''}${b+5}`);
  check(aggPeak,  'PeakDist', b => `dist ${b}-${b+5}`);
  check(aggAvg,   'AvgRSI', b => `avg ${b}-${b+10}`);
  candidates.sort((a,b) => b.hot - a.hot || b.wr - a.wr);
  if (candidates.length === 0) { console.log('  Ninguna.'); }
  else for (const c of candidates.slice(0, 10)) {
    const d = c.wr - refS;
    console.log(`  ${c.metric.padEnd(25)}: WR=${c.wr.toFixed(1)}% (${d>=0?'+':''}${d.toFixed(1)}pp) N=${c.n} — ${c.hot}/${c.syms} syms`);
  }

  console.log('\n' + '═'.repeat(80));
  console.log(' RESUMEN — zonas LONG con +5pp en ≥10 símbolos');
  console.log('═'.repeat(80));
  const candL: typeof candidates = [];
  const checkL = (agg: MetricAgg, metric: string, binLbl: (b:number)=>string) => {
    for (const [bStr, ag] of Object.entries(agg)) {
      const b = Number(bStr);
      const wr = ag.longN ? ag.longWin/ag.longN*100 : NaN;
      if (ag.longSyms >= 10 && !isNaN(wr)) candL.push({ metric: `${metric} ${binLbl(b)}`, bin:b, wr, n:ag.longN, hot:ag.longHot, syms:ag.longSyms });
    }
  };
  checkL(aggSlope, 'Slope', b => `${b>=0?'+':''}${b}→${b>=0?'+':''}${b+5}`);
  checkL(aggPeak,  'PeakDist', b => `dist ${b}-${b+5}`);
  checkL(aggAvg,   'AvgRSI', b => `avg ${b}-${b+10}`);
  candL.sort((a,b) => b.hot - a.hot || b.wr - a.wr);
  if (candL.length === 0) { console.log('  Ninguna.'); }
  else for (const c of candL.slice(0, 10)) {
    const d = c.wr - refL;
    console.log(`  ${c.metric.padEnd(25)}: WR=${c.wr.toFixed(1)}% (${d>=0?'+':''}${d.toFixed(1)}pp) N=${c.n} — ${c.hot}/${c.syms} syms`);
  }

  console.log('\nFIN h138');
})();
