'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// Modelo Integrado T1 + ET — 4 configuraciones TP/SL  (2026-06-02)
//
// Por símbolo — qué modelo(s) correr:
//   AMBOS:   APT SUI OP ATOM NEAR SOL LINK ARB LDO PENDLE
//   SOLO T1: INJ WLD DOT SEI AVAX
//   SOLO ET: RUNE TIA
//   NINGUNO: STX (descartado)
//
// 4 configs: SL1/TP1 | SL0.5/TP1 | SL2/TP2 | SL1/TP1.5
// Capital: $300 × 10x leverage
// ─────────────────────────────────────────────────────────────────────────────
const fs=require('fs'),path=require('path');

const MODEL_MAP = {
  APTUSDT:    'BOTH', SUIUSDT:    'BOTH', OPUSDT:     'BOTH',
  ATOMUSDT:   'BOTH', NEARUSDT:   'BOTH', SOLUSDT:    'BOTH',
  LINKUSDT:   'BOTH', ARBUSDT:    'BOTH', LDOUSDT:    'BOTH',
  PENDLEUSDT: 'BOTH',
  INJUSDT:    'T1',   WLDUSDT:    'T1',   DOTUSDT:    'T1',
  SEIUSDT:    'T1',   AVAXUSDT:   'T1',
  RUNEUSDT:   'ET',   TIAUSDT:    'ET',
  // STX: descartado — no incluido
};

const SYMBOLS = Object.keys(MODEL_MAP);
const DATA_DIR = path.join(__dirname, '../colibri/sim/data');

const BB_L=20, BB_M=2, KC_P=20, KC_M=1.5, CI_L=14, CI_T=45;
const SQZ_ET=6, LONG_THR=0.030;
const MAX_B=96, CAPITAL=300, LEV=10;

const CONFIGS = [
  { label: 'SL 1.0% / TP 1.0%', sl:0.010, tp:0.010 },
  { label: 'SL 0.5% / TP 1.0%', sl:0.005, tp:0.010 },
  { label: 'SL 2.0% / TP 2.0%', sl:0.020, tp:0.020 },
  { label: 'SL 1.0% / TP 1.5%', sl:0.010, tp:0.015 },
  { label: 'SL 0.5% / TP 1.5%', sl:0.005, tp:0.015 },
];

// ── MATH ─────────────────────────────────────────────────────────────────────
const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrF=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}
function mh1h(bars){const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];}),fa=ema(cl,12),sl_=ema(cl,26),ln=fa.map((f,i)=>f-sl_[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map(),pK=new Map();ks.forEach((k,i)=>{bK.set(k,ht[i]);pK.set(k,i>0?ht[i-1]:NaN);});return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return{h:bK.get(k)??NaN,p:pK.get(k)??NaN};});}

function sim(bars,i,dir,sl_pct,tp_pct){
  const e=bars[i].c;
  const tp=dir==='SHORT'?e*(1-tp_pct):e*(1+tp_pct);
  const sl=dir==='SHORT'?e*(1+sl_pct):e*(1-sl_pct);
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(dir==='SHORT'){if(bars[j].l<=tp)return'TP';if(bars[j].h>=sl)return'SL';}
    else{if(bars[j].h>=tp)return'TP';if(bars[j].l<=sl)return'SL';}
  }
  return'OPEN';
}

// ── COLLECT SIGNALS (model-agnostic, store per sym×type) ─────────────────────
// signals[sym] = [ {type:'T1'|'ET', barIdx, dir}, ... ]
const rawSignals = {};
for(const sym of SYMBOLS) rawSignals[sym]=[];

for(const sym of SYMBOLS){
  const model=MODEL_MAP[sym];
  const file=path.join(DATA_DIR,sym+'-15m.json');
  if(!fs.existsSync(file)){console.log('SKIP '+sym);continue;}
  const raw=JSON.parse(fs.readFileSync(file,'utf8'));
  const isA=Array.isArray(raw[0]);
  const bars=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
  const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
  const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
  const e20=ema(cl,20),aV=atrF(hi,lo,cl,KC_P);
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

    if((model==='T1'||model==='BOTH')&&sqE[i]&&ciV[i]<CI_T){
      const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
      if(sUp||sDn){
        const sCI=ciV[i]<35?1:0,sSqz=sqD[i-1]>=5?1:0,sVol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
        const sMacd=sUp?(bull?1:0):(bear?1:0),score=sCI+sSqz+sVol+sMacd;
        if(score>=3&&((sUp&&bull)||(sDn&&bear)))
          rawSignals[sym].push({type:'T1',barIdx:i,bars,dir:sUp?'LONG':'SHORT'});
      }
    }

    if(model==='ET'||model==='BOTH'){
      if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
      if(sqO[i]&&ciV[i]<CI_T&&sqD[i]>=SQZ_ET&&!isNaN(bU[i])){
        if(hi[i]>=bU[i]&&bear&&i-etLastS>=4){etLastS=i;rawSignals[sym].push({type:'ET',barIdx:i,bars,dir:'SHORT'});}
        if(lo[i]<=bDn[i]*(1+LONG_THR)&&bull&&i-etLastL>=4){etLastL=i;rawSignals[sym].push({type:'ET',barIdx:i,bars,dir:'LONG'});}
      }
    }
  }
}

