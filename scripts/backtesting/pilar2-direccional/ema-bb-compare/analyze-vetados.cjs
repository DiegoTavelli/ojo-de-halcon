'use strict';
const fs=require('fs'),path=require('path');
const MODEL_MAP={APTUSDT:'BOTH',SUIUSDT:'BOTH',OPUSDT:'BOTH',ATOMUSDT:'BOTH',NEARUSDT:'BOTH',SOLUSDT:'BOTH',LINKUSDT:'BOTH',ARBUSDT:'BOTH',LDOUSDT:'BOTH',PENDLEUSDT:'BOTH',INJUSDT:'T1',WLDUSDT:'T1',DOTUSDT:'T1',SEIUSDT:'T1',AVAXUSDT:'T1',RUNEUSDT:'ET',TIAUSDT:'ET'};
const SYMBOLS=Object.keys(MODEL_MAP);
const DATA_DIR=path.join(__dirname,'../colibri/sim/data');
const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14,CI_T=45,SQZ_ET=6,LONG_THR=0.030;
const TP=0.01,SL=0.01,MAX_B=96,CAPITAL=300,LEV=10,WIN=CAPITAL*LEV*TP,MONTHS=13.2;

const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std2=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrF=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}
function mh1h(bars){const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];}),fa=ema(cl,12),sl_=ema(cl,26),ln=fa.map((f,i)=>f-sl_[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map(),pK=new Map();ks.forEach((k,i)=>{bK.set(k,ht[i]);pK.set(k,i>0?ht[i-1]:NaN);});return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return{h:bK.get(k)??NaN,p:pK.get(k)??NaN};});}
function sim(bars,i,dir){const e=bars[i].c,tp_=dir==='SHORT'?e*(1-TP):e*(1+TP),sl_=dir==='SHORT'?e*(1+SL):e*(1-SL);for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){if(dir==='SHORT'){if(bars[j].l<=tp_)return'TP';if(bars[j].h>=sl_)return'SL';}else{if(bars[j].h>=tp_)return'TP';if(bars[j].l<=sl_)return'SL';}}return'OPEN';}
function applyFilter(sym,dir,hourUTC,volRatio,mechaPct){
  const s=sym.replace('USDT','');
  if(s==='APT'&&dir==='SHORT'&&[17,9,23].includes(hourUTC)) return 'APT SHORT h'+hourUTC;
  if(s==='APT'&&dir==='SHORT'&&mechaPct>=50) return 'APT SHORT mecha>=50%';
  if(s==='AVAX'&&dir==='SHORT'&&mechaPct>=60) return 'AVAX SHORT mecha>=60%';
  if(s==='DOT'&&dir==='SHORT'&&[18,19].includes(hourUTC)) return 'DOT SHORT h'+hourUTC;
  if(s==='DOT'&&dir==='SHORT'&&mechaPct>=60) return 'DOT SHORT mecha>=60%';
  if(s==='DOT'&&volRatio<0.5) return 'DOT vol<0.5x';
  if(s==='NEAR'&&hourUTC>=21) return 'NEAR h>=21';
  if(s==='NEAR'&&mechaPct>=60) return 'NEAR mecha>=60%';
  if(s==='NEAR'&&volRatio<0.2) return 'NEAR vol<0.2x';
  if(s==='SOL'&&dir==='SHORT'&&hourUTC>=21) return 'SOL SHORT h>=21';
  if(s==='SUI'&&dir==='SHORT'&&[4,17,19,22].includes(hourUTC)) return 'SUI SHORT h'+hourUTC;
  if(s==='SUI'&&dir==='SHORT'&&mechaPct>=50) return 'SUI SHORT mecha>=50%';
  return null;
}

