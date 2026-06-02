'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// BB Dual v2 — CI Sweep + Rejection Confirmation
// Pregunta 1: ¿qué nivel de CI da mejor calidad de señal?
// Pregunta 2: ¿el rechazo intra-vela (close + mecha) mejora el WR?
//
// CI sweep: 50, 53, 55, 57, 59, 61, 62 (Fibonacci)
// Señales por config:
//   TOUCH  = curHigh >= bbUpper (solo el toque — como antes)
//   REJECT = close < bbUpper SHORT / close > bbLower LONG  (precio volvió adentro)
//   MECHA  = wick >= 40% del rango en la dirección correcta
//   BOTH   = REJECT + MECHA (ambas confirmaciones)
//
// Para cada combinación: N, WR, $/mes con TP2 (mid-band, mejor TP del matrix anterior)
// Capital $200×10x | SL 1% | TIME_STOP 10 velas
// ─────────────────────────────────────────────────────────────────────────────
const fs=require('fs'),path=require('path'),https=require('https');
require('dotenv').config({path:path.resolve(__dirname,'../../../../build/.env')});

const MODEL_MAP={
  SOLUSDT:'X',NEARUSDT:'X',AVAXUSDT:'X',DOTUSDT:'X',LINKUSDT:'X',APTUSDT:'X',SUIUSDT:'X',
  OPUSDT:'X',ATOMUSDT:'X',ARBUSDT:'X',LDOUSDT:'X',PENDLEUSDT:'X',
  INJUSDT:'X',WLDUSDT:'X',SEIUSDT:'X',RUNEUSDT:'X',TIAUSDT:'X',
};
const SYMBOLS=Object.keys(MODEL_MAP);
const DATA_DIR=path.join(__dirname,'../colibri/sim/data');

const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14;
const CAPITAL=200,LEV=10,SL_PCT=0.01,TP_PCT=0.01;
const WIN=CAPITAL*LEV*TP_PCT,LOSS=CAPITAL*LEV*SL_PCT;
const TIME_STOP=10,COOLDOWN=4,MAX_B=96,MONTHS=13.2;
const MECHA_THR=40; // wick >= 40% del rango = rechazo fuerte

const CI_LEVELS=[50,53,55,57,59,61,62];

// ── MATH ──────────────────────────────────────────────────────────────────────
const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrEma=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}

// RSI 1h por barra 15m
function rsi1hPerBar(bars){
  const bk=new Map();
  for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}
  const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];});
  const p=14,rsi=new Array(cl.length).fill(50);if(cl.length<p+1)return bars.map(()=>50);
  let ag=0,al=0;for(let i=1;i<=p;i++){const d=cl[i]-cl[i-1];if(d>0)ag+=d;else al-=d;}
  ag/=p;al/=p;rsi[p]=al===0?100:100-100/(1+ag/al);
  for(let i=p+1;i<cl.length;i++){const d=cl[i]-cl[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;rsi[i]=al===0?100:100-100/(1+ag/al);}
  const bK=new Map();ks.forEach((k,i)=>bK.set(k,rsi[i]));
  return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return bK.get(k)??50;});
}

