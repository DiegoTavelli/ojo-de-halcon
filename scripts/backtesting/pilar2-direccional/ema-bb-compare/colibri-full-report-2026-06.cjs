'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// Reporte completo T1+ET — 17 símbolos con filtros de producción actualizados
// Capital $200 × 10x | SL 1% / TP 1% | WIN/LOSS = $20 por trade
//
// Filtros aplicados = lógica exacta de los archivos xxx.filter.ts en producción:
//   Hard vetos (hourUTC, mechaPct, direction)
//   Scoring vol + btcBias + mecha con threshold por símbolo
//
// BTC bias: MACD 4h calculado desde sim/data/BTCUSDT-15m.json (mismo período)
// ─────────────────────────────────────────────────────────────────────────────
const fs=require('fs'),path=require('path'),https=require('https');
require('dotenv').config({path:path.resolve(__dirname,'../../../../build/.env')});

const MODEL_MAP={
  // OLD — calibrados
  SOLUSDT:'BOTH',NEARUSDT:'BOTH',AVAXUSDT:'T1',DOTUSDT:'T1',LINKUSDT:'BOTH',APTUSDT:'BOTH',SUIUSDT:'BOTH',
  // NEW — v0
  OPUSDT:'BOTH',ATOMUSDT:'BOTH',ARBUSDT:'BOTH',LDOUSDT:'BOTH',PENDLEUSDT:'BOTH',
  INJUSDT:'T1',WLDUSDT:'T1',SEIUSDT:'T1',RUNEUSDT:'ET',TIAUSDT:'ET',
};
const SYMBOLS=Object.keys(MODEL_MAP);
const DATA_DIR=path.join(__dirname,'../colibri/sim/data');

const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14,CI_T=45,SQZ_ET=6,LONG_THR=0.030;
const TP=0.01,SL=0.01,MAX_B=96,CAPITAL=200,LEV=10,WIN=CAPITAL*LEV*TP,MONTHS=13.2;

// ── MATH ──────────────────────────────────────────────────────────────────────
const ema=(a,p)=>{const k=2/(p+1),o=[...a];for(let i=1;i<a.length;i++)o[i]=a[i]*k+o[i-1]*(1-k);return o;};
const sma=(a,p)=>{const o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=a[j];o[i]=s/p;}return o;};
const std=(a,p)=>{const m=sma(a,p),o=new Array(a.length).fill(NaN);for(let i=p-1;i<a.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(a[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;};
const atrF=(h,l,c,p)=>{const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);};
function ciF(h,l,c,p){const o=new Array(c.length).fill(50);for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return o;}
function mh1h(bars){const bk=new Map();for(const b of bars){const k=Math.floor(b.t/3600000)*3600000;if(!bk.has(k))bk.set(k,[]);bk.get(k).push(b.c);}const ks=[...bk.keys()].sort((a,b)=>a-b),cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];}),fa=ema(cl,12),sl_=ema(cl,26),ln=fa.map((f,i)=>f-sl_[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);const bK=new Map(),pK=new Map();ks.forEach((k,i)=>{bK.set(k,ht[i]);pK.set(k,i>0?ht[i-1]:NaN);});return bars.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return{h:bK.get(k)??NaN,p:pK.get(k)??NaN};});}

// BTC bias 4h por barra 15m (MACD 4h de BTC)
function btcBias4hPerBar(bars15m, btcBars4h){
  const macdMap=new Map();
  const cl4h=btcBars4h.map(b=>b.c);
  const fa=ema(cl4h,12),sl=ema(cl4h,26),ln=fa.map((f,i)=>f-sl[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);
  btcBars4h.forEach((b,i)=>{
    const h=ht[i],p=i>0?ht[i-1]:NaN;
    let bias='NEUTRAL';
    if(!isNaN(p)){if(h>0&&h>p)bias='BULLISH';else if(h<0&&h<p)bias='BEARISH';}
    macdMap.set(b.t,bias);
  });
  return bars15m.map(b=>{
    const slot=Math.floor(b.t/14400000)*14400000;
    let best='NEUTRAL',bestT=-Infinity;
    for(const [k,v] of macdMap){if(k<=slot&&k>bestT){bestT=k;best=v;}}
    return best;
  });
}

function sim(bars,i,dir){
  const e=bars[i].c,tp=dir==='SHORT'?e*(1-TP):e*(1+TP),sl=dir==='SHORT'?e*(1+SL):e*(1-SL);
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(dir==='SHORT'){if(bars[j].l<=tp)return'TP';if(bars[j].h>=sl)return'SL';}
    else{if(bars[j].h>=tp)return'TP';if(bars[j].l<=sl)return'SL';}
  }return'OPEN';
}

