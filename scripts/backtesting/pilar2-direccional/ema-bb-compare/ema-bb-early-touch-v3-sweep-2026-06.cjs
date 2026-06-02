'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// Colibrí — Early Touch v3 — Sweep SHORT gate × LONG threshold  (2026-06-02)
//
// SHORT variants:
//   S1: CROSS bbSlow(20,2σ) only            ← actual v1
//   S2: CROSS bbFast(4,4σ) AND bbSlow(20,2σ) ← igual al productivo
//
// LONG variants (approach a bbSlow lower):
//   L1: NEAR 0.95%   ← actual v1
//   L2: NEAR 1.50%
//   L3: NEAR 2.00%
//   L4: NEAR 3.00%
//
// Combinaciones testeadas: S1×L1..L4  y  S2×L1..L4  = 8 variantes
// Filtros fijos: sqz_on, sqz_dur≥6, CI<45, MACD 1h aligned
// ─────────────────────────────────────────────────────────────────────────────

const fs   = require('fs');
const path = require('path');

const SYMBOLS = [
  'AVAXUSDT','APTUSDT','INJUSDT','OPUSDT',
  'PENDLEUSDT','ATOMUSDT','WLDUSDT','LDOUSDT',
  'SOLUSDT','LINKUSDT','DOTUSDT','SUIUSDT',
  'NEARUSDT','TIAUSDT','SEIUSDT',
  'RUNEUSDT','STXUSDT','ARBUSDT',
];

const DATA_DIR  = path.join(__dirname, '../colibri/sim/data');
const BB_SLOW_L = 20; const BB_SLOW_M = 2.0;
const BB_FAST_L = 4;  const BB_FAST_M = 4.0;
const KC_ATR_P  = 20; const KC_MULT   = 1.5;
const CI_LEN    = 14; const CI_THR    = 45;
const SQZ_MIN_V = 6;
const TP_PCT    = 0.01; const SL_PCT = 0.01;
const MAX_BARS  = 96;

const LONG_THRESHOLDS = [0.0095, 0.015, 0.020, 0.030];
const LONG_LABELS     = ['0.95%','1.50%','2.00%','3.00%'];

// ── MATH ─────────────────────────────────────────────────────────────────────
function ema(arr, p) {
  const k = 2/(p+1), out = [...arr];
  for (let i=1; i<arr.length; i++) out[i] = arr[i]*k + out[i-1]*(1-k);
  return out;
}
function sma(arr, p) {
  const out = new Array(arr.length).fill(NaN);
  for (let i=p-1; i<arr.length; i++) {
    let s=0; for (let j=i-p+1;j<=i;j++) s+=arr[j]; out[i]=s/p;
  }
  return out;
}
function stdev(arr, p) {
  const m=sma(arr,p), out=new Array(arr.length).fill(NaN);
  for (let i=p-1; i<arr.length; i++) {
    let s=0; for (let j=i-p+1;j<=i;j++) s+=(arr[j]-m[i])**2; out[i]=Math.sqrt(s/p);
  }
  return out;
}
function atrFn(h,l,c,p) {
  const tr=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));
  return ema(tr,p);
}
function ciFn(h,l,c,p) {
  const out=new Array(c.length).fill(50);
  for (let i=p-1;i<c.length;i++) {
    let trSum=0;
    for (let j=i-p+1;j<=i;j++) {
      const pv=j===0?c[j]:c[j-1];
      trSum+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));
    }
    const rng=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));
    out[i]=rng>0?Math.max(0,Math.min(100,100*Math.log10(trSum/rng)/Math.log10(p))):50;
  }
  return out;
}
function macd1h(bars) {
  const buckets=new Map();
  for (const b of bars) {
    const k=Math.floor(b.t/3600000)*3600000;
    if (!buckets.has(k)) buckets.set(k,[]);
    buckets.get(k).push(b.c);
  }
  const keys=[...buckets.keys()].sort((a,b)=>a-b);
  const cls=keys.map(k=>{const v=buckets.get(k);return v[v.length-1];});
  const fast=ema(cls,12),slow=ema(cls,26);
  const line=fast.map((f,i)=>f-slow[i]);
  const sig=ema(line,9);
  const hist=line.map((m,i)=>m-sig[i]);
  const byKey=new Map(),prevKey=new Map();
  keys.forEach((k,i)=>{byKey.set(k,hist[i]);prevKey.set(k,i>0?hist[i-1]:NaN);});
  return bars.map(b=>{
    const k=Math.floor(b.t/3600000)*3600000;
    return {h:byKey.get(k)??NaN,p:prevKey.get(k)??NaN};
  });
}

