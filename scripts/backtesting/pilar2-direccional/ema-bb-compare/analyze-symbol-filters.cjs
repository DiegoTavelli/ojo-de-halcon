'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// analyze-symbol-filters.cjs — análisis hourUTC × mechaPct × volRatio
// Uso: node analyze-symbol-filters.cjs <SYMBOL>
// Ej:  node analyze-symbol-filters.cjs OPUSDT
//      node analyze-symbol-filters.cjs LDOUSDT
//
// Output: tablas WR por hora, por mecha, por vol — para decidir qué vetar
// ─────────────────────────────────────────────────────────────────────────────
const fs = require('fs');
const path = require('path');

const SYM = (process.argv[2] || '').toUpperCase();
if (!SYM) { console.error('Uso: node analyze-symbol-filters.cjs <SYMBOL>'); process.exit(1); }

const MODEL_MAP = {
  APTUSDT:'BOTH',SUIUSDT:'BOTH',OPUSDT:'BOTH',ATOMUSDT:'BOTH',NEARUSDT:'BOTH',
  SOLUSDT:'BOTH',LINKUSDT:'BOTH',ARBUSDT:'BOTH',LDOUSDT:'BOTH',PENDLEUSDT:'BOTH',
  INJUSDT:'T1',WLDUSDT:'T1',DOTUSDT:'T1',SEIUSDT:'T1',AVAXUSDT:'T1',
  RUNEUSDT:'ET',TIAUSDT:'ET',
};
if (!MODEL_MAP[SYM]) { console.error(`Símbolo no reconocido: ${SYM}`); process.exit(1); }

const DATA_DIR = path.join(__dirname, '../colibri/sim/data');
const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14,CI_T=45,SQZ_ET=6,LONG_THR=0.030;
const TP=0.01,SL=0.01,MAX_B=96,CAPITAL=300,LEV=10,WIN=CAPITAL*LEV*TP;

const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std2=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrF=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}
function mh1h(bars){const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];}),fa=ema(cl,12),sl_=ema(cl,26),ln=fa.map((f,i)=>f-sl_[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map(),pK=new Map();ks.forEach((k,i)=>{bK.set(k,ht[i]);pK.set(k,i>0?ht[i-1]:NaN);});return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return{h:bK.get(k)??NaN,p:pK.get(k)??NaN};});}
function sim(bars,i,dir){const e=bars[i].c,tp_=dir==='SHORT'?e*(1-TP):e*(1+TP),sl_=dir==='SHORT'?e*(1+SL):e*(1-SL);for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){if(dir==='SHORT'){if(bars[j].l<=tp_)return'TP';if(bars[j].h>=sl_)return'SL';}else{if(bars[j].h>=tp_)return'TP';if(bars[j].l<=sl_)return'SL';}}return'OPEN';}

// ── Collect signals ───────────────────────────────────────────────────────────
const model = MODEL_MAP[SYM];
const file = path.join(DATA_DIR, SYM+'-15m.json');
if (!fs.existsSync(file)) { console.error('No data file: '+file); process.exit(1); }
const raw = JSON.parse(fs.readFileSync(file,'utf8'));
const isA = Array.isArray(raw[0]);
const bars = raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
const bM=sma(cl,BB_L),bD=std2(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
const e20=ema(cl,20),aV=atrF(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]),sqE=sqO.map((s,i)=>i>0&&!s&&sqO[i-1]);
const ciV=ciF(hi,lo,cl,CI_L),mh=mh1h(bars),vSma=sma(vl,20);
const slope=cl.map((c,i)=>i<3?0:(e20[i]-e20[i-3])/e20[i-3]);
const sqD=new Array(bars.length).fill(0);let dur=0;
for(let i=0;i<bars.length;i++)sqD[i]=sqO[i]?++dur:(dur=0,0);

const signals=[];
const st=Math.max(CI_L,BB_L,KC_P)+2;let etLastS=-999,etLastL=-999;
for(let i=st;i<bars.length-MAX_B;i++){
  const mV=mh[i].h,mP=mh[i].p;
  const bull=!isNaN(mV)&&mV>0&&mV>mP,bear=!isNaN(mV)&&mV<0&&mV<mP;
  const range=hi[i]-lo[i];
  const wT=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
  const wB=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
  const hourUTC=new Date(bars[i].t).getUTCHours();
  const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;

  const push=(dir,src)=>{
    const oc=sim(bars,i,dir);
    signals.push({dir,src,hourUTC,mechaPct:+(dir==='SHORT'?wT:wB).toFixed(1),
      volRatio:+volRatio.toFixed(2),outcome:oc,pnl:oc==='TP'?WIN:oc==='SL'?-WIN:0});
  };

  if((model==='T1'||model==='BOTH')&&sqE[i]&&ciV[i]<CI_T){
    const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
    if(sUp||sDn){
      const sc=( ciV[i]<35?1:0)+(sqD[i-1]>=5?1:0)+(vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0)+(sUp?(bull?1:0):(bear?1:0));
      if(sc>=3&&((sUp&&bull)||(sDn&&bear)))push(sUp?'LONG':'SHORT','T1');
    }
  }
  if(model==='ET'||model==='BOTH'){
    if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
    if(sqO[i]&&ciV[i]<CI_T&&sqD[i]>=SQZ_ET&&!isNaN(bU[i])){
      if(hi[i]>=bU[i]&&bear&&i-etLastS>=4){etLastS=i;push('SHORT','ET');}
      if(lo[i]<=bDn[i]*(1+LONG_THR)&&bull&&i-etLastL>=4){etLastL=i;push('LONG','ET');}
    }
  }
}

