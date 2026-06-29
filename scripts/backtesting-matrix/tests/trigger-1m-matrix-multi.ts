/**
 * tests/trigger-1m-matrix-multi.ts
 *
 * Igual que trigger-1m-matrix.ts pero multi-símbolo.
 * Agrega todos los registros y muestra una sola matriz combinada.
 * Sin modificaciones al modelo — misma lógica, más datos.
 *
 * Período: 2024-08-01 → 2024-10-01 (mismo que el test individual)
 * Símbolos: 16
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcAtrRatio, calcWilderRsi }          from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';
import { computeShape1h } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import type { ShapeType } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import { calcBlockB } from '../../motor/src/ic-matrix/trigger/ic-matrix-trigger.service';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','INJUSDT','LINKUSDT','AVAXUSDT',
  'SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'XRPUSDT','ETHUSDT','ADAUSDT','BNBUSDT',
  'DOTUSDT','ATOMUSDT','LDOUSDT',
];

const FROM   = new Date('2024-08-01T00:00:00Z').getTime();
const TO     = new Date('2024-10-01T00:00:00Z').getTime();
const CTX    = 60 * 86_400_000;
const MS_15M = 15 * 60_000;
const MS_1M  = 60_000;
const MS_1H  = 3_600_000;
const MAX_CHAINS = 3;
const BLOCKA_LEVELS = [2, 3, 4, 5] as const;

// ─── RSI 7 periodos ──────────────────────────────────────────────────────────

function rsi7(closes: number[]): number {
  const P = 7;
  if (closes.length <= P) return 50;
  let ag = 0, al = 0;
  for (let i = 1; i <= P; i++) { const d=closes[i]-closes[i-1]; if(d>0)ag+=d; else al-=d; }
  ag/=P; al/=P;
  let r = al===0?100:100-100/(1+ag/al);
  for (let i=P+1; i<closes.length; i++) {
    const d=closes[i]-closes[i-1];
    ag=(ag*(P-1)+Math.max(d,0))/P; al=(al*(P-1)+Math.max(-d,0))/P;
    r=al===0?100:100-100/(1+ag/al);
  }
  return r;
}

// ─── Tipo registro ───────────────────────────────────────────────────────────

interface SigRecord {
  sym: string; mech: 'M1A'|'CIMA'; dir: 'SHORT'|'LONG'; rsi1hNorm: number;
  priceBreached: boolean; firstBreachMinute: number;
  blockBMaxAll: number; blockBMaxAllBonus: number;
  entryMinByBlockA: Record<number,number>;
  entryBreachByBlockA: Record<number,boolean>;
  rsi1mExtremeMinute: number; rsi1mExtremeBeforeBreach: boolean;
  proxyWin: boolean;
}

// ─── Simulación ──────────────────────────────────────────────────────────────

function simulateSignal(
  dir: 'SHORT'|'LONG', m1Rsi: number, m1High: number, m1Price: number,
  slDistAbs: number, sigTs: number, peakIdx: number,
  b1m: Candle[], ts1mToIdx: Map<number,number>,
  b15m: Candle[], rsi15mArr: number[],
): Partial<SigRecord> {
  let priceBreached=false, firstBreachMinute=0;
  let blockBMaxAll=0, blockBMaxAllBonus=0;
  let rsi1mExtremeMinute=0, rsi1mExtremeBeforeBreach=false;
  const entryMinByBlockA: Record<number,number> = {2:0,3:0,4:0,5:0};
  const entryBreachByBlockA: Record<number,boolean> = {2:false,3:false,4:false,5:false};
  let globalMin = 0;

  for (let chain=0; chain<MAX_CHAINS; chain++) {
    if (chain>0) {
      const prevIdx = peakIdx+chain;
      if (prevIdx>=rsi15mArr.length) break;
      const rsiPrev = rsi15mArr[prevIdx];
      const intact  = dir==='SHORT' ? rsiPrev<=m1Rsi : rsiPrev>=m1Rsi;
      const prevC   = b15m[prevIdx]?.c ?? m1Price;
      const pastTp  = dir==='SHORT' ? prevC<m1Price-slDistAbs : prevC>m1Price+slDistAbs;
      if (!intact||pastTp) break;
    }
    const chainOpen=sigTs+(chain+1)*MS_15M, chainClose=chainOpen+MS_15M;
    const obHist: number[]=[];
    let prevRsi1m=50;

    for (let t=chainOpen; t<chainClose; t+=MS_1M) {
      const idx1m=ts1mToIdx.get(t);
      if (idx1m===undefined||idx1m<17){ globalMin++; continue; }
      const last=b1m[idx1m-1];
      if (!last){ globalMin++; continue; }
      globalMin++;

      const lcd15 = peakIdx+chain;
      const rsi15c = lcd15<rsi15mArr.length ? rsi15mArr[lcd15] : m1Rsi;
      const r15bonus = dir==='SHORT' ? rsi15c<m1Rsi : rsi15c>m1Rsi;

      const closes1m = b1m.slice(Math.max(0,idx1m-25),idx1m).map(c=>c.c);
      const rsi1m    = rsi7(closes1m);
      const sp=last.h-last.l;
      const clv=sp>0?((last.c-last.l)/sp)*2-1:0;
      const tbv=(last as any).takerBuyVol??last.vol*0.5;
      const tbr=last.vol>0?tbv/last.vol:0.5;
      const obR=dir==='SHORT'?1-tbr:tbr;
      obHist.push(obR); if(obHist.length>8)obHist.shift();
      const v20=b1m.slice(Math.max(0,idx1m-21),idx1m-1);
      const vAvg=v20.length?v20.reduce((s,c)=>s+c.vol,0)/v20.length:last.vol;

      const breach = dir==='SHORT' ? last.h>=m1High : last.l<=m1High;
      if (breach&&!priceBreached){ priceBreached=true; firstBreachMinute=globalMin; }

      const bB  = calcBlockB(dir,rsi1m,prevRsi1m,[...obHist],last.vol,vAvg,clv);
      const bBb = bB+(r15bonus?1:0);
      if(bB>blockBMaxAll) blockBMaxAll=bB;
      if(bBb>blockBMaxAllBonus) blockBMaxAllBonus=bBb;

      const extreme = dir==='SHORT'?rsi1m>=68:rsi1m<=32;
      if(extreme&&!rsi1mExtremeMinute){
        rsi1mExtremeMinute=globalMin;
        rsi1mExtremeBeforeBreach=!priceBreached;
      }
      for (const bA of BLOCKA_LEVELS) {
        if(!entryMinByBlockA[bA]&&bA+bB>=5){
          entryMinByBlockA[bA]=globalMin;
          entryBreachByBlockA[bA]=priceBreached;
        }
      }
      prevRsi1m=rsi1m;
    }
  }
  return { priceBreached,firstBreachMinute,blockBMaxAll,blockBMaxAllBonus,
    entryMinByBlockA,entryBreachByBlockA,rsi1mExtremeMinute,rsi1mExtremeBeforeBreach };
}

// ─── Helpers reporte ─────────────────────────────────────────────────────────

const pct = (n:number,d:number)=>d?(n/d*100).toFixed(1)+'%':'  n/a';
const wr  = (tp:number,tot:number)=>tot?(tp/tot*100).toFixed(1)+'%':'  n/a';
function sub(t:string){console.log(`\n── ${t} ${'─'.repeat(Math.max(0,100-t.length))}`);}
function hdr(t:string){console.log(`\n${'═'.repeat(106)}\n ${t}\n${'═'.repeat(106)}`);}

function printMatrix(label: string, recs: SigRecord[]) {
  if (!recs.length) return;
  console.log(`\n${'━'.repeat(106)}`);
  console.log(` [${label}]  n=${recs.length}  proxy_WR=${wr(recs.filter(r=>r.proxyWin).length, recs.length)}`);
  console.log(`${'━'.repeat(106)}`);

  const base = recs.filter(r=>r.proxyWin).length/recs.length*100;

  sub('1. PRICE_BREACH — ¿filtra bien?');
  const br=recs.filter(r=>r.priceBreached), nb=recs.filter(r=>!r.priceBreached);
  console.log(`  Con breach:  n=${br.length.toString().padStart(6)}  (${pct(br.length,recs.length).padStart(5)})  WR=${wr(br.filter(r=>r.proxyWin).length,br.length).padStart(6)}  ← si entraría al open c1`);
  console.log(`  Sin breach:  n=${nb.length.toString().padStart(6)}  (${pct(nb.length,recs.length).padStart(5)})  WR=${wr(nb.filter(r=>r.proxyWin).length,nb.length).padStart(6)}  ← candidatos reales`);
  console.log(`  Gap (sin-con): ${(nb.length&&br.length)?((nb.filter(r=>r.proxyWin).length/nb.length-br.filter(r=>r.proxyWin).length/br.length)*100).toFixed(1)+'pp':'n/a'}`);

  sub('2. CUÁNDO ocurre el PRICE_BREACH');
  for (const [lo,hi] of [[1,2],[3,5],[6,10],[11,15],[16,30],[31,99]] as const) {
    const s=br.filter(r=>r.firstBreachMinute>=lo&&r.firstBreachMinute<=hi);
    if(!s.length) continue;
    console.log(`  min ${lo.toString().padStart(2)}-${hi.toString().padEnd(2)}  n=${s.length.toString().padStart(5)}  (${pct(s.length,br.length).padStart(5)})  WR=${wr(s.filter(r=>r.proxyWin).length,s.length).padStart(6)}`);
  }
  console.log(`  sin breach  n=${nb.length.toString().padStart(5)}  (${pct(nb.length,recs.length).padStart(5)})  WR=${wr(nb.filter(r=>r.proxyWin).length,nb.length).padStart(6)}`);

  sub('3. BLOCKB MÁXIMO en ventana completa (sin bonus / con RSI15m bonus)');
  console.log(`  ${'bBMax'.padEnd(8)} ${'n sin bon'.padStart(10)} ${'WR'.padStart(8)} ${'n con bon'.padStart(10)} ${'WR'.padStart(8)} ${'%breach'.padStart(8)}`);
  for (let b=0;b<=5;b++) {
    const s =recs.filter(r=>r.blockBMaxAll===b);
    const sb=recs.filter(r=>r.blockBMaxAllBonus===b);
    if(!s.length&&!sb.length) continue;
    const bPct=pct(s.filter(r=>r.priceBreached).length,s.length);
    console.log(`  ${'= '+b.toString().padEnd(7)} ${s.length.toString().padStart(10)} ${wr(s.filter(r=>r.proxyWin).length,s.length).padStart(8)} ${sb.length.toString().padStart(10)} ${wr(sb.filter(r=>r.proxyWin).length,sb.length).padStart(8)} ${bPct.padStart(8)}`);
  }

  sub('4. ENTRADA por nivel de blockA (total≥5) — sin bloquear por breach');
  console.log(`  ${'blockA'.padEnd(8)} ${'Entra'.padStart(8)} ${'%'.padStart(7)} ${'WR entra'.padStart(10)} ${'WR NO entra'.padStart(12)} ${'Antes breach'.padStart(14)} ${'Gap WR'.padStart(9)}`);
  for (const bA of BLOCKA_LEVELS) {
    const ent=recs.filter(r=>r.entryMinByBlockA[bA]>0);
    const noe=recs.filter(r=>r.entryMinByBlockA[bA]===0);
    const bef=ent.filter(r=>!r.entryBreachByBlockA[bA]).length;
    const eW=ent.length?ent.filter(r=>r.proxyWin).length/ent.length*100:NaN;
    const nW=noe.length?noe.filter(r=>r.proxyWin).length/noe.length*100:NaN;
    const gap=(!isNaN(eW)&&!isNaN(nW))?(eW-nW).toFixed(1)+'pp':'  n/a';
    console.log(`  ${'bA='+bA.toString().padEnd(7)} ${ent.length.toString().padStart(8)} ${pct(ent.length,recs.length).padStart(7)} ${(isNaN(eW)?'  n/a':eW.toFixed(1)+'%').padStart(10)} ${(isNaN(nW)?'  n/a':nW.toFixed(1)+'%').padStart(12)} ${(bef+'/'+ent.length).padStart(14)} ${gap.padStart(9)}`);
  }

  sub('5. RSI 1m EXTREMO (≥68 SHORT / ≤32 LONG)');
  const ext=recs.filter(r=>r.rsi1mExtremeMinute>0);
  const extB=recs.filter(r=>r.rsi1mExtremeBeforeBreach);
  const noExt=recs.filter(r=>r.rsi1mExtremeMinute===0);
  console.log(`  Con extremo 1m:            n=${ext.length.toString().padStart(6)}  WR=${wr(ext.filter(r=>r.proxyWin).length,ext.length).padStart(6)}`);
  console.log(`  Extremo ANTES del breach:  n=${extB.length.toString().padStart(6)}  WR=${wr(extB.filter(r=>r.proxyWin).length,extB.length).padStart(6)}  ← ventana útil`);
  console.log(`  Sin extremo 1m:            n=${noExt.length.toString().padStart(6)}  WR=${wr(noExt.filter(r=>r.proxyWin).length,noExt.length).padStart(6)}`);

  sub('6. MATRIZ breach × blockBMax → WR');
  process.stdout.write(`  ${''.padEnd(14)}`);
  for (let b=0;b<=4;b++) process.stdout.write(`${'bBMax='+b.toString().padStart(15)}`);
  console.log();
  for (const [lbl,flag] of [['breach',true],['no breach',false]] as const) {
    const row=recs.filter(r=>r.priceBreached===flag);
    process.stdout.write(`  ${lbl.padEnd(14)}`);
    for (let b=0;b<=4;b++) {
      const s=row.filter(r=>r.blockBMaxAll===b);
      process.stdout.write(s.length?`${wr(s.filter(r=>r.proxyWin).length,s.length)} n=${s.length.toString().padEnd(5)}`.padStart(15):`${'—'.padStart(15)}`);
    }
    console.log();
  }

  sub('7. SHORT vs LONG');
  for (const d of ['SHORT','LONG'] as const) {
    const dr=recs.filter(r=>r.dir===d);
    const br_=dr.filter(r=>r.priceBreached);
    const nb_=dr.filter(r=>!r.priceBreached);
    console.log(`  ${d.padEnd(6)}: n=${dr.length.toString().padStart(6)}  WR=${wr(dr.filter(r=>r.proxyWin).length,dr.length).padStart(6)}  breach=${pct(br_.length,dr.length).padStart(5)}  no_breach_WR=${wr(nb_.filter(r=>r.proxyWin).length,nb_.length).padStart(6)}`);
  }

  sub('8. COMBINACIÓN ÓPTIMA — qué condiciones mejoran el WR base');
  console.log(`  WR base total: ${base.toFixed(1)}%  n=${recs.length}`);
  console.log(`  ${'Condición'.padEnd(36)} ${'n'.padStart(7)} ${'%tot'.padStart(6)} ${'WR'.padStart(8)} ${'Gap'.padStart(9)}`);
  const combos = [
    {l:'Sin breach (base)',                       f:(r:SigRecord)=>!r.priceBreached},
    {l:'Sin breach + bBMax≤1',                   f:(r:SigRecord)=>!r.priceBreached&&r.blockBMaxAll<=1},
    {l:'Sin breach + bBMax=0',                   f:(r:SigRecord)=>!r.priceBreached&&r.blockBMaxAll===0},
    {l:'Sin breach + bBMax≥2',                   f:(r:SigRecord)=>!r.priceBreached&&r.blockBMaxAll>=2},
    {l:'Sin breach + bBMaxBonus≥3',              f:(r:SigRecord)=>!r.priceBreached&&r.blockBMaxAllBonus>=3},
    {l:'Sin breach + extremo1m antes',            f:(r:SigRecord)=>!r.priceBreached&&r.rsi1mExtremeBeforeBreach},
    {l:'Sin extremo1m (nunca extremo)',           f:(r:SigRecord)=>r.rsi1mExtremeMinute===0},
    {l:'Sin breach + sin extremo1m',             f:(r:SigRecord)=>!r.priceBreached&&r.rsi1mExtremeMinute===0},
    {l:'Con breach + bBMax=1',                   f:(r:SigRecord)=>r.priceBreached&&r.blockBMaxAll===1},
    {l:'bBMax=1 (todos)',                         f:(r:SigRecord)=>r.blockBMaxAll===1},
  ];
  for (const c of combos) {
    const s=recs.filter(c.f);
    const w=s.length?s.filter(r=>r.proxyWin).length/s.length*100:NaN;
    const gap=!isNaN(w)?(w-base>=0?'+':'')+((w-base).toFixed(1))+'pp':'  n/a';
    console.log(`  ${c.l.padEnd(36)} ${s.length.toString().padStart(7)} ${pct(s.length,recs.length).padStart(6)} ${(isNaN(w)?'  n/a':w.toFixed(1)+'%').padStart(8)} ${gap.padStart(9)}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nTrigger 1m Matrix — MULTI-SÍMBOLO (${SYMBOLS.length} sym) — 2024-08-01 → 2024-10-01\n`);

  const allRecords: SigRecord[] = [];
  let totalSigs = 0;

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)}... `);

    let b15m: Candle[], b1h: Candle[], b4h: Candle[], b1m: Candle[];
    try {
      [b15m,b1h,b4h] = await Promise.all([
        fetchCandles(sym,'15m',FROM-CTX,TO),
        fetchCandles(sym,'1h', FROM-CTX,TO),
        fetchCandles(sym,'4h', FROM-CTX,TO),
      ]);
      b1m = await fetchCandles(sym,'1m',FROM-MS_15M*4,TO);
    } catch(e) { console.log(`ERROR: ${(e as Error).message}`); continue; }

    const ts1mToIdx  = new Map<number,number>(); b1m.forEach((c,i)  => ts1mToIdx.set(c.ts,i));
    const ts15mToIdx = new Map<number,number>(); b15m.forEach((c,i) => ts15mToIdx.set(c.ts,i));
    const ts1hToIdx  = new Map<number,number>(); b1h.forEach((c,i)  => ts1hToIdx.set(c.ts,i));

    const rsi1hArr  = calcWilderRsi(b1h.map(c=>c.c));
    const rsi15mArr = calcWilderRsi(b15m.map(c=>c.c));
    const atrArr    = calcAtrRatio(b4h.map(c=>c.c));

    const map4h = build4hContextMap(b4h);
    const map1h = build1hContextMap(b1h);
    const sigs  = scanSignals(b15m,map4h,map1h,{from:FROM,to:TO})
      .filter(s=>s.mechanism==='M1A'||s.mechanism==='CIMA');
    totalSigs += sigs.length;

    let cnt = 0;
    for (const sig of sigs) {
      const mech = sig.mechanism as 'M1A'|'CIMA';
      const dir  = sig.dir as 'SHORT'|'LONG';
      const peakIdx = ts15mToIdx.get(sig.ts);
      if (peakIdx===undefined) continue;

      const peakC  = b15m[peakIdx];
      const m1Rsi  = (sig as any).m1Rsi ?? (rsi15mArr[peakIdx] ?? 60);
      const m1High = dir==='SHORT' ? ((sig as any).m1Bar?.h??peakC.h) : ((sig as any).m1Bar?.l??peakC.l);
      const m1Price= peakC.c;

      const ts4hMs   = Math.floor(sig.ts/(4*3_600_000))*(4*3_600_000);
      const atr4hIdx = b4h.findIndex(c=>c.ts>=ts4hMs);
      const atr      = atr4hIdx>=0?(atrArr[atr4hIdx]??0.020):0.020;
      const entryP   = b15m[peakIdx+1]?.o??m1Price;
      const slDist   = entryP*atr*0.20;

      const slotTs1h = Math.floor(sig.ts/MS_1H)*MS_1H;
      const idx1h    = ts1hToIdx.get(slotTs1h)??-1;
      const rsi1h    = idx1h>=0?rsi1hArr[idx1h]:60;
      const rsi1hNorm= dir==='SHORT'?rsi1h:100-rsi1h;

      if (mech==='CIMA') {
        const shape: ShapeType = idx1h>=20
          ? computeShape1h(rsi1hArr.slice(Math.max(0,idx1h-60),idx1h+1))
          : 'UNDEFINED';
        const rsiS=rsi1hNorm<=40?3:rsi1hNorm<=45?2:rsi1hNorm<=50?1:0;
        const shpS=(shape==='W_BOTTOM'||shape==='FAILURE_SWING')?1
          :(shape==='ASCENDING_VALLEYS'||shape==='V_BOTTOM'||shape==='DESCENDING_PEAKS')?-1:0;
        if(rsiS+shpS<3) continue;
      }

      const { result: proxyResult } = simulateTrade(sig, b15m);

      const sim = simulateSignal(
        dir,m1Rsi,m1High,m1Price,slDist,sig.ts,peakIdx,
        b1m,ts1mToIdx,b15m,rsi15mArr,
      );

      allRecords.push({
        sym, mech, dir, rsi1hNorm,
        priceBreached: sim.priceBreached!,
        firstBreachMinute: sim.firstBreachMinute!,
        blockBMaxAll: sim.blockBMaxAll!,
        blockBMaxAllBonus: sim.blockBMaxAllBonus!,
        entryMinByBlockA: sim.entryMinByBlockA!,
        entryBreachByBlockA: sim.entryBreachByBlockA!,
        rsi1mExtremeMinute: sim.rsi1mExtremeMinute!,
        rsi1mExtremeBeforeBreach: sim.rsi1mExtremeBeforeBreach!,
        proxyWin: proxyResult==='TP',
      });
      cnt++;
    }
    console.log(`${cnt} señales | 1m=${b1m.length.toLocaleString()}`);
  }

  console.log(`\nTotal señales escaneadas: ${totalSigs} | Procesadas: ${allRecords.length}\n`);

  const m1a  = allRecords.filter(r=>r.mech==='M1A');
  const cima = allRecords.filter(r=>r.mech==='CIMA');

  hdr(`TRIGGER 1M MATRIX — ${SYMBOLS.length} SÍMBOLOS — 2024-08-01 → 2024-10-01`);
  printMatrix('M1A — TODOS LOS SÍMBOLOS', m1a);
  printMatrix('CIMA — TODOS LOS SÍMBOLOS', cima);
  printMatrix('M1A + CIMA COMBINADOS', allRecords);
}

main().catch(console.error);
