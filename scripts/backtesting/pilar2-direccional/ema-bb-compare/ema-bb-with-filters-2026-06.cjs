'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// Backtest integrado T1 + ET + filtros por símbolo  (2026-06-02)
// Compara: sin filtro vs con filtro (mechaPct, hourUTC, volRatio vetos)
// Capital: $300 × 10x | SL 1% / TP 1%
// ─────────────────────────────────────────────────────────────────────────────
const fs=require('fs'),path=require('path');

const MODEL_MAP={
  APTUSDT:'BOTH',SUIUSDT:'BOTH',OPUSDT:'BOTH',ATOMUSDT:'BOTH',NEARUSDT:'BOTH',
  SOLUSDT:'BOTH',LINKUSDT:'BOTH',ARBUSDT:'BOTH',LDOUSDT:'BOTH',PENDLEUSDT:'BOTH',
  INJUSDT:'T1',WLDUSDT:'T1',DOTUSDT:'T1',SEIUSDT:'T1',AVAXUSDT:'T1',
  RUNEUSDT:'ET',TIAUSDT:'ET',
};
const SYMBOLS=Object.keys(MODEL_MAP);
const DATA_DIR=path.join(__dirname,'../colibri/sim/data');

const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14,CI_T=45;
const SQZ_ET=6,LONG_THR=0.030;
const TP=0.01,SL=0.01,MAX_B=96,CAPITAL=300,LEV=10,WIN=CAPITAL*LEV*TP;
const MONTHS=13.2;

// ── MATH ─────────────────────────────────────────────────────────────────────
const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrF=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}
function mh1h(bars){const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];}),fa=ema(cl,12),sl_=ema(cl,26),ln=fa.map((f,i)=>f-sl_[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map(),pK=new Map();ks.forEach((k,i)=>{bK.set(k,ht[i]);pK.set(k,i>0?ht[i-1]:NaN);});return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return{h:bK.get(k)??NaN,p:pK.get(k)??NaN};});}
function sim(bars,i,dir){const e=bars[i].c,tp_=dir==='SHORT'?e*(1-TP):e*(1+TP),sl_=dir==='SHORT'?e*(1+SL):e*(1-SL);for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){if(dir==='SHORT'){if(bars[j].l<=tp_)return'TP';if(bars[j].h>=sl_)return'SL';}else{if(bars[j].h>=tp_)return'TP';if(bars[j].l<=sl_)return'SL';}}return'OPEN';}

// ── FILTERS — vetos por símbolo (todos los 16 calibrados) ────────────────────
// Retorna null = pasar | string = veto (razón)
function applyFilter(sym,dir,hourUTC,volRatio,mechaPct){
  const s=sym.replace('USDT','');
  switch(s){
    case 'APT':
      if(dir==='SHORT'&&[9,17].includes(hourUTC)) return `APT SHORT h${hourUTC}`;
      if(dir==='SHORT'&&mechaPct>=50) return `APT SHORT mecha≥50%`;
      break;
    case 'SUI':
      if(dir==='SHORT'&&[4,17,19,22].includes(hourUTC)) return `SUI SHORT h${hourUTC}`;
      if(dir==='SHORT'&&mechaPct>=50) return `SUI SHORT mecha≥50%`;
      break;
    case 'NEAR':
      if(hourUTC>=21) return `NEAR h${hourUTC}≥21`;
      if(mechaPct>=60) return `NEAR mecha≥60%`;
      break;
    case 'SOL':
      if(dir==='SHORT'&&hourUTC>=21) return `SOL SHORT h${hourUTC}≥21`;
      break;
    case 'DOT':
      if(dir==='SHORT'&&[18,19].includes(hourUTC)) return `DOT SHORT h${hourUTC}`;
      if(dir==='SHORT'&&mechaPct>=60) return `DOT SHORT mecha≥60%`;
      break;
    case 'AVAX':
      if(dir==='SHORT'&&mechaPct>=60) return `AVAX SHORT mecha≥60%`;
      break;
    case 'LINK':
      if(dir==='SHORT') return `LINK SHORT veto total`;
      break;
    case 'ARB':
      if(dir==='SHORT'&&mechaPct>=10&&mechaPct<=20) return `ARB SHORT mecha 10-20%`;
      if(dir==='LONG'&&hourUTC===13) return `ARB LONG h13`;
      break;
    case 'LDO':
      if(hourUTC===16) return `LDO h16 ambas dirs`;
      if(dir==='LONG'&&hourUTC===22) return `LDO LONG h22`;
      break;
    case 'PENDLE':
      if(dir==='SHORT'&&volRatio>=2&&volRatio<=3) return `PENDLE SHORT vol 2-3x`;
      if(dir==='LONG'&&hourUTC===14) return `PENDLE LONG h14`;
      break;
    case 'SEI':
      if(dir==='LONG') return `SEI LONG veto total`;
      break;
    case 'WLD':
      if(dir==='LONG'&&volRatio>=2&&volRatio<=3) return `WLD LONG vol 2-3x`;
      break;
    case 'OP':
      if(dir==='LONG'&&hourUTC===12) return `OP LONG h12`;
      break;
    // ATOM, INJ, RUNE, TIA — PASS
  }
  return null;
}

