/**
 * tests/h120a-adx4h-standalone.ts
 *
 * ADX 4h como indicador standalone — mismo protocolo que MACD (h114-h116) y EMA (h118a).
 * Primero entender el indicador solo antes de combinarlo.
 *
 * Hipótesis: ADX mide FUERZA de tendencia (no dirección).
 *   - ADX alto + DI alineado con trade → estructura de tendencia fuerte → mejor edge
 *   - ADX bajo → mercado sin dirección → señal más ruidosa
 *
 * Dimensiones:
 *   A) Nivel ADX en buckets: <15, 15-20, 20-25, 25-30, 30-40, >40
 *   B) Alineamiento DI: DI+ > DI- para LONG, DI- > DI+ para SHORT
 *   C) Cruce: nivel ADX × alineamiento DI
 *   D) Cruce: ADX × MACD voto (¿ADX modula el voto MACD?)
 *
 * Símbolos: ETHUSDT, SOLUSDT, AVAXUSDT — 3 símbolos para generalización
 *
 * Baseline h119:
 *   ETH SHORT voto≥1: WR=65.7% | ETH LONG voto≥1: WR=66.1%
 *   Score MACD+EMA ≥2: SHORT 67.6% | LONG 67.9%
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { Candle } from '../framework/indicators/index';

// ── ADX + DI calculado sobre velas 4h (no disponible en context-builder 4h) ──
// calcAdx del framework solo retorna ADX, no DI+/DI- — los computamos inline.
interface Adx4hBar { ts: number; adx: number; diPlus: number; diMinus: number; }

function calcAdx4h(candles: Candle[], period = 14): Map<number, Adx4hBar> {
  const n   = candles.length;
  const tr  = new Array<number>(n).fill(0);
  const pdm = new Array<number>(n).fill(0);
  const ndm = new Array<number>(n).fill(0);

  for (let i = 1; i < n; i++) {
    const c = candles[i], p = candles[i - 1];
    tr[i]  = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
    const up   = c.h - p.h;
    const down = p.l - c.l;
    pdm[i] = (up > down && up > 0) ? up : 0;
    ndm[i] = (down > up && down > 0) ? down : 0;
  }

  let tr14 = tr.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let pd14 = pdm.slice(1, period + 1).reduce((a, b) => a + b, 0);
  let nd14 = ndm.slice(1, period + 1).reduce((a, b) => a + b, 0);

  const map = new Map<number, Adx4hBar>();
  const dxArr: number[] = [];
  const diPArr: number[] = [];
  const diNArr: number[] = [];

  const offset = period + 1;
  for (let i = offset; i < n; i++) {
    tr14 = tr14 - tr14 / period + tr[i];
    pd14 = pd14 - pd14 / period + pdm[i];
    nd14 = nd14 - nd14 / period + ndm[i];
    const diP = tr14 > 0 ? 100 * pd14 / tr14 : 0;
    const diN = tr14 > 0 ? 100 * nd14 / tr14 : 0;
    diPArr.push(diP);
    diNArr.push(diN);
    const sum = diP + diN;
    dxArr.push(sum > 0 ? 100 * Math.abs(diP - diN) / sum : 0);
  }

  let adxVal = dxArr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const adxOffset = offset + period - 1;
  map.set(candles[adxOffset].ts, { ts: candles[adxOffset].ts, adx: adxVal, diPlus: diPArr[period - 1], diMinus: diNArr[period - 1] });

  for (let i = period; i < dxArr.length; i++) {
    adxVal = (adxVal * (period - 1) + dxArr[i]) / period;
    const idx = offset + i;
    map.set(candles[idx].ts, { ts: candles[idx].ts, adx: adxVal, diPlus: diPArr[i], diMinus: diNArr[i] });
  }
  return map;
}

const SYMBOLS  = ['ETHUSDT', 'SOLUSDT', 'AVAXUSDT'] as const;
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const H4       = 14_400_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }

// ── Voto MACD (h117) — para el cruce D ───────────────────────────────────────
function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}

// ── Buckets ADX ──────────────────────────────────────────────────────────────
function adxBucket(adx: number): string {
  if (adx < 15) return 'ADX<15  (sin trend)';
  if (adx < 20) return 'ADX15-20 (débil)';
  if (adx < 25) return 'ADX20-25 (moderado)';
  if (adx < 30) return 'ADX25-30 (fuerte)';
  if (adx < 40) return 'ADX30-40 (muy fuerte)';
  return              'ADX>40   (extremo)';
}

const ADX_ORDER = ['ADX<15  (sin trend)','ADX15-20 (débil)','ADX20-25 (moderado)','ADX25-30 (fuerte)','ADX30-40 (muy fuerte)','ADX>40   (extremo)'];

// ── Bucket helpers ────────────────────────────────────────────────────────────
interface Bucket {
  n:number; tp:number; sl:number; lock:number; sumPct:number;
  oosTP:number; oosSL:number; oosLOCK:number;
}
function nb(): Bucket { return {n:0,tp:0,sl:0,lock:0,sumPct:0,oosTP:0,oosSL:0,oosLOCK:0}; }
function get(m: Record<string,Bucket>, k: string): Bucket { if(!m[k])m[k]=nb(); return m[k]; }

function wr(b: Bucket): string {
  const c=b.tp+b.sl+b.lock; return c>0?((b.tp+b.lock)/c*100).toFixed(1):'N/A';
}
function oosWr(b: Bucket): string {
  const c=b.oosTP+b.oosSL+b.oosLOCK; return c>0?((b.oosTP+b.oosLOCK)/c*100).toFixed(1):'N/A';
}
function evStr(b: Bucket): string {
  const c=b.tp+b.sl+b.lock; return c>0?(b.sumPct/c).toFixed(3):'N/A';
}

function row(label: string, b: Bucket, base: Bucket): string {
  const wrN = parseFloat(wr(b));
  const baseWr = base.n>0?(base.tp+base.lock)/(base.tp+base.sl+base.lock)*100:0;
  const delta = isNaN(wrN)?'  N/A':`${wrN-baseWr>=0?'+':''}${(wrN-baseWr).toFixed(1)}pp`;
  const pct = base.n>0?`${(b.n/base.n*100).toFixed(0)}%`:'?%';
  return `  ${label.padEnd(32)} N=${String(b.n).padEnd(5)} (${pct.padStart(3)})  WR=${wr(b).padStart(5)}%  OOS=${oosWr(b).padStart(5)}%  Δ=${delta.padStart(7)}  EV=${evStr(b).padStart(7)}%`;
}

function addB(b: Bucket, outcome: string, pnl: number, isOos: boolean) {
  b.n++;
  if(outcome==='TP')  {b.tp++;  if(isOos)b.oosTP++;}
  if(outcome==='SL')  {b.sl++;  if(isOos)b.oosSL++;}
  if(outcome==='LOCK'){b.lock++; if(isOos)b.oosLOCK++;}
  b.sumPct+=pnl;
}
function merge(dst: Bucket, src: Bucket) {
  dst.n+=src.n; dst.tp+=src.tp; dst.sl+=src.sl; dst.lock+=src.lock;
  dst.sumPct+=src.sumPct; dst.oosTP+=src.oosTP; dst.oosSL+=src.oosSL; dst.oosLOCK+=src.oosLOCK;
}

// ── Por símbolo ───────────────────────────────────────────────────────────────
interface SymResult {
  baseline:    Record<string,Bucket>;
  byAdx:       Record<string,Record<string,Bucket>>;
  byDiAlign:   Record<string,Record<string,Bucket>>;
  byAdxXDi:   Record<string,Record<string,Bucket>>;
  byAdxXMacd: Record<string,Record<string,Bucket>>;
  byMacdOnly: Record<string,Bucket>;
}

async function runSymbol(symbol: string): Promise<SymResult> {
  process.stdout.write(`  [${symbol}] cargando datos...\n`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h', FROM, TO, true),
    fetchCandles(symbol, '1h', FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h   = build4hContextMap(c4h);
  const adxMap4h = calcAdx4h(c4h);  // ADX+DI calculado sobre velas 4h
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  const res: SymResult = {
    baseline:    { SHORT: nb(), LONG: nb() },
    byAdx:       { SHORT: {}, LONG: {} },
    byDiAlign:   { SHORT: { ALIGNED: nb(), CONTRARY: nb(), NEUTRAL: nb() },
                   LONG:  { ALIGNED: nb(), CONTRARY: nb(), NEUTRAL: nb() } },
    byAdxXDi:   { SHORT: {}, LONG: {} },
    byAdxXMacd: { SHORT: {}, LONG: {} },
    byMacdOnly: { SHORT: nb(), LONG: nb() },
  };

  let busyUntil = 0;
  let processed = 0;

  for (const sig of signals) {
    if (!evaluateM1A(sig).gate && !evaluateCIMA(sig).gate) continue;
    if (sig.ts < busyUntil) continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;

    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;

    const isOos  = sig.ts >= OOS_FROM;
    const outcome = wf.outcome;
    const slPct  = Math.abs(tr.slPrice - tr.fillPrice) / tr.fillPrice * 100;
    const tpPct  = Math.abs(tr.tpPrice - tr.fillPrice) / tr.fillPrice * 100;
    const pnl    = outcome==='TP' ? tpPct : outcome==='LOCK' ? tpPct*DEFAULT_SIM_PARAMS.lockFloorFrac : -slPct;

    const dir    = sig.dir as 'SHORT'|'LONG';
    const ctx4h  = map4h.get(alignTo4h(sig.ts));
    const adxBar = adxMap4h.get(alignTo4h(sig.ts));

    addB(res.baseline[dir], outcome, pnl, isOos);

    if (!adxBar || isNaN(adxBar.adx)) {
      processed++;
      continue;
    }

    const adx  = adxBar.adx;
    const diP  = adxBar.diPlus;
    const diM  = adxBar.diMinus;
    const aBkt = adxBucket(adx);

    // Alineamiento DI con dirección del trade
    let diKey: string;
    if (dir === 'SHORT') {
      if (diM > diP + 2)       diKey = 'ALIGNED';    // DI- dominante → bearish → SHORT alineado
      else if (diP > diM + 2)  diKey = 'CONTRARY';   // DI+ dominante → bullish → SHORT contrario
      else                     diKey = 'NEUTRAL';
    } else {
      if (diP > diM + 2)       diKey = 'ALIGNED';    // DI+ dominante → bullish → LONG alineado
      else if (diM > diP + 2)  diKey = 'CONTRARY';
      else                     diKey = 'NEUTRAL';
    }

    const mv     = ctx4h ? macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir) : 0;
    const mvKey  = mv > 0 ? `MACD+${mv}` : mv === 0 ? 'MACD0' : `MACD${mv}`;

    addB(get(res.byAdx[dir], aBkt), outcome, pnl, isOos);
    addB(res.byDiAlign[dir][diKey], outcome, pnl, isOos);
    addB(get(res.byAdxXDi[dir], `${aBkt} | ${diKey}`), outcome, pnl, isOos);
    addB(get(res.byAdxXMacd[dir], `${aBkt} | ${mvKey}`), outcome, pnl, isOos);

    if (mv >= 1) addB(res.byMacdOnly[dir], outcome, pnl, isOos);

    processed++;
    if (processed % 500 === 0) process.stdout.write(`  [${symbol}] ${processed} procesados\n`);
  }

  process.stdout.write(`  [${symbol}] listo — ${processed} trades\n`);
  return res;
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n[h120a] ADX 4h standalone — ${SYMBOLS.join(', ')}\n`);

  // Cargar símbolos secuencialmente para no saturar memoria con 1m data
  const results: Record<string, SymResult> = {};
  for (const sym of SYMBOLS) {
    results[sym] = await runSymbol(sym);
  }

  // Agregado multi-símbolo
  const agg: SymResult = {
    baseline:    { SHORT: nb(), LONG: nb() },
    byAdx:       { SHORT: {}, LONG: {} },
    byDiAlign:   { SHORT: { ALIGNED: nb(), CONTRARY: nb(), NEUTRAL: nb() },
                   LONG:  { ALIGNED: nb(), CONTRARY: nb(), NEUTRAL: nb() } },
    byAdxXDi:   { SHORT: {}, LONG: {} },
    byAdxXMacd: { SHORT: {}, LONG: {} },
    byMacdOnly: { SHORT: nb(), LONG: nb() },
  };

  for (const r of Object.values(results)) {
    for (const d of ['SHORT','LONG'] as const) {
      merge(agg.baseline[d], r.baseline[d]);
      merge(agg.byMacdOnly[d], r.byMacdOnly[d]);
      for (const k of Object.keys(r.byAdx[d]))    merge(get(agg.byAdx[d], k),      r.byAdx[d][k]);
      for (const k of ['ALIGNED','CONTRARY','NEUTRAL']) merge(agg.byDiAlign[d][k], r.byDiAlign[d][k]);
      for (const k of Object.keys(r.byAdxXDi[d])) merge(get(agg.byAdxXDi[d], k),  r.byAdxXDi[d][k]);
      for (const k of Object.keys(r.byAdxXMacd[d])) merge(get(agg.byAdxXMacd[d], k), r.byAdxXMacd[d][k]);
    }
  }

  const SEP  = '═'.repeat(82);
  const SEP2 = '─'.repeat(82);

  // Reporte por símbolo + agregado
  const toReport = [...SYMBOLS.map(s => [s, results[s]] as [string, SymResult]), ['AGREGADO (3 sym)', agg] as [string, SymResult]];

  for (const [label, res] of toReport) {
    for (const dir of ['SHORT','LONG'] as const) {
      const base = res.baseline[dir];
      console.log(`\n${SEP}`);
      console.log(` ${label} | ${dir}  — baseline N=${base.n}  WR=${wr(base)}%  OOS=${oosWr(base)}%`);
      console.log(SEP);

      // A: Nivel ADX
      console.log('\n  ── A) Nivel ADX ────────────────────────────────────────────');
      console.log('  ADX mide fuerza (no dirección). ¿WR sube con ADX?');
      for (const k of ADX_ORDER) {
        const b = res.byAdx[dir][k];
        if (b && b.n >= 5) console.log(row(k, b, base));
      }

      // B: Alineamiento DI
      console.log('\n  ── B) Alineamiento DI con dirección del trade ──────────────');
      console.log('  ALIGNED = DI confirma dirección | CONTRARY = DI en contra');
      for (const k of ['ALIGNED','CONTRARY','NEUTRAL']) {
        const b = res.byDiAlign[dir][k];
        if (b.n >= 5) console.log(row(k, b, base));
      }

      // C: ADX × DI (N≥10)
      console.log('\n  ── C) ADX nivel × alineamiento DI (N≥10) ──────────────────');
      for (const [k,b] of Object.entries(res.byAdxXDi[dir]).sort((a,b)=>b[1].n-a[1].n))
        if (b.n >= 10) console.log(row(k, b, base));

      // D: ADX × MACD voto (N≥10)
      console.log('\n  ── D) ADX nivel × voto MACD4h (N≥10) ──────────────────────');
      console.log('  ¿ADX modula el edge del voto MACD? ¿MACD+2 con ADX>25 es mejor?');
      for (const [k,b] of Object.entries(res.byAdxXMacd[dir]).sort((a,b)=>b[1].n-a[1].n))
        if (b.n >= 10) console.log(row(k, b, base));

      // Referencia
      console.log('\n  ── REF: solo MACD voto≥1 ──────────────────────────────────');
      console.log(row('MACD voto≥1', res.byMacdOnly[dir], base));
    }
  }

  console.log(`\n${SEP}\n`);
}

main().catch(console.error);
