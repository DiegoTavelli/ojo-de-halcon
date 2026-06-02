'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// BB Dual v2 — Test Matrix
// Solo dispara cuando CI > 50 (T1+ET duerme — zona ≥45, corte limpio en 50)
// Capital $200 × 10x | SL 1% | WIN=$20
//
// Configs probadas (acumulativas):
//   A  sqzOn=false + CI>50 + BB touch                         ← baseline v2
//   B  + MACD-V abs < 50  (sin momentum normalizado)
//   C  + ATRP < percentil 50  (vol relativa baja)
//   D  + RSI 1h > 70 SHORT / < 30 LONG  (extremo confirmado)
//   E  + %B >= 1.0 SHORT / <= 0.0 LONG  (precio realmente en banda)
//   F  Todo combinado (A+B+C+D+E)
//
// TP1 = 1% fijo (para comparar con T1+ET)
// TP2 = SMA20 mid-band + time stop 10 velas (objetivo natural en lateral)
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

// Parámetros modelo
const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14;
const CI_BB_GATE=50;        // CI > este valor → BB dual v2 puede disparar
const CAPITAL=200,LEV=10,TP_PCT=0.01,SL_PCT=0.01;
const WIN=CAPITAL*LEV*TP_PCT, LOSS=CAPITAL*LEV*SL_PCT;
const MAX_B=96;             // max velas para resolver trade
const TIME_STOP=10;         // velas máximas para TP2 (mid-band)
const COOLDOWN_BARS=4;      // mínimo entre señales del mismo par (como ET)
const MONTHS=13.2;

// ── MATH ──────────────────────────────────────────────────────────────────────
const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrArr=(h,l,c)=>c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));
const atrEma=(h,l,c,p)=>ema(atrArr(h,l,c),p);

function ciF(h,l,c,p){
  const o=new Array(c.length).fill(50);
  for(let i=p-1;i<c.length;i++){
    let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}
    const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));
    o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;
  }return o;
}

// MACD-V: histograma normalizado por ATR26
// MACD-V = (EMA12-EMA26)/ATR26×100, luego histograma = MACD-V - EMA9(MACD-V)
function macdV(cl,hi,lo){
  const atr26=atrEma(hi,lo,cl,26);
  const fa=ema(cl,12),sl=ema(cl,26);
  const mv=fa.map((f,i)=>atr26[i]>0?(f-sl[i])/atr26[i]*100:0);
  const sg=ema(mv,9);
  return mv.map((m,i)=>m-sg[i]); // histograma MACD-V
}

// ATRP percentile: ATR14/close × 100, comparado contra últimas 50 velas
function atprPct(cl,hi,lo){
  const atr14=atrEma(hi,lo,cl,14);
  const atrp=cl.map((c,i)=>c>0?atr14[i]/c*100:0);
  const pct=new Array(cl.length).fill(50);
  for(let i=49;i<cl.length;i++){
    const window=atrp.slice(i-49,i+1).filter(v=>!isNaN(v)).sort((a,b)=>a-b);
    const rank=window.filter(v=>v<=atrp[i]).length/window.length*100;
    pct[i]=rank;
  }
  return pct; // percentile[i]: 0=vol muy baja, 100=vol muy alta
}

// RSI 1h por vela 15m (agrupando en 1h)
function rsi1hPerBar(bars){
  const bk=new Map();
  for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}
  const ks=[...bk.keys()].sort((a,b)=>a-b);
  const cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];});
  // RSI Wilder sobre cierres 1h
  const period=14;const rsi=new Array(cl.length).fill(50);
  if(cl.length<period+1)return bars.map(()=>50);
  let ag=0,al=0;
  for(let i=1;i<=period;i++){const d=cl[i]-cl[i-1];if(d>0)ag+=d;else al-=d;}
  ag/=period;al/=period;
  rsi[period]=al===0?100:100-100/(1+ag/al);
  for(let i=period+1;i<cl.length;i++){
    const d=cl[i]-cl[i-1];
    ag=(ag*(period-1)+Math.max(d,0))/period;
    al=(al*(period-1)+Math.max(-d,0))/period;
    rsi[i]=al===0?100:100-100/(1+ag/al);
  }
  const bK=new Map();ks.forEach((k,i)=>bK.set(k,rsi[i]));
  return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return bK.get(k)??50;});
}