function simulate(bars,i,dir) {
  const entry=bars[i].c;
  const tp=dir==='SHORT'?entry*(1-TP_PCT):entry*(1+TP_PCT);
  const sl=dir==='SHORT'?entry*(1+SL_PCT):entry*(1-SL_PCT);
  for (let j=i+1;j<Math.min(i+MAX_BARS+1,bars.length);j++) {
    if (dir==='SHORT') {
      if (bars[j].l<=tp) return 'TP';
      if (bars[j].h>=sl) return 'SL';
    } else {
      if (bars[j].h>=tp) return 'TP';
      if (bars[j].l<=sl) return 'SL';
    }
  }
  return 'OPEN';
}

// ── PER SYMBOL RESULTS: results[shortVariant][longThreshIdx][symbol] ─────────
// shortVariant: 'S1' | 'S2'
// longThreshIdx: 0..3

const allResults = { S1:{}, S2:{} };
for (const sv of ['S1','S2']) {
  for (let lt=0;lt<4;lt++) allResults[sv][lt] = [];
}

for (const sym of SYMBOLS) {
  const file=path.join(DATA_DIR,`${sym}-15m.json`);
  if (!fs.existsSync(file)) { console.log(`SKIP ${sym}`); continue; }
  const raw=JSON.parse(fs.readFileSync(file,'utf8'));
  const isArr=Array.isArray(raw[0]);
  const bars=raw.map(b=>isArr
    ?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}
    :{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});

  const closes=bars.map(b=>b.c),highs=bars.map(b=>b.h),lows=bars.map(b=>b.l);
  const opens=bars.map(b=>b.o);

  // BB slow (20, 2σ) on closes
  const bsM=sma(closes,BB_SLOW_L),bsDev=stdev(closes,BB_SLOW_L);
  const bsUp=bsM.map((m,i)=>m+BB_SLOW_M*bsDev[i]);
  const bsDn=bsM.map((m,i)=>m-BB_SLOW_M*bsDev[i]);

  // BB fast (4, 4σ) on opens
  const bfM=sma(opens,BB_FAST_L),bfDev=stdev(opens,BB_FAST_L);
  const bfUp=bfM.map((m,i)=>m+BB_FAST_M*bfDev[i]);
  const bfDn=bfM.map((m,i)=>m-BB_FAST_M*bfDev[i]);

  // KC + squeeze
  const em20=ema(closes,20),atrV=atrFn(highs,lows,closes,KC_ATR_P);
  const kcUp=em20.map((e,i)=>e+KC_MULT*atrV[i]);
  const kcDn=em20.map((e,i)=>e-KC_MULT*atrV[i]);
  const sqzOn=bsUp.map((u,i)=>u<=kcUp[i]&&bsDn[i]>=kcDn[i]);

  const ciV=ciFn(highs,lows,closes,CI_LEN);
  const mh=macd1h(bars);

  // squeeze duration
  const sqzDur=new Array(bars.length).fill(0);
  let dur=0;
  for (let i=0;i<bars.length;i++) sqzDur[i]=sqzOn[i]?++dur:(dur=0,0);

  // Anti-spam: last touch bar per variant×dir
  // We run one loop, collect signals per variant
  const lastT = {};
  for (const sv of ['S1','S2'])
    for (let lt=0;lt<4;lt++)
      lastT[`${sv}-${lt}`] = {SHORT:-999,LONG:-999};

  const start=Math.max(CI_LEN,BB_SLOW_L,BB_FAST_L,KC_ATR_P)+1;

  for (let i=start;i<bars.length-MAX_BARS;i++) {
    // Reset anti-spam on new squeeze
    if (sqzOn[i]&&!sqzOn[i-1]) {
      for (const sv of ['S1','S2'])
        for (let lt=0;lt<4;lt++)
          lastT[`${sv}-${lt}`]={SHORT:-999,LONG:-999};
    }

    if (!sqzOn[i]||ciV[i]>=CI_THR||sqzDur[i]<SQZ_MIN_V) continue;
    if (isNaN(bsUp[i])||isNaN(bsDn[i])||isNaN(bfUp[i])||isNaN(bfDn[i])) continue;

    const mhV=mh[i].h,mhP=mh[i].p;
    const m1hBull=!isNaN(mhV)&&mhV>0&&mhV>mhP;
    const m1hBear=!isNaN(mhV)&&mhV<0&&mhV<mhP;

    // Precompute touches
    const crossSlowShort = highs[i] >= bsUp[i];
    const crossFastShort = highs[i] >= bfUp[i];
    const crossBothShort = crossSlowShort && crossFastShort;

    for (let lt=0;lt<4;lt++) {
      const touchPct=LONG_THRESHOLDS[lt];
      const nearLong = lows[i] <= bsDn[i]*(1+touchPct);

      for (const sv of ['S1','S2']) {
        const shortTouch = sv==='S1' ? crossSlowShort : crossBothShort;
        const key=`${sv}-${lt}`;

        // SHORT
        if (shortTouch && m1hBear && i-lastT[key].SHORT>=4) {
          lastT[key].SHORT=i;
          const outcome=simulate(bars,i,'SHORT');
          allResults[sv][lt].push({
            symbol:sym,dir:'SHORT',sqz_dur:sqzDur[i],ci14:+ciV[i].toFixed(1),
            outcome,pnl:outcome==='TP'?1:outcome==='SL'?-1:0
          });
        }
        // LONG
        if (nearLong && m1hBull && i-lastT[key].LONG>=4) {
          lastT[key].LONG=i;
          const outcome=simulate(bars,i,'LONG');
          allResults[sv][lt].push({
            symbol:sym,dir:'LONG',sqz_dur:sqzDur[i],ci14:+ciV[i].toFixed(1),
            outcome,pnl:outcome==='TP'?1:outcome==='SL'?-1:0
          });
        }
      }
    }
  }
}

