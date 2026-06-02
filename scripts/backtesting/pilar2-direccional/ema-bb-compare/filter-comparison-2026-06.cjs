'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// Comparación de filtros: SIN FILTRO vs FILTRO VIEJO vs FILTER DEFAULT
// T1 + ET model | $300×10x | SL1%/TP1% | 13.2 meses
//
// Grupos:
//   OLD (7): SOL NEAR AVAX DOT LINK APT SUI — tienen filtros calibrados BB dual v1
//   NEW (10): OP ATOM ARB LDO PENDLE INJ WLD SEI RUNE TIA — filterDefault en producción
//
// filterDefault en backtest: sin btcBias (no disponible en klines)
//   score = vol(0-3) - mecha≥60%(-1) | threshold=2 (≈ btcBias NEUTRAL promedio)
// ─────────────────────────────────────────────────────────────────────────────
const fs=require('fs'),path=require('path');

const MODEL_MAP={
  // OLD — calibrados BB dual v1
  SOLUSDT:'BOTH',NEARUSDT:'BOTH',AVAXUSDT:'T1',DOTUSDT:'T1',LINKUSDT:'BOTH',APTUSDT:'BOTH',SUIUSDT:'BOTH',
  // NEW — filterDefault en producción
  OPUSDT:'BOTH',ATOMUSDT:'BOTH',ARBUSDT:'BOTH',LDOUSDT:'BOTH',PENDLEUSDT:'BOTH',
  INJUSDT:'T1',WLDUSDT:'T1',SEIUSDT:'T1',RUNEUSDT:'ET',TIAUSDT:'ET',
};
const OLD_SYMS=new Set(['SOLUSDT','NEARUSDT','AVAXUSDT','DOTUSDT','LINKUSDT','APTUSDT','SUIUSDT']);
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

// ── FILTRO VIEJO CALIBRADO (BB dual v1) ───────────────────────────────────────
// Vetos basados en hourUTC + mechaPct + volRatio calibrados con señales de banda exterior
function applyOldFilter(sym,dir,hourUTC,volRatio,mechaPct){
  const s=sym.replace('USDT','');
  switch(s){
    case 'APT':
      if(dir==='SHORT'&&[9,17].includes(hourUTC)) return`APT SHORT h${hourUTC}`;
      if(dir==='SHORT'&&mechaPct>=50) return`APT SHORT mecha≥50%`;
      break;
    case 'SUI':
      if(dir==='SHORT'&&[4,17,19,22].includes(hourUTC)) return`SUI SHORT h${hourUTC}`;
      if(dir==='SHORT'&&mechaPct>=50) return`SUI SHORT mecha≥50%`;
      break;
    case 'NEAR':
      if(hourUTC>=21) return`NEAR h${hourUTC}≥21`;
      if(mechaPct>=60) return`NEAR mecha≥60%`;
      break;
    case 'SOL':
      if(dir==='SHORT'&&hourUTC>=21) return`SOL SHORT h${hourUTC}≥21`;
      break;
    case 'DOT':
      if(dir==='SHORT'&&[18,19].includes(hourUTC)) return`DOT SHORT h${hourUTC}`;
      if(dir==='SHORT'&&mechaPct>=60) return`DOT SHORT mecha≥60%`;
      break;
    case 'AVAX':
      if(dir==='SHORT'&&mechaPct>=60) return`AVAX SHORT mecha≥60%`;
      break;
    case 'LINK':
      if(dir==='SHORT') return`LINK SHORT veto total`;
      break;
  }
  return null;
}

// ── FILTER DEFAULT (nuevo genérico) ───────────────────────────────────────────
// Versión backtest: sin btcBias (no en klines) → threshold=2 (≈ btcBias NEUTRAL)
// En producción btcBias puede sumar +1 (NEUTRAL) o +2 (aligned), threshold real=4
// Sin btcBias, threshold efectivo = 4 - 1(avg) = 3 → usamos 2 para no sobre-vetar
function applyFilterDefault(dir,volRatio,mechaPct){
  let score=0;
  if(volRatio>=2.0) score+=3;
  else if(volRatio>=1.2) score+=2;
  else if(volRatio>=0.8) score+=1;
  if(mechaPct>=60) score-=1;
  // threshold=2: vol≥1.2 + mecha<60% pasa | vol<0.8 siempre falla
  if(score<2) return`default score=${score}<2 (vol=${volRatio.toFixed(2)} mecha=${mechaPct.toFixed(0)}%)`;
  return null;
}

