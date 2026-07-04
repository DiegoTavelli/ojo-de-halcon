/**
 * tests/h121-rsi4h-standalone.ts
 *
 * RSI 4h como indicador standalone — mismo protocolo que h120a (ADX).
 * Tres símbolos: ETHUSDT, SOLUSDT, AVAXUSDT.
 *
 * Hipótesis: el RSI 4h mide AGOTAMIENTO estructural — dimensión ortogonal
 * a MACD (velocidad) y EMA dist (posición).
 *
 *   Para SHORT: RSI alto (>60) = precio sobrecomprado en 4h → confirmación
 *   Para LONG:  RSI bajo (<40) = precio sobrevendido en 4h → confirmación
 *
 * Buckets RSI:
 *   <30   OS extremo
 *   30-40  OS moderado
 *   40-50  neutral bajo
 *   50-60  neutral alto
 *   60-70  OB moderado
 *   >70   OB extremo
 *
 * Dimensiones:
 *   A) Nivel RSI solo — ¿WR monótono por dirección?
 *   B) Zona estructural: FAVOR (RSI apoya dir del trade) vs CONTRA vs NEUTRO
 *   C) RSI × MACD voto — ¿RSI modula al MACD o aporta algo nuevo?
 *   D) RSI × EMA voto — ¿RSI modula a EMA o son ortogonales?
 *   E) RSI × Score MACD+EMA (h119) — ¿RSI mejora los scores intermedios?
 *
 * Referencia h119:
 *   ETH SHORT score≥2 WR=67.6% OOS=67.4% N=293 (22%)
 *   ETH LONG  score≥2 WR=67.9% OOS=69.5% N=340 (26%)
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOLS  = ['ETHUSDT', 'SOLUSDT', 'AVAXUSDT'] as const;
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const H4       = 14_400_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }

// ── Votos previos (para comparativas) ────────────────────────────────────────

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

// ── Buckets RSI ───────────────────────────────────────────────────────────────

function rsiBucket(rsi: number): string {
  if (rsi < 30)  return 'RSI<30   (OS extremo)';
  if (rsi < 40)  return 'RSI30-40 (OS moderado)';
  if (rsi < 50)  return 'RSI40-50 (neutral bajo)';
  if (rsi < 60)  return 'RSI50-60 (neutral alto)';
  if (rsi < 70)  return 'RSI60-70 (OB moderado)';
  return               'RSI>70   (OB extremo)';
}

const RSI_ORDER = [
  'RSI<30   (OS extremo)', 'RSI30-40 (OS moderado)', 'RSI40-50 (neutral bajo)',
  'RSI50-60 (neutral alto)', 'RSI60-70 (OB moderado)', 'RSI>70   (OB extremo)',
];

// Para SHORT: zona de favor = OB (precio sobrecomprado → candidato a caer)
// Para LONG:  zona de favor = OS (precio sobrevendido → candidato a subir)
function rsiZone(rsi: number, dir: 'SHORT'|'LONG'): string {
  if (dir === 'SHORT') {
    if (rsi >= 60) return 'FAVOR';   // OB: apoya el SHORT
    if (rsi <= 40) return 'CONTRA';  // OS: en contra del SHORT
    return 'NEUTRO';
  } else {
    if (rsi <= 40) return 'FAVOR';   // OS: apoya el LONG
    if (rsi >= 60) return 'CONTRA';  // OB: en contra del LONG
    return 'NEUTRO';
  }
}

// ── Bucket helpers ────────────────────────────────────────────────────────────

interface Bucket {
  n:number; tp:number; sl:number; lock:number; sumPct:number;
  oosTP:number; oosSL:number; oosLOCK:number;
}
function nb(): Bucket { return {n:0,tp:0,sl:0,lock:0,sumPct:0,oosTP:0,oosSL:0,oosLOCK:0}; }
function get(m: Record<string,Bucket>, k: string): Bucket { if(!m[k])m[k]=nb(); return m[k]; }
function merge(dst: Bucket, src: Bucket) {
  dst.n+=src.n; dst.tp+=src.tp; dst.sl+=src.sl; dst.lock+=src.lock;
  dst.sumPct+=src.sumPct; dst.oosTP+=src.oosTP; dst.oosSL+=src.oosSL; dst.oosLOCK+=src.oosLOCK;
}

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
  return `  ${label.padEnd(36)} N=${String(b.n).padEnd(5)} (${pct.padStart(3)})  WR=${wr(b).padStart(5)}%  OOS=${oosWr(b).padStart(5)}%  Δ=${delta.padStart(7)}  EV=${evStr(b).padStart(7)}%`;
}
function addB(b: Bucket, outcome: string, pnl: number, isOos: boolean) {
  b.n++;
  if(outcome==='TP')  {b.tp++;  if(isOos)b.oosTP++;}
  if(outcome==='SL')  {b.sl++;  if(isOos)b.oosSL++;}
  if(outcome==='LOCK'){b.lock++; if(isOos)b.oosLOCK++;}
  b.sumPct+=pnl;
}

// ── Por símbolo ───────────────────────────────────────────────────────────────

interface SymResult {
  baseline:     Record<string, Bucket>;
  byRsi:        Record<string, Record<string, Bucket>>;
  byZone:       Record<string, Record<string, Bucket>>;
  byRsiXMacd:  Record<string, Record<string, Bucket>>;
  byRsiXEma:   Record<string, Record<string, Bucket>>;
  byZoneXScore: Record<string, Record<string, Bucket>>;  // E: rsiZone × score MACD+EMA
  macdOnly:     Record<string, Bucket>;
  score2only:   Record<string, Bucket>;  // score MACD+EMA ≥2 sin RSI
}

async function runSymbol(symbol: string): Promise<SymResult> {
  process.stdout.write(`  [${symbol}] cargando...\n`);

  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h', FROM, TO, true),
    fetchCandles(symbol, '1h', FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  const res: SymResult = {
    baseline:     { SHORT: nb(), LONG: nb() },
    byRsi:        { SHORT: {}, LONG: {} },
    byZone:       { SHORT: { FAVOR: nb(), NEUTRO: nb(), CONTRA: nb() },
                    LONG:  { FAVOR: nb(), NEUTRO: nb(), CONTRA: nb() } },
    byRsiXMacd:  { SHORT: {}, LONG: {} },
    byRsiXEma:   { SHORT: {}, LONG: {} },
    byZoneXScore: { SHORT: {}, LONG: {} },
    macdOnly:     { SHORT: nb(), LONG: nb() },
    score2only:   { SHORT: nb(), LONG: nb() },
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

    const dir   = sig.dir as 'SHORT'|'LONG';
    const ctx4h = map4h.get(alignTo4h(sig.ts));

    addB(res.baseline[dir], outcome, pnl, isOos);

    if (!ctx4h || isNaN(ctx4h.rsi)) { processed++; continue; }

    const rsi   = ctx4h.rsi;
    const rb    = rsiBucket(rsi);
    const rz    = rsiZone(rsi, dir);

    const mv    = macdVote(ctx4h.macdHist, ctx4h.macdHistSlope, dir);
    const ev_   = emaVote(ctx4h.ema4hDistPct, dir);
    const score = mv + ev_;

    const mvKey = mv > 0 ? `MACD+${mv}` : mv === 0 ? 'MACD0' : `MACD${mv}`;
    const evKey = ev_ > 0 ? `EMA+${ev_}` : ev_ === 0 ? 'EMA0' : `EMA${ev_}`;
    const sKey  = score > 0 ? `score+${score}` : score === 0 ? 'score0' : `score${score}`;

    addB(get(res.byRsi[dir], rb), outcome, pnl, isOos);
    addB(res.byZone[dir][rz], outcome, pnl, isOos);
    addB(get(res.byRsiXMacd[dir], `${rb} | ${mvKey}`), outcome, pnl, isOos);
    addB(get(res.byRsiXEma[dir], `${rb} | ${evKey}`), outcome, pnl, isOos);
    addB(get(res.byZoneXScore[dir], `${rz} | ${sKey}`), outcome, pnl, isOos);

    if (mv >= 1) addB(res.macdOnly[dir], outcome, pnl, isOos);
    if (score >= 2) addB(res.score2only[dir], outcome, pnl, isOos);

    processed++;
    if (processed % 500 === 0) process.stdout.write(`  [${symbol}] ${processed}\n`);
  }

  process.stdout.write(`  [${symbol}] listo — ${processed} trades\n`);
  return res;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n[h121] RSI 4h standalone — ${SYMBOLS.join(', ')}\n`);

  const results: Record<string, SymResult> = {};
  for (const sym of SYMBOLS) {
    results[sym] = await runSymbol(sym);
  }

  // Agregado
  const agg: SymResult = {
    baseline:     { SHORT: nb(), LONG: nb() },
    byRsi:        { SHORT: {}, LONG: {} },
    byZone:       { SHORT: { FAVOR: nb(), NEUTRO: nb(), CONTRA: nb() },
                    LONG:  { FAVOR: nb(), NEUTRO: nb(), CONTRA: nb() } },
    byRsiXMacd:  { SHORT: {}, LONG: {} },
    byRsiXEma:   { SHORT: {}, LONG: {} },
    byZoneXScore: { SHORT: {}, LONG: {} },
    macdOnly:     { SHORT: nb(), LONG: nb() },
    score2only:   { SHORT: nb(), LONG: nb() },
  };

  for (const r of Object.values(results)) {
    for (const d of ['SHORT','LONG'] as const) {
      merge(agg.baseline[d], r.baseline[d]);
      merge(agg.macdOnly[d], r.macdOnly[d]);
      merge(agg.score2only[d], r.score2only[d]);
      for (const k of Object.keys(r.byRsi[d]))       merge(get(agg.byRsi[d], k),       r.byRsi[d][k]);
      for (const k of ['FAVOR','NEUTRO','CONTRA'])    merge(agg.byZone[d][k],            r.byZone[d][k]);
      for (const k of Object.keys(r.byRsiXMacd[d]))  merge(get(agg.byRsiXMacd[d], k),  r.byRsiXMacd[d][k]);
      for (const k of Object.keys(r.byRsiXEma[d]))   merge(get(agg.byRsiXEma[d], k),   r.byRsiXEma[d][k]);
      for (const k of Object.keys(r.byZoneXScore[d]))merge(get(agg.byZoneXScore[d], k), r.byZoneXScore[d][k]);
    }
  }

  const SEP  = '═'.repeat(84);
  const SEP2 = '─'.repeat(84);

  const toReport = [
    ...SYMBOLS.map(s => [s, results[s]] as [string, SymResult]),
    ['AGREGADO (3 sym)', agg] as [string, SymResult],
  ];

  for (const [label, res] of toReport) {
    for (const dir of ['SHORT','LONG'] as const) {
      const base = res.baseline[dir];
      console.log(`\n${SEP}`);
      console.log(` ${label} | ${dir}  — baseline N=${base.n}  WR=${wr(base)}%  OOS=${oosWr(base)}%`);
      console.log(SEP);

      // A: Nivel RSI
      console.log('\n  ── A) Nivel RSI 4h — ¿WR monótono por dirección? ──────────');
      console.log('  SHORT esperado: WR sube con RSI (OB apoya SHORT)');
      console.log('  LONG  esperado: WR sube con RSI bajo (OS apoya LONG)');
      for (const k of RSI_ORDER) {
        const b = res.byRsi[dir][k];
        if (b && b.n >= 10) console.log(row(k, b, base));
      }

      // B: Zona RSI
      console.log('\n  ── B) Zona RSI vs dirección ────────────────────────────────');
      console.log('  FAVOR = RSI apoya dirección | CONTRA = RSI en dirección opuesta');
      for (const k of ['FAVOR','NEUTRO','CONTRA']) {
        const b = res.byZone[dir][k];
        if (b.n >= 10) console.log(row(k, b, base));
      }

      // C: RSI × MACD (N≥15 para ver patrones)
      console.log('\n  ── C) RSI bucket × voto MACD4h (N≥20) ─────────────────────');
      console.log('  ¿RSI ortogonal al MACD o redundante?');
      for (const [k,b] of Object.entries(res.byRsiXMacd[dir]).sort((a,b)=>b[1].n-a[1].n))
        if (b.n >= 20) console.log(row(k, b, base));

      // D: RSI × EMA voto (N≥15)
      console.log('\n  ── D) RSI bucket × voto EMA4h (N≥15) ──────────────────────');
      console.log('  ¿RSI + posición EMA se potencian?');
      for (const [k,b] of Object.entries(res.byRsiXEma[dir]).sort((a,b)=>b[1].n-a[1].n))
        if (b.n >= 15) console.log(row(k, b, base));

      // E: RSI zone × score MACD+EMA (solo en agregado o ETH para no saturar)
      if (label === 'AGREGADO (3 sym)' || label === 'ETHUSDT') {
        console.log('\n  ── E) Zona RSI × score MACD+EMA — ¿RSI mejora scores intermedios? (N≥20)');
        console.log('  Clave: ¿score+1 o score+0 con RSI FAVOR = mismo WR que score+2?');
        for (const [k,b] of Object.entries(res.byZoneXScore[dir]).sort((a,b)=>b[1].n-a[1].n))
          if (b.n >= 20) console.log(row(k, b, base));
      }

      // Referencia
      console.log(`\n  ── REF ─────────────────────────────────────────────────────`);
      console.log(row('MACD voto≥1', res.macdOnly[dir], base));
      console.log(row('MACD+EMA score≥2 (h119)', res.score2only[dir], base));
    }
  }

  console.log(`\n${SEP}\n`);
}

main().catch(console.error);
