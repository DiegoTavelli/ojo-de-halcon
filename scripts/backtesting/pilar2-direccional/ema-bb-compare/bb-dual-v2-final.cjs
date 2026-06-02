'use strict';
// BB Dual v2 — Final configs
// Base confirmada: CI>62 + SLOW_TOUCH + MECHA (WR 68.5%, N=52.9/mes)
// Testea combinaciones que faltaron en extended + análisis de por símbolo
const fs=require('fs'),path=require('path'),https=require('https');
require('dotenv').config({path:path.resolve(__dirname,'../../../../build/.env')});

const SYMBOLS=['SOLUSDT','NEARUSDT','AVAXUSDT','DOTUSDT','LINKUSDT','APTUSDT','SUIUSDT',
  'OPUSDT','ATOMUSDT','ARBUSDT','LDOUSDT','PENDLEUSDT','INJUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT'];
const DATA_DIR=path.join(__dirname,'../colibri/sim/data');
const BB_L=20,BB_M=2,BB_F_P=4,BB_F_M=4; // slow + fast (original v1)
const KC_P=20,KC_M=1.5,CI_L=14,CI_GATE=62,MECHA_THR=40;
const CAPITAL=200,LEV=10,TP_PCT=0.01,SL_PCT=0.01;
const WIN=CAPITAL*LEV*TP_PCT,LOSS=CAPITAL*LEV*SL_PCT;
const TIME_STOP=10,COOLDOWN=4,MAX_B=96,MONTHS=13.2;

