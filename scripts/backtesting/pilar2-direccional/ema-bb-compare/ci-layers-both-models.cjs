'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// CI LAYERS — Ambos modelos en zona gris (45-62)
//
// Capas de CI:
//   CI < 45           → solo T1+ET  (ya validado)
//   CI 45-47          → CAPA 1  ambos modelos
//   CI 47-49          → CAPA 2  ambos modelos
//   CI 49-50          → CAPA 3  ambos modelos  (punto natural ~50)
//   CI 50-52          → CAPA 4  ambos modelos
//   CI 52-54          → CAPA 5  ambos modelos
//   CI 54-56          → CAPA 6  ambos modelos
//   CI 56-58          → CAPA 7  ambos modelos
//   CI 58-60          → CAPA 8  ambos modelos
//   CI 60-62          → CAPA 9  ambos modelos  (lindando con BBdual validado)
//   CI > 62           → solo BBdual  (ya validado)
//
// En cada capa:
//   T1+ET corre con sus gates normales
//   BBdual corre con sus gates normales (MECHA+BTC+NO_US_LATE)
//   Los dos son independientes — pueden disparar en la misma barra
//   Se registran separados para ver cuál tiene mejor WR/PnL en cada capa
//
// Output:
//   Tabla por capa: T1+ET [N, WR, $/mes] vs BBdual [N, WR, $/mes] vs GANADOR
//   Tabla por símbolo en la mejor capa de cada modelo
//   Resumen: ¿en qué CI T1+ET pasa la posta a BBdual?
// ─────────────────────────────────────────────────────────────────────────────
const fs=require('fs'),path=require('path'),https=require('https');
require('dotenv').config({path:path.resolve(__dirname,'../../../../build/.env')});

const MODEL_MAP={
  SOLUSDT:'BOTH',NEARUSDT:'BOTH',AVAXUSDT:'T1',DOTUSDT:'T1',LINKUSDT:'BOTH',APTUSDT:'BOTH',SUIUSDT:'BOTH',
  OPUSDT:'BOTH',ATOMUSDT:'BOTH',ARBUSDT:'BOTH',LDOUSDT:'BOTH',PENDLEUSDT:'BOTH',
  INJUSDT:'T1',WLDUSDT:'T1',SEIUSDT:'T1',RUNEUSDT:'ET',TIAUSDT:'ET',
};
const SYMBOLS=Object.keys(MODEL_MAP);
const DATA_DIR=path.join(__dirname,'../colibri/sim/data');

// Capas de CI (breakpoints de la zona gris)
const LAYERS=[
  {name:'CI<45     (T1ET)',  lo:0,   hi:45,  label:'T1ET_ONLY'},
  {name:'CI 45-47  capa 1', lo:45,  hi:47,  label:'GRAY_1'},
  {name:'CI 47-49  capa 2', lo:47,  hi:49,  label:'GRAY_2'},
  {name:'CI 49-50  capa 3', lo:49,  hi:50,  label:'GRAY_3'},
  {name:'CI 50-52  capa 4', lo:50,  hi:52,  label:'GRAY_4'},
  {name:'CI 52-54  capa 5', lo:52,  hi:54,  label:'GRAY_5'},
  {name:'CI 54-56  capa 6', lo:54,  hi:56,  label:'GRAY_6'},
  {name:'CI 56-58  capa 7', lo:56,  hi:58,  label:'GRAY_7'},
  {name:'CI 58-60  capa 8', lo:58,  hi:60,  label:'GRAY_8'},
  {name:'CI 60-62  capa 9', lo:60,  hi:62,  label:'GRAY_9'},
  {name:'CI>62     (BBdual)',lo:62,  hi:200, label:'BB_ONLY'},
];

const BB_L=20,BB_M=2,BB_F_P=4,BB_F_M=4,KC_P=20,KC_M=1.5,CI_L=14;
const SQZ_ET=6,LONG_THR=0.030,MECHA_THR=40;
const CAPITAL=200,LEV=10,TP_PCT=0.01,SL_PCT=0.01;
const WIN=CAPITAL*LEV*TP_PCT,LOSS=CAPITAL*LEV*SL_PCT;
const MAX_B=96,TIME_STOP=10,COOLDOWN=4,MONTHS=13.2;

