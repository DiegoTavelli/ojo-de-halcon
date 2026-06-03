'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// BB Dual v2 — Extended configs
// Base ya validada: CI>62 + MECHA → WR 70.5%
//
// Preguntas a responder:
//   1. ¿La segunda banda (fast BB) agrega valor sobre MECHA?
//      Fast params probados: 4×4 (original v1), 10×1.5, 8×2
//   2. ¿Vol en el toque mejora la señal? (volRatio > 1.2, 1.5, 2.0)
//   3. ¿BTC bias alineado suma? (btcBias BEARISH en SHORT, BULLISH en LONG)
//   4. ¿Hora UTC filtra? (horas malas en lateral — mismo concepto que T1+ET)
//   5. ¿MECHA + fast band es mejor que MECHA solo?
//
// Todas las configs sobre base CI>62 + SLOW_TOUCH + MECHA (la mejor del sweep)
// TP2 = mid-band + time stop 10v | $200×10x | 17 símbolos
// ─────────────────────────────────────────────────────────────────────────────
const fs=require('fs'),path=require('path'),https=require('https');
require('dotenv').config({path:path.resolve(__dirname,'../../../../build/.env')});

const SYMBOLS=['SOLUSDT','NEARUSDT','AVAXUSDT','DOTUSDT','LINKUSDT','APTUSDT','SUIUSDT',
  'OPUSDT','ATOMUSDT','ARBUSDT','LDOUSDT','PENDLEUSDT','INJUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT'];
const DATA_DIR=path.join(__dirname,'../colibri/sim/data');

// Parámetros fijos
const BB_S_L=20,BB_S_M=2;        // BB Slow (señal primaria)
const KC_P=20,KC_M=1.5,CI_L=14;
const CI_GATE=62;                  // validado como mejor threshold
const MECHA_THR=40;                // wick ≥ 40% = rechazo confirmado
const CAPITAL=200,LEV=10,TP_PCT=0.01,SL_PCT=0.01;
const WIN=CAPITAL*LEV*TP_PCT,LOSS=CAPITAL*LEV*SL_PCT;
const TIME_STOP=10,COOLDOWN=4,MAX_B=96,MONTHS=13.2;

// Fast BB variants a probar
const FAST_BANDS=[
  {name:'4×4 (original v1)', p:4, m:4},
  {name:'8×2 (med-fast)',     p:8, m:2},
  {name:'10×1.5 (suave)',     p:10,m:1.5},
];

const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrEma=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}

function rsi1hPerBar(bars){
  const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}
  const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];});
  const p=14,rsi=new Array(cl.length).fill(50);if(cl.length<p+1)return bars.map(()=>50);
  let ag=0,al=0;for(let i=1;i<=p;i++){const d=cl[i]-cl[i-1];if(d>0)ag+=d;else al-=d;}
  ag/=p;al/=p;rsi[p]=al===0?100:100-100/(1+ag/al);
  for(let i=p+1;i<cl.length;i++){const d=cl[i]-cl[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;rsi[i]=al===0?100:100-100/(1+ag/al);}
  const bK=new Map();ks.forEach((k,i)=>bK.set(k,rsi[i]));
  return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return bK.get(k)??50;});
}

function fetchBtc4h(){
  return new Promise((res,rej)=>https.get({hostname:'fapi.binance.com',path:'/fapi/v1/klines?symbol=BTCUSDT&interval=4h&limit=1500',headers:{'X-MBX-APIKEY':process.env.BINANCE_API_KEY||''}},r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d).map(b=>({t:b[0],c:+b[4]})));}catch(e){rej(e);}});}).on('error',rej));
}
function btcBiasArr(bars,btc4h){
  const cl=btc4h.map(b=>b.c),fa=ema(cl,12),sl=ema(cl,26),ln=fa.map((f,i)=>f-sl[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);
  const bK=new Map();btc4h.forEach((b,i)=>{const h=ht[i],p=i>0?ht[i-1]:NaN;let bias='N';if(!isNaN(p)){if(h>0&&h>p)bias='B+';else if(h<0&&h<p)bias='B-';}bK.set(b.t,bias);});
  return bars.map(b=>{const slot=Math.floor(b.t/14400000)*14400000;let best='N',bestT=-Infinity;for(const[k,v]of bK){if(k<=slot&&k>bestT){bestT=k;best=v;}}return best;});
}

function simTP2(bars,bM,i,dir){
  const entry=bars[i].c,sl=dir==='SHORT'?entry*(1+SL_PCT):entry*(1-SL_PCT),mid=bM[i];
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(j-i>TIME_STOP)return{out:'TIME',pnl:0};
    if(dir==='SHORT'){if(bars[j].l<=mid)return{out:'TP',pnl:WIN};if(bars[j].h>=sl)return{out:'SL',pnl:-LOSS};}
    else{if(bars[j].h>=mid)return{out:'TP',pnl:WIN};if(bars[j].l<=sl)return{out:'SL',pnl:-LOSS};}
  }return{out:'OPEN',pnl:0};
}