// BTC 4h bias
function fetchBtc4h(){
  return new Promise((res,rej)=>https.get({hostname:'fapi.binance.com',path:'/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=1500',headers:{'X-MBX-APIKEY':process.env.BINANCE_API_KEY||''}},r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d).map(b=>({t:b[0],c:+b[4]})));}catch(e){rej(e);}});}).on('error',rej));
}
function btcBiasArr(bars,btc4h){
  const cl=btc4h.map(b=>b.c),fa=ema(cl,12),sl=ema(cl,26),ln=fa.map((f,i)=>f-sl[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);
  const bK=new Map();btc4h.forEach((b,i)=>{const h=ht[i],p=i>0?ht[i-1]:NaN;let bias='N';if(!isNaN(p)){if(h>0&&h>p)bias='B+';else if(h<0&&h<p)bias='B-';}bK.set(b.t,bias);});
  return bars.map(b=>{const slot=Math.floor(b.t/14400000)*14400000;let best='N',bestT=-Infinity;for(const[k,v]of bK){if(k<=slot&&k>bestT){bestT=k;best=v;}}return best;});
}

// Simular con TP2 (mid-band + time stop)
function simTP2(bars,bM,i,dir){
  const entry=bars[i].c,sl=dir==='SHORT'?entry*(1+SL_PCT):entry*(1-SL_PCT),mid=bM[i];
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(j-i>TIME_STOP)return{out:'TIME',pnl:0};
    if(dir==='SHORT'){if(bars[j].l<=mid)return{out:'TP',pnl:WIN};if(bars[j].h>=sl)return{out:'SL',pnl:-LOSS};}
    else{if(bars[j].h>=mid)return{out:'TP',pnl:WIN};if(bars[j].l<=sl)return{out:'SL',pnl:-LOSS};}
  }return{out:'OPEN',pnl:0};
}

const stats=arr=>{
  const n=arr.length,tp=arr.filter(r=>r.out==='TP').length,sl=arr.filter(r=>r.out==='SL').length;
  return{n,tp,sl,wr:tp+sl>0?tp/(tp+sl)*100:0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};
};

// Estructura de resultados: ciLevel → signalType → trades[]
const results={};
for(const ci of CI_LEVELS){
  results[ci]={TOUCH:[],REJECT:[],MECHA:[],BOTH:[]};
}