// ── OUTPUT ───────────────────────────────────────────────────────────────────
function stats(arr) {
  const n=arr.length;
  const tp=arr.filter(r=>r.outcome==='TP').length;
  const sl=arr.filter(r=>r.outcome==='SL').length;
  const pnl=arr.reduce((s,r)=>s+r.pnl,0);
  const wr=tp+sl>0?(tp/(tp+sl)*100).toFixed(1):'0';
  return {n,tp,sl,wr,pnl};
}

console.log('\n' + '═'.repeat(80));
console.log('EARLY TOUCH v3 — SWEEP  (SHORT gate × LONG threshold)');
console.log('Filtros fijos: sqz≥6, CI<45, MACD 1h aligned | TP/SL 1%/1% | 18 símbolos');
console.log('═'.repeat(80));

// Tabla resumen global
console.log('\n── RESUMEN GLOBAL ──────────────────────────────────────────────────────────');
console.log(`${'Variante'.padEnd(22)} ${'SHORT gate'.padEnd(22)} ${'LONG gate'.padEnd(10)} ${'N'.padStart(5)} ${'WR%'.padStart(6)} ${'PnL'.padStart(6)}`);
console.log('-'.repeat(75));

const rows = [];
for (const sv of ['S1','S2']) {
  const sgLabel = sv==='S1' ? 'CROSS bbSlow(20,2σ)' : 'CROSS bbFast+bbSlow';
  for (let lt=0;lt<4;lt++) {
    const arr=allResults[sv][lt];
    const {n,wr,pnl}=stats(arr);
    const label=`${sv} × L${lt+1}`;
    const lgLabel=LONG_LABELS[lt];
    console.log(`${label.padEnd(22)} ${sgLabel.padEnd(22)} ${lgLabel.padEnd(10)} ${String(n).padStart(5)} ${wr.padStart(6)} ${String(pnl).padStart(6)}`);
    rows.push({label,sv,lt,n,wr:+wr,pnl,arr});
  }
  console.log();
}

