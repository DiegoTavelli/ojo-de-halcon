'use strict';
const https = require('https');

const SYMBOLS = ['APTUSDT','SUIUSDT','OPUSDT','ATOMUSDT','NEARUSDT','SOLUSDT','LINKUSDT','ARBUSDT','LDOUSDT','PENDLEUSDT','INJUSDT','WLDUSDT','DOTUSDT','SEIUSDT','AVAXUSDT','RUNEUSDT','TIAUSDT'];
const MODEL_MAP = {APTUSDT:'BOTH',SUIUSDT:'BOTH',OPUSDT:'BOTH',ATOMUSDT:'BOTH',NEARUSDT:'BOTH',SOLUSDT:'BOTH',LINKUSDT:'BOTH',ARBUSDT:'BOTH',LDOUSDT:'BOTH',PENDLEUSDT:'BOTH',INJUSDT:'T1',WLDUSDT:'T1',DOTUSDT:'T1',SEIUSDT:'T1',AVAXUSDT:'T1',RUNEUSDT:'ET',TIAUSDT:'ET'};

const LIMIT   = 600;
const DAYS    = 5;
const cutoff  = Date.now() - DAYS * 24 * 60 * 60 * 1000;

function fetchKlines(symbol) {
  return new Promise((res, rej) => {
    https.get({ hostname: 'fapi.binance.com', path: '/fapi/v1/klines?symbol=' + symbol + '&interval=15m&limit=' + LIMIT }, (r) => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } });
    }).on('error', rej);
  });
}

const ema = (a, p) => { const k = 2/(p+1), o = [...a]; for(let i=1;i<a.length;i++) o[i]=a[i]*k+o[i-1]*(1-k); return o; };
const sma = (a, p) => { const o = new Array(a.length).fill(NaN); for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;} return o; };
const std = (a, p) => { const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o; };
const atrF = (h,l,c,p) => { const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1]))); return ema(t,p); };
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}
function mh1h(bars){const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];}),fa=ema(cl,12),sl_=ema(cl,26),ln=fa.map((f,i)=>f-sl_[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map(),pK=new Map();ks.forEach((k,i)=>{bK.set(k,ht[i]);pK.set(k,i>0?ht[i-1]:NaN);});return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return{h:bK.get(k)??NaN,p:pK.get(k)??NaN};});}

const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14,CI_T=45,SQZ_ET=6,LONG_THR=0.030,TP=0.01,SL=0.01,MAX_B=32;

function applyFilter(sym, dir, hourUTC, volRatio, mechaPct) {
  const s = sym.replace('USDT','');
  switch(s) {
    case 'APT':    if(dir==='SHORT'&&[9,17].includes(hourUTC)) return false; if(dir==='SHORT'&&mechaPct>=50) return false; break;
    case 'SUI':    if(dir==='SHORT'&&[4,17,19,22].includes(hourUTC)) return false; if(dir==='SHORT'&&mechaPct>=50) return false; break;
    case 'NEAR':   if(hourUTC>=21) return false; if(mechaPct>=60) return false; break;
    case 'SOL':    if(dir==='SHORT'&&hourUTC>=21) return false; break;
    case 'DOT':    if(dir==='SHORT'&&[18,19].includes(hourUTC)) return false; if(dir==='SHORT'&&mechaPct>=60) return false; break;
    case 'AVAX':   if(dir==='SHORT'&&mechaPct>=60) return false; break;
    case 'LINK':   if(dir==='SHORT') return false; break;
    case 'ARB':    if(dir==='SHORT'&&mechaPct>=10&&mechaPct<=20) return false; if(dir==='LONG'&&hourUTC===13) return false; break;
    case 'LDO':    if(hourUTC===16) return false; if(dir==='LONG'&&hourUTC===22) return false; break;
    case 'PENDLE': if(dir==='SHORT') return false; if(dir==='LONG'&&hourUTC===14) return false; break;
    case 'SEI':    if(dir==='LONG') return false; break;
    case 'WLD':    if(dir==='LONG'&&volRatio>=2&&volRatio<=3) return false; break;
    case 'OP':     if(dir==='LONG'&&hourUTC===12) return false; break;
  }
  return true;
}

function sim(bars, i, dir) {
  const e=bars[i].c, tp_=dir==='SHORT'?e*(1-TP):e*(1+TP), sl_=dir==='SHORT'?e*(1+SL):e*(1-SL);
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(dir==='SHORT'){if(bars[j].l<=tp_)return{r:'TP',exit:tp_};if(bars[j].h>=sl_)return{r:'SL',exit:sl_};}
    else{if(bars[j].h>=tp_)return{r:'TP',exit:tp_};if(bars[j].l<=sl_)return{r:'SL',exit:sl_};}
  }
  return { r:'OPEN', exit: bars[Math.min(i+MAX_B,bars.length-1)].c };
}