// ── RUN 4 CONFIGS ─────────────────────────────────────────────────────────────
const MONTHS=13.2;
console.log('\n'+'═'.repeat(92));
console.log('MODELO INTEGRADO — T1 + ET por símbolo | $300 × 10x | ~13 meses | 17 símbolos activos');
console.log('═'.repeat(92));

for(const cfg of CONFIGS){
  const WIN=CAPITAL*LEV*cfg.tp, LOSS=CAPITAL*LEV*cfg.sl;
  let totalN=0,totalTP=0,totalSL=0,totalPnl=0;
  const symRows=[];

  for(const sym of SYMBOLS){
    const sigs=rawSignals[sym];
    let tp=0,sl=0,open=0,pnl=0;
    for(const sig of sigs){
      const oc=sim(sig.bars,sig.barIdx,sig.dir,cfg.sl,cfg.tp);
      if(oc==='TP'){tp++;pnl+=WIN;}
      else if(oc==='SL'){sl++;pnl-=LOSS;}
      else open++;
    }
    const n=tp+sl+open,wr=tp+sl>0?(tp/(tp+sl)*100):0;
    totalN+=n;totalTP+=tp;totalSL+=sl;totalPnl+=pnl;
    symRows.push({sym:sym.replace('USDT',''),model:MODEL_MAP[sym],n,tp,sl,wr,pnl,pm:pnl/MONTHS});
  }

  const globalWR=totalTP+totalSL>0?(totalTP/(totalTP+totalSL)*100):0;

  console.log(`\n── ${cfg.label} | Win=+$${(WIN).toFixed(0)} Loss=-$${(LOSS).toFixed(0)} ─────────────────────────────────────────`);
  console.log(`   GLOBAL: N=${totalN} (${(totalN/MONTHS).toFixed(1)}/mes) | WR=${globalWR.toFixed(1)}% | PnL $${totalPnl.toFixed(0)} | $${(totalPnl/MONTHS).toFixed(0)}/mes`);
  console.log(`\n   ${'Symbol'.padEnd(10)} ${'Model'.padEnd(7)} ${'N'.padStart(5)} ${'WR%'.padStart(6)} ${'PnL $'.padStart(8)} ${'$/mes'.padStart(8)}`);
  console.log('   '+'-'.repeat(52));
  for(const r of symRows.sort((a,b)=>b.pm-a.pm)){
    const pnlStr=(r.pnl>=0?'+':'')+r.pnl.toFixed(0);
    const pmStr=(r.pm>=0?'+':'')+r.pm.toFixed(0);
    console.log(`   ${r.sym.padEnd(10)} ${r.model.padEnd(7)} ${r.n.toString().padStart(5)} ${r.wr.toFixed(1).padStart(6)} ${'$'+pnlStr}.padStart(8)} ${'$'+pmStr}.padStart(8)}`);
  }
}

// ── RESUMEN CONFIGS ───────────────────────────────────────────────────────────
console.log('\n'+'═'.repeat(60));
console.log('RESUMEN — $/mes por configuración');
console.log('═'.repeat(60));
console.log(('Config').padEnd(24)+('N/mes').padStart(7)+('WR%').padStart(7)+('$/mes').padStart(9)+('$/año').padStart(10));
console.log('-'.repeat(58));

for(const cfg of CONFIGS){
  const WIN=CAPITAL*LEV*cfg.tp,LOSS=CAPITAL*LEV*cfg.sl;
  let tp=0,sl=0,pnl=0,n=0;
  for(const sym of SYMBOLS){
    for(const sig of rawSignals[sym]){
      const oc=sim(sig.bars,sig.barIdx,sig.dir,cfg.sl,cfg.tp);
      n++;
      if(oc==='TP'){tp++;pnl+=WIN;}else if(oc==='SL'){sl++;pnl-=LOSS;}
    }
  }
  const wr=tp+sl>0?(tp/(tp+sl)*100):0;
  console.log(cfg.label.padEnd(24)+(n/MONTHS).toFixed(1).padStart(7)+wr.toFixed(1).padStart(7)+('$'+(pnl/MONTHS).toFixed(0)).padStart(9)+('$'+(pnl/MONTHS*12).toFixed(0)).padStart(10));
}