// ── MAIN ─────────────────────────────────────────────────────────────────────
const noFilter=[],withFilter=[];

for(const sym of SYMBOLS){
  const model=MODEL_MAP[sym];
  const file=path.join(DATA_DIR,sym+'-15m.json');
  if(!fs.existsSync(file)){console.log('SKIP '+sym);continue;}
  const raw=JSON.parse(fs.readFileSync(file,'utf8'));
  const isA=Array.isArray(raw[0]);
  const bars=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
  const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
  const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
  const e20=ema(cl,20),aV=atrF(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
  const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]),sqE=sqO.map((s,i)=>i>0&&!s&&sqO[i-1]);
  const ciV=ciF(hi,lo,cl,CI_L),mh=mh1h(bars),vSma=sma(vl,20);
  const slope=cl.map((c,i)=>i<3?0:(e20[i]-e20[i-3])/e20[i-3]);
  const sqD=new Array(bars.length).fill(0);let dur=0;
  for(let i=0;i<bars.length;i++)sqD[i]=sqO[i]?++dur:(dur=0,0);
  const st=Math.max(CI_L,BB_L,KC_P)+2;
  let etLastS=-999,etLastL=-999;

  for(let i=st;i<bars.length-MAX_B;i++){
    const mV=mh[i].h,mP=mh[i].p;
    const bull=!isNaN(mV)&&mV>0&&mV>mP,bear=!isNaN(mV)&&mV<0&&mV<mP;

    // mechaPct de la vela actual
    const range=hi[i]-lo[i];
    const wickTop=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
    const wickBot=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
    const hourUTC=new Date(bars[i].t).getUTCHours();
    const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;

    const addSignal=(dir,src)=>{
      const mechaPct=dir==='SHORT'?wickTop:wickBot;
      const outcome=sim(bars,i,dir);
      const pnl=outcome==='TP'?WIN:outcome==='SL'?-WIN:0;
      const base={symbol:sym,dir,src,outcome,pnl};
      noFilter.push(base);
      const veto=applyFilter(sym,dir,hourUTC,volRatio,mechaPct);
      if(!veto) withFilter.push({...base,mechaPct:+mechaPct.toFixed(1),hourUTC,volRatio:+volRatio.toFixed(2)});
    };

    // T1
    if((model==='T1'||model==='BOTH')&&sqE[i]&&ciV[i]<CI_T){
      const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
      if(sUp||sDn){
        const s_ci=ciV[i]<35?1:0,s_sqz=sqD[i-1]>=5?1:0,s_vol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
        const s_m=sUp?(bull?1:0):(bear?1:0),score=s_ci+s_sqz+s_vol+s_m;
        if(score>=3&&((sUp&&bull)||(sDn&&bear))) addSignal(sUp?'LONG':'SHORT','T1');
      }
    }
    // ET
    if(model==='ET'||model==='BOTH'){
      if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
      if(sqO[i]&&ciV[i]<CI_T&&sqD[i]>=SQZ_ET&&!isNaN(bU[i])){
        if(hi[i]>=bU[i]&&bear&&i-etLastS>=4){etLastS=i;addSignal('SHORT','ET');}
        if(lo[i]<=bDn[i]*(1+LONG_THR)&&bull&&i-etLastL>=4){etLastL=i;addSignal('LONG','ET');}
      }
    }
  }
}

// ── OUTPUT ───────────────────────────────────────────────────────────────────
function stats(arr){
  const n=arr.length,tp=arr.filter(r=>r.outcome==='TP').length,sl=arr.filter(r=>r.outcome==='SL').length,op=arr.filter(r=>r.outcome==='OPEN').length;
  return{n,tp,sl,op,wr:tp+sl>0?(tp/(tp+sl)*100):0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};
}

const g0=stats(noFilter),gF=stats(withFilter);
console.log('\n'+'═'.repeat(80));
console.log('  INTEGRADO T1+ET — SIN FILTRO vs CON FILTRO | $300×10x | SL1%/TP1% | 13.2 meses');
console.log('═'.repeat(80));
console.log(`\n  SIN FILTRO:  N=${g0.n} (${(g0.n/MONTHS).toFixed(1)}/mes) | WR=${g0.wr.toFixed(1)}% | TP=${g0.tp} SL=${g0.sl} OPEN=${g0.op} | $${g0.pnl.toFixed(0)} total | $${(g0.pnl/MONTHS).toFixed(0)}/mes`);
console.log(`  CON FILTRO:  N=${gF.n} (${(gF.n/MONTHS).toFixed(1)}/mes) | WR=${gF.wr.toFixed(1)}% | TP=${gF.tp} SL=${gF.sl} OPEN=${gF.op} | $${gF.pnl.toFixed(0)} total | $${(gF.pnl/MONTHS).toFixed(0)}/mes`);
const vetados=g0.n-gF.n;
console.log(`  Vetados:     ${vetados} trades (${(vetados/g0.n*100).toFixed(1)}% del total) | Mejora PnL: +$${(gF.pnl-g0.pnl).toFixed(0)} (+${((gF.pnl-g0.pnl)/Math.abs(g0.pnl)*100).toFixed(1)}%)`);

