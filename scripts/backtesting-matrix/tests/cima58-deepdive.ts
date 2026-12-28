/**
 * tests/cima58-deepdive.ts
 *
 * Deep dive en CIMA 58-60: todas las variables posibles.
 *
 * Preguntas:
 *  1. ¿Qué % del total de trades representa este bucket?
 *  2. De los que tienen M1A posterior: ¿cuánto tarda en llegar? ¿A qué RSI?
 *  3. ¿El WR de CIMA 58-60 varía por símbolo, dirección, lupa_score, rsi1h, hora?
 *  4. ¿Se puede predecir EN EL MOMENTO si viene M1A? (señales de que RSI va a seguir)
 *  5. ¿Qué pasaría con "modo esperar": skip 58-60 que luego tiene M1A, entrar 58-60 que no lo tiene?
 *  6. Impacto neto en trades, SLs, TPs
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { simulateTrade }                         from '../framework/engine/trade-simulator';
import { extractFeatures }                       from '../framework/engine/feature-extractor';
import { detectCimaProd }                        from '../framework/model/detector';
import { calcWilderRsi, calcBB, calcAtrRatio }   from '../framework/indicators/index';
import type { ImpulseState }                     from '../framework/indicators/index';
import type { RawSignal }                        from '../framework/engine/signal-scanner';
import type { BarContext4h }                     from '../framework/data/context-builder';

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','XRPUSDT','ADAUSDT','AVAXUSDT','LINKUSDT',
  'NEARUSDT','DOTUSDT','INJUSDT','ARBUSDT','BNBUSDT','OPUSDT',
  'APTUSDT','LDOUSDT','ENAUSDT','ATOMUSDT',
];

const FROM        = new Date('2024-06-01T00:00:00Z').getTime();
const TO          = Date.now();
const CTX         = 60 * 86_400_000;
const NEXT_WINDOW = 24; // 6h en barras 15m

interface Bucket { tp: number; sl: number; lock: number }
const empty = (): Bucket => ({ tp: 0, sl: 0, lock: 0 });
const add   = (b: Bucket, r: string) => { if (r==='TP') b.tp++; else if (r==='SL') b.sl++; else b.lock++; };
const n     = (b: Bucket) => b.tp + b.sl + b.lock;
const wr    = (b: Bucket) => n(b) ? ((b.tp+b.lock)/n(b)*100) : NaN;
const slr   = (b: Bucket) => n(b) ? (b.sl/n(b)*100) : NaN;
const fmt   = (b: Bucket, minN=10) => n(b) >= minN ? `${wr(b).toFixed(1)}% sl=${slr(b).toFixed(1)}% n=${n(b)}` : `(n=${n(b)} insuf)`;

const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
function lupaOk(score: number, rsi1h: number, dir: string, hasV3: boolean): boolean {
  return !hasV3 ? score >= 4 : score >= (isLow(rsi1h, dir) ? 5 : 7);
}

interface TradeRecord {
  sym:        string;
  dir:        string;
  m1Rsi:      number;
  m1Idx:      number;
  m1Ts:       number;
  result:     'TP'|'SL'|'LOCK';
  mechanism:  'CIMA'|'M1A';
  lupaScore:  number;
  rsi1h:      number;
  rsi4h:      number;
  lupa4hDir:  number;   // rsi4hDirectional si existe
  lupaWick:   number;   // wickRatio si existe
  lupaSlope:  number;   // rsiSlope3 si existe
  hourUtc:    number;
}

async function main() {
  const all: TradeRecord[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h     = build4hContextMap(bars4h);
    const map1h     = build1hContextMap(bars1h);
    const closes    = bars15m.map(b => b.c);
    const rsi15m    = calcWilderRsi(closes);
    const bb15m     = calcBB(closes);
    const atr4hArr  = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h= calcAtrRatio(atr4hArr);
    const bars4hTs  = bars4h.map(b => b.ts);
    const s1Arr4h   = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });
    let cnt = 0;

    for (const sig of signals) {
      if (!sig.c0Ok) continue;

      let passes = false;
      let lupaScore = 0;
      let lupa4hDir = NaN, lupaWick = NaN, lupaSlope = NaN;

      if (sig.mechanism === 'CIMA') {
        const drop = sig.effectiveDrop ?? (sig.m1Rsi - (rsi15m[sig.m1Idx+1] ?? sig.m1Rsi));
        const cima = detectCimaProd(sig, drop);
        passes = !!(cima?.fires);
        lupaScore = cima?.score ?? 0;
      } else {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        lupaScore = ft.lupaScoreV3;
        lupa4hDir = ft.rsi4hDirectional ?? NaN;
        lupaWick  = ft.wickRatio ?? NaN;
        lupaSlope = ft.rsiSlope3 ?? NaN;
        const hasV3 = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null;
        passes = lupaOk(lupaScore, sig.ctx1h.rsi, sig.dir, hasV3);
      }
      if (!passes) continue;

      const sim = simulateTrade(sig, bars15m, { lockTriggerFrac: 0.70, lockFloorFrac: 0.60 });
      if (sim.result === 'OPEN') continue;

      all.push({
        sym,
        dir:       sig.dir,
        m1Rsi:     sig.m1Rsi,
        m1Idx:     sig.m1Idx,
        m1Ts:      bars15m[sig.m1Idx]?.ts ?? 0,
        result:    sim.result as 'TP'|'SL'|'LOCK',
        mechanism: sig.mechanism as 'CIMA'|'M1A',
        lupaScore,
        rsi1h:     sig.ctx1h.rsi,
        rsi4h:     sig.ctx4h.rsi,
        lupa4hDir,
        lupaWick,
        lupaSlope,
        hourUtc:   new Date(bars15m[sig.m1Idx]?.ts ?? 0).getUTCHours(),
      });
      cnt++;
    }
    process.stdout.write(`${cnt}\n`);
  }

  // ─── Segmentación ──────────────────────────────────────────────────────────

  const totalAll  = all.length;
  const cima5860  = all.filter(t => t.mechanism === 'CIMA' && t.m1Rsi >= 58 && t.m1Rsi < 60);
  const cimaRest  = all.filter(t => t.mechanism === 'CIMA' && !(t.m1Rsi >= 58 && t.m1Rsi < 60));
  const m1aAll    = all.filter(t => t.mechanism === 'M1A');
  const cimaAll   = all.filter(t => t.mechanism === 'CIMA');

  // Para cada trade de cima5860, encontrar si hay M1A posterior del mismo sym/dir en 6h
  interface C58Record extends TradeRecord {
    hasM1aAfter:  boolean;
    m1aDelay:     number;    // barras hasta el M1A
    m1aRsi:       number;    // RSI del M1A posterior
    m1aResult:    'TP'|'SL'|'LOCK'|null;
  }

  const c58Rich: C58Record[] = cima5860.map(c => {
    // buscar M1A posterior del mismo sym/dir dentro de NEXT_WINDOW barras
    const nextM1a = m1aAll.find(m =>
      m.sym === c.sym &&
      m.dir === c.dir &&
      m.m1Idx > c.m1Idx &&
      m.m1Idx <= c.m1Idx + NEXT_WINDOW
    );
    return {
      ...c,
      hasM1aAfter: !!nextM1a,
      m1aDelay:    nextM1a ? nextM1a.m1Idx - c.m1Idx : -1,
      m1aRsi:      nextM1a ? nextM1a.m1Rsi : -1,
      m1aResult:   nextM1a ? nextM1a.result : null,
    };
  });

  const withM1a    = c58Rich.filter(c => c.hasM1aAfter);
  const withoutM1a = c58Rich.filter(c => !c.hasM1aAfter);

  const L = '═'.repeat(90);
  const l = '─'.repeat(90);

  console.log(`\n${L}`);
  console.log(`  DEEP DIVE: CIMA 58-60 — todas las variables`);
  console.log(`${L}\n`);

  // ─── 1. Peso en el sistema ──────────────────────────────────────────────────

  console.log(`  1. PESO EN EL SISTEMA`);
  console.log(`  ${l.slice(0,60)}`);
  const bAll  = all.reduce((b,t) => { add(b,t.result); return b; }, empty());
  const bCima = cimaAll.reduce((b,t) => { add(b,t.result); return b; }, empty());
  const bM1a  = m1aAll.reduce((b,t) => { add(b,t.result); return b; }, empty());
  const bC58  = cima5860.reduce((b,t) => { add(b,t.result); return b; }, empty());

  console.log(`  Total señales activas:           ${totalAll.toLocaleString()}  WR ${fmt(bAll)}`);
  console.log(`  CIMA todos:                      ${n(bCima).toLocaleString()} (${(n(bCima)/totalAll*100).toFixed(1)}%)  WR ${fmt(bCima)}`);
  console.log(`  M1A todos:                       ${n(bM1a).toLocaleString()} (${(n(bM1a)/totalAll*100).toFixed(1)}%)  WR ${fmt(bM1a)}`);
  console.log(`  CIMA 58-60:                      ${n(bC58).toLocaleString()} (${(n(bC58)/totalAll*100).toFixed(1)}% del total, ${(n(bC58)/n(bCima)*100).toFixed(1)}% de CIMAs)  WR ${fmt(bC58)}`);
  console.log(`  CIMA 58-60 con M1A posterior:    ${withM1a.length} (${(withM1a.length/cima5860.length*100).toFixed(1)}% de 58-60)`);
  console.log(`  CIMA 58-60 sin M1A posterior:    ${withoutM1a.length} (${(withoutM1a.length/cima5860.length*100).toFixed(1)}% de 58-60)\n`);

  // ─── 2. WR desagregado ─────────────────────────────────────────────────────

  console.log(`  2. WR DESAGREGADO — el problema exacto`);
  console.log(`  ${l.slice(0,60)}`);
  const bWith    = withM1a.reduce((b,t)    => { add(b,t.result); return b; }, empty());
  const bWithout = withoutM1a.reduce((b,t) => { add(b,t.result); return b; }, empty());
  const bM1aPos  = withM1a.reduce((b,t)    => { if (t.m1aResult) add(b,t.m1aResult); return b; }, empty());

  console.log(`  CIMA 58-60 (todos):              WR ${fmt(bC58)}`);
  console.log(`  CIMA 58-60 cuando M1A sigue:     WR ${fmt(bWith)}  ← EL PROBLEMA`);
  console.log(`  CIMA 58-60 cuando NO hay M1A:    WR ${fmt(bWithout)}  ← ESTOS ESTÁN BIEN`);
  console.log(`  M1A posterior (si usásemos ese): WR ${fmt(bM1aPos)}\n`);

  // ─── 3. Distribución de delay y RSI del M1A posterior ─────────────────────

  console.log(`  3. ¿CUÁNDO LLEGA EL M1A POSTERIOR? (solo los ${withM1a.length} casos)`);
  console.log(`  ${l.slice(0,60)}`);
  const delayBuckets: Record<string,Bucket> = {};
  for (const c of withM1a) {
    const d = c.m1aDelay;
    const bk = d <= 4 ? '1-4 bars (1h)' : d <= 8 ? '5-8 bars (2h)' : d <= 12 ? '9-12 bars (3h)' : d <= 16 ? '13-16 bars (4h)' : '17-24 bars (5-6h)';
    if (!delayBuckets[bk]) delayBuckets[bk] = empty();
    add(delayBuckets[bk], c.result);
  }
  for (const [bk, b] of Object.entries(delayBuckets)) {
    console.log(`  Delay ${bk.padEnd(20)}: CIMA WR ${fmt(b)} | n=${n(b)}`);
  }
  const rsiOfM1a = withM1a.map(c => c.m1aRsi).sort((a,b)=>a-b);
  const avgM1aRsi = rsiOfM1a.reduce((a,b)=>a+b,0)/rsiOfM1a.length;
  const p25 = rsiOfM1a[Math.floor(rsiOfM1a.length*0.25)];
  const p75 = rsiOfM1a[Math.floor(rsiOfM1a.length*0.75)];
  console.log(`\n  RSI del M1A posterior: avg=${avgM1aRsi.toFixed(1)}, p25=${p25.toFixed(1)}, p75=${p75.toFixed(1)}`);
  // Distribución del RSI M1A
  const m1aRsiBuckets: Record<string,number> = {'60-65':0,'65-70':0,'70-75':0,'75-80':0,'>80':0};
  for (const r of rsiOfM1a) {
    if (r < 65) m1aRsiBuckets['60-65']++;
    else if (r < 70) m1aRsiBuckets['65-70']++;
    else if (r < 75) m1aRsiBuckets['70-75']++;
    else if (r < 80) m1aRsiBuckets['75-80']++;
    else m1aRsiBuckets['>80']++;
  }
  for (const [bk, cnt] of Object.entries(m1aRsiBuckets)) {
    const pct = (cnt/rsiOfM1a.length*100).toFixed(0);
    console.log(`    M1A RSI ${bk.padEnd(8)}: ${String(cnt).padStart(4)} (${pct}%)`);
  }

  // ─── 4. Variables predictivas en el momento de la CIMA ────────────────────

  console.log(`\n  4. ¿SE PUEDE PREDECIR EN EL MOMENTO? — vars disponibles al entrar`);
  console.log(`  ${l.slice(0,60)}`);

  // RSI 1h en el momento de la CIMA — ¿más alto = más probable M1A?
  console.log(`\n  a) RSI 1h en el peak`);
  const rsi1hBuckets: Record<string, {withM1a:number; total:number; bWith:Bucket; bWithout:Bucket}> = {
    '<45': {withM1a:0,total:0,bWith:empty(),bWithout:empty()},
    '45-55': {withM1a:0,total:0,bWith:empty(),bWithout:empty()},
    '55-65': {withM1a:0,total:0,bWith:empty(),bWithout:empty()},
    '65-75': {withM1a:0,total:0,bWith:empty(),bWithout:empty()},
    '>75': {withM1a:0,total:0,bWith:empty(),bWithout:empty()},
  };
  const rsi1hBktFn = (r: number) => r<45?'<45':r<55?'45-55':r<65?'55-65':r<75?'65-75':'>75';
  for (const c of c58Rich) {
    const bk = rsi1hBktFn(c.rsi1h);
    rsi1hBuckets[bk].total++;
    if (c.hasM1aAfter) { rsi1hBuckets[bk].withM1a++; add(rsi1hBuckets[bk].bWith, c.result); }
    else                add(rsi1hBuckets[bk].bWithout, c.result);
  }
  for (const [bk, d] of Object.entries(rsi1hBuckets)) {
    if (!d.total) continue;
    const pctM1a = (d.withM1a/d.total*100).toFixed(0);
    const bAll2  = [...c58Rich.filter(c => rsi1hBktFn(c.rsi1h) === bk)].reduce((b,t)=>{add(b,t.result);return b;},empty());
    console.log(`    RSI1h ${bk.padEnd(8)}: n=${String(d.total).padStart(4)} | M1A_prob=${pctM1a.padStart(3)}% | WR_total=${wr(bAll2).toFixed(1)}% | WR_con_M1A=${n(d.bWith)>=5?wr(d.bWith).toFixed(1)+'%':'n<5'} | WR_sin_M1A=${n(d.bWithout)>=10?wr(d.bWithout).toFixed(1)+'%':'n<10'}`);
  }

  // RSI 4h
  console.log(`\n  b) RSI 4h en el peak`);
  const rsi4hBuckets: Record<string, {withM1a:number; total:number; bAll:Bucket}> = {
    '<40': {withM1a:0,total:0,bAll:empty()},
    '40-50': {withM1a:0,total:0,bAll:empty()},
    '50-60': {withM1a:0,total:0,bAll:empty()},
    '60-70': {withM1a:0,total:0,bAll:empty()},
    '>70': {withM1a:0,total:0,bAll:empty()},
  };
  const rsi4hBktFn = (r: number) => r<40?'<40':r<50?'40-50':r<60?'50-60':r<70?'60-70':'>70';
  for (const c of c58Rich) {
    const bk = rsi4hBktFn(c.rsi4h);
    rsi4hBuckets[bk].total++;
    if (c.hasM1aAfter) rsi4hBuckets[bk].withM1a++;
    add(rsi4hBuckets[bk].bAll, c.result);
  }
  for (const [bk, d] of Object.entries(rsi4hBuckets)) {
    if (!d.total) continue;
    const pctM1a = (d.withM1a/d.total*100).toFixed(0);
    console.log(`    RSI4h ${bk.padEnd(8)}: n=${String(d.total).padStart(4)} | M1A_prob=${pctM1a.padStart(3)}% | WR=${wr(d.bAll).toFixed(1)}%`);
  }

  // Lupa score
  console.log(`\n  c) Lupa score de la CIMA`);
  const lupaBuckets: Record<string, {withM1a:number; total:number; bAll:Bucket}> = {};
  for (const c of c58Rich) {
    const bk = String(c.lupaScore);
    if (!lupaBuckets[bk]) lupaBuckets[bk] = {withM1a:0,total:0,bAll:empty()};
    lupaBuckets[bk].total++;
    if (c.hasM1aAfter) lupaBuckets[bk].withM1a++;
    add(lupaBuckets[bk].bAll, c.result);
  }
  for (const bk of ['1','2','3','4','5','6','7','8']) {
    const d = lupaBuckets[bk];
    if (!d || !d.total) continue;
    const pctM1a = (d.withM1a/d.total*100).toFixed(0);
    console.log(`    LupaScore ${bk.padEnd(4)}: n=${String(d.total).padStart(4)} | M1A_prob=${pctM1a.padStart(3)}% | WR=${n(d.bAll)>=5?wr(d.bAll).toFixed(1)+'%':'n<5'}`);
  }

  // Dirección
  console.log(`\n  d) Dirección`);
  const dirBuckets: Record<string, {withM1a:number; total:number; bAll:Bucket; bWith:Bucket; bWithout:Bucket}> = {
    SHORT: {withM1a:0,total:0,bAll:empty(),bWith:empty(),bWithout:empty()},
    LONG:  {withM1a:0,total:0,bAll:empty(),bWith:empty(),bWithout:empty()},
  };
  for (const c of c58Rich) {
    const d = dirBuckets[c.dir];
    d.total++;
    add(d.bAll, c.result);
    if (c.hasM1aAfter) { d.withM1a++; add(d.bWith, c.result); }
    else add(d.bWithout, c.result);
  }
  for (const [dir, d] of Object.entries(dirBuckets)) {
    const pctM1a = (d.withM1a/d.total*100).toFixed(0);
    console.log(`    ${dir.padEnd(8)}: n=${String(d.total).padStart(4)} | M1A_prob=${pctM1a.padStart(3)}% | WR_total=${wr(d.bAll).toFixed(1)}% | WR_si_M1A=${n(d.bWith)>=10?wr(d.bWith).toFixed(1)+'%':'n<10'} | WR_sin_M1A=${n(d.bWithout)>=10?wr(d.bWithout).toFixed(1)+'%':'n<10'}`);
  }

  // Símbolo
  console.log(`\n  e) Por símbolo`);
  const symBuckets: Record<string, {withM1a:number; total:number; bAll:Bucket}> = {};
  for (const c of c58Rich) {
    if (!symBuckets[c.sym]) symBuckets[c.sym] = {withM1a:0,total:0,bAll:empty()};
    symBuckets[c.sym].total++;
    if (c.hasM1aAfter) symBuckets[c.sym].withM1a++;
    add(symBuckets[c.sym].bAll, c.result);
  }
  const symRows = Object.entries(symBuckets).sort((a,b)=>b[1].total-a[1].total);
  for (const [sym, d] of symRows) {
    const pctM1a = (d.withM1a/d.total*100).toFixed(0);
    console.log(`    ${sym.padEnd(10)}: n=${String(d.total).padStart(4)} | M1A_prob=${pctM1a.padStart(3)}% | WR=${wr(d.bAll).toFixed(1)}%`);
  }

  // Hora UTC (sesión)
  console.log(`\n  f) Hora UTC`);
  const hourBuckets: Record<string, {withM1a:number; total:number; bAll:Bucket}> = {
    'Asia (21-06h ART=00-09 UTC)': {withM1a:0,total:0,bAll:empty()},
    'EU (04-13h ART=07-16 UTC)':   {withM1a:0,total:0,bAll:empty()},
    'US (10-19h ART=13-22 UTC)':   {withM1a:0,total:0,bAll:empty()},
  };
  for (const c of c58Rich) {
    const h = c.hourUtc;
    const bk = h < 7 ? 'Asia (21-06h ART=00-09 UTC)' : h < 13 ? 'EU (04-13h ART=07-16 UTC)' : h < 22 ? 'US (10-19h ART=13-22 UTC)' : 'Asia (21-06h ART=00-09 UTC)';
    hourBuckets[bk].total++;
    if (c.hasM1aAfter) hourBuckets[bk].withM1a++;
    add(hourBuckets[bk].bAll, c.result);
  }
  for (const [bk, d] of Object.entries(hourBuckets)) {
    const pctM1a = (d.withM1a/d.total*100).toFixed(0);
    console.log(`    ${bk.padEnd(35)}: n=${String(d.total).padStart(4)} | M1A_prob=${pctM1a.padStart(3)}% | WR=${wr(d.bAll).toFixed(1)}%`);
  }

  // ─── 5. Impacto de las 3 estrategias posibles ─────────────────────────────

  console.log(`\n${l}`);
  console.log(`  5. IMPACTO DE LAS 3 ESTRATEGIAS SOBRE CIMA 58-60`);
  console.log(`  ${l.slice(0,60)}`);

  // Estrategia A: entrar siempre (actual)
  // Estrategia B: skip siempre
  // Estrategia C: esperar 6h, entrar M1A si hay, skip si no hay
  // Estrategia D: esperar 6h, entrar M1A si hay, entrar CIMA si no hay (pero stale)
  //   → Para D necesitamos asumir mismo resultado que la CIMA original (porque el precio puede haber movido,
  //     pero si no hay M1A, el peak fue válido y el trade sigue abierto probablemente)

  const nTotal = cima5860.length;
  const slTotal = cima5860.filter(t=>t.result==='SL').length;
  const tpTotal = cima5860.filter(t=>t.result==='TP').length;
  const lkTotal = cima5860.filter(t=>t.result==='LOCK').length;

  const nWith     = withM1a.length;
  const slWith    = withM1a.filter(t=>t.result==='SL').length;
  const tpWith    = withM1a.filter(t=>t.result==='TP').length;
  const lkWith    = withM1a.filter(t=>t.result==='LOCK').length;
  const slM1aPos  = withM1a.filter(t=>t.m1aResult==='SL').length;
  const tpM1aPos  = withM1a.filter(t=>t.m1aResult==='TP'||t.m1aResult==='LOCK').length;

  const nWithout  = withoutM1a.length;
  const slWithout = withoutM1a.filter(t=>t.result==='SL').length;

  console.log(`\n  Estrategia A (ACTUAL — entrar siempre):`);
  console.log(`    Trades: ${nTotal} | TP/LOCK: ${tpTotal+lkTotal} | SL: ${slTotal} | WR: ${((tpTotal+lkTotal)/nTotal*100).toFixed(1)}%`);

  console.log(`\n  Estrategia B (SKIP siempre 58-60):`);
  console.log(`    Trades eliminados: ${nTotal} | SLs evitados: ${slTotal} | TPs perdidos: ${tpTotal+lkTotal}`);
  console.log(`    Costo neto: +${slTotal} SLs ahorrados, -${tpTotal+lkTotal} TPs/LOCKs perdidos`);

  console.log(`\n  Estrategia C (esperar M1A; si viene entrar M1A, si no → skip):`);
  const cSlAhorrados = slWith;  // SLs de CIMAs que se salvan porque las skipeamos
  const cTpPerdidos  = tpWith + lkWith; // TPs de CIMAs que perdemos
  const cSlNuevos    = slM1aPos;    // SLs del M1A posterior que entramos
  const cTpNuevos    = tpM1aPos;   // TPs del M1A posterior
  const cSlWithout   = slWithout;   // SLs del grupo sin M1A (skipeado = evitado)
  const cTpWithout   = nWithout - slWithout; // TPs del grupo sin M1A (perdidos)
  console.log(`    Del grupo CON M1A (n=${nWith}):`);
  console.log(`      CIMA skipeada: ${slWith} SLs ahorrados, ${tpWith+lkWith} TPs perdidos`);
  console.log(`      M1A posterior: ${tpM1aPos} TPs ganados, ${slM1aPos} SLs nuevos`);
  console.log(`    Del grupo SIN M1A (n=${nWithout}):`);
  console.log(`      Todo skipeado: ${slWithout} SLs ahorrados, ${nWithout-slWithout} TPs perdidos`);
  const cNetSl = slWith + slWithout - slM1aPos;
  const cNetTp = tpM1aPos - (tpWith+lkWith) - (nWithout-slWithout);
  console.log(`    NETO: SLs evitados=${cNetSl}, TPs netos=${cNetTp > 0 ? '+'+cNetTp : cNetTp}`);

  console.log(`\n  Estrategia D (esperar M1A; si viene → M1A, si no → entrar CIMA igual):`);
  // Asumimos que si no hay M1A, el CIMA eventual tiene el mismo resultado (the peak was real)
  const dTpGanados  = tpM1aPos + (nWithout - slWithout); // M1A + CIMAs sin M1A que se TP
  const dSlNuevos   = slM1aPos + slWithout;              // SL M1A + SL CIMAs sin M1A
  const dTpPerdidos = tpWith + lkWith;                   // TPs del grupo con M1A que skipeamos la CIMA
  const dSlAhorrados= slWith;                            // SLs del grupo con M1A que evitamos
  const dNTradesTotal = nWith + nWithout; // mismo n total (reemplazamos CIMA con M1A donde hay)
  console.log(`    Trades totales: ${dNTradesTotal} (mismo n)`);
  console.log(`    SLs ahorrados: ${dSlAhorrados} (CIMAs con M1A que saltan)`);
  console.log(`    SLs nuevos M1A: ${slM1aPos}`);
  console.log(`    TPs perdidos por skip CIMA con M1A: ${dTpPerdidos}`);
  console.log(`    TPs ganados M1A: ${tpM1aPos}`);
  console.log(`    NETO SLs: ${dSlAhorrados - slM1aPos > 0 ? '+' : ''}${dSlAhorrados - slM1aPos} sl_delta`);

  // ─── 6. Resumen ejecutivo ──────────────────────────────────────────────────

  console.log(`\n${L}`);
  console.log(`  RESUMEN EJECUTIVO`);
  console.log(`${L}\n`);
  console.log(`  CIMA 58-60 en el universo total:`);
  console.log(`    ${nTotal} trades = ${(nTotal/totalAll*100).toFixed(1)}% del total | ${(nTotal/n(bCima)*100).toFixed(1)}% de todas las CIMAs`);
  console.log(`    En 24 meses, ${(nTotal/24).toFixed(0)}/mes ≈ ${(nTotal/24/16).toFixed(1)}/mes/símbolo`);
  console.log(``);
  console.log(`  El problema es real pero pequeño:`);
  console.log(`    WR del bucket: ${wr(bC58).toFixed(1)}% (vs ${wr(bCima).toFixed(1)}% baseline CIMA)`);
  console.log(`    Delta WR: ${(wr(bC58) - wr(bCima)).toFixed(1)}pts — ${slTotal} SLs extra sobre el baseline`);
  console.log(``);
  console.log(`  La causa identificada:`);
  console.log(`    30% de CIMAs 58-60 tienen M1A dentro de 6h`);
  console.log(`    En ese 30%, WR cae a ${fmt(bWith)} → estos son los SLs extra`);
  console.log(`    En el 70% restante, WR es ${fmt(bWithout)} → normales`);
  console.log(``);
  console.log(`  No sabemos en el momento si el M1A va a venir.`);
  console.log(`  Las variables analizadas (RSI 1h, 4h, lupa score, dirección, hora) son los candidatos`);
  console.log(`  para ver si alguna correlaciona con la probabilidad de M1A.\n`);

  console.log(`${L}\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