const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrEma=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}
function mh1h(bars){const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];}),fa=ema(cl,12),sl_=ema(cl,26),ln=fa.map((f,i)=>f-sl_[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map(),pK=new Map();ks.forEach((k,i)=>{bK.set(k,ht[i]);pK.set(k,i>0?ht[i-1]:NaN);});return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return{h:bK.get(k)??NaN,p:pK.get(k)??NaN};});}
function fetchBtc(){return new Promise((res,rej)=>https.get({hostname:'fapi.binance.com',path:'/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=1500',headers:{'X-MBX-APIKEY':process.env.BINANCE_API_KEY||''}},r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d).map(b=>({t:b[0],c:+b[4]})));}catch(e){rej(e);}});}).on('error',rej));}
function btcBiasArr(bars,btc){const cl=btc.map(b=>b.c),fa=ema(cl,12),sl=ema(cl,26),ln=fa.map((f,i)=>f-sl[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map();btc.forEach((b,i)=>{const h=ht[i],p=i>0?ht[i-1]:NaN;let v='N';if(!isNaN(p)){if(h>0&&h>p)v='B+';else if(h<0&&h<p)v='B-';}bK.set(b.t,v);});return bars.map(b=>{const s=Math.floor(b.t/14400000)*14400000;let best='N',bt=-Infinity;for(const[k,v]of bK){if(k<=s&&k>bt){bt=k;best=v;}}return best;});}

function simFixed(bars,i,dir){
  const e=bars[i].c,tp=dir==='SHORT'?e*(1-TP_PCT):e*(1+TP_PCT),sl=dir==='SHORT'?e*(1+SL_PCT):e*(1-SL_PCT);
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(dir==='SHORT'){if(bars[j].l<=tp)return{out:'TP',pnl:WIN};if(bars[j].h>=sl)return{out:'SL',pnl:-LOSS};}
    else{if(bars[j].h>=tp)return{out:'TP',pnl:WIN};if(bars[j].l<=sl)return{out:'SL',pnl:-LOSS};}
  }return{out:'OPEN',pnl:0};
}
function simMidBand(bars,bM,i,dir){
  const e=bars[i].c,sl=dir==='SHORT'?e*(1+SL_PCT):e*(1-SL_PCT),mid=bM[i];
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(j-i>TIME_STOP)return{out:'TIME',pnl:0};
    if(dir==='SHORT'){if(bars[j].l<=mid)return{out:'TP',pnl:WIN};if(bars[j].h>=sl)return{out:'SL',pnl:-LOSS};}
    else{if(bars[j].h>=mid)return{out:'TP',pnl:WIN};if(bars[j].l<=sl)return{out:'SL',pnl:-LOSS};}
  }return{out:'OPEN',pnl:0};
}