const stats=arr=>{const n=arr.length,tp=arr.filter(r=>r.out==='TP').length,sl=arr.filter(r=>r.out==='SL').length;return{n,tp,sl,wr:tp+sl>0?tp/(tp+sl)*100:0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};};
const pf=v=>(v>=0?'+':'')+v.toFixed(0);
const pfw=v=>(v>=0?'+':'')+v.toFixed(1);

// Estructura: configName → trades[]
const buckets={};
const addBucket=name=>{if(!buckets[name])buckets[name]=[];return buckets[name];};

(async()=>{
  process.stdout.write('  Descargando BTC 4h...\n');
  const btc=await fetchBtc4h();

  for(const sym of SYMBOLS){
    const file=path.join(DATA_DIR,sym+'-15m.json');
    if(!fs.existsSync(file))continue;
    const raw=JSON.parse(fs.readFileSync(file,'utf8'));
    const isA=Array.isArray(raw[0]);
    const bars=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});

    const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
    // BB Slow (señal primaria)
    const bM=sma(cl,BB_S_L),bD=std(cl,BB_S_L),bU=bM.map((m,i)=>m+BB_S_M*bD[i]),bDn=bM.map((m,i)=>m-BB_S_M*bD[i]);
    // KC + squeeze
    const e20=ema(cl,20),aV=atrEma(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
    const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]);
    const ciV=ciF(hi,lo,cl,CI_L);
    // Fast BB variants
    const fastBands=FAST_BANDS.map(fb=>{
      const fm=sma(cl,fb.p),fd=std(cl,fb.p);
      return{name:fb.name,bU:fm.map((m,i)=>m+fb.m*fd[i]),bDn:fm.map((m,i)=>m-fb.m*fd[i])};
    });
    const vSma=sma(vl,20);
    const rsi1h=rsi1hPerBar(bars);
    const btcB=btcBiasArr(bars,btc);
    const st=Math.max(CI_L,BB_S_L,KC_P)+2;
    let lastS=-999,lastL=-999;

    for(let i=st;i<bars.length-MAX_B;i++){
      if(sqO[i])continue;
      if(ciV[i]<=CI_GATE)continue;

      const range=hi[i]-lo[i];
      const touchS=hi[i]>=bU[i],touchL=lo[i]<=bDn[i];
      if(!touchS&&!touchL)continue;

      const wickTop=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
      const wickBot=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
      const mechaS=touchS&&wickTop>=MECHA_THR;
      const mechaL=touchL&&wickBot>=MECHA_THR;
      const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;
      const bias=btcB[i];
      const hour=new Date(bars[i].t).getUTCHours();

      // Fast band touches (por cada variante)
      const fastTouchS=fastBands.map(fb=>hi[i]>=fb.bU[i]);
      const fastTouchL=fastBands.map(fb=>lo[i]<=fb.bDn[i]);

      for(const dir of(touchS&&touchL?['SHORT','LONG']:touchS?['SHORT']:['LONG'])){
        if(dir==='SHORT'&&i-lastS<COOLDOWN)continue;
        if(dir==='LONG'&&i-lastL<COOLDOWN)continue;
        const hasMecha=dir==='SHORT'?mechaS:mechaL;
        if(!hasMecha)continue; // base: CI>62 + SLOW + MECHA (mejor del sweep)

        const {out,pnl}=simTP2(bars,bM,i,dir);
        const t={sym,dir,out,pnl,volRatio,bias,hour,ci:ciV[i]};

        // ── BASE: CI>62 + SLOW + MECHA ──────────────────────────────────────
        addBucket('BASE: CI>62+MECHA').push(t);

        // ── 1. Fast band variants ────────────────────────────────────────────
        fastBands.forEach((fb,fi)=>{
          const hasFast=dir==='SHORT'?fastTouchS[fi]:fastTouchL[fi];
          if(hasFast) addBucket(`FAST_${fb.name}`).push(t);
        });

        // ── 2. Vol en el toque ───────────────────────────────────────────────
        if(volRatio>=1.2) addBucket('VOL≥1.2').push(t);
        if(volRatio>=1.5) addBucket('VOL≥1.5').push(t);
        if(volRatio>=2.0) addBucket('VOL≥2.0').push(t);

        // ── 3. BTC bias alineado ─────────────────────────────────────────────
        const biasAligned=(dir==='SHORT'&&bias==='B-')||(dir==='LONG'&&bias==='B+');
        const biasNeutral=bias==='N';
        if(biasAligned)         addBucket('BTC_ALIGNED').push(t);
        if(biasAligned||biasNeutral) addBucket('BTC_ALIGN+NEU').push(t);

        // ── 4. Hora UTC — excluir las que tienden a ser malas en lateral ─────
        // En lateral puro el mercado US tarde (18-23h) tiene más volatilidad direccional
        // Asia (0-7h) tiene lateral más limpio
        const isAsiaHour=hour>=0&&hour<8;
        const isEUHour=hour>=8&&hour<16;
        const noUSLate=hour<18; // excluir 18-23h
        if(isAsiaHour)   addBucket('HORA_ASIA').push(t);
        if(isEUHour)     addBucket('HORA_EU').push(t);
        if(noUSLate)     addBucket('NO_US_LATE').push(t);

        // ── 5. Combos prometedores ───────────────────────────────────────────
        if(biasAligned&&volRatio>=1.2)             addBucket('BTC_ALIGN+VOL1.2').push(t);
        if(biasAligned&&noUSLate)                  addBucket('BTC_ALIGN+NO_US').push(t);
        if(volRatio>=1.2&&noUSLate)                addBucket('VOL1.2+NO_US').push(t);
        if(biasAligned&&volRatio>=1.2&&noUSLate)   addBucket('ALIGN+VOL+NO_US').push(t);

        // Fast band 4×4 + combos
        const hasFast44=dir==='SHORT'?fastTouchS[0]:fastTouchL[0];
        if(hasFast44&&biasAligned)                 addBucket('FAST4x4+ALIGN').push(t);
        if(hasFast44&&volRatio>=1.2)               addBucket('FAST4x4+VOL1.2').push(t);

        if(dir==='SHORT')lastS=i;else lastL=i;
      }
    }
    process.stdout.write(`  ${sym.replace('USDT','').padEnd(8)} OK\n`);
  }

  // ── OUTPUT ────────────────────────────────────────────────────────────────────
  const base=stats(buckets['BASE: CI>62+MECHA']||[]);
  console.log('\n'+'═'.repeat(82));
  console.log('  BB DUAL v2 — EXTENDED | Base: CI>62+MECHA | TP2=mid-band | $200×10x');
  console.log(`  Base de comparación: N=${(base.n/MONTHS).toFixed(1)}/mes | WR=${base.wr.toFixed(1)}% | $${pf(base.pnl/MONTHS)}/mes`);
  console.log('═'.repeat(82));

  // Agrupar por categoría
  const grupos={
    '1. FAST BAND (¿agrega sobre MECHA?)': FAST_BANDS.map(fb=>`FAST_${fb.name}`),
    '2. VOL en el toque':                  ['VOL≥1.2','VOL≥1.5','VOL≥2.0'],
    '3. BTC BIAS':                         ['BTC_ALIGNED','BTC_ALIGN+NEU'],
    '4. HORA UTC':                         ['HORA_ASIA','HORA_EU','NO_US_LATE'],
    '5. COMBOS':                           ['BTC_ALIGN+VOL1.2','BTC_ALIGN+NO_US','VOL1.2+NO_US','ALIGN+VOL+NO_US','FAST4x4+ALIGN','FAST4x4+VOL1.2'],
  };

  for(const[grupo,configs]of Object.entries(grupos)){
    console.log(`\n  ${grupo}`);
    console.log('  '+'─'.repeat(78));
    console.log('  '+'Config'.padEnd(26)+'N/mes'.padStart(8)+'  WR%'.padStart(7)+'  $/mes'.padStart(8)+'  ΔN'.padStart(6)+'  ΔWR'.padStart(7)+'  ΔPnL'.padStart(8)+'  Veredicto');
    for(const cfg of configs){
      const arr=buckets[cfg]||[];
      const s=stats(arr);
      if(s.n===0){console.log(`  ${cfg.padEnd(26)}  -- sin datos`);continue;}
      const dN=s.n-base.n,dWr=s.wr-base.wr,dPnl=s.pnl/MONTHS-base.pnl/MONTHS;
      const useful=dWr>=2&&Math.abs(dN/base.n)<0.5?'✅ mejora WR':
                   dWr>=1&&dPnl>=0?'✅ leve mejora':
                   dPnl>base.pnl/MONTHS*0.1&&dWr>=-1?'➖ menos trades':
                   dWr<-1?'❌ daña WR':'➖ neutro';
      console.log(
        `  ${cfg.padEnd(26)}`+
        ` ${(s.n/MONTHS).toFixed(1).padStart(7)}/m`+
        ` ${s.wr.toFixed(1).padStart(6)}%`+
        ` $${pf(s.pnl/MONTHS).padStart(6)}/m`+
        ` ${(dN>=0?'+':'')+dN.toFixed(0).padStart(5)}`+
        ` ${(dWr>=0?'+':'')+dWr.toFixed(1).padStart(6)}%`+
        ` $${(dPnl>=0?'+':'')+dPnl.toFixed(0).padStart(6)}/m`+
        `  ${useful}`
      );
    }
  }

  // ── RESPUESTA DIRECTA: ¿fast band necesaria? ──────────────────────────────────
  console.log('\n'+'─'.repeat(82));
  console.log('  RESPUESTA: ¿LA FAST BAND AGREGA VALOR SOBRE MECHA?');
  console.log('─'.repeat(82));
  for(const fb of FAST_BANDS){
    const arr=buckets[`FAST_${fb.name}`]||[];
    const s=stats(arr);
    const dWr=s.wr-base.wr;
    const pctN=(s.n/base.n*100).toFixed(0);
    const verdict=dWr>=2?`✅ sí — WR +${dWr.toFixed(1)}pp con ${pctN}% de los trades`:
                  dWr>=0?`➖ marginal — WR +${dWr.toFixed(1)}pp con ${pctN}% trades`:
                  `❌ no — WR ${dWr.toFixed(1)}pp con ${pctN}% trades`;
    console.log(`  ${fb.name.padEnd(20)}: ${verdict}`);
  }

  // ── MEJOR CONFIG GLOBAL ────────────────────────────────────────────────────────
  console.log('\n'+'─'.repeat(82));
  console.log('  MEJOR CONFIG GLOBAL (WR máximo con N≥5/mes)');
  console.log('─'.repeat(82));
  let bestName='BASE: CI>62+MECHA',bestWr=base.wr;
  for(const[name,arr]of Object.entries(buckets)){
    const s=stats(arr);
    if(s.n/MONTHS>=5&&s.wr>bestWr){bestWr=s.wr;bestName=name;}
  }
  const best=stats(buckets[bestName]||[]);
  console.log(`  → ${bestName}`);
  console.log(`    N=${(best.n/MONTHS).toFixed(1)}/mes | WR=${best.wr.toFixed(1)}% | $${pf(best.pnl/MONTHS)}/mes`);
  console.log(`    T1+ET: N=46/mes | WR=66.0% | $292/mes`);
  console.log(`    Combinado: N≈${(46+best.n/MONTHS).toFixed(0)}/mes | $≈${(292+best.pnl/MONTHS).toFixed(0)}/mes`);
  console.log('═'.repeat(82)+'\n');
})();
