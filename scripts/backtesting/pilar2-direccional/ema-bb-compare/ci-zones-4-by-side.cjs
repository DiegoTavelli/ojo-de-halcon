'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// CI ZONES 4 × SIDE — Tabla comparativa por las 4 zonas del sistema productivo
//   CI < 50  → T1ET_ONLY
//   CI 50-56 → GRIS_T1ET  (ambos, T1ET preferido)
//   CI 56-62 → GRIS_BB    (ambos, BB preferido)
//   CI > 62  → BB_ONLY
//
// DETECCIÓN: idéntica a ci-layers-both-models.cjs (lógica validada)
// EXTRA: desglose SHORT/LONG por zona × símbolo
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

// 4 zonas del sistema productivo
const ZONES=[
  {name:'CI < 50   T1ET_ONLY', lo:0,   hi:50,  t1:true,  bb:false},
  {name:'CI 50-56  GRIS_T1ET', lo:50,  hi:56,  t1:true,  bb:true},
  {name:'CI 56-62  GRIS_BB',   lo:56,  hi:62,  t1:true,  bb:true},
  {name:'CI > 62   BB_ONLY',   lo:62,  hi:200, t1:false, bb:true},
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

// Filtros por símbolo (idénticos a ci-layers)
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

// Acumuladores: zone × sym × model × dir
// data[zi][sym] = { t1:{SHORT:[],LONG:[]}, bb:{SHORT:[],LONG:[]} }
const data=ZONES.map(()=>Object.fromEntries(SYMBOLS.map(s=>[s,{t1:{SHORT:[],LONG:[]},bb:{SHORT:[],LONG:[]}}])));

const sc=arr=>{const tp=arr.filter(r=>r.pnl>0).length,sl=arr.filter(r=>r.pnl<0).length;return{n:arr.length,tp,sl,wr:tp+sl>0?tp/(tp+sl)*100:0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};};
const pf=v=>(v>=0?'+':'')+v.toFixed(0);
const pct=v=>(v>=0?'+':'')+v.toFixed(1)+'%';

(async()=>{
  process.stdout.write('Descargando BTC 4h...\n');
  const btc=await fetchBtc();
  process.stdout.write('BTC OK\n');

  for(const sym of SYMBOLS){
    const file=path.join(DATA_DIR,sym+'-15m.json');
    if(!fs.existsSync(file)){process.stdout.write(`  ${sym} SIN DATOS\n`);continue;}
    const raw=JSON.parse(fs.readFileSync(file,'utf8'));
    const isA=Array.isArray(raw[0]);
    const bars=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
    const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
    const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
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
      const zi=ZONES.findIndex(z=>ci>=z.lo&&ci<z.hi);
      if(zi<0)continue;
      const zone=ZONES[zi];
      const mV=mhArr[i].h,mP=mhArr[i].p;
      const bull=!isNaN(mV)&&mV>0&&mV>mP,bear=!isNaN(mV)&&mV<0&&mV<mP;
      const range=hi[i]-lo[i];
      const wT=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
      const wB=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
      const h=new Date(bars[i].t).getUTCHours();
      const vr=vSma[i]>0?vl[i]/vSma[i]:1;
      const bias=btcB[i];

      // ── T1+ET ────────────────────────────────────────────────────────────
      if(zone.t1){
        const addT=(dir)=>{
          const mec=dir==='SHORT'?wT:wB;
          if(!applyT1ETFilter(sym,dir,h,vr,mec,bias))return;
          const{out,pnl}=simFixed(bars,i,dir);
          if(out==='OPEN')return;
          data[zi][sym].t1[dir].push({pnl});
        };
        if((model==='T1'||model==='BOTH')&&sqE[i]&&ci<50){
          const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
          if(sUp||sDn){
            const s_ci=ci<35?1:0,s_sqz=sqD[i-1]>=5?1:0,s_vol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
            const s_m=sUp?(bull?1:0):(bear?1:0),score=s_ci+s_sqz+s_vol+s_m;
            if(score>=3){if(sUp&&bull)addT('LONG');if(sDn&&bear)addT('SHORT');}
          }
        }
        if((model==='T1'||model==='BOTH')&&sqE[i]&&ci>=50&&ci<=62){
          const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
          if(sUp||sDn){
            const s_ci=ci<55?1:0,s_sqz=sqD[i-1]>=5?1:0,s_vol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
            const s_m=sUp?(bull?1:0):(bear?1:0),score=s_ci+s_sqz+s_vol+s_m;
            if(score>=3){if(sUp&&bull)addT('LONG');if(sDn&&bear)addT('SHORT');}
          }
        }
        if(model==='ET'||model==='BOTH'){
          if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
          if(sqO[i]&&sqD[i]>=SQZ_ET&&!isNaN(bU[i])){
            if(hi[i]>=bU[i]&&bear&&i-etLastS>=4){etLastS=i;const mec=wT;if(applyT1ETFilter(sym,'SHORT',h,vr,mec,bias)){const{out,pnl}=simFixed(bars,i,'SHORT');if(out!=='OPEN')data[zi][sym].t1['SHORT'].push({pnl});}}
            if(lo[i]<=bDn[i]*(1+LONG_THR)&&bull&&i-etLastL>=4){etLastL=i;const mec=wB;if(applyT1ETFilter(sym,'LONG',h,vr,mec,bias)){const{out,pnl}=simFixed(bars,i,'LONG');if(out!=='OPEN')data[zi][sym].t1['LONG'].push({pnl});}}
          }
        }
      }

      // ── BB DUAL v2 ───────────────────────────────────────────────────────
      if(zone.bb){
        const tS=hi[i]>=bU[i],tL=lo[i]<=bDn[i];
        if((tS||tL)&&!sqO[i]){
          for(const dir of(tS&&tL?['SHORT','LONG']:tS?['SHORT']:['LONG'])){
            if(dir==='SHORT'&&i-bbLastS<COOLDOWN)continue;
            if(dir==='LONG'&&i-bbLastL<COOLDOWN)continue;
            const mec=dir==='SHORT'?wT:wB;
            if(mec<MECHA_THR)continue;
            if(dir==='SHORT'&&bias==='B+'||dir==='LONG'&&bias==='B-')continue;
            if(h>=18)continue;
            const{out,pnl}=simMidBand(bars,bM,i,dir);
            if(out==='TIME'||out==='OPEN')continue;
            data[zi][sym].bb[dir].push({pnl});
            if(dir==='SHORT')bbLastS=i;else bbLastL=i;
          }
        }
      }
    }
    process.stdout.write(`  ${sym.replace('USDT','').padEnd(8)} OK\n`);
  }

  // ── OUTPUT ────────────────────────────────────────────────────────────────
  const W=120,SEP='═'.repeat(W),sep='─'.repeat(W);
  process.stdout.write(`\n${SEP}\n`);
  process.stdout.write(`  CI ZONES 4 × SIDE — T1+ET vs BB DUAL | ${SYMBOLS.length} símbolos | ${MONTHS}m | $${CAPITAL}×${LEV}x TP=${TP_PCT*100}% SL=${SL_PCT*100}%\n`);
  process.stdout.write(`${SEP}\n`);

  for(let zi=0;zi<ZONES.length;zi++){
    const zone=ZONES[zi];
    process.stdout.write(`\n${sep}\n  ${zone.name}\n${sep}\n`);

    // Totales de zona por side
    const totT1S=sc(SYMBOLS.flatMap(s=>data[zi][s].t1.SHORT));
    const totT1L=sc(SYMBOLS.flatMap(s=>data[zi][s].t1.LONG));
    const totT1A=sc(SYMBOLS.flatMap(s=>[...data[zi][s].t1.SHORT,...data[zi][s].t1.LONG]));
    const totBBS=sc(SYMBOLS.flatMap(s=>data[zi][s].bb.SHORT));
    const totBBL=sc(SYMBOLS.flatMap(s=>data[zi][s].bb.LONG));
    const totBBA=sc(SYMBOLS.flatMap(s=>[...data[zi][s].bb.SHORT,...data[zi][s].bb.LONG]));

    if(zone.t1){
      process.stdout.write(`\n  T1+ET  ALL  ${(totT1A.n/MONTHS).toFixed(1)}N/m  WR ${totT1A.wr.toFixed(1)}%  $${pf(totT1A.pnl/MONTHS)}/m`);
      process.stdout.write(`   │  SHORT ${(totT1S.n/MONTHS).toFixed(1)}N/m WR ${totT1S.n>0?totT1S.wr.toFixed(1):'—'}%  $${totT1S.n>0?pf(totT1S.pnl/MONTHS):'—'}/m`);
      process.stdout.write(`   │  LONG  ${(totT1L.n/MONTHS).toFixed(1)}N/m WR ${totT1L.n>0?totT1L.wr.toFixed(1):'—'}%  $${totT1L.n>0?pf(totT1L.pnl/MONTHS):'—'}/m\n`);
    }
    if(zone.bb){
      process.stdout.write(`  BB_DUAL ALL  ${(totBBA.n/MONTHS).toFixed(1)}N/m  WR ${totBBA.wr.toFixed(1)}%  $${pf(totBBA.pnl/MONTHS)}/m`);
      process.stdout.write(`   │  SHORT ${(totBBS.n/MONTHS).toFixed(1)}N/m WR ${totBBS.n>0?totBBS.wr.toFixed(1):'—'}%  $${totBBS.n>0?pf(totBBS.pnl/MONTHS):'—'}/m`);
      process.stdout.write(`   │  LONG  ${(totBBL.n/MONTHS).toFixed(1)}N/m WR ${totBBL.n>0?totBBL.wr.toFixed(1):'—'}%  $${totBBL.n>0?pf(totBBL.pnl/MONTHS):'—'}/m\n`);
    }

    process.stdout.write(`\n  ${'Sym'.padEnd(8)}│`);
    if(zone.t1) process.stdout.write(`  T1+ET  ALL-WR   S-WR   L-WR   $/m   │`);
    if(zone.bb) process.stdout.write(`  BB_DUAL ALL-WR   S-WR   L-WR   $/m   │`);
    process.stdout.write(`  GANADOR PnL\n  ${'─'.repeat(W-2)}\n`);

    for(const sym of SYMBOLS){
      const a=data[zi][sym];
      const t1s=sc(a.t1.SHORT),t1l=sc(a.t1.LONG),t1a=sc([...a.t1.SHORT,...a.t1.LONG]);
      const bbs=sc(a.bb.SHORT),bbl=sc(a.bb.LONG),bba=sc([...a.bb.SHORT,...a.bb.LONG]);
      if(!t1a.n&&!bba.n)continue;

      let winner='—';
      if(t1a.n&&bba.n) winner=bba.pnl>t1a.pnl?`BB $${pf(bba.pnl/MONTHS)}/m`:`T1 $${pf(t1a.pnl/MONTHS)}/m`;
      else if(t1a.n) winner=`T1 $${pf(t1a.pnl/MONTHS)}/m`;
      else winner=`BB $${pf(bba.pnl/MONTHS)}/m`;

      let line=`  ${sym.replace('USDT','').padEnd(8)}│`;
      if(zone.t1){
        const aw=t1a.n?t1a.wr.toFixed(1):'—',sw=t1s.n?t1s.wr.toFixed(1):'—',lw=t1l.n?t1l.wr.toFixed(1):'—';
        line+=`  ${(t1a.n/MONTHS).toFixed(1)}N  ${aw.padEnd(5)}  ${sw.padEnd(5)}  ${lw.padEnd(5)}  $${t1a.n?pf(t1a.pnl/MONTHS):'—'}/m  │`;
      }
      if(zone.bb){
        const aw=bba.n?bba.wr.toFixed(1):'—',sw=bbs.n?bbs.wr.toFixed(1):'—',lw=bbl.n?bbl.wr.toFixed(1):'—';
        line+=`  ${(bba.n/MONTHS).toFixed(1)}N  ${aw.padEnd(5)}  ${sw.padEnd(5)}  ${lw.padEnd(5)}  $${bba.n?pf(bba.pnl/MONTHS):'—'}/m  │`;
      }
      line+=`  ${winner}`;
      process.stdout.write(line+'\n');
    }
  }

  // Resumen final
  process.stdout.write(`\n${SEP}\n  RESUMEN EJECUTIVO\n${SEP}\n`);
  process.stdout.write(`  ${'Zona'.padEnd(24)}│ ${'T1+ET'.padEnd(28)}│ ${'BB_DUAL'.padEnd(28)}│ Sistema productivo\n`);
  process.stdout.write(`  ${'─'.repeat(W-2)}\n`);
  for(let zi=0;zi<ZONES.length;zi++){
    const zone=ZONES[zi];
    const t1a=sc(SYMBOLS.flatMap(s=>[...data[zi][s].t1.SHORT,...data[zi][s].t1.LONG]));
    const bba=sc(SYMBOLS.flatMap(s=>[...data[zi][s].bb.SHORT,...data[zi][s].bb.LONG]));
    const t1s=t1a.n?`${(t1a.n/MONTHS).toFixed(1)}N/m WR ${t1a.wr.toFixed(1)}% $${pf(t1a.pnl/MONTHS)}/m`:'—';
    const bbs=bba.n?`${(bba.n/MONTHS).toFixed(1)}N/m WR ${bba.wr.toFixed(1)}% $${pf(bba.pnl/MONTHS)}/m`:'—';
    const prod=!zone.t1?'solo BB_DUAL':!zone.bb?'solo T1+ET':bba.pnl>t1a.pnl?'AMBOS (BB líder PnL)':'AMBOS (T1ET líder PnL)';
    process.stdout.write(`  ${zone.name.padEnd(24)}│ ${t1s.padEnd(28)}│ ${bbs.padEnd(28)}│ ${prod}\n`);
  }
  process.stdout.write(`${SEP}\n`);
})();