// ── POR FUENTE ────────────────────────────────────────────────────────────────
console.log('\n── POR FUENTE (CON FILTRO) ──────────────────────────────────────────────────');
for(const src of ['T1','ET']){
  const r=stats(withFilter.filter(x=>x.src===src));
  if(r.n===0) continue;
  console.log(`  ${src}:  N=${r.n} (${(r.n/MONTHS).toFixed(1)}/mes) | WR=${r.wr.toFixed(1)}% | TP=${r.tp} SL=${r.sl} | $${(r.pnl/MONTHS).toFixed(0)}/mes`);
}

// ── POR DIRECCIÓN ────────────────────────────────────────────────────────────
console.log('\n── POR DIRECCIÓN (CON FILTRO) ───────────────────────────────────────────────');
for(const dir of ['SHORT','LONG']){
  const r=stats(withFilter.filter(x=>x.dir===dir));
  if(r.n===0) continue;
  console.log(`  ${dir}: N=${r.n} (${(r.n/MONTHS).toFixed(1)}/mes) | WR=${r.wr.toFixed(1)}% | TP=${r.tp} SL=${r.sl} | $${(r.pnl/MONTHS).toFixed(0)}/mes`);
}

// ── POR SÍMBOLO DETALLADO ─────────────────────────────────────────────────────
console.log('\n── POR SÍMBOLO — CON FILTRO (SHORT vs LONG vs T1 vs ET) ────────────────────');
const H='Sym'.padEnd(8)+'Model'.padEnd(6)+'N'.padStart(4)+'  WR%'.padStart(6)+'$/mes'.padStart(7)+'  |SH_N'.padStart(7)+'SH_WR%'.padStart(8)+'SH$/m'.padStart(7)+'  |LG_N'.padStart(7)+'LG_WR%'.padStart(8)+'LG$/m'.padStart(7)+'  |T1_N'.padStart(7)+'T1_WR%'.padStart(8)+'  |ET_N'.padStart(7)+'ET_WR%'.padStart(8);
console.log(H);
console.log('-'.repeat(H.length));
for(const sym of SYMBOLS){
  const model=MODEL_MAP[sym];
  const all=stats(withFilter.filter(r=>r.symbol===sym));
  const sh=stats(withFilter.filter(r=>r.symbol===sym&&r.dir==='SHORT'));
  const lg=stats(withFilter.filter(r=>r.symbol===sym&&r.dir==='LONG'));
  const t1=stats(withFilter.filter(r=>r.symbol===sym&&r.src==='T1'));
  const et=stats(withFilter.filter(r=>r.symbol===sym&&r.src==='ET'));
  const pf=v=>(v>=0?'+':'')+v.toFixed(0);
  console.log(
    sym.replace('USDT','').padEnd(8)+
    model.padEnd(6)+
    String(all.n).padStart(4)+
    all.wr.toFixed(1).padStart(6)+'%'+
    ('$'+pf(all.pnl/MONTHS)).padStart(7)+
    '  |'+String(sh.n).padStart(5)+
    (sh.n?sh.wr.toFixed(1):'--').padStart(7)+'%'+
    ('$'+pf(sh.pnl/MONTHS)).padStart(7)+
    '  |'+String(lg.n).padStart(5)+
    (lg.n?lg.wr.toFixed(1):'--').padStart(7)+'%'+
    ('$'+pf(lg.pnl/MONTHS)).padStart(7)+
    '  |'+String(t1.n).padStart(5)+
    (t1.n?t1.wr.toFixed(1):'--').padStart(7)+'%'+
    '  |'+String(et.n).padStart(5)+
    (et.n?et.wr.toFixed(1):'--').padStart(7)+'%'
  );
}

// ── MEJORES Y PEORES ──────────────────────────────────────────────────────────
const byPnl=SYMBOLS.map(sym=>({sym,pnl:stats(withFilter.filter(r=>r.symbol===sym)).pnl/MONTHS})).sort((a,b)=>b.pnl-a.pnl);
console.log('\n── RANKING POR $/MES (CON FILTRO) ──────────────────────────────────────────');
byPnl.forEach((x,i)=>console.log(`  ${String(i+1).padStart(2)}. ${x.sym.replace('USDT','').padEnd(8)} $${x.pnl.toFixed(1)}/mes`));