// Simular trade TP1 (1% fijo) y TP2 (SMA20 + time stop)
function simBoth(bars,bM,i,dir){
  const entry=bars[i].c;
  const tp1=dir==='SHORT'?entry*(1-TP_PCT):entry*(1+TP_PCT);
  const sl=dir==='SHORT'?entry*(1+SL_PCT):entry*(1-SL_PCT);
  const midTarget=bM[i]; // SMA20 al momento de la señal

  let out1='OPEN',out2='OPEN';
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    const jBar=bars[j];
    // TP1 1% fijo
    if(out1==='OPEN'){
      if(dir==='SHORT'){if(jBar.l<=tp1)out1='TP';else if(jBar.h>=sl)out1='SL';}
      else{if(jBar.h>=tp1)out1='TP';else if(jBar.l<=sl)out1='SL';}
    }
    // TP2 mid-band + time stop
    if(out2==='OPEN'){
      if(j-i>TIME_STOP){out2='TIME_STOP';break;}
      if(dir==='SHORT'){if(jBar.l<=midTarget)out2='TP';else if(jBar.h>=sl)out2='SL';}
      else{if(jBar.h>=midTarget)out2='TP';else if(jBar.l<=sl)out2='SL';}
    }
    if(out1!=='OPEN'&&out2!=='OPEN')break;
  }
  const pnl1=out1==='TP'?WIN:out1==='SL'?-LOSS:0;
  const pnl2=out2==='TP'?WIN:out2==='SL'?-LOSS:0;
  return{out1,pnl1,out2,pnl2};
}