async function main() {
  const allSignals = [];

  await Promise.all(SYMBOLS.map(async sym => {
    const model = MODEL_MAP[sym];
    const raw   = await fetchKlines(sym);
    const bars  = raw.map(b => ({t:+b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}));
    const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
    const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
    const e20=ema(cl,20),aV=atrF(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
    const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]),sqE=sqO.map((s,i)=>i>0&&!s&&sqO[i-1]);
    const ciV=ciF(hi,lo,cl,CI_L),mh=mh1h(bars),vSma=sma(vl,20);
    const slope=cl.map((c,i)=>i<3?0:(e20[i]-e20[i-3])/e20[i-3]);
    const sqD=new Array(bars.length).fill(0); let dur=0;
    for(let i=0;i<bars.length;i++) sqD[i]=sqO[i]?++dur:(dur=0,0);
    const st=Math.max(CI_L,BB_L,KC_P)+2;
    let etLastS=-999,etLastL=-999;

    for(let i=st;i<bars.length-1;i++){
      if(bars[i].t < cutoff) continue;
      const mV=mh[i].h, mP=mh[i].p;
      const bull=!isNaN(mV)&&mV>0&&mV>mP, bear=!isNaN(mV)&&mV<0&&mV<mP;
      const range=hi[i]-lo[i];
      const wickTop=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
      const wickBot=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
      const hourUTC=new Date(bars[i].t).getUTCHours();
      const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;

      const add = (dir, src) => {
        const mecha = dir==='SHORT'?wickTop:wickBot;
        if(!applyFilter(sym,dir,hourUTC,volRatio,mecha)) return;
        const {r,exit} = sim(bars,i,dir);
        const pnl = r==='TP'?300:r==='SL'?-300:0;
        allSignals.push({
          sym: sym.replace('USDT',''), dir, src,
          dt:  new Date(bars[i].t).toISOString().slice(5,16).replace('T',' '),
          ts:  bars[i].t,
          entry: +bars[i].c.toFixed(5),
          exit:  +exit.toFixed(5),
          r, pnl,
          sqzDur: sqD[dir==='SHORT'?i-1:i],
          ci: +ciV[i].toFixed(1),
          vol: +volRatio.toFixed(2),
        });
      };

      // T1
      if((model==='T1'||model==='BOTH') && sqE[i] && ciV[i]<CI_T){
        const sUp=slope[i]>0.0001, sDn=slope[i]<-0.0001;
        if(sUp||sDn){
          const s_ci=ciV[i]<35?1:0, s_sqz=sqD[i-1]>=5?1:0, s_vol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
          const s_m=sUp?(bull?1:0):(bear?1:0), score=s_ci+s_sqz+s_vol+s_m;
          if(score>=3 && ((sUp&&bull)||(sDn&&bear))) add(sUp?'LONG':'SHORT','T1');
        }
      }
      // ET
      if(model==='ET'||model==='BOTH'){
        if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
        if(sqO[i]&&ciV[i]<CI_T&&sqD[i]>=SQZ_ET&&!isNaN(bU[i])){
          if(hi[i]>=bU[i] && bear && i-etLastS>=4){etLastS=i;add('SHORT','ET');}
          if(lo[i]<=bDn[i]*(1+LONG_THR) && bull && i-etLastL>=4){etLastL=i;add('LONG','ET');}
        }
      }
    }
  }));

  allSignals.sort((a,b)=>a.ts-b.ts);
  const tp=allSignals.filter(s=>s.r==='TP').length;
  const sl=allSignals.filter(s=>s.r==='SL').length;
  const op=allSignals.filter(s=>s.r==='OPEN').length;
  const pnl=allSignals.reduce((s,x)=>s+x.pnl,0);
  const wr=tp+sl>0?(tp/(tp+sl)*100):0;

  console.log('\n SEÑALES — ÚLTIMOS 5 DÍAS (con filtros) | $300x10x SL1%/TP1%');
  console.log('='.repeat(82));
  console.log(' Total:'+allSignals.length+' | TP:'+tp+' SL:'+sl+' OPEN:'+op+' | WR:'+wr.toFixed(1)+'% | PnL: $'+pnl);
  console.log('-'.repeat(82));
  console.log(' SYM     DIR   SRC  FECHA          ENTRY    EXIT     RES    PnL  sqzD  CI   vol');
  console.log('-'.repeat(82));
  for(const s of allSignals){
    const res = s.r==='TP'?'TP':(s.r==='SL'?'SL':'OPEN');
    const pnlStr = (s.pnl>=0?'+':'')+s.pnl;
    console.log(
      ' '+s.sym.padEnd(8)+s.dir.padEnd(6)+s.src.padEnd(5)+s.dt.padEnd(15)+
      String(s.entry).padEnd(9)+String(s.exit).padEnd(9)+res.padEnd(7)+
      pnlStr.padEnd(7)+String(s.sqzDur).padEnd(6)+String(s.ci).padEnd(5)+s.vol
    );
  }
}

main().catch(console.error);