const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrEma=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}
function rsi1hPerBar(bars){const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];});const p=14,rsi=new Array(cl.length).fill(50);if(cl.length<p+1)return bars.map(()=>50);let ag=0,al=0;for(let i=1;i<=p;i++){const d=cl[i]-cl[i-1];if(d>0)ag+=d;else al-=d;}ag/=p;al/=p;rsi[p]=al===0?100:100-100/(1+ag/al);for(let i=p+1;i<cl.length;i++){const d=cl[i]-cl[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;rsi[i]=al===0?100:100-100/(1+ag/al);}const bK=new Map();ks.forEach((k,i)=>bK.set(k,rsi[i]));return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return bK.get(k)??50;});}
function fetchBtc(){return new Promise((res,rej)=>https.get({hostname:'fapi.binance.com',path:'/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=1500',headers:{'X-MBX-APIKEY':process.env.BINANCE_API_KEY||''}},r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d).map(b=>({t:b[0],c:+b[4]})));}catch(e){rej(e);}});}).on('error',rej));}
function btcBiasArr(bars,btc){const cl=btc.map(b=>b.c),fa=ema(cl,12),sl=ema(cl,26),ln=fa.map((f,i)=>f-sl[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map();btc.forEach((b,i)=>{const h=ht[i],p=i>0?ht[i-1]:NaN;let v='N';if(!isNaN(p)){if(h>0&&h>p)v='B+';else if(h<0&&h<p)v='B-';}bK.set(b.t,v);});return bars.map(b=>{const s=Math.floor(b.t/14400000)*14400000;let best='N',bt=-Infinity;for(const[k,v]of bK){if(k<=s&&k>bt){bt=k;best=v;}}return best;});}
function simTP2(bars,bM,i,dir){const e=bars[i].c,sl=dir==='SHORT'?e*(1+SL_PCT):e*(1-SL_PCT),mid=bM[i];for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){if(j-i>TIME_STOP)return{out:'TIME',pnl:0};if(dir==='SHORT'){if(bars[j].l<=mid)return{out:'TP',pnl:WIN};if(bars[j].h>=sl)return{out:'SL',pnl:-LOSS};}else{if(bars[j].h>=mid)return{out:'TP',pnl:WIN};if(bars[j].l<=sl)return{out:'SL',pnl:-LOSS};}}return{out:'OPEN',pnl:0};}
const stats=arr=>{const n=arr.length,tp=arr.filter(r=>r.out==='TP').length,sl=arr.filter(r=>r.out==='SL').length;return{n,tp,sl,wr:tp+sl>0?tp/(tp+sl)*100:0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};};
const buckets={};
const add=name=>{ if(!buckets[name])buckets[name]=[];return buckets[name]; };

(async()=>{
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
    const ciV=ciF(hi,lo,cl,CI_L);
    const vSma=sma(vl,20);
    const rsi1h=rsi1hPerBar(bars);
    const btcB=btcBiasArr(bars,btc);
    const st=Math.max(CI_L,BB_L,KC_P)+2;
    let lastS=-999,lastL=-999;

    for(let i=st;i<bars.length-MAX_B;i++){
      if(sqO[i]||ciV[i]<=CI_GATE)continue;
      const range=hi[i]-lo[i];
      const tS=hi[i]>=bU[i],tL=lo[i]<=bDn[i];
      if(!tS&&!tL)continue;
      const wickT=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
      const wickB=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
      const vr=vSma[i]>0?vl[i]/vSma[i]:1;
      const bias=btcB[i];
      const h=new Date(bars[i].t).getUTCHours();

      for(const dir of(tS&&tL?['SHORT','LONG']:tS?['SHORT']:['LONG'])){
        if(dir==='SHORT'&&i-lastS<COOLDOWN)continue;
        if(dir==='LONG'&&i-lastL<COOLDOWN)continue;
        const mecha=dir==='SHORT'?wickT>=MECHA_THR:wickB>=MECHA_THR;
        if(!mecha)continue; // base siempre requiere mecha

        const fast=dir==='SHORT'?hi[i]>=fU[i]:lo[i]<=fDn[i];
        const aligned=(dir==='SHORT'&&bias==='B-')||(dir==='LONG'&&bias==='B+');
        const notAgainst=bias!=='B+'&&dir==='SHORT'||bias!=='B-'&&dir==='LONG'; // align + neutral
        const noUSLate=h<18;
        const isEU=h>=8&&h<16;
        const isAsia=h<8;
        const r1h=rsi1h[i];

        const{out,pnl}=simTP2(bars,bM,i,dir);
        const t={sym,dir,out,pnl,vr,bias,h,ci:ciV[i],fast,r1h};

        // BASE
        add('A: BASE CI>62+MECHA').push(t);
        // Combinaciones que faltaban
        if(notAgainst)              add('B: +BTC_ALIGN_NEU').push(t);
        if(notAgainst&&noUSLate)    add('C: +BTC_ALIGN_NEU+NO_US').push(t);
        if(notAgainst&&isEU)        add('D: +BTC_ALIGN_NEU+EU_ONLY').push(t);
        if(fast)                    add('E: +FAST4x4').push(t);
        if(fast&&notAgainst)        add('F: +FAST4x4+BTC_ALIGN_NEU').push(t);
        if(fast&&noUSLate)          add('G: +FAST4x4+NO_US').push(t);
        if(fast&&notAgainst&&noUSLate) add('H: +FAST4x4+BTC+NO_US').push(t);
        // RSI 1h como scoring informativo (no gate duro — aprendimos que daña)
        // Pero testeamos la zona media como gate positivo
        const rsi1hNeutral=r1h>=40&&r1h<=65;
        if(rsi1hNeutral)            add('I: +RSI1h_neutral(40-65)').push(t);
        if(notAgainst&&rsi1hNeutral) add('J: +BTC+RSI1h_neutral').push(t);
        if(notAgainst&&noUSLate&&rsi1hNeutral) add('K: BEST_COMBO').push(t);

        if(dir==='SHORT')lastS=i;else lastL=i;
      }
    }
    process.stdout.write(`  ${sym.replace('USDT','').padEnd(7)} OK\n`);
  }

  const base=stats(buckets['A: BASE CI>62+MECHA']||[]);
  const pf=v=>(v>=0?'+':'')+v.toFixed(0);
  const pfw=v=>(v>=0?'+':'')+v.toFixed(1);

  console.log('\n'+'═'.repeat(90));
  console.log('  BB DUAL v2 — FINAL CONFIGS | 17 símbolos, 13.2m | CI>62+MECHA base');
  console.log(`  BASE: N=${(base.n/MONTHS).toFixed(1)}/mes | WR=${base.wr.toFixed(1)}% | $${pf(base.pnl/MONTHS)}/mes`);
  console.log('═'.repeat(90));
  console.log('\n  Config'.padEnd(34)+'N/mes'.padStart(8)+'  WR%'.padStart(7)+'  $/mes'.padStart(8)+'  ΔWR'.padStart(7)+'  ΔPnL'.padStart(8)+'  │ Trades W/L');
  console.log('  '+'─'.repeat(87));

  for(const[name,arr]of Object.entries(buckets)){
    const s=stats(arr);
    if(s.n===0)continue;
    const dWr=s.wr-base.wr,dPnl=s.pnl/MONTHS-base.pnl/MONTHS;
    const flag=s.wr>=75?'⭐⭐':s.wr>=72?'⭐':s.wr>=70?'✅':s.wr>=68?'▶':s.wr<60?'❌':'';
    const nm=s.n/MONTHS;
    const pnlM=s.pnl/MONTHS;
    const best=name==='A: BASE CI>62+MECHA'?'  ← base':'';
    console.log(
      `  ${name.padEnd(33)}`+
      ` ${nm.toFixed(1).padStart(7)}/m`+
      ` ${s.wr.toFixed(1).padStart(6)}%`+
      ` $${pf(pnlM).padStart(6)}/m`+
      ` ${pfw(dWr).padStart(6)}%`+
      ` $${pfw(dPnl).padStart(7)}/m`+
      `  │ ${s.tp}W ${s.sl}L  ${flag}${best}`
    );
  }

  // ── POR SÍMBOLO — config C (propuesta mejor balance) ─────────────────────────
  const CFG_SYM='C: +BTC_ALIGN_NEU+NO_US';
  console.log(`\n${'─'.repeat(90)}`);
  console.log(`  POR SÍMBOLO — CONFIG C: CI>62+MECHA+BTC_ALIGN_NEU+NO_US_LATE`);
  console.log('─'.repeat(90));
  console.log('  Sym'.padEnd(10)+'N/mes'.padStart(7)+'  WR%'.padStart(7)+'  $/mes'.padStart(8)+'  SH_WR'.padStart(8)+'  LG_WR'.padStart(8)+'  │ flag');
  console.log('  '+'─'.repeat(60));
  let totalN=0,totalPnl=0,totalTP=0,totalSL=0;
  for(const sym of SYMBOLS){
    const arr=(buckets[CFG_SYM]||[]).filter(r=>r.sym===sym);
    const s=stats(arr),sh=stats(arr.filter(r=>r.dir==='SHORT')),lg=stats(arr.filter(r=>r.dir==='LONG'));
    totalN+=s.n;totalPnl+=s.pnl;totalTP+=s.tp;totalSL+=s.sl;
    const flag=s.wr>=75?'⭐':s.wr>=70?'✅':s.n/MONTHS<0.5?'--':s.wr<55?'❌':'';
    if(s.n===0){console.log(`  ${sym.replace('USDT','').padEnd(10)}  --`);continue;}
    console.log(
      `  ${sym.replace('USDT','').padEnd(10)}`+
      ` ${(s.n/MONTHS).toFixed(1).padStart(6)}/m`+
      ` ${s.wr.toFixed(1).padStart(6)}%`+
      ` $${pf(s.pnl/MONTHS).padStart(6)}/m`+
      ` ${sh.n?sh.wr.toFixed(1)+'%':'--   '} `+
      ` ${lg.n?lg.wr.toFixed(1)+'%':'--   '}`+
      `  │ ${flag}`
    );
  }
  const ts=stats(buckets[CFG_SYM]||[]);
  console.log('  '+'─'.repeat(60));
  console.log(`  TOTAL      ${(ts.n/MONTHS).toFixed(1).padStart(6)}/m  ${ts.wr.toFixed(1).padStart(5)}%  $${pf(ts.pnl/MONTHS).padStart(5)}/m`);

  // ── TABLA COMPARATIVA FINAL ───────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(90)}`);
  console.log('  RESUMEN FINAL — ¿CUÁL ES EL MODELO BB DUAL v2?');
  console.log('═'.repeat(90));
  const candidates=[
    ['A: BASE CI>62+MECHA',          'volumen máximo, sin contexto'],
    ['B: +BTC_ALIGN_NEU',            'excluye BTC en contra'],
    ['C: +BTC_ALIGN_NEU+NO_US',      '+ excluye sesión US tardía (18-23h)'],
    ['E: +FAST4x4',                   'ambas bandas rotas — alta calidad'],
    ['F: +FAST4x4+BTC_ALIGN_NEU',    'ambas bandas + BTC context'],
    ['K: BEST_COMBO',                 'máx filtros: BTC+NO_US+RSI1h_neutral'],
  ];
  for(const[name,desc]of candidates){
    const s=stats(buckets[name]||[]);
    if(s.n===0)continue;
    const star=s.wr>=75?'⭐':s.wr>=70?'✅':s.wr>=68?'▶':'';
    console.log(`  ${star} ${name.padEnd(32)}  ${(s.n/MONTHS).toFixed(1).padStart(5)}/m  WR=${s.wr.toFixed(1)}%  $${pf(s.pnl/MONTHS)}/m  ← ${desc}`);
  }
  const t1et='T1+ET referencia:';
  console.log(`\n  ✅ ${t1et.padEnd(35)} 46.0/m  WR=66.0%  $292/m`);
  const best=stats(buckets['C: +BTC_ALIGN_NEU+NO_US']||[]);
  const bestF=stats(buckets['F: +FAST4x4+BTC_ALIGN_NEU']||[]);
  console.log(`\n  COMBINADO C + T1+ET:  N≈${(46+best.n/MONTHS).toFixed(0)}/m  $≈${(292+best.pnl/MONTHS).toFixed(0)}/m`);
  console.log(`  COMBINADO F + T1+ET:  N≈${(46+bestF.n/MONTHS).toFixed(0)}/m  $≈${(292+bestF.pnl/MONTHS).toFixed(0)}/m`);
  console.log('═'.repeat(90)+'\n');
})();