// ── Analysis helpers ──────────────────────────────────────────────────────────
function bucket(arr){
  if(!arr.length) return '—';
  const tp=arr.filter(r=>r.outcome==='TP').length,sl=arr.filter(r=>r.outcome==='SL').length;
  const wr=tp+sl>0?(tp/(tp+sl)*100):0;
  const pnl=arr.reduce((s,r)=>s+r.pnl,0);
  return `N=${arr.length} WR=${wr.toFixed(0)}% $${pnl>0?'+':''}${pnl.toFixed(0)}`;
}

const MONTHS=13.2;
const g=signals;
const gTP=g.filter(r=>r.outcome==='TP').length,gSL=g.filter(r=>r.outcome==='SL').length;
console.log('\n'+'═'.repeat(65));
console.log(`ANÁLISIS FILTROS — ${SYM} | modelo=${model}`);
console.log(`Total señales: ${g.length} (${(g.length/MONTHS).toFixed(1)}/mes) | WR=${gTP+gSL>0?(gTP/(gTP+gSL)*100).toFixed(1):'--'}% | PnL $${g.reduce((s,r)=>s+r.pnl,0).toFixed(0)}`);

// Por dirección
console.log('\n── Por dirección ────────────────────────────────────────────');
for(const d of ['LONG','SHORT']){
  const a=g.filter(r=>r.dir===d);
  console.log(`  ${d}: ${bucket(a)}`);
}

// Por hora UTC
console.log('\n── WR por hora UTC (N>=3 para considerar veto) ─────────────');
console.log(('h').padStart(3)+('LONG').padStart(22)+('SHORT').padStart(22));
console.log('-'.repeat(50));
for(let h=0;h<24;h++){
  const lng=g.filter(r=>r.hourUTC===h&&r.dir==='LONG');
  const sht=g.filter(r=>r.hourUTC===h&&r.dir==='SHORT');
  if(!lng.length&&!sht.length) continue;
  const lStr=lng.length?bucket(lng):'—';
  const sStr=sht.length?bucket(sht):'—';
  console.log(String(h).padStart(3)+(' '+lStr).padEnd(22)+(' '+sStr).padEnd(22));
}

// Por mecha (buckets)
console.log('\n── WR por mechaPct ──────────────────────────────────────────');
const mechBuckets=[
  ['<10%',   r=>r.mechaPct<10],
  ['10-20%', r=>r.mechaPct>=10&&r.mechaPct<20],
  ['20-30%', r=>r.mechaPct>=20&&r.mechaPct<30],
  ['30-50%', r=>r.mechaPct>=30&&r.mechaPct<50],
  ['50-70%', r=>r.mechaPct>=50&&r.mechaPct<70],
  ['>=70%',  r=>r.mechaPct>=70],
];
console.log(('Mecha').padEnd(8)+('LONG').padStart(22)+('SHORT').padStart(22));
console.log('-'.repeat(54));
for(const[lbl,fn] of mechBuckets){
  const lng=g.filter(r=>r.dir==='LONG'&&fn(r));
  const sht=g.filter(r=>r.dir==='SHORT'&&fn(r));
  if(!lng.length&&!sht.length) continue;
  console.log(lbl.padEnd(8)+(' '+(lng.length?bucket(lng):'—')).padEnd(22)+(' '+(sht.length?bucket(sht):'—')).padEnd(22));
}

// Por vol
console.log('\n── WR por volRatio ──────────────────────────────────────────');
const volBuckets=[
  ['<0.5x',  r=>r.volRatio<0.5],
  ['0.5-1x', r=>r.volRatio>=0.5&&r.volRatio<1.0],
  ['1-1.5x', r=>r.volRatio>=1.0&&r.volRatio<1.5],
  ['1.5-2x', r=>r.volRatio>=1.5&&r.volRatio<2.0],
  ['2-3x',   r=>r.volRatio>=2.0&&r.volRatio<3.0],
  ['>=3x',   r=>r.volRatio>=3.0],
];
console.log(('Vol').padEnd(8)+('LONG').padStart(22)+('SHORT').padStart(22));
console.log('-'.repeat(54));
for(const[lbl,fn] of volBuckets){
  const lng=g.filter(r=>r.dir==='LONG'&&fn(r));
  const sht=g.filter(r=>r.dir==='SHORT'&&fn(r));
  if(!lng.length&&!sht.length) continue;
  console.log(lbl.padEnd(8)+(' '+(lng.length?bucket(lng):'—')).padEnd(22)+(' '+(sht.length?bucket(sht):'—')).padEnd(22));
}

console.log('\n→ Si ves N>=5 con WR<45% en algún bucket — candidato a veto.');
console.log('→ Agregar regla en: scripts/motor/src/colibri/bb-ema-filters/filter.types.ts\n');