// ── BTC 4h bias ───────────────────────────────────────────────────────────────
function fetchBtc4h(){
  return new Promise((resolve,reject)=>{
    https.get({hostname:'fapi.binance.com',path:'/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=1500',headers:{'X-MBX-APIKEY':process.env.BINANCE_API_KEY||''}},
      res=>{let d='';res.on('data',c=>d+=c);res.on('end',()=>{try{resolve(JSON.parse(d).map(b=>({t:b[0],c:+b[4]})));}catch(e){reject(e);}});}).on('error',reject);
  });
}
function btcBiasPerBar(bars15m,btc4h){
  const cl4h=btc4h.map(b=>b.c);
  const fa=ema(cl4h,12),sl=ema(cl4h,26),ln=fa.map((f,i)=>f-sl[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);
  const bK=new Map();btc4h.forEach((b,i)=>{const h=ht[i],p=i>0?ht[i-1]:NaN;let bias='NEUTRAL';if(!isNaN(p)){if(h>0&&h>p)bias='BULLISH';else if(h<0&&h<p)bias='BEARISH';}bK.set(b.t,bias);});
  return bars15m.map(b=>{const slot=Math.floor(b.t/14400000)*14400000;let best='NEUTRAL',bestT=-Infinity;for(const[k,v]of bK){if(k<=slot&&k>bestT){bestT=k;best=v;}}return best;});
}

// ── Configs (gates acumulativos) ──────────────────────────────────────────────
// Cada config es fn(ctx) → boolean: true = señal aprobada
const CONFIGS={
  'A: CI+sqz+touch':      ctx=>ctx.sqzOff&&ctx.ci>CI_BB_GATE,
  'B: +MACD-V':           ctx=>ctx.sqzOff&&ctx.ci>CI_BB_GATE&&Math.abs(ctx.macdV)<50,
  'C: +ATRP<p50':         ctx=>ctx.sqzOff&&ctx.ci>CI_BB_GATE&&Math.abs(ctx.macdV)<50&&ctx.atrpPct<50,
  'D: +RSI1h 70/30':      ctx=>ctx.sqzOff&&ctx.ci>CI_BB_GATE&&Math.abs(ctx.macdV)<50&&ctx.atrpPct<50&&(ctx.dir==='SHORT'?ctx.rsi1h>70:ctx.rsi1h<30),
  'E: +%B confirm':       ctx=>ctx.sqzOff&&ctx.ci>CI_BB_GATE&&Math.abs(ctx.macdV)<50&&ctx.atrpPct<50&&(ctx.dir==='SHORT'?ctx.rsi1h>70:ctx.rsi1h<30)&&(ctx.dir==='SHORT'?ctx.bbPct>=1.0:ctx.bbPct<=0.0),
  'F: todo combinado':    ctx=>ctx.sqzOff&&ctx.ci>CI_BB_GATE&&Math.abs(ctx.macdV)<50&&ctx.atrpPct<50&&(ctx.dir==='SHORT'?ctx.rsi1h>70:ctx.rsi1h<30)&&(ctx.dir==='SHORT'?ctx.bbPct>=1.0:ctx.bbPct<=0.0),
};
// Inicializar acumuladores por config × TP
const buckets={};
for(const cfg of Object.keys(CONFIGS)){buckets[cfg]={tp1:[],tp2:[]};}

// ── MAIN ──────────────────────────────────────────────────────────────────────
(async()=>{
  process.stdout.write('  Descargando BTC 4h...\n');
  const btc4h=await fetchBtc4h();
  process.stdout.write(`  BTC 4h: ${btc4h.length} velas OK\n\n`);

  let skipped=[];
  for(const sym of SYMBOLS){
    const file=path.join(DATA_DIR,sym+'-15m.json');
    if(!fs.existsSync(file)){skipped.push(sym);continue;}
    const rawData=JSON.parse(fs.readFileSync(file,'utf8'));
    const isA=Array.isArray(rawData[0]);
    const bars=rawData.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});

    const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
    const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
    const e20=ema(cl,20),aV=atrEma(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
    const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]);
    const ciV=ciF(hi,lo,cl,CI_L);
    const vSma=sma(vl,20);
    const macdVArr=macdV(cl,hi,lo);
    const atrpArr=atprPct(cl,hi,lo);
    const rsi1hArr=rsi1hPerBar(bars);
    const btcBiasArr=btcBiasPerBar(bars,btc4h);
    const st=Math.max(CI_L,BB_L,KC_P,50)+2; // 50 para ATRP warmup
    let lastS=-999,lastL=-999;

    for(let i=st;i<bars.length-MAX_B;i++){
      // Solo BB dual v2 territory: sqzOn=false + CI>50
      if(sqO[i])continue;                    // squeeze activo → T1+ET territorio
      if(ciV[i]<=CI_BB_GATE)continue;        // CI bajo → T1+ET activo, no BB dual v2

      const range=hi[i]-lo[i];
      const dir_s=hi[i]>=bU[i];   // toca banda superior → SHORT candidato
      const dir_l=lo[i]<=bDn[i];  // toca banda inferior → LONG candidato
      if(!dir_s&&!dir_l)continue;  // sin toque de banda

      const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;
      const bbRange=bU[i]-bDn[i];
      const bbPct=bbRange>0?(cl[i]-bDn[i])/bbRange:0.5; // 0=lower band, 1=upper band

      // Cooldown entre señales del mismo tipo
      for(const dir of(dir_s&&dir_l?['SHORT','LONG']:dir_s?['SHORT']:['LONG'])){
        if(dir==='SHORT'&&i-lastS<COOLDOWN_BARS)continue;
        if(dir==='LONG'&&i-lastL<COOLDOWN_BARS)continue;

        const ctx={
          sym,dir,
          sqzOff:!sqO[i],
          ci:ciV[i],
          macdV:macdVArr[i],
          atrpPct:atrpArr[i],
          rsi1h:rsi1hArr[i],
          bbPct,
          volRatio,
          btcBias:btcBiasArr[i],
        };

        for(const[cfgName,cfgFn]of Object.entries(CONFIGS)){
          if(!cfgFn(ctx))continue;
          const{out1,pnl1,out2,pnl2}=simBoth(bars,bM,i,dir);
          buckets[cfgName].tp1.push({sym,dir,out:out1,pnl:pnl1});
          buckets[cfgName].tp2.push({sym,dir,out:out2,pnl:pnl2});
        }

        if(dir==='SHORT')lastS=i;else lastL=i;
      }
    }
    process.stdout.write(`  ${sym.replace('USDT','').padEnd(8)} OK\n`);
  }

  // ── OUTPUT ────────────────────────────────────────────────────────────────────
  const stats=arr=>{
    const n=arr.length,tp=arr.filter(r=>r.out==='TP').length,sl=arr.filter(r=>r.out==='SL').length;
    return{n,tp,sl,wr:tp+sl>0?tp/(tp+sl)*100:0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};
  };

  console.log('\n'+'═'.repeat(100));
  console.log('  BB DUAL v2 — TEST MATRIX | $200×10x | WIN/LOSS=$20 | CI>50 (T1+ET duerme)');
  console.log('  TP1=1% fijo | TP2=SMA20 mid-band + time stop 10 velas');
  console.log('═'.repeat(100));
  console.log('\n  '+'Config'.padEnd(22)+'│ TP1 N/mes  WR%   $/mes   ΔN  ΔWR%  │ TP2 N/mes  WR%   $/mes   │ Mejor TP');
  console.log('  '+'─'.repeat(97));

  // Referencia config A para calcular deltas
  const refA1=stats(buckets['A: CI+sqz+touch'].tp1);
  const refA2=stats(buckets['A: CI+sqz+touch'].tp2);

  for(const[name,b]of Object.entries(buckets)){
    const s1=stats(b.tp1),s2=stats(b.tp2);
    const dN=s1.n-refA1.n,dWr=s1.wr-refA1.wr;
    const isRef=name==='A: CI+sqz+touch';
    const betterTP=s1.pnl/MONTHS>=s2.pnl/MONTHS?'TP1 1%':'TP2 mid';
    console.log(
      `  ${name.padEnd(22)}│`+
      ` ${(s1.n/MONTHS).toFixed(1).padStart(5)}/m`+
      ` ${s1.wr.toFixed(1).padStart(6)}%`+
      ` $${((s1.pnl>=0?'+':'')+s1.pnl/MONTHS.toFixed(0)).padStart(5)}/m`+
      ` ${isRef?'  ref':(dN>=0?'+':'')+String(dN).padStart(4)}`+
      ` ${isRef?'   ref':((dWr>=0?'+':'')+dWr.toFixed(1)).padStart(6)}%`+
      `  │`+
      ` ${(s2.n/MONTHS).toFixed(1).padStart(5)}/m`+
      ` ${s2.wr.toFixed(1).padStart(6)}%`+
      ` $${((s2.pnl>=0?'+':'')+s2.pnl/MONTHS.toFixed(0)).padStart(5)}/m`+
      `  │ ${betterTP}`
    );
  }

  // ── POR SÍMBOLO — config F (la mejor) ─────────────────────────────────────────
  console.log('\n'+'─'.repeat(100));
  console.log('  POR SÍMBOLO — CONFIG F (todos los gates) — TP1 vs TP2');
  console.log('─'.repeat(100));
  console.log('  '+'Sym'.padEnd(9)+'│TP1 N/m  WR%  $/m │TP2 N/m  WR%  $/m │ SH_WR   LG_WR  │ mejor');
  console.log('  '+'─'.repeat(85));

  const symScores=[];
  for(const sym of SYMBOLS){
    const f='F: todo combinado';
    const s1=stats(buckets[f].tp1.filter(r=>r.sym===sym));
    const s2=stats(buckets[f].tp2.filter(r=>r.sym===sym));
    const sh1=stats(buckets[f].tp1.filter(r=>r.sym===sym&&r.dir==='SHORT'));
    const lg1=stats(buckets[f].tp1.filter(r=>r.sym===sym&&r.dir==='LONG'));
    symScores.push({sym,pnl:Math.max(s1.pnl,s2.pnl)/MONTHS,wr:Math.max(s1.wr,s2.wr)});
    const bt=s1.pnl>=s2.pnl?'TP1':'TP2';
    const flag=Math.max(s1.wr,s2.wr)>=65?'⭐':Math.max(s1.wr,s2.wr)>=60?'✅':s1.n===0?'--':'';
    console.log(
      `  ${sym.replace('USDT','').padEnd(9)}│`+
      ` ${s1.n>0?(s1.n/MONTHS).toFixed(1):'--  '}/m`+
      ` ${s1.n>0?s1.wr.toFixed(1):'-- '}%`+
      ` $${s1.n>0?((s1.pnl/MONTHS>=0?'+':'')+s1.pnl/MONTHS.toFixed(0)):'--  '}/m`+
      ` │ ${s2.n>0?(s2.n/MONTHS).toFixed(1):'--  '}/m`+
      ` ${s2.n>0?s2.wr.toFixed(1):'-- '}%`+
      ` $${s2.n>0?((s2.pnl/MONTHS>=0?'+':'')+s2.pnl/MONTHS.toFixed(0)):'--  '}/m`+
      ` │ ${sh1.n>0?sh1.wr.toFixed(1)+'%':'--   '}`+
      ` ${lg1.n>0?lg1.wr.toFixed(1)+'%':'--   '}`+
      `  │ ${bt} ${flag}`
    );
  }

  // ── RESUMEN: qué aporta cada gate ─────────────────────────────────────────────
  console.log('\n'+'─'.repeat(100));
  console.log('  APORTE INDIVIDUAL DE CADA GATE (TP1, vs baseline config A)');
  console.log('─'.repeat(100));
  const cfgNames=Object.keys(CONFIGS);
  for(let i=1;i<cfgNames.length;i++){
    const prev=stats(buckets[cfgNames[i-1]].tp1),curr=stats(buckets[cfgNames[i]].tp1);
    const gate=cfgNames[i].split('+').pop().trim();
    const dN=curr.n-prev.n,dWr=curr.wr-prev.wr,dPnl=(curr.pnl-prev.pnl)/MONTHS;
    const useful=dWr>0&&dN>-prev.n*0.5?'✅ útil':(dWr<-1?'❌ daña':'➖ neutro');
    console.log(`  ${gate.padEnd(20)} trades vetados: ${Math.abs(dN).toString().padStart(4)} (${(Math.abs(dN)/prev.n*100).toFixed(1).padStart(5)}%)  ΔWR=${((dWr>=0?'+':'')+dWr.toFixed(2)).padStart(7)}%  ΔPnL/mes=${((dPnl>=0?'+':'')+dPnl.toFixed(1)).padStart(6)}  ${useful}`);
  }

  // ── COMPARACIÓN CON T1+ET ─────────────────────────────────────────────────────
  console.log('\n'+'─'.repeat(100));
  console.log('  CONTEXTO: BB dual v2 config F vs T1+ET (TP1, mismos 17 símbolos)');
  console.log('─'.repeat(100));
  const bbF=stats(buckets['F: todo combinado'].tp1);
  console.log(`  T1+ET:      ~46 trades/mes | WR ~66.0% | ~$292/mes  (del reporte full-report)`);
  console.log(`  BB dual v2: ${(bbF.n/MONTHS).toFixed(1).padStart(5)} trades/mes | WR ${bbF.wr.toFixed(1)}% | $${((bbF.pnl>=0?'+':'')+bbF.pnl/MONTHS.toFixed(0))}/mes`);
  console.log(`  COMBINADO:  ~${(46+bbF.n/MONTHS).toFixed(0)} trades/mes estimado | PnL combinado: ~$${(292+bbF.pnl/MONTHS).toFixed(0)}/mes`);
  console.log('  (sin solapamiento: BB dual v2 solo corre cuando CI>50, T1+ET solo cuando CI<45)');
  console.log('═'.repeat(100)+'\n');
})();