// ── MAIN ─────────────────────────────────────────────────────────────────────
const raw_all=[], old_all=[], def_all=[];

for(const sym of SYMBOLS){
  const model=MODEL_MAP[sym];
  const file=path.join(DATA_DIR,sym+'-15m.json');
  if(!fs.existsSync(file)){console.log('SKIP '+sym+' (sin datos)');continue;}
  const rawData=JSON.parse(fs.readFileSync(file,'utf8'));
  const isA=Array.isArray(rawData[0]);
  const bars=rawData.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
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
      // Columna 1: sin filtro
      raw_all.push(base);
      // Columna 2: filtro viejo calibrado (solo OLD, NEW pasa siempre)
      const oldVeto=OLD_SYMS.has(sym)?applyOldFilter(sym,dir,hourUTC,volRatio,mechaPct):null;
      if(!oldVeto) old_all.push({...base,hourUTC,volRatio:+volRatio.toFixed(2),mechaPct:+mechaPct.toFixed(1)});
      // Columna 3: filterDefault
      const defVeto=applyFilterDefault(dir,volRatio,mechaPct);
      if(!defVeto) def_all.push({...base,hourUTC,volRatio:+volRatio.toFixed(2),mechaPct:+mechaPct.toFixed(1)});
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

// ── STATS ─────────────────────────────────────────────────────────────────────
function stats(arr){
  const n=arr.length,tp=arr.filter(r=>r.outcome==='TP').length,sl=arr.filter(r=>r.outcome==='SL').length;
  return{n,tp,sl,wr:tp+sl>0?(tp/(tp+sl)*100):0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};
}

const pf=v=>(v>=0?'+':'')+v.toFixed(0);
const pm=v=>(v>=0?'+':'')+v.toFixed(1);

// ── CABECERA ──────────────────────────────────────────────────────────────────
console.log('\n'+'═'.repeat(100));
console.log('  COMPARACIÓN DE FILTROS — T1+ET | $300×10x | SL1%/TP1% | 13.2 meses');
console.log('  SIN FILTRO  vs  VIEJO CALIBRADO (BB dual v1)  vs  FILTER DEFAULT (vol+mecha, sin btcBias)');
console.log('  *filterDefault backtest: threshold=2 (sin btcBias) | producción: threshold=4 (con btcBias)');
console.log('═'.repeat(100));

const r0=stats(raw_all),rO=stats(old_all),rD=stats(def_all);
console.log(`\n  SIN FILTRO:    N=${r0.n.toString().padStart(4)} | WR=${r0.wr.toFixed(1).padStart(5)}% | $${pf(r0.pnl/MONTHS).padStart(5)}/mes | $${pf(r0.pnl).padStart(6)} total`);
console.log(`  VIEJO CALIB:   N=${rO.n.toString().padStart(4)} | WR=${rO.wr.toFixed(1).padStart(5)}% | $${pf(rO.pnl/MONTHS).padStart(5)}/mes | $${pf(rO.pnl).padStart(6)} total  (${(100*(r0.n-rO.n)/r0.n).toFixed(0)}% vetados)`);
console.log(`  FILTER DEF:    N=${rD.n.toString().padStart(4)} | WR=${rD.wr.toFixed(1).padStart(5)}% | $${pf(rD.pnl/MONTHS).padStart(5)}/mes | $${pf(rD.pnl).padStart(6)} total  (${(100*(r0.n-rD.n)/r0.n).toFixed(0)}% vetados)`);

// ── OLD SYMBOLS — tres columnas ───────────────────────────────────────────────
console.log('\n'+'─'.repeat(100));
console.log('  GRUPO OLD — 7 símbolos calibrados BB dual v1');
console.log('  Pregunta: ¿el filtro viejo sigue siendo útil para T1+ET? ¿mejor o peor que filterDefault?');
console.log('─'.repeat(100));
console.log('  '+'Sym'.padEnd(7)+'Model'.padEnd(6)+
  '│ SIN_N'.padStart(7)+' WR%'.padStart(6)+' $/mes'.padStart(7)+
  ' │VIEJO_N'.padStart(8)+' WR%'.padStart(6)+' $/mes'.padStart(7)+'  Δ$/m'.padStart(7)+
  ' │ DEF_N'.padStart(8)+' WR%'.padStart(6)+' $/mes'.padStart(7)+'  Δ$/m'.padStart(7)+
  ' │MEJOR');
console.log('  '+'─'.repeat(96));

const oldSymList=['SOLUSDT','NEARUSDT','AVAXUSDT','DOTUSDT','LINKUSDT','APTUSDT','SUIUSDT'];
for(const sym of oldSymList){
  const model=MODEL_MAP[sym];
  if(!fs.existsSync(path.join(DATA_DIR,sym+'-15m.json'))){console.log('  '+sym.padEnd(13)+'SKIP (sin datos)');continue;}
  const s0=stats(raw_all.filter(r=>r.symbol===sym));
  const sO=stats(old_all.filter(r=>r.symbol===sym));
  const sD=stats(def_all.filter(r=>r.symbol===sym));
  const m0=s0.pnl/MONTHS,mO=sO.pnl/MONTHS,mD=sD.pnl/MONTHS;
  const best=mO>=mD&&mO>=m0?'VIEJO':mD>=mO&&mD>=m0?'DEFAULT':'SIN';
  const tag=best==='VIEJO'?'✅ viejo':best==='DEFAULT'?'⭐ default':'❌ ninguno';
  console.log('  '+sym.replace('USDT','').padEnd(7)+model.padEnd(6)+
    '│'+String(s0.n).padStart(6)+' '+s0.wr.toFixed(1).padStart(5)+'% $'+pm(m0).padStart(5)+
    ' │'+String(sO.n).padStart(7)+' '+sO.wr.toFixed(1).padStart(5)+'% $'+pm(mO).padStart(5)+'  Δ$'+pm(mO-m0).padStart(5)+
    ' │'+String(sD.n).padStart(7)+' '+sD.wr.toFixed(1).padStart(5)+'% $'+pm(mD).padStart(5)+'  Δ$'+pm(mD-m0).padStart(5)+
    ' │'+tag);
}

const s0_old=stats(raw_all.filter(r=>OLD_SYMS.has(r.symbol)));
const sO_old=stats(old_all.filter(r=>OLD_SYMS.has(r.symbol)));
const sD_old=stats(def_all.filter(r=>OLD_SYMS.has(r.symbol)));
console.log('  '+'─'.repeat(96));
console.log('  '+'TOTAL OLD'.padEnd(13)+
  '│'+String(s0_old.n).padStart(6)+' '+s0_old.wr.toFixed(1).padStart(5)+'% $'+pm(s0_old.pnl/MONTHS).padStart(5)+
  ' │'+String(sO_old.n).padStart(7)+' '+sO_old.wr.toFixed(1).padStart(5)+'% $'+pm(sO_old.pnl/MONTHS).padStart(5)+'  Δ$'+pm(sO_old.pnl/MONTHS-s0_old.pnl/MONTHS).padStart(5)+
  ' │'+String(sD_old.n).padStart(7)+' '+sD_old.wr.toFixed(1).padStart(5)+'% $'+pm(sD_old.pnl/MONTHS).padStart(5)+'  Δ$'+pm(sD_old.pnl/MONTHS-s0_old.pnl/MONTHS).padStart(5)+
  ' │'+(sO_old.pnl>=sD_old.pnl?'✅ viejo gana':'⭐ default gana'));

// ── NEW SYMBOLS — sin filtro vs filterDefault ─────────────────────────────────
console.log('\n'+'─'.repeat(100));
console.log('  GRUPO NEW — 10 símbolos con filterDefault en producción');
console.log('  Pregunta: ¿cuánto aporta filterDefault vs nada? ¿qué símbolos necesitan calibración urgente?');
console.log('─'.repeat(100));
console.log('  '+'Sym'.padEnd(7)+'Model'.padEnd(6)+
  '│ SIN_N'.padStart(7)+' WR%'.padStart(6)+' $/mes'.padStart(7)+
  ' │ DEF_N'.padStart(8)+' WR%'.padStart(6)+' $/mes'.padStart(7)+'  Δ$/m'.padStart(7)+
  ' │ VEREDICTO');
console.log('  '+'─'.repeat(86));

const newSymList=['OPUSDT','ATOMUSDT','ARBUSDT','LDOUSDT','PENDLEUSDT','INJUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT'];
const needCalib=[];
for(const sym of newSymList){
  const model=MODEL_MAP[sym];
  if(!fs.existsSync(path.join(DATA_DIR,sym+'-15m.json'))){
    console.log('  '+sym.replace('USDT','').padEnd(13)+'SKIP (sin datos)');
    needCalib.push(sym+' (sin datos)');
    continue;
  }
  const s0=stats(raw_all.filter(r=>r.symbol===sym));
  const sD=stats(def_all.filter(r=>r.symbol===sym));
  const m0=s0.pnl/MONTHS,mD=sD.pnl/MONTHS;
  const delta=mD-m0;
  let veredicto='ok';
  if(s0.wr<50&&sD.wr<50) veredicto='⚠️  WR bajo — calibrar urgente';
  else if(delta<-5) veredicto='⚠️  default daña — revisar threshold';
  else if(s0.n<20) veredicto='⚠️  N bajo — pocos datos';
  else if(delta>=5) veredicto='✅ default ayuda';
  else veredicto='➖ default neutro';
  if(veredicto.includes('⚠️')) needCalib.push(sym);
  console.log('  '+sym.replace('USDT','').padEnd(7)+model.padEnd(6)+
    '│'+String(s0.n).padStart(6)+' '+s0.wr.toFixed(1).padStart(5)+'% $'+pm(m0).padStart(5)+
    ' │'+String(sD.n).padStart(7)+' '+sD.wr.toFixed(1).padStart(5)+'% $'+pm(mD).padStart(5)+'  Δ$'+pm(delta).padStart(5)+
    ' │ '+veredicto);
}

const s0_new=stats(raw_all.filter(r=>!OLD_SYMS.has(r.symbol)));
const sD_new=stats(def_all.filter(r=>!OLD_SYMS.has(r.symbol)));
console.log('  '+'─'.repeat(86));
console.log('  '+'TOTAL NEW'.padEnd(13)+
  '│'+String(s0_new.n).padStart(6)+' '+s0_new.wr.toFixed(1).padStart(5)+'% $'+pm(s0_new.pnl/MONTHS).padStart(5)+
  ' │'+String(sD_new.n).padStart(7)+' '+sD_new.wr.toFixed(1).padStart(5)+'% $'+pm(sD_new.pnl/MONTHS).padStart(5)+'  Δ$'+pm(sD_new.pnl/MONTHS-s0_new.pnl/MONTHS).padStart(5));

// ── DECISIONES OPERATIVAS ─────────────────────────────────────────────────────
console.log('\n'+'─'.repeat(100));
console.log('  DECISIONES OPERATIVAS');
console.log('─'.repeat(100));
console.log('  OLD: ¿mantener filtro viejo o migrar a filterDefault?');
console.log('  NEW: ¿cuáles necesitan filtro calibrado urgente?');
if(needCalib.length>0){
  console.log('\n  Símbolos que necesitan calibración:');
  needCalib.forEach(s=>console.log(`    → ${s}`));
}
console.log('\n  Nota: filterDefault en producción incluye btcBias (+1 NEUTRAL / +2 aligned / -1 contra).');
console.log('  El resultado real en producción puede diferir ±5-15% del backtest según btcBias distribution.');
console.log('═'.repeat(100));
