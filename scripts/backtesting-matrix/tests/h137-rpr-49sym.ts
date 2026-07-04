/**
 * h137 — RPR 1D agregado: 49 símbolos × 3 lookbacks
 *
 * Lookbacks:
 *   RPR(24b)  = 1 día   = 1 rotación del contexto 4h
 *   RPR(120b) = 1 semana
 *   RPR(500b) = ~3 semanas (swing)
 *
 * Análisis: solo 1D, bins 10pp, SHORT y LONG separados.
 * Output agregado: por cada lookback × bin →
 *   - N total (suma de los 49 símbolos)
 *   - WR promedio ponderado por N
 *   - Cuántos símbolos muestran +5pp sobre su baseline (consistencia)
 *
 * Objetivo: encontrar cualquier zona consistente en cualquiera de los 3 lookbacks.
 * Cache: los meses descargados no se re-descargan. Solo baja lo que falta.
 *
 * IS: 2024-06-01 | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcWilderRsi, calcRsiPercentileRank } from '../framework/indicators/index';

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

const LB_DAY   = 24;
const LB_WEEK  = 120;
const LB_SWING = 500;
const LOOKBACKS = [LB_DAY, LB_WEEK, LB_SWING] as const;
const LB_LABEL: Record<number, string> = {
  24:  '1d (24b)',
  120: '1w (120b)',
  500: '~3w (500b)',
};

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
const nb = (): Bucket => ({ n:0,tp:0,sl:0,lock:0,oosN:0,oosTP:0,oosSL:0,oosLOCK:0 });
function add(b: Bucket, outcome: string, oos: boolean) {
  b.n++; if (oos) b.oosN++;
  if (outcome==='TP')   { b.tp++;   if (oos) b.oosTP++;   }
  if (outcome==='SL')   { b.sl++;   if (oos) b.oosSL++;   }
  if (outcome==='LOCK') { b.lock++; if (oos) b.oosLOCK++; }
}
const oosWr = (b: Bucket) => b.oosN ? (b.oosTP+b.oosLOCK)/b.oosN*100 : NaN;

function bin10(pr: number): number { return Math.floor(pr / 10) * 10; }

// Resultado por símbolo: baseline + bins por lookback
interface SymData {
  symbol: string;
  refShort: number;
  refLong: number;
  // [lb][bin10] → {short, long}
  bins: Record<number, Record<number, { short: Bucket; long: Bucket }>>;
}

async function runSymbol(symbol: string): Promise<SymData | null> {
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

    const rprArrays: Record<number, number[]> = {};
    for (const lb of LOOKBACKS) rprArrays[lb] = calcRsiPercentileRank(rsi1h, lb);

    const ts1hToIdx = new Map<number, number>();
    c1h.forEach((c, i) => ts1hToIdx.set(c.ts, i));

    const baseShort = nb(), baseLong = nb();
    let busyBase = 0;

    // bins[lb][bin] → {short, long}
    const bins: SymData['bins'] = {};
    const busy: Record<number, number> = {};
    for (const lb of LOOKBACKS) {
      bins[lb] = {};
      busy[lb] = 0;
    }
    const getCell = (lb: number, b: number) => {
      if (!bins[lb][b]) bins[lb][b] = { short: nb(), long: nb() };
      return bins[lb][b];
    };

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
        if (r) { busyBase = r.exitTs; add(dir==='SHORT'?baseShort:baseLong, r.outcome, oos); }
      }

      // por lookback
      for (const lb of LOOKBACKS) {
        const pr = rprArrays[lb][idx1h];
        if (isNaN(pr)) continue;
        if (sig.ts >= busy[lb]) {
          const r = await simulate();
          if (r) {
            busy[lb] = r.exitTs;
            const cell = getCell(lb, bin10(pr));
            add(cell[dir==='SHORT'?'short':'long'], r.outcome, oos);
          }
        }
      }
    }

    return {
      symbol,
      refShort: oosWr(baseShort),
      refLong:  oosWr(baseLong),
      bins,
    };
  } catch (e) {
    console.error(`  ERROR ${symbol}: ${e}`);
    return null;
  }
}

// ─── Agrupación: por lookback × bin, acumular across 49 símbolos ──────────────

interface AggBin {
  // suma ponderada de WR (para calcular WR promedio)
  shortN: number; shortTP: number; shortTotal: number;
  longN: number;  longTP: number;  longTotal: number;
  // cuántos símbolos tienen +5pp sobre su baseline
  shortHot: number; longHot: number;
  // cuántos símbolos tienen N≥5 en este bin
  shortSyms: number; longSyms: number;
}
const newAgg = (): AggBin => ({ shortN:0,shortTP:0,shortTotal:0,longN:0,longTP:0,longTotal:0,shortHot:0,longHot:0,shortSyms:0,longSyms:0 });

function printAgg(
  label: string,
  agg: Record<number, AggBin>,
  globalRefShort: number,
  globalRefLong: number,
  totalSyms: number
) {
  console.log(`\n${'═'.repeat(80)}`);
  console.log(` Lookback: ${label}   (global baseline SHORT=${globalRefShort.toFixed(1)}% LONG=${globalRefLong.toFixed(1)}%)`);
  console.log(`${'═'.repeat(80)}`);
  console.log(`  ${'Bin'.padEnd(7)} │ ${'SHORT'.padStart(6)} ${'Δ'.padStart(7)} ${'N'.padStart(5)} ${'Syms+5'.padStart(7)} │ ${'LONG'.padStart(6)} ${'Δ'.padStart(7)} ${'N'.padStart(5)} ${'Syms+5'.padStart(7)}`);
  console.log(`  ${'─'.repeat(7)}─┼─${'─'.repeat(30)}─┼─${'─'.repeat(30)}`);

  const bins = Object.keys(agg).map(Number).sort((a,b)=>a-b);
  for (const b of bins) {
    const ag = agg[b];
    const sw = ag.shortTotal ? ag.shortTP/ag.shortTotal*100 : NaN;
    const lw = ag.longTotal  ? ag.longTP/ag.longTotal*100   : NaN;
    const sd = !isNaN(sw) ? ((sw-globalRefShort>=0?'+':'')+(sw-globalRefShort).toFixed(1)+'pp') : '    ---';
    const ld = !isNaN(lw) ? ((lw-globalRefLong>=0?'+':'')+(lw-globalRefLong).toFixed(1)+'pp')   : '    ---';
    const starS = !isNaN(sw) && sw > globalRefShort+5 ? ' ◀' : '';
    const starL = !isNaN(lw) && lw > globalRefLong+5  ? ' ◀' : '';
    const sSyms = `${ag.shortHot}/${ag.shortSyms}`;
    const lSyms = `${ag.longHot}/${ag.longSyms}`;
    console.log(
      `  p${String(b).padStart(2)}-${String(b+10).padStart(3)}  │ ` +
      `${(isNaN(sw)?'  N/A':sw.toFixed(1)+'%').padStart(6)} ${sd.padStart(7)} ${String(ag.shortN).padStart(5)} ${sSyms.padStart(7)}${starS.padEnd(3)} │ ` +
      `${(isNaN(lw)?'  N/A':lw.toFixed(1)+'%').padStart(6)} ${ld.padStart(7)} ${String(ag.longN).padStart(5)} ${lSyms.padStart(7)}${starL}`
    );
  }
  console.log(`  Columnas: WR ponderado | Δ vs baseline | N total | Syms con +5pp / syms con N≥5`);
}

(async () => {
  console.log('h137 — RPR 1D: 49 símbolos × 3 lookbacks (24b / 120b / 500b)');
  console.log('IS: 2024-06-01 | OOS: 2024-12-01 → hoy\n');

  // Estructura de acumulación: [lb][bin] → AggBin
  const agg: Record<number, Record<number, AggBin>> = {};
  for (const lb of LOOKBACKS) agg[lb] = {};
  const getAgg = (lb: number, b: number) => {
    if (!agg[lb][b]) agg[lb][b] = newAgg();
    return agg[lb][b];
  };

  // Acumular baseline global
  let globalShortN = 0, globalShortTP = 0;
  let globalLongN  = 0, globalLongTP  = 0;

  let done = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`  [${++done}/${SYMBOLS.length}] ${sym}... `);
    const data = await runSymbol(sym);
    if (!data || isNaN(data.refShort)) { console.log('skip'); continue; }
    console.log(`SHORT=${data.refShort.toFixed(1)}% LONG=${data.refLong.toFixed(1)}%`);

    // Acumular en agg
    for (const lb of LOOKBACKS) {
      for (const [binStr, cell] of Object.entries(data.bins[lb])) {
        const b = Number(binStr);
        const ag = getAgg(lb, b);
        const sw = oosWr(cell.short), lw = oosWr(cell.long);

        if (cell.short.oosN >= 5) {
          ag.shortN     += cell.short.oosN;
          ag.shortTP    += cell.short.oosTP + cell.short.oosLOCK;
          ag.shortTotal += cell.short.oosN;
          ag.shortSyms++;
          if (!isNaN(sw) && sw > data.refShort + 5) ag.shortHot++;
        }
        if (cell.long.oosN >= 5) {
          ag.longN     += cell.long.oosN;
          ag.longTP    += cell.long.oosTP + cell.long.oosLOCK;
          ag.longTotal += cell.long.oosN;
          ag.longSyms++;
          if (!isNaN(lw) && lw > data.refLong + 5) ag.longHot++;
        }
      }
    }

    // baseline global (usando refShort/refLong como proxy ponderado)
    // estimamos N aprox del baseline como suma de todos los bins
    const shortNApprox = Object.values(data.bins[LB_WEEK]).reduce((s,c)=>s+c.short.oosN,0);
    const longNApprox  = Object.values(data.bins[LB_WEEK]).reduce((s,c)=>s+c.long.oosN,0);
    if (shortNApprox > 0) {
      globalShortTP += data.refShort / 100 * shortNApprox;
      globalShortN  += shortNApprox;
    }
    if (longNApprox > 0) {
      globalLongTP  += data.refLong / 100 * longNApprox;
      globalLongN   += longNApprox;
    }
  }

  const globalRefShort = globalShortN ? globalShortTP/globalShortN*100 : 70;
  const globalRefLong  = globalLongN  ? globalLongTP/globalLongN*100   : 70;

  console.log(`\nBaseline global ponderado: SHORT=${globalRefShort.toFixed(1)}% LONG=${globalRefLong.toFixed(1)}% (N=${globalShortN}+${globalLongN})`);

  for (const lb of LOOKBACKS) {
    printAgg(LB_LABEL[lb], agg[lb], globalRefShort, globalRefLong, SYMBOLS.length);
  }

  // Resumen final: zonas con Syms+5 ≥ 10 en cualquier lookback
  console.log('\n\n' + '═'.repeat(80));
  console.log(' RESUMEN — zonas con +5pp en ≥10 símbolos (SHORT)');
  console.log('═'.repeat(80));
  let found = false;
  for (const lb of LOOKBACKS) {
    for (const [binStr, ag] of Object.entries(agg[lb])) {
      const b = Number(binStr);
      if (ag.shortHot >= 10 && ag.shortSyms >= 15) {
        const wr = ag.shortTotal ? ag.shortTP/ag.shortTotal*100 : NaN;
        console.log(`  RPR(${LB_LABEL[lb]}) p${b}-${b+10}: WR=${wr.toFixed(1)}% N=${ag.shortN} — ${ag.shortHot}/${ag.shortSyms} símbolos con +5pp`);
        found = true;
      }
    }
  }
  if (!found) {
    console.log('  Ninguna zona con +5pp en ≥10 símbolos.');
    console.log('  Zonas más consistentes (SHORT, top 5 por shortHot/shortSyms):');
    const candidates: Array<{ lb:number; bin:number; hot:number; syms:number; wr:number }> = [];
    for (const lb of LOOKBACKS) {
      for (const [binStr, ag] of Object.entries(agg[lb])) {
        const b = Number(binStr);
        const wr = ag.shortTotal ? ag.shortTP/ag.shortTotal*100 : NaN;
        if (ag.shortSyms >= 10 && !isNaN(wr)) candidates.push({ lb, bin: b, hot: ag.shortHot, syms: ag.shortSyms, wr });
      }
    }
    candidates.sort((a,b) => b.hot - a.hot || b.wr - a.wr);
    for (const c of candidates.slice(0, 5)) {
      console.log(`  RPR(${LB_LABEL[c.lb]}) p${c.bin}-${c.bin+10}: WR=${c.wr.toFixed(1)}% N=${agg[c.lb][c.bin].shortN} — ${c.hot}/${c.syms} símbolos con +5pp`);
    }
  }

  console.log('\nFIN h137');
})();