(async()=>{
  process.stdout.write('  Descargando BTC 4h...\n');
  const btc=await fetchBtc4h();
  process.stdout.write(`  BTC 4h: ${btc.length} OK\n\n`);

  for(const sym of SYMBOLS){
    const file=path.join(DATA_DIR,sym+'-15m.json');
    if(!fs.existsSync(file)){process.stdout.write(`  SKIP ${sym}\n`);continue;}
    const raw=JSON.parse(fs.readFileSync(file,'utf8'));
    const isA=Array.isArray(raw[0]);
    const bars=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});

    const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
    const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
    const e20=ema(cl,20),aV=atrEma(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
    const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]);
    const ciV=ciF(hi,lo,cl,CI_L);
    const rsi1h=rsi1hPerBar(bars);
    const btcB=btcBiasArr(bars,btc);
    const vSma=sma(vl,20);
    const st=Math.max(CI_L,BB_L,KC_P)+2;
    let lastS=-999,lastL=-999;

    for(let i=st;i<bars.length-MAX_B;i++){
      if(sqO[i])continue; // squeeze activo — T1+ET territorio

      const range=hi[i]-lo[i];
      const touchS=hi[i]>=bU[i];
      const touchL=lo[i]<=bDn[i];
      if(!touchS&&!touchL)continue;

      // Confirmaciones de rechazo intra-vela
      const rejectS=touchS&&cl[i]<bU[i];  // high toca pero close volvió adentro
      const rejectL=touchL&&cl[i]>bDn[i]; // low toca pero close volvió adentro
      const wickTopPct=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
      const wickBotPct=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
      const mechaS=touchS&&wickTopPct>=MECHA_THR;
      const mechaL=touchL&&wickBotPct>=MECHA_THR;

      const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;
      const hourUTC=new Date(bars[i].t).getUTCHours();

      for(const dir of(touchS&&touchL?['SHORT','LONG']:touchS?['SHORT']:['LONG'])){
        if(dir==='SHORT'&&i-lastS<COOLDOWN)continue;
        if(dir==='LONG'&&i-lastL<COOLDOWN)continue;

        const hasTouch=dir==='SHORT'?touchS:touchL;
        const hasReject=dir==='SHORT'?rejectS:rejectL;
        const hasMecha=dir==='SHORT'?mechaS:mechaL;
        if(!hasTouch)continue;

        const {out,pnl}=simTP2(bars,bM,i,dir);
        const trade={sym,dir,out,pnl,rsi1h:rsi1h[i],btcBias:btcB[i],volRatio,hourUTC,ci:ciV[i]};

        // Para cada nivel de CI que este trade satisface:
        for(const ciThr of CI_LEVELS){
          if(ciV[i]<=ciThr)continue; // no llega al nivel
          results[ciThr].TOUCH.push(trade);
          if(hasReject)results[ciThr].REJECT.push(trade);
          if(hasMecha) results[ciThr].MECHA.push(trade);
          if(hasReject&&hasMecha)results[ciThr].BOTH.push(trade);
        }

        if(dir==='SHORT')lastS=i;else lastL=i;
      }
    }
    process.stdout.write(`  ${sym.replace('USDT','').padEnd(8)} OK\n`);
  }

  // ── OUTPUT ────────────────────────────────────────────────────────────────────
  const pf=v=>(v>=0?'+':'')+v.toFixed(1);
  const pfn=v=>(v>=0?'+':'')+v.toFixed(0);

  console.log('\n'+'═'.repeat(95));
  console.log('  BB DUAL v2 — CI SWEEP + CONFIRMACIÓN | TP2=mid-band | $200×10x | 17 símbolos');
  console.log('  TOUCH=toque banda | REJECT=close volvió adentro | MECHA=wick≥40% | BOTH=ambas');
  console.log('═'.repeat(95));
  console.log('\n  CI thr │'+'TOUCH'.padStart(28)+'  │'+'REJECT'.padStart(28)+'  │'+'MECHA'.padStart(28)+'  │'+'BOTH'.padStart(28));
  console.log('         │'+'N/m  WR%  $/mes  Δ(v50)'.padStart(28)+'  │'+'N/m  WR%  $/mes  Δ(touch)'.padStart(28)+'  │'+'N/m  WR%  $/mes  Δ(touch)'.padStart(28)+'  │'+'N/m  WR%  $/mes  Δ(touch)'.padStart(28));
  console.log('  '+'─'.repeat(91));

  const baseTouch50=stats(results[50].TOUCH);

  for(const ci of CI_LEVELS){
    const sT=stats(results[ci].TOUCH);
    const sR=stats(results[ci].REJECT);
    const sM=stats(results[ci].MECHA);
    const sB=stats(results[ci].BOTH);
    const dWrT=(sT.wr-baseTouch50.wr).toFixed(1);
    const dWrR=(sR.wr-sT.wr).toFixed(1);
    const dWrM=(sM.wr-sT.wr).toFixed(1);
    const dWrB=(sB.wr-sT.wr).toFixed(1);
    const ci62=ci===62?' ← Fibonacci':'';
    console.log(
      `  CI>${String(ci).padStart(2)}${ci62.padEnd(14)}│`+
      ` ${(sT.n/MONTHS).toFixed(1).padStart(5)}/m`+
      ` ${sT.wr.toFixed(1).padStart(5)}%`+
      ` $${pfn(sT.pnl/MONTHS).padStart(5)}/m`+
      ` Δ${dWrT.padStart(5)}%`+
      `  │ ${(sR.n/MONTHS).toFixed(1).padStart(5)}/m`+
      ` ${sR.wr.toFixed(1).padStart(5)}%`+
      ` $${pfn(sR.pnl/MONTHS).padStart(5)}/m`+
      ` Δ${dWrR.padStart(5)}%`+
      `  │ ${(sM.n/MONTHS).toFixed(1).padStart(5)}/m`+
      ` ${sM.wr.toFixed(1).padStart(5)}%`+
      ` $${pfn(sM.pnl/MONTHS).padStart(5)}/m`+
      ` Δ${dWrM.padStart(5)}%`+
      `  │ ${(sB.n/MONTHS).toFixed(1).padStart(5)}/m`+
      ` ${sB.wr.toFixed(1).padStart(5)}%`+
      ` $${pfn(sB.pnl/MONTHS).padStart(5)}/m`+
      ` Δ${dWrB.padStart(5)}%`
    );
  }

  // ── MEJOR COMBINACIÓN POR SÍMBOLO ─────────────────────────────────────────────
  // Usar el CI y signal type que maximiza WR con N suficiente (≥1/mes)
  console.log('\n'+'─'.repeat(95));
  console.log('  MEJOR COMBINACIÓN POR SÍMBOLO (WR máximo con N≥1/mes)');
  console.log('─'.repeat(95));
  console.log('  '+'Sym'.padEnd(9)+'CI'.padStart(5)+'  Type'.padEnd(8)+'N/m'.padStart(6)+'  WR%'.padStart(7)+'  $/mes'.padStart(8)+'  SHORT_WR'.padStart(10)+'  LONG_WR'.padStart(9));
  console.log('  '+'─'.repeat(65));

  for(const sym of SYMBOLS){
    let bestWr=-Infinity,bestRow=null;
    for(const ci of CI_LEVELS){
      for(const [type,arr] of Object.entries(results[ci])){
        const sub=arr.filter(r=>r.sym===sym);
        const s=stats(sub);
        if(s.n/MONTHS<0.5)continue; // mínimo media señal por mes
        if(s.wr>bestWr){bestWr=s.wr;bestRow={ci,type,s,
          sh:stats(sub.filter(r=>r.dir==='SHORT')),
          lg:stats(sub.filter(r=>r.dir==='LONG'))};
        }
      }
    }
    if(!bestRow){console.log(`  ${sym.replace('USDT','').padEnd(9)}  -- sin datos suficientes`);continue;}
    const flag=bestRow.s.wr>=65?'⭐':bestRow.s.wr>=60?'✅':bestRow.s.wr<50?'❌':'';
    console.log(
      `  ${sym.replace('USDT','').padEnd(9)}`+
      ` CI>${bestRow.ci}`+
      `  ${bestRow.type.padEnd(7)}`+
      ` ${(bestRow.s.n/MONTHS).toFixed(1).padStart(5)}/m`+
      ` ${bestRow.s.wr.toFixed(1).padStart(6)}%`+
      ` $${pfn(bestRow.s.pnl/MONTHS).padStart(6)}/m`+
      ` ${bestRow.sh.n?bestRow.sh.wr.toFixed(1)+'%':'--   '} `+
      ` ${bestRow.lg.n?bestRow.lg.wr.toFixed(1)+'%':'--   '}`+
      ` ${flag}`
    );
  }

  // ── RESUMEN FINAL: ¿vale BB dual v2? ─────────────────────────────────────────
  console.log('\n'+'─'.repeat(95));
  console.log('  RESUMEN: mejor config global vs T1+ET');
  console.log('─'.repeat(95));
  // Buscar la combinación CI+type con mejor WR y N≥5/mes
  let globalBest=null,globalBestWr=0;
  for(const ci of CI_LEVELS){
    for(const[type,arr]of Object.entries(results[ci])){
      const s=stats(arr);
      if(s.n/MONTHS>=5&&s.wr>globalBestWr){globalBestWr=s.wr;globalBest={ci,type,s};}
    }
  }
  if(globalBest){
    const g=globalBest;
    console.log(`  Mejor global: CI>${g.ci} + ${g.type} → N=${pf(g.s.n/MONTHS)}/mes | WR=${g.s.wr.toFixed(1)}% | $${pfn(g.s.pnl/MONTHS)}/mes`);
    console.log(`  T1+ET referencia:              N=46/mes | WR=66.0% | $292/mes`);
    console.log(`  Combinado estimado:             N=${(46+g.s.n/MONTHS).toFixed(0)}/mes | $${(292+g.s.pnl/MONTHS).toFixed(0)}/mes`);
  }
  console.log('═'.repeat(95)+'\n');
})();
