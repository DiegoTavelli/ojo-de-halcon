'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// Comparación final: T1 Confirmed vs Early Touch L4
// 18 símbolos | mismos datos 15m | $300 × 10x leverage | TP/SL 1%/1%
// ─────────────────────────────────────────────────────────────────────────────
const fs=require('fs'),path=require('path');

const SYMBOLS=[
  'AVAXUSDT','APTUSDT','INJUSDT','OPUSDT','PENDLEUSDT','ATOMUSDT','WLDUSDT','LDOUSDT',
  'SOLUSDT','LINKUSDT','DOTUSDT','SUIUSDT','NEARUSDT','TIAUSDT','SEIUSDT',
  'RUNEUSDT','STXUSDT','ARBUSDT',
];
const DATA_DIR=path.join(__dirname,'../colibri/sim/data');
const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14,CI_T=45;
const SQZ_MIN_T1=1, SQZ_MIN_ET=6;   // T1: sqz_end (any dur) | ET: ≥6
const LONG_THR=0.030;                // ET LONG: 3% approach
const TP=0.01,SL=0.01,MAX_B=96;
const CAPITAL=300,LEV=10,WIN=CAPITAL*LEV*TP; // $30/trade

// ── MATH ─────────────────────────────────────────────────────────────────────
const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrF=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}
function mh1h(bars){const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];}),fa=ema(cl,12),sl_=ema(cl,26),ln=fa.map((f,i)=>f-sl_[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map(),pK=new Map();ks.forEach((k,i)=>{bK.set(k,ht[i]);pK.set(k,i>0?ht[i-1]:NaN);});return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return{h:bK.get(k)??NaN,p:pK.get(k)??NaN};});}
function sim(bars,i,dir){const e=bars[i].c,tp_=dir==='SHORT'?e*(1-TP):e*(1+TP),sl_=dir==='SHORT'?e*(1+SL):e*(1-SL);for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){if(dir==='SHORT'){if(bars[j].l<=tp_)return'TP';if(bars[j].h>=sl_)return'SL';}else{if(bars[j].h>=tp_)return'TP';if(bars[j].l<=sl_)return'SL';}}return'OPEN';}

const t1R={},etR={};
for(const s of SYMBOLS){t1R[s]=[];etR[s]=[];}

for(const sym of SYMBOLS){
  const file=path.join(DATA_DIR,sym+'-15m.json');
  if(!fs.existsSync(file)){console.log('SKIP '+sym);continue;}
  const raw=JSON.parse(fs.readFileSync(file,'utf8'));
  const isA=Array.isArray(raw[0]);
  const bars=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
  const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
  const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
  const e20=ema(cl,20),e50=ema(cl,50),aV=atrF(hi,lo,cl,KC_P);
  const kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
  const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]);
  const sqE=sqO.map((s,i)=>i>0&&!s&&sqO[i-1]);
  const ciV=ciF(hi,lo,cl,CI_L);
  const mh=mh1h(bars);
  const vSma=sma(vl,20);
  const slope=cl.map((c,i)=>i<3?0:(e20[i]-e20[i-3])/e20[i-3]);
  const sqD=new Array(bars.length).fill(0);let dur=0;
  for(let i=0;i<bars.length;i++)sqD[i]=sqO[i]?++dur:(dur=0,0);

  const st=Math.max(CI_L,BB_L,KC_P)+2;
  let etLastS=-999,etLastL=-999;

  for(let i=st;i<bars.length-MAX_B;i++){
    const mV=mh[i].h,mP=mh[i].p;
    const bull=!isNaN(mV)&&mV>0&&mV>mP,bear=!isNaN(mV)&&mV<0&&mV<mP;

    // ── T1 CONFIRMED ─────────────────────────────────────────────────────────
    if(sqE[i]&&ciV[i]<CI_T){
      const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
      if(sUp||sDn){
        const sCI=ciV[i]<35?1:0;
        const sSqz=sqD[i-1]>=5?1:0;
        const sVol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
        const sMacd=sUp?( bull?1:0):(bear?1:0);
        const score=sCI+sSqz+sVol+sMacd;
        if(score>=3&&((sUp&&bull)||(sDn&&bear))){
          const dir=sUp?'LONG':'SHORT';
          const oc=sim(bars,i,dir);
          t1R[sym].push({dir,outcome:oc,pnl:oc==='TP'?WIN:oc==='SL'?-WIN:0});
        }
      }
    }

    // ── EARLY TOUCH L4 ───────────────────────────────────────────────────────
    if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
    if(sqO[i]&&ciV[i]<CI_T&&sqD[i]>=SQZ_MIN_ET&&!isNaN(bU[i])&&!isNaN(bDn[i])){
      if(hi[i]>=bU[i]&&bear&&i-etLastS>=4){
        etLastS=i;
        const oc=sim(bars,i,'SHORT');
        etR[sym].push({dir:'SHORT',outcome:oc,pnl:oc==='TP'?WIN:oc==='SL'?-WIN:0});
      }
      if(lo[i]<=bDn[i]*(1+LONG_THR)&&bull&&i-etLastL>=4){
        etLastL=i;
        const oc=sim(bars,i,'LONG');
        etR[sym].push({dir:'LONG',outcome:oc,pnl:oc==='TP'?WIN:oc==='SL'?-WIN:0});
      }
    }
  }
}