// Tabla por símbolo para la mejor variante (máxima WR con N≥10)
const best = rows.filter(r=>r.n>=10).sort((a,b)=>b.wr-a.wr)[0];
if (best) {
  console.log(`\n── MEJOR VARIANTE: ${best.label} (WR=${best.wr}%, N=${best.n}) ──────────────`);
  console.log(`${'Symbol'.padEnd(10)} ${'N'.padStart(5)} ${'WR%'.padStart(6)} ${'PnL'.padStart(6)} ${'LONG WR'.padStart(8)} ${'SHORT WR'.padStart(9)}`);
  console.log('-'.repeat(48));
  const syms=[...new Set(best.arr.map(r=>r.symbol))].sort();
  for (const sym of syms) {
    const arr=best.arr.filter(r=>r.symbol===sym);
    const {n,wr,pnl}=stats(arr);
    const la=arr.filter(r=>r.dir==='LONG'),  lw=la.length?stats(la).wr:'-';
    const sa=arr.filter(r=>r.dir==='SHORT'), sw=sa.length?stats(sa).wr:'-';
    console.log(`${sym.replace('USDT','').padEnd(10)} ${String(n).padStart(5)} ${wr.padStart(6)} ${String(pnl).padStart(6)} ${String(lw).padStart(8)} ${String(sw).padStart(9)}`);
  }
}

// Dir breakdown por variante
console.log('\n── LONG vs SHORT por variante ──────────────────────────────────────────────');
console.log(`${'Variante'.padEnd(12)} ${'LONG N'.padStart(7)} ${'LONG WR'.padStart(8)} ${'SHORT N'.padStart(8)} ${'SHORT WR'.padStart(9)}`);
console.log('-'.repeat(50));
for (const r of rows) {
  const lng=r.arr.filter(x=>x.dir==='LONG'),  ls=stats(lng);
  const sht=r.arr.filter(x=>x.dir==='SHORT'), ss=stats(sht);
  console.log(`${r.label.padEnd(12)} ${String(ls.n).padStart(7)} ${ls.wr.padStart(8)} ${String(ss.n).padStart(8)} ${ss.wr.padStart(9)}`);
}

// sqz_dur por variante
console.log('\n── Squeeze duration — mejor variante ───────────────────────────────────────');
if (best) {
  for (const [lbl,fn] of [['6-10v',r=>r.sqz_dur>=6&&r.sqz_dur<=10],['11-20v',r=>r.sqz_dur>=11&&r.sqz_dur<=20],['>20v',r=>r.sqz_dur>20]]) {
    const a=best.arr.filter(fn),{n,wr}=stats(a);
    if (n>0) console.log(`  sqz ${lbl}: N=${n} WR=${wr}%`);
  }
}

// Save best to JSON
if (best) {
  const outFile=path.join(__dirname,`early-touch-v3-best-${best.label.replace(' × ','x').replace(/[^a-zA-Z0-9]/g,'_')}-2026-06.json`);
  fs.writeFileSync(outFile,JSON.stringify(best.arr,null,2));
  console.log(`\nJSON mejor variante: ${outFile}`);
}
console.log(`\n${'═'.repeat(80)}\n`);