function applyT1ETFilter(sym,dir,h,vr,mec,bias){
  const s=sym.replace('USDT','');
  if(s==='SOL'&&dir==='SHORT'&&h>=21)return false;
  if(s==='SOL'&&dir==='SHORT'&&bias==='B-'&&h<6)return false;
  if(s==='SOL'&&dir==='LONG'&&(h===7||h===8))return false;
  if(s==='SOL'&&dir==='LONG'&&(bias==='N'||bias==='B-'))return false;
  if(s==='NEAR'&&h>=21)return false;
  if(s==='NEAR'&&mec>=60)return false;
  if(s==='AVAX'&&dir==='SHORT'&&mec>=60)return false;
  if(s==='DOT'&&dir==='SHORT'&&[18,19].includes(h))return false;
  if(s==='DOT'&&dir==='SHORT'&&mec>=60)return false;
  if(s==='LINK'&&dir==='SHORT')return false;
  if(s==='APT'&&dir==='SHORT'&&[9,17,23].includes(h))return false;
  if(s==='APT'&&dir==='SHORT'&&mec>=50)return false;
  if(s==='SUI'&&dir==='SHORT'&&[4,17,19,22].includes(h))return false;
  if(s==='SUI'&&dir==='SHORT'&&mec>=50)return false;
  if(s==='OP'&&dir==='LONG'&&h===12)return false;
  if(s==='ARB'&&dir==='SHORT'&&mec>=10&&mec<=20)return false;
  if(s==='ARB'&&dir==='LONG'&&h===13)return false;
  if(s==='LDO'&&h===16)return false;
  if(s==='LDO'&&dir==='LONG'&&h===22)return false;
  if(s==='PENDLE'&&dir==='SHORT')return false;
  if(s==='PENDLE'&&dir==='LONG'&&h===14)return false;
  if(s==='SEI'&&dir==='LONG')return false;
  if(s==='WLD'&&dir==='LONG'&&vr>=2&&vr<=3)return false;
  let sc=0;
  if(vr>=2.0)sc+=3;else if(vr>=1.2)sc+=2;else if(vr>=0.8)sc+=1;
  if(dir==='SHORT'&&bias==='B-')sc+=2;else if(dir==='LONG'&&bias==='B+')sc+=2;else if(bias==='N')sc+=1;else sc-=1;
  if(mec>=60)sc-=1;
  const thr=s==='RUNE'?1:s==='ATOM'||s==='ARB'?3:4;
  return sc>=thr;
}

// Acumuladores: layerLabel → {t1et:[], bb:[]}
const data={};
for(const L of LAYERS){data[L.label]={t1et:[],bb:[]};}