const vetados=[];
for(const sym of SYMBOLS){
  const model=MODEL_MAP[sym];
  const file=path.join(DATA_DIR,sym+'-15m.json');
  if(!fs.existsSync(file))continue;
  const raw=JSON.parse(fs.readFileSync(file,'utf8'));
  const isA=Array.isArray(raw[0]);
  const bars=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
  const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
  const bM=sma(cl,BB_L),bD=std2(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
  const e20=ema(cl,20),aV=atrF(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
  const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]),sqE=sqO.map((s,i)=>i>0&&!s&&sqO[i-1]);
  const ciV=ciF(hi,lo,cl,CI_L),mh=mh1h(bars),vSma=sma(vl,20);
  const slope=cl.map((c,i)=>i<3?0:(e20[i]-e20[i-3])/e20[i-3]);
  const sqD=new Array(bars.length).fill(0);let dur=0;
  for(let i=0;i<bars.length;i++)sqD[i]=sqO[i]?++dur:(dur=0,0);
  const st=Math.max(CI_L,BB_L,KC_P)+2;let etLastS=-999,etLastL=-999;

  for(let i=st;i<bars.length-MAX_B;i++){
    const mV=mh[i].h,mP=mh[i].p;
    const bull=!isNaN(mV)&&mV>0&&mV>mP,bear=!isNaN(mV)&&mV<0&&mV<mP;
    const range=hi[i]-lo[i];
    const wT=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
    const wB=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
    const hourUTC=new Date(bars[i].t).getUTCHours();
    const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;

    const check=(dir,src)=>{
      const mech=dir==='SHORT'?wT:wB;
      const veto=applyFilter(sym,dir,hourUTC,volRatio,mech);
      if(veto){
        const oc=sim(bars,i,dir);
        vetados.push({sym:sym.replace('USDT',''),dir,src,veto,outcome:oc,
          hourUTC,volRatio:+volRatio.toFixed(2),mechaPct:+mech.toFixed(1),
          pnl:oc==='TP'?WIN:oc==='SL'?-WIN:0,
          date:new Date(bars[i].t).toISOString().slice(0,10)});
      }
    };

    if((model==='T1'||model==='BOTH')&&sqE[i]&&ciV[i]<CI_T){
      const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
      if(sUp||sDn){
        const s_ci=ciV[i]<35?1:0,s_sqz=sqD[i-1]>=5?1:0,s_vol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
        const s_m=sUp?(bull?1:0):(bear?1:0),score=s_ci+s_sqz+s_vol+s_m;
        if(score>=3&&((sUp&&bull)||(sDn&&bear)))check(sUp?'LONG':'SHORT','T1');
      }
    }
    if(model==='ET'||model==='BOTH'){
      if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
      if(sqO[i]&&ciV[i]<CI_T&&sqD[i]>=SQZ_ET&&!isNaN(bU[i])){
        if(hi[i]>=bU[i]&&bear&&i-etLastS>=4){etLastS=i;check('SHORT','ET');}
        if(lo[i]<=bDn[i]*(1+LONG_THR)&&bull&&i-etLastL>=4){etLastL=i;check('LONG','ET');}
      }
    }
  }
}

// ── OUTPUT ───────────────────────────────────────────────────────────────────
const gTP=vetados.filter(v=>v.outcome==='TP').length;
const gSL=vetados.filter(v=>v.outcome==='SL').length;
const gPnl=vetados.reduce((s,v)=>s+v.pnl,0);

console.log('\n' + '='.repeat(65));
console.log('TRADES VETADOS — analisis detallado');
console.log('='.repeat(65));
console.log('TOTAL: '+vetados.length+' | TP='+gTP+' SL='+gSL+' | WR='+(gTP/(gTP+gSL)*100).toFixed(1)+'% | PnL $'+gPnl.toFixed(0));
console.log('');

// Por razón de veto
const byVeto={};
for(const v of vetados){
  if(!byVeto[v.veto])byVeto[v.veto]={n:0,tp:0,sl:0,pnl:0};
  byVeto[v.veto].n++;
  if(v.outcome==='TP')byVeto[v.veto].tp++;
  else if(v.outcome==='SL')byVeto[v.veto].sl++;
  byVeto[v.veto].pnl+=v.pnl;
}
console.log('POR RAZON DE VETO:');
console.log(('Razon').padEnd(28)+('N').padStart(4)+('TP').padStart(4)+('SL').padStart(4)+('WR%').padStart(7)+('PnL$').padStart(8));
console.log('-'.repeat(55));
for(const[reason,data] of Object.entries(byVeto).sort((a,b)=>b[1].n-a[1].n)){
  const wr=data.tp+data.sl>0?(data.tp/(data.tp+data.sl)*100).toFixed(1):'--';
  console.log(reason.padEnd(28)+String(data.n).padStart(4)+String(data.tp).padStart(4)+String(data.sl).padStart(4)+wr.padStart(7)+('$'+data.pnl.toFixed(0)).padStart(8));
}

// Uno a uno
console.log('\nTRADE POR TRADE:');
console.log(('Sym').padEnd(6)+('Dir').padEnd(7)+('Src').padEnd(5)+('h').padStart(3)+('vol').padStart(6)+('mech').padStart(6)+('Result').padStart(8)+('Pnl').padStart(6)+('  Fecha'));
console.log('-'.repeat(62));
for(const v of vetados){
  console.log(v.sym.padEnd(6)+v.dir.padEnd(7)+v.src.padEnd(5)+String(v.hourUTC).padStart(3)+String(v.volRatio).padStart(6)+String(v.mechaPct).padStart(6)+v.outcome.padStart(8)+('$'+v.pnl.toFixed(0)).padStart(6)+'  '+v.date+'  '+v.veto);
}