// ── FILTROS DE PRODUCCIÓN (lógica exacta de xxx.filter.ts) ────────────────────
// Retorna {pass, score} — pass=true → ENTRAR
function applyProductionFilter(sym,dir,hourUTC,volRatio,mechaPct,btcBias){
  const s=sym.replace('USDT','');

  // ─ Vetos duros por símbolo ─────────────────────────────────────────────────
  // OLD calibrados
  if(s==='SOL'&&dir==='SHORT'&&hourUTC>=21)         return{pass:false,r:'SOL SHORT h21+'};
  if(s==='SOL'&&dir==='SHORT'&&btcBias==='BEARISH'&&hourUTC<6) return{pass:false,r:'SOL SHORT+BEAR h<6'};
  if(s==='SOL'&&dir==='LONG'&&(hourUTC===7||hourUTC===8)) return{pass:false,r:'SOL LONG h7-8'};
  if(s==='SOL'&&dir==='LONG'&&btcBias==='NEUTRAL')  return{pass:false,r:'SOL LONG BTC NEUTRAL'};
  if(s==='SOL'&&dir==='LONG'&&btcBias==='BEARISH')  return{pass:false,r:'SOL LONG BTC BEARISH'};

  if(s==='NEAR'&&hourUTC>=21)                        return{pass:false,r:'NEAR h21+'};
  if(s==='NEAR'&&mechaPct>=60)                       return{pass:false,r:'NEAR mecha≥60%'};

  if(s==='AVAX'&&dir==='SHORT'&&mechaPct>=60)        return{pass:false,r:'AVAX SHORT mecha≥60%'};

  if(s==='DOT'&&dir==='SHORT'&&[18,19].includes(hourUTC)) return{pass:false,r:'DOT SHORT h18/19'};
  if(s==='DOT'&&dir==='SHORT'&&mechaPct>=60)         return{pass:false,r:'DOT SHORT mecha≥60%'};

  if(s==='LINK'&&dir==='SHORT')                      return{pass:false,r:'LINK SHORT veto total'};

  if(s==='APT'&&dir==='SHORT'&&[9,17,23].includes(hourUTC)) return{pass:false,r:`APT SHORT h${hourUTC}`};
  if(s==='APT'&&dir==='SHORT'&&mechaPct>=50)         return{pass:false,r:'APT SHORT mecha≥50%'};
  if(s==='APT'&&dir==='LONG'&&hourUTC===4)           return{pass:false,r:'APT LONG h4'};
  if(s==='APT'&&dir==='LONG'&&hourUTC===1)           return{pass:false,r:'APT LONG h1'};

  if(s==='SUI'&&dir==='SHORT'&&[4,17,19,22].includes(hourUTC)) return{pass:false,r:`SUI SHORT h${hourUTC}`};
  if(s==='SUI'&&dir==='SHORT'&&mechaPct>=50)         return{pass:false,r:'SUI SHORT mecha≥50%'};

  // NEW v0
  if(s==='OP'&&dir==='LONG'&&hourUTC===12)           return{pass:false,r:'OP LONG h12'};
  if(s==='ARB'&&dir==='SHORT'&&mechaPct>=10&&mechaPct<=20) return{pass:false,r:'ARB SHORT mecha 10-20%'};
  if(s==='ARB'&&dir==='LONG'&&hourUTC===13)          return{pass:false,r:'ARB LONG h13'};
  if(s==='LDO'&&hourUTC===16)                        return{pass:false,r:'LDO h16'};
  if(s==='LDO'&&dir==='LONG'&&hourUTC===22)          return{pass:false,r:'LDO LONG h22'};
  if(s==='PENDLE'&&dir==='SHORT')                    return{pass:false,r:'PENDLE SHORT veto total'};
  if(s==='PENDLE'&&dir==='LONG'&&hourUTC===14)       return{pass:false,r:'PENDLE LONG h14'};
  if(s==='SEI'&&dir==='LONG')                        return{pass:false,r:'SEI LONG veto total'};
  if(s==='WLD'&&dir==='LONG'&&volRatio>=2&&volRatio<=3) return{pass:false,r:'WLD LONG vol 2-3x'};

  // ─ Scoring base: vol + btcBias + mecha ────────────────────────────────────
  let score=0;
  if(volRatio>=2.0)score+=3;
  else if(volRatio>=1.2)score+=2;
  else if(volRatio>=0.8)score+=1;
  if(dir==='SHORT'&&btcBias==='BEARISH')score+=2;
  else if(dir==='LONG'&&btcBias==='BULLISH')score+=2;
  else if(btcBias==='NEUTRAL')score+=1;
  else score-=1;
  if(mechaPct>=60)score-=1;

  // ─ Threshold por símbolo ──────────────────────────────────────────────────
  // RUNE=1, ATOM/ARB=3, resto=4 (con sus vetos duros ya capturados arriba)
  const thr=s==='RUNE'?1:s==='ATOM'||s==='ARB'?3:4;
  return{pass:score>=thr,score,thr,r:score>=thr?'OK':`score ${score}<${thr}`};
}