(async()=>{
  process.stdout.write('  Descargando BTC 4h...\n');
  const btc=await fetchBtc();
  process.stdout.write(`  BTC OK\n`);

  for(const sym of SYMBOLS){
    const file=path.join(DATA_DIR,sym+'-15m.json');
    if(!fs.existsSync(file))continue;
    const raw=JSON.parse(fs.readFileSync(file,'utf8'));
    const isA=Array.isArray(raw[0]);
    const bars=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
    const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
    const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
    const fM=sma(cl,BB_F_P),fD=std(cl,BB_F_P),fU=fM.map((m,i)=>m+BB_F_M*fD[i]),fDn=fM.map((m,i)=>m-BB_F_M*fD[i]);
    const e20=ema(cl,20),aV=atrEma(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
    const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]);
    const sqE=sqO.map((s,i)=>i>0&&!s&&sqO[i-1]);
    const ciV=ciF(hi,lo,cl,CI_L);
    const mhArr=mh1h(bars);
    const vSma=sma(vl,20);
    const slope=cl.map((c,i)=>i<3?0:(e20[i]-e20[i-3])/e20[i-3]);
    const sqD=new Array(bars.length).fill(0);let dur=0;
    for(let i=0;i<bars.length;i++)sqD[i]=sqO[i]?++dur:(dur=0,0);
    const btcB=btcBiasArr(bars,btc);
    const model=MODEL_MAP[sym];
    const st=Math.max(CI_L,BB_L,KC_P)+2;
    let etLastS=-999,etLastL=-999,bbLastS=-999,bbLastL=-999;

    for(let i=st;i<bars.length-MAX_B;i++){
      const ci=ciV[i];
      // Determinar capa
      const layer=LAYERS.find(L=>ci>L.lo&&ci<=L.hi);
      if(!layer)continue;
      const lab=layer.label;

      const mV=mhArr[i].h,mP=mhArr[i].p;
      const bull=!isNaN(mV)&&mV>0&&mV>mP,bear=!isNaN(mV)&&mV<0&&mV<mP;
      const range=hi[i]-lo[i];
      const wT=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
      const wB=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
      const h=new Date(bars[i].t).getUTCHours();
      const vr=vSma[i]>0?vl[i]/vSma[i]:1;
      const bias=btcB[i];

      // ── T1+ET (activo en todas las capas — vetar solo en CI_ONLY_BB zona) ──
      // En CI>62 no permitimos T1+ET (ya está en el LAYERS como BB_ONLY)
      if(lab!=='BB_ONLY'){
        const addT=(dir,src)=>{
          const mec=dir==='SHORT'?wT:wB;
          if(!applyT1ETFilter(sym,dir,h,vr,mec,bias))return;
          const{out,pnl}=simFixed(bars,i,dir);
          data[lab].t1et.push({sym,dir,src,out,pnl,ci});
        };
        // T1
        if((model==='T1'||model==='BOTH')&&sqE[i]&&ci<45){// T1 solo dispara con CI<45 original
          const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
          if(sUp||sDn){
            const s_ci=ci<35?1:0,s_sqz=sqD[i-1]>=5?1:0,s_vol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
            const s_m=sUp?(bull?1:0):(bear?1:0),score=s_ci+s_sqz+s_vol+s_m;
            if(score>=3){if(sUp&&bull)addT('LONG','T1');if(sDn&&bear)addT('SHORT','T1');}
          }
        }
        // T1 extendido: en zona gris (45-62) permitimos T1 si el contexto lo soporta
        if((model==='T1'||model==='BOTH')&&sqE[i]&&ci>=45&&ci<=62){
          const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
          if(sUp||sDn){
            const s_ci=ci<55?1:0,s_sqz=sqD[i-1]>=5?1:0,s_vol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
            const s_m=sUp?(bull?1:0):(bear?1:0),score=s_ci+s_sqz+s_vol+s_m;
            if(score>=3){if(sUp&&bull)addT('LONG','T1_EXT');if(sDn&&bear)addT('SHORT','T1_EXT');}
          }
        }
        // ET (solo en squeeze activo — el CI no importa para ET, el squeeze sí)
        if(model==='ET'||model==='BOTH'){
          if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
          if(sqO[i]&&sqD[i]>=SQZ_ET&&!isNaN(bU[i])){
            if(hi[i]>=bU[i]&&bear&&i-etLastS>=4){etLastS=i;addT('SHORT','ET');}
            if(lo[i]<=bDn[i]*(1+LONG_THR)&&bull&&i-etLastL>=4){etLastL=i;addT('LONG','ET');}
          }
        }
      }

      // ── BB dual v2 (activo en todas las capas excepto T1ET_ONLY) ──────────
      // En CI<45 no permitimos BB dual
      if(lab!=='T1ET_ONLY'){
        const tS=hi[i]>=bU[i],tL=lo[i]<=bDn[i];
        if((tS||tL)&&!sqO[i]){
          for(const dir of(tS&&tL?['SHORT','LONG']:tS?['SHORT']:['LONG'])){
            if(dir==='SHORT'&&i-bbLastS<COOLDOWN)continue;
            if(dir==='LONG'&&i-bbLastL<COOLDOWN)continue;
            const mec=dir==='SHORT'?wT:wB;
            if(mec<MECHA_THR)continue;
            const notAgainst=!(dir==='SHORT'&&bias==='B+'||dir==='LONG'&&bias==='B-');
            if(!notAgainst||h>=18)continue;
            const{out,pnl}=simMidBand(bars,bM,i,dir);
            data[lab].bb.push({sym,dir,out,pnl,ci});
            if(dir==='SHORT')bbLastS=i;else bbLastL=i;
          }
        }
      }
    }
    process.stdout.write(`  ${sym.replace('USDT','').padEnd(8)} OK\n`);
  }

  // ── OUTPUT ────────────────────────────────────────────────────────────────────
  const sc=arr=>{const tp=arr.filter(r=>r.pnl>0).length,sl=arr.filter(r=>r.pnl<0).length;return{n:arr.length,tp,sl,wr:tp+sl>0?tp/(tp+sl)*100:0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};};
  const pf=v=>(v>=0?'+':'')+v.toFixed(0);
  const pw=v=>(v>=0?'+':'')+v.toFixed(1);

  console.log('\n'+'═'.repeat(105));
  console.log('  CI LAYERS — T1+ET vs BB DUAL v2 en zona gris | 17 símbolos | 13.2m | $200×10x');
  console.log('  Zona gris (CI 45-62): AMBOS modelos corren simultáneamente e independientes');
  console.log('═'.repeat(105));
  console.log('\n  Capa'.padEnd(24)+'│'+'───── T1+ET ─────'.padStart(38)+'  │'+'───── BB dual v2 ─────'.padStart(40)+'  │ GANADOR');
  console.log('  '.padEnd(24)+'│  N/mes   WR%   $/mes   W    L  │  N/mes   WR%   $/mes   W    L  │');
  console.log('  '+'─'.repeat(101));

  let totalT1ET_N=0,totalT1ET_pnl=0,totalT1ET_tp=0,totalT1ET_sl=0;
  let totalBB_N=0,totalBB_pnl=0,totalBB_tp=0,totalBB_sl=0;

  for(const L of LAYERS){
    const st=sc(data[L.label].t1et),sb=sc(data[L.label].bb);
    totalT1ET_N+=st.n;totalT1ET_pnl+=st.pnl;totalT1ET_tp+=st.tp;totalT1ET_sl+=st.sl;
    totalBB_N+=sb.n;totalBB_pnl+=sb.pnl;totalBB_tp+=sb.tp;totalBB_sl+=sb.sl;
    const noT1=(L.label==='BB_ONLY'),noBB=(L.label==='T1ET_ONLY');
    const winner=noT1?'BBdual':noBB?'T1+ET':
      st.n===0&&sb.n===0?'sin datos':
      st.n===0?'BBdual':sb.n===0?'T1+ET':
      st.wr>sb.wr&&st.wr-sb.wr>=2?`T1+ET (${pw(st.wr-sb.wr)}% WR)`:
      sb.wr>st.wr&&sb.wr-st.wr>=2?`BBdual (${pw(sb.wr-st.wr)}% WR)`:
      st.pnl>sb.pnl?'T1+ET (PnL)':'BBdual (PnL)';

    const flagT=st.wr>=70?'⭐':st.wr>=65?'✅':st.wr<55?'❌':st.n===0?'':' ';
    const flagB=sb.wr>=70?'⭐':sb.wr>=65?'✅':sb.wr<55?'❌':sb.n===0?'':' ';
    const isGray=!noT1&&!noBB;

    console.log(
      `  ${(isGray?'\x1b[33m':'')}${L.name.padEnd(23)}\x1b[0m│`+
      (noT1?' ─── solo BB dual v2 ───────────────────────────────────────────────────────────────────────│':
       ` ${(st.n/MONTHS).toFixed(1).padStart(6)}/m`+
       ` ${st.n>0?st.wr.toFixed(1):'--  '}`+'%'.padStart(st.n>0?2:3)+
       ` $${st.n>0?pf(st.pnl/MONTHS):'--  '}/m`+
       ` ${String(st.tp).padStart(4)}W`+
       ` ${String(st.sl).padStart(3)}L`+
       ` ${flagT}│`)+
      (noBB?' ─── solo T1+ET ──────────────────────────────────│':
       ` ${(sb.n/MONTHS).toFixed(1).padStart(6)}/m`+
       ` ${sb.n>0?sb.wr.toFixed(1):'--  '}`+'%'.padStart(sb.n>0?2:3)+
       ` $${sb.n>0?pf(sb.pnl/MONTHS):'--  '}/m`+
       ` ${String(sb.tp).padStart(4)}W`+
       ` ${String(sb.sl).padStart(3)}L`+
       ` ${flagB}│`)+
      ` ${winner}`
    );
  }

  // Totales
  const wrT=totalT1ET_tp+totalT1ET_sl>0?totalT1ET_tp/(totalT1ET_tp+totalT1ET_sl)*100:0;
  const wrB=totalBB_tp+totalBB_sl>0?totalBB_tp/(totalBB_tp+totalBB_sl)*100:0;
  console.log('  '+'─'.repeat(101));
  console.log(
    `  ${'TOTAL SISTEMA'.padEnd(23)}│`+
    ` ${(totalT1ET_N/MONTHS).toFixed(1).padStart(6)}/m ${wrT.toFixed(1).padStart(5)}% $${pf(totalT1ET_pnl/MONTHS).padStart(4)}/m ${String(totalT1ET_tp).padStart(4)}W ${String(totalT1ET_sl).padStart(3)}L  │`+
    ` ${(totalBB_N/MONTHS).toFixed(1).padStart(6)}/m ${wrB.toFixed(1).padStart(5)}% $${pf(totalBB_pnl/MONTHS).padStart(4)}/m ${String(totalBB_tp).padStart(4)}W ${String(totalBB_sl).padStart(3)}L  │`+
    ` $${pf((totalT1ET_pnl+totalBB_pnl)/MONTHS)}/mes COMBINADO`
  );

  // ── POR SÍMBOLO — capas grises ────────────────────────────────────────────────
  console.log('\n'+'─'.repeat(105));
  console.log('  POR SÍMBOLO — ZONA GRIS COMPLETA (CI 45-62): T1+ET vs BB dual');
  console.log('─'.repeat(105));
  console.log('  Sym'.padEnd(10)+'│ T1ET N/m  WR%  $/m  │ BB N/m  WR%  $/m  │ Mejor');
  console.log('  '+'─'.repeat(65));
  for(const sym of SYMBOLS){
    const grayT=[],grayB=[];
    for(const L of LAYERS){
      if(L.label==='T1ET_ONLY'||L.label==='BB_ONLY')continue;
      grayT.push(...data[L.label].t1et.filter(r=>r.sym===sym));
      grayB.push(...data[L.label].bb.filter(r=>r.sym===sym));
    }
    const st=sc(grayT),sb=sc(grayB);
    const mejor=st.pnl>=sb.pnl&&st.n>0?`T1+ET $${pf(st.pnl/MONTHS)}/m`:sb.n>0?`BBdual $${pf(sb.pnl/MONTHS)}/m`:'--';
    console.log(
      `  ${sym.replace('USDT','').padEnd(10)}│`+
      ` ${st.n>0?(st.n/MONTHS).toFixed(1):'--  '}/m  ${st.n>0?st.wr.toFixed(1):'--  '}%  $${st.n>0?pf(st.pnl/MONTHS):'--  '}/m`+
      `  │ ${sb.n>0?(sb.n/MONTHS).toFixed(1):'--  '}/m  ${sb.n>0?sb.wr.toFixed(1):'--  '}%  $${sb.n>0?pf(sb.pnl/MONTHS):'--  '}/m`+
      `  │ ${mejor}`
    );
  }

  // ── CONCLUSIÓN: CI de transición ──────────────────────────────────────────────
  console.log('\n'+'─'.repeat(105));
  console.log('  ANÁLISIS: ¿dónde el CI cambia de favorecer T1+ET a favorecer BB dual?');
  console.log('─'.repeat(105));
  for(const L of LAYERS){
    if(L.label==='T1ET_ONLY'||L.label==='BB_ONLY')continue;
    const st=sc(data[L.label].t1et),sb=sc(data[L.label].bb);
    if(st.n<5&&sb.n<5){console.log(`  ${L.name.padEnd(23)}: datos insuficientes`);continue;}
    const dWR=sb.wr-st.wr;
    const arrow=dWR>=3?'↔️→BB  BBdual empieza a dominar':dWR<=-3?'T1ET→  T1+ET domina':dWR>0?'↔️     BBdual leve ventaja':'↔️     T1+ET leve ventaja';
    console.log(`  ${L.name.padEnd(23)}: T1+ET WR=${st.n>0?st.wr.toFixed(1):'--'}%  BB WR=${sb.n>0?sb.wr.toFixed(1):'--'}%  Δ=${pw(dWR)}pp  ${arrow}`);
  }
  console.log('═'.repeat(105)+'\n');
})();