// ── OUTPUT ───────────────────────────────────────────────────────────────────
function g(arr){
  const n=arr.length,tp=arr.filter(r=>r.outcome==='TP').length,sl=arr.filter(r=>r.outcome==='SL').length;
  const wr=tp+sl>0?(tp/(tp+sl)*100):0;
  const pnl=arr.reduce((s,r)=>s+r.pnl,0);
  return{n,tp,sl,wr:wr.toFixed(1),pnl:pnl.toFixed(0),pm:(n/13.2).toFixed(1)};
}

const MONTHS=13.2;
console.log('\n'+'═'.repeat(90));
console.log('T1 CONFIRMED (sqz_end + CI<45 + slope + score≥3 + MACD1h✅)');
console.log('vs EARLY TOUCH L4 (sqz_on + sqz≥6 + CI<45 + MACD1h✅ | SHORT CROSS / LONG 3%)');
console.log('Capital: $300 × 10x | Win=+$30 | Loss=-$30 | ~13 meses | 18 símbolos');
console.log('═'.repeat(90));

// Global
const allT1=Object.values(t1R).flat(),allET=Object.values(etR).flat();
const gt1=g(allT1),get_=g(allET);
console.log(`\n${'Modelo'.padEnd(20)} ${'N'.padStart(5)} ${'N/mes'.padStart(7)} ${'WR%'.padStart(7)} ${'PnL $'.padStart(9)} ${'$/mes'.padStart(8)}`);
console.log('-'.repeat(60));
console.log(`${'T1 Confirmed'.padEnd(20)} ${gt1.n.toString().padStart(5)} ${gt1.pm.padStart(7)} ${gt1.wr.padStart(7)} ${'$'+gt1.pnl}.padStart(9)} ${'$'+(gt1.pnl/MONTHS).toFixed(0).padStart(8)}`);

// Fix the output
const t1tot=g(allT1),etTot=g(allET);
console.log('\n');
console.log('T1 Confirmed: N='+t1tot.n+' ('+t1tot.pm+'/mes) | WR='+t1tot.wr+'% | PnL $'+t1tot.pnl+' | $'+(parseInt(t1tot.pnl)/MONTHS).toFixed(0)+'/mes');
console.log('Early Touch:  N='+etTot.n+' ('+etTot.pm+'/mes) | WR='+etTot.wr+'% | PnL $'+etTot.pnl+' | $'+(parseInt(etTot.pnl)/MONTHS).toFixed(0)+'/mes');
console.log('COMBINADO:    N='+(t1tot.n+etTot.n)+' ('+(( t1tot.n+etTot.n)/MONTHS).toFixed(1)+'/mes) | PnL $'+(parseInt(t1tot.pnl)+parseInt(etTot.pnl))+' | $'+((parseInt(t1tot.pnl)+parseInt(etTot.pnl))/MONTHS).toFixed(0)+'/mes');

console.log('\n── POR SÍMBOLO ─────────────────────────────────────────────────────────────────────────');
console.log(('Symbol').padEnd(10)+('T1 N').padStart(7)+('T1 WR').padStart(8)+('T1 $/m').padStart(9)+('ET N').padStart(7)+('ET WR').padStart(8)+('ET $/m').padStart(9)+('COMB $/m').padStart(10));
console.log('-'.repeat(72));
let totT1pnl=0,totETpnl=0;
for(const sym of SYMBOLS){
  const t=g(t1R[sym]),e=g(etR[sym]);
  const t1pm=(parseInt(t.pnl)/MONTHS).toFixed(0);
  const etpm=(parseInt(e.pnl)/MONTHS).toFixed(0);
  const combpm=((parseInt(t.pnl)+parseInt(e.pnl))/MONTHS).toFixed(0);
  totT1pnl+=parseInt(t.pnl); totETpnl+=parseInt(e.pnl);
  const sn=sym.replace('USDT','');
  console.log(sn.padEnd(10)+t.n.toString().padStart(7)+t.wr.padStart(8)+('$'+t1pm).padStart(9)+e.n.toString().padStart(7)+e.wr.padStart(8)+('$'+etpm).padStart(9)+('$'+combpm).padStart(10));
}
console.log('-'.repeat(72));
console.log('TOTAL'.padEnd(10)+allT1.length.toString().padStart(7)+(parseInt(t1tot.wr)).toString().padStart(7)+'%'+('$'+(totT1pnl/MONTHS).toFixed(0)).padStart(9)+allET.length.toString().padStart(7)+(parseInt(etTot.wr)).toString().padStart(7)+'%'+('$'+(totETpnl/MONTHS).toFixed(0)).padStart(9)+('$'+((totT1pnl+totETpnl)/MONTHS).toFixed(0)).padStart(10));