// ── CARGAR BTC 4h ─────────────────────────────────────────────────────────────
function fetchKlines(symbol,interval){
  return new Promise((resolve,reject)=>{
    const url=`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1500`;
    https.get({hostname:'fapi.binance.com',path:url,headers:{'X-MBX-APIKEY':process.env.BINANCE_API_KEY||''}},
      res=>{let d='';res.on('data',c=>d+=c);res.on('end',()=>{try{resolve(JSON.parse(d).map(b=>({t:b[0],c:+b[4]})));}catch(e){reject(e);}});}).on('error',reject);
  });
}

// ── MAIN ──────────────────────────────────────────────────────────────────────
(async()=>{
  process.stdout.write('  Descargando BTC 4h para bias...\n');
  const btcBars4h=await fetchKlines('BTCUSDT','4h');
  process.stdout.write(`  BTC 4h: ${btcBars4h.length} velas OK\n\n`);

  const allTrades=[];    // todos los trades con filtro aplicado
  const rawTrades=[];    // sin filtro
  const symStats={};     // resumen por símbolo

  for(const sym of SYMBOLS){
    const model=MODEL_MAP[sym];
    const file=path.join(DATA_DIR,sym+'-15m.json');
    if(!fs.existsSync(file)){process.stdout.write(`  SKIP ${sym} (sin datos)\n`);continue;}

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
    const btcBiasArr=btcBias4hPerBar(bars,btcBars4h);
    const st=Math.max(CI_L,BB_L,KC_P)+2;
    let etLastS=-999,etLastL=-999;

    const symRaw=[],symFilt=[];

    for(let i=st;i<bars.length-MAX_B;i++){
      const mV=mh[i].h,mP=mh[i].p;
      const bull=!isNaN(mV)&&mV>0&&mV>mP,bear=!isNaN(mV)&&mV<0&&mV<mP;
      const range=hi[i]-lo[i];
      const wickTop=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
      const wickBot=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
      const hourUTC=new Date(bars[i].t).getUTCHours();
      const monthKey=new Date(bars[i].t).toISOString().slice(0,7); // YYYY-MM
      const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;
      const btcBias=btcBiasArr[i];

      const addSignal=(dir,src)=>{
        const mechaPct=dir==='SHORT'?wickTop:wickBot;
        const outcome=sim(bars,i,dir);
        const pnl=outcome==='TP'?WIN:outcome==='SL'?-WIN:0;
        const base={symbol:sym,dir,src,outcome,pnl,monthKey,ts:bars[i].t};
        symRaw.push(base);
        rawTrades.push(base);
        const f=applyProductionFilter(sym,dir,hourUTC,volRatio,mechaPct,btcBias);
        if(f.pass){
          const t={...base,vetReason:null};
          symFilt.push(t);allTrades.push(t);
        }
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
    symStats[sym]={raw:symRaw,filt:symFilt};
  }

  // ── STATS HELPER ──────────────────────────────────────────────────────────────
  const stats=arr=>{
    const n=arr.length,tp=arr.filter(r=>r.outcome==='TP').length,sl=arr.filter(r=>r.outcome==='SL').length;
    return{n,tp,sl,wr:tp+sl>0?tp/(tp+sl)*100:0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};
  };
  const pf=v=>(v>=0?'+':'')+v.toFixed(0);
  const pm=v=>(v>=0?'+':'')+v.toFixed(1);

  // ── REPORTE GLOBAL ────────────────────────────────────────────────────────────
  const g0=stats(rawTrades),gF=stats(allTrades);
  console.log('\n'+'═'.repeat(90));
  console.log(`  COLIBRÍ T1+ET — 17 SÍMBOLOS | $200×10x | TP1%/SL1% | WIN=$20 | ${MONTHS}m`);
  console.log('  Filtros: vetos duros + scoring vol/btcBias/mecha con threshold por símbolo');
  console.log('═'.repeat(90));
  console.log(`\n  SIN FILTRO:  N=${g0.n} (${(g0.n/MONTHS).toFixed(0)}/mes) | WR=${g0.wr.toFixed(1)}% | $${pf(g0.pnl/MONTHS)}/mes | $${pf(g0.pnl)} total`);
  console.log(`  CON FILTRO:  N=${gF.n} (${(gF.n/MONTHS).toFixed(0)}/mes) | WR=${gF.wr.toFixed(1)}% | $${pf(gF.pnl/MONTHS)}/mes | $${pf(gF.pnl)} total`);
  console.log(`  Vetados:     ${g0.n-gF.n} trades (${((g0.n-gF.n)/g0.n*100).toFixed(0)}%) | Δ PnL: $${pf(gF.pnl-g0.pnl)}`);

  // ── POR SÍMBOLO ───────────────────────────────────────────────────────────────
  console.log('\n'+'─'.repeat(90));
  console.log('  POR SÍMBOLO (CON FILTRO)');
  console.log('─'.repeat(90));
  const H='  Sym'.padEnd(10)+'Mod'.padEnd(6)+'N/mes'.padStart(6)+'  WR%'.padStart(6)+'  $/mes'.padStart(8)+'  W'.padStart(5)+'  L'.padStart(4)+'  |SH_N'.padStart(7)+' SH_WR'.padStart(7)+'  |LG_N'.padStart(7)+' LG_WR'.padStart(7)+'  |T1_WR'.padStart(8)+'  |ET_WR'.padStart(8);
  console.log(H);console.log('  '+'─'.repeat(86));
  const byPnl=[];
  for(const sym of SYMBOLS){
    const st=symStats[sym];if(!st)continue;
    const all=stats(st.filt),sh=stats(st.filt.filter(r=>r.dir==='SHORT')),lg=stats(st.filt.filter(r=>r.dir==='LONG'));
    const t1=stats(st.filt.filter(r=>r.src==='T1')),et_=stats(st.filt.filter(r=>r.src==='ET'));
    byPnl.push({sym,pnl:all.pnl/MONTHS,wr:all.wr,n:all.n});
    console.log(
      `  ${sym.replace('USDT','').padEnd(9)} ${MODEL_MAP[sym].padEnd(5)} `+
      `${(all.n/MONTHS).toFixed(1).padStart(5)}`+
      ` ${all.wr.toFixed(1).padStart(6)}%`+
      ` $${pm(all.pnl/MONTHS).padStart(6)}/m`+
      ` ${String(all.tp).padStart(4)}W ${String(all.sl).padStart(3)}L`+
      ` |${String(sh.n).padStart(5)} ${sh.n?sh.wr.toFixed(1):'--  '}%`+
      ` |${String(lg.n).padStart(5)} ${lg.n?lg.wr.toFixed(1):'--  '}%`+
      ` |${t1.n?t1.wr.toFixed(1)+'%':'--   '} |${et_.n?et_.wr.toFixed(1)+'%':'--   '}`
    );
  }

  // ── BREAKDOWN MENSUAL ─────────────────────────────────────────────────────────
  console.log('\n'+'─'.repeat(90));
  console.log('  BREAKDOWN MENSUAL — TOTAL 17 SÍMBOLOS (CON FILTRO)');
  console.log('─'.repeat(90));
  const byMonth=new Map();
  for(const t of allTrades){
    if(!byMonth.has(t.monthKey))byMonth.set(t.monthKey,{tp:0,sl:0,open:0,pnl:0,n:0});
    const m=byMonth.get(t.monthKey);
    m.n++;m.pnl+=t.pnl;
    if(t.outcome==='TP')m.tp++;else if(t.outcome==='SL')m.sl++;else m.open++;
  }
  const months=[...byMonth.keys()].sort();
  console.log(`  ${'Mes'.padEnd(10)} ${'N'.padStart(4)} ${'W'.padStart(4)} ${'L'.padStart(4)} ${'WR%'.padStart(6)} ${'PnL'.padStart(8)} ${'Barra'}`);
  console.log('  '+'─'.repeat(60));
  let cumPnl=0;
  for(const mk of months){
    const m=byMonth.get(mk);
    const wr=m.tp+m.sl>0?m.tp/(m.tp+m.sl)*100:0;
    cumPnl+=m.pnl;
    const bar=m.pnl>=0?'█'.repeat(Math.min(Math.round(m.pnl/10),15)):'░'.repeat(Math.min(Math.round(-m.pnl/10),15));
    const pnlStr=(m.pnl>=0?'+':'')+'$'+m.pnl.toFixed(0);
    console.log(`  ${mk.padEnd(10)} ${String(m.n).padStart(4)} ${String(m.tp).padStart(4)} ${String(m.sl).padStart(4)} ${wr.toFixed(1).padStart(5)}% ${pnlStr.padStart(8)}  ${m.pnl>=0?'\x1b[32m'+bar+'\x1b[0m':'\x1b[31m'+bar+'\x1b[0m'}`);
  }
  console.log('  '+'─'.repeat(60));
  console.log(`  ${'TOTAL'.padEnd(10)} ${String(gF.n).padStart(4)} ${String(gF.tp).padStart(4)} ${String(gF.sl).padStart(4)} ${gF.wr.toFixed(1).padStart(5)}% ${((cumPnl>=0?'+':'')+'$'+cumPnl.toFixed(0)).padStart(8)}`);

  // ── RANKING ───────────────────────────────────────────────────────────────────
  console.log('\n'+'─'.repeat(90));
  console.log('  RANKING $/MES (CON FILTRO)');
  console.log('─'.repeat(90));
  byPnl.sort((a,b)=>b.pnl-a.pnl);
  byPnl.forEach((x,i)=>{
    const bar=x.pnl>=0?'▓'.repeat(Math.min(Math.round(x.pnl/2),25)):'░'.repeat(Math.min(Math.round(-x.pnl/2),25));
    const star=x.wr>=65?'⭐':x.wr>=60?'✅':x.wr<55?'⚠️ ':'   ';
    console.log(`  ${String(i+1).padStart(2)}. ${x.sym.replace('USDT','').padEnd(9)} $${pm(x.pnl).padStart(6)}/mes  WR=${x.wr.toFixed(1)}%  N=${(x.n/MONTHS).toFixed(1)}/mes  ${star} ${x.pnl>=0?'\x1b[32m'+bar+'\x1b[0m':'\x1b[31m'+bar+'\x1b[0m'}`);
  });
  console.log('═'.repeat(90)+'\n');
})();
