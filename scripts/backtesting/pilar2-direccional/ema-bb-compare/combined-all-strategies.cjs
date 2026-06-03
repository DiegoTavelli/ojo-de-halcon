'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// BACKTEST COMBINADO — T1+ET + BB dual v2 + Régimen tracking
//
// Por cada barra 15m se clasifica el régimen:
//   T1ET   = CI < 45  (momentum — T1+ET puede disparar)
//   GRAY   = CI 45-62 (zona de transición — sin modelo)
//   BBDUAL = CI > 62  (lateral puro — BB dual v2 puede disparar)
//
// Output:
//   1. P&L mensual combinado (ambas estrategias)
//   2. Distribución de régimen por símbolo y global
//   3. Timeline de régimen por símbolo (períodos continuos con fechas)
//   4. Señales por régimen — valida que no hay solapamiento
//   5. Gray zone preview: ¿qué pasa bajando CI a 55-59?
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

// T1+ET params
const BB_L=20,BB_M=2,KC_P=20,KC_M=1.5,CI_L=14,CI_T=45,SQZ_ET=6,LONG_THR=0.030;
// BB dual v2 params
const BB_F_P=4,BB_F_M=4; // fast band
const CI_BB=62,MECHA_THR=40;
// Trade params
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

function simT1ET(bars,i,dir){
  const e=bars[i].c,tp=dir==='SHORT'?e*(1-TP_PCT):e*(1+TP_PCT),sl=dir==='SHORT'?e*(1+SL_PCT):e*(1-SL_PCT);
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(dir==='SHORT'){if(bars[j].l<=tp)return'TP';if(bars[j].h>=sl)return'SL';}
    else{if(bars[j].h>=tp)return'TP';if(bars[j].l<=sl)return'SL';}
  }return'OPEN';
}
function simBB(bars,bM,i,dir){
  const e=bars[i].c,sl=dir==='SHORT'?e*(1+SL_PCT):e*(1-SL_PCT),mid=bM[i];
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(j-i>TIME_STOP)return{out:'TIME',pnl:0};
    if(dir==='SHORT'){if(bars[j].l<=mid)return{out:'TP',pnl:WIN};if(bars[j].h>=sl)return{out:'SL',pnl:-LOSS};}
    else{if(bars[j].h>=mid)return{out:'TP',pnl:WIN};if(bars[j].l<=sl)return{out:'SL',pnl:-LOSS};}
  }return{out:'OPEN',pnl:0};
}

// Filtros de producción T1+ET (los mismos del full-report)
function applyT1ETFilter(sym,dir,hourUTC,volRatio,mechaPct,btcBias){
  const s=sym.replace('USDT','');
  if(s==='SOL'&&dir==='SHORT'&&hourUTC>=21)return false;
  if(s==='SOL'&&dir==='SHORT'&&btcBias==='B-'&&hourUTC<6)return false;
  if(s==='SOL'&&dir==='LONG'&&(hourUTC===7||hourUTC===8))return false;
  if(s==='SOL'&&dir==='LONG'&&(btcBias==='N'||btcBias==='B-'))return false;
  if(s==='NEAR'&&hourUTC>=21)return false;
  if(s==='NEAR'&&mechaPct>=60)return false;
  if(s==='AVAX'&&dir==='SHORT'&&mechaPct>=60)return false;
  if(s==='DOT'&&dir==='SHORT'&&[18,19].includes(hourUTC))return false;
  if(s==='DOT'&&dir==='SHORT'&&mechaPct>=60)return false;
  if(s==='LINK'&&dir==='SHORT')return false;
  if(s==='APT'&&dir==='SHORT'&&[9,17,23].includes(hourUTC))return false;
  if(s==='APT'&&dir==='SHORT'&&mechaPct>=50)return false;
  if(s==='SUI'&&dir==='SHORT'&&[4,17,19,22].includes(hourUTC))return false;
  if(s==='SUI'&&dir==='SHORT'&&mechaPct>=50)return false;
  if(s==='OP'&&dir==='LONG'&&hourUTC===12)return false;
  if(s==='ARB'&&dir==='SHORT'&&mechaPct>=10&&mechaPct<=20)return false;
  if(s==='ARB'&&dir==='LONG'&&hourUTC===13)return false;
  if(s==='LDO'&&hourUTC===16)return false;
  if(s==='LDO'&&dir==='LONG'&&hourUTC===22)return false;
  if(s==='PENDLE'&&dir==='SHORT')return false;
  if(s==='PENDLE'&&dir==='LONG'&&hourUTC===14)return false;
  if(s==='SEI'&&dir==='LONG')return false;
  if(s==='WLD'&&dir==='LONG'&&volRatio>=2&&volRatio<=3)return false;
  // scoring threshold
  let score=0;
  if(volRatio>=2.0)score+=3;else if(volRatio>=1.2)score+=2;else if(volRatio>=0.8)score+=1;
  if(dir==='SHORT'&&btcBias==='B-')score+=2;else if(dir==='LONG'&&btcBias==='B+')score+=2;else if(btcBias==='N')score+=1;else score-=1;
  if(mechaPct>=60)score-=1;
  const thr=s==='RUNE'?1:s==='ATOM'||s==='ARB'?3:4;
  return score>=thr;
}

const stats=arr=>{const n=arr.length,tp=arr.filter(r=>r.out==='TP'||(r.pnl>0)).length,sl=arr.filter(r=>r.out==='SL'||(r.pnl<0)).length;return{n,tp:arr.filter(r=>r.pnl>0).length,sl:arr.filter(r=>r.pnl<0).length,wr:0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};};
const statsClean=arr=>{const n=arr.length,tp=arr.filter(r=>r.pnl>0).length,sl=arr.filter(r=>r.pnl<0).length;return{n,tp,sl,wr:tp+sl>0?tp/(tp+sl)*100:0,pnl:arr.reduce((s,r)=>s+r.pnl,0)};};

// Acumuladores globales
const allT1ET=[], allBB=[], allGray55=[], allGray59=[];
// Por mes: {t1et:[], bb:[], gray55:[], gray59:[]}
const byMonth=new Map();
// Régimen tracking por símbolo
const regimeLog={}; // sym → [{start,end,regime,bars}]

(async()=>{
  process.stdout.write('  Descargando BTC 4h...\n');
  const btc=await fetchBtc();
  process.stdout.write(`  BTC OK\n\n`);

  for(const sym of SYMBOLS){
    const file=path.join(DATA_DIR,sym+'-15m.json');
    if(!fs.existsSync(file)){process.stdout.write(`  SKIP ${sym}\n`);continue;}
    const raw=JSON.parse(fs.readFileSync(file,'utf8'));
    const isA=Array.isArray(raw[0]);
    const bars=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
    const cl=bars.map(b=>b.c),hi=bars.map(b=>b.h),lo=bars.map(b=>b.l),vl=bars.map(b=>b.v);
    // BB slow + fast
    const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
    const fM=sma(cl,BB_F_P),fD=std(cl,BB_F_P),fU=fM.map((m,i)=>m+BB_F_M*fD[i]),fDn=fM.map((m,i)=>m-BB_F_M*fD[i]);
    // KC + squeeze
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
    const st=Math.max(CI_L,BB_L,KC_P)+2;
    let etLastS=-999,etLastL=-999,bbLastS=-999,bbLastL=-999;

    // Régimen tracking
    const regimes=[];
    let curRegime=null,regStart=0;
    regimeLog[sym]=[];

    for(let i=st;i<bars.length-MAX_B;i++){
      const ci=ciV[i],sqz=sqO[i];
      // Clasificar régimen de esta barra
      let regime;
      if(ci<45)regime='T1ET';
      else if(ci>62&&!sqz)regime='BBDUAL';
      else regime='GRAY';

      // Registrar cambios de régimen
      if(regime!==curRegime){
        if(curRegime!==null&&i-regStart>=4){ // mínimo 1h (4 velas 15m) para registrar
          regimes.push({regime:curRegime,start:bars[regStart].t,end:bars[i-1].t,bars:i-regStart});
        }
        curRegime=regime;regStart=i;
      }

      const mV=mhArr[i].h,mP=mhArr[i].p;
      const bull=!isNaN(mV)&&mV>0&&mV>mP,bear=!isNaN(mV)&&mV<0&&mV<mP;
      const range=hi[i]-lo[i];
      const wickTop=range>0?(hi[i]-Math.max(cl[i],bars[i].o))/range*100:0;
      const wickBot=range>0?(Math.min(cl[i],bars[i].o)-lo[i])/range*100:0;
      const hourUTC=new Date(bars[i].t).getUTCHours();
      const monthKey=new Date(bars[i].t).toISOString().slice(0,7);
      const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;
      const bias=btcB[i];

      if(!byMonth.has(monthKey))byMonth.set(monthKey,{t1et:[],bb:[],gray55:[],gray59:[]});
      const mo=byMonth.get(monthKey);

      // ── T1+ET ────────────────────────────────────────────────────────────
      if(regime==='T1ET'){
        const addT=(dir,src)=>{
          const mechaPct=dir==='SHORT'?wickTop:wickBot;
          if(!applyT1ETFilter(sym,dir,hourUTC,volRatio,mechaPct,bias))return;
          const out=simT1ET(bars,i,dir);
          const pnl=out==='TP'?WIN:out==='SL'?-WIN:0;
          const t={sym,dir,src,out,pnl,monthKey,regime:'T1ET'};
          allT1ET.push(t);mo.t1et.push(t);
        };
        // T1
        if(sqE[i]&&ciV[i]<CI_T){
          const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
          if(sUp||sDn){
            const s_ci=ciV[i]<35?1:0,s_sqz=sqD[i-1]>=5?1:0,s_vol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
            const s_m=sUp?(bull?1:0):(bear?1:0),score=s_ci+s_sqz+s_vol+s_m;
            if(score>=3){
              if(sUp&&bull) addT('LONG','T1');
              if(sDn&&bear) addT('SHORT','T1');
            }
          }
        }
        // ET
        if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
        if(sqO[i]&&ciV[i]<CI_T&&sqD[i]>=SQZ_ET&&!isNaN(bU[i])){
          if(hi[i]>=bU[i]&&bear&&i-etLastS>=4){etLastS=i;addT('SHORT','ET');}
          if(lo[i]<=bDn[i]*(1+LONG_THR)&&bull&&i-etLastL>=4){etLastL=i;addT('LONG','ET');}
        }
      }

      // ── BB dual v2 ───────────────────────────────────────────────────────
      if(regime==='BBDUAL'){
        const tS=hi[i]>=bU[i],tL=lo[i]<=bDn[i];
        if(tS||tL){
          for(const dir of(tS&&tL?['SHORT','LONG']:tS?['SHORT']:['LONG'])){
            if(dir==='SHORT'&&i-bbLastS<COOLDOWN)continue;
            if(dir==='LONG'&&i-bbLastL<COOLDOWN)continue;
            const mecha=dir==='SHORT'?wickTop>=MECHA_THR:wickBot>=MECHA_THR;
            if(!mecha)continue;
            const notAgainst=!(dir==='SHORT'&&bias==='B+'||dir==='LONG'&&bias==='B-');
            if(!notAgainst)continue;
            if(hourUTC>=18)continue;
            const fast=dir==='SHORT'?hi[i]>=fU[i]:lo[i]<=fDn[i];
            const{out,pnl}=simBB(bars,bM,i,dir);
            const t={sym,dir,out,pnl,monthKey,regime:'BBDUAL',fast};
            allBB.push(t);mo.bb.push(t);
            if(dir==='SHORT')bbLastS=i;else bbLastL=i;
          }
        }
      }

      // ── GRAY ZONE preview (CI 55-62) — sin filtros duros, solo mecha+BTC ──
      if(regime==='GRAY'&&!sqz){
        // CI 59-62 preview
        if(ci>59&&ci<=62){
          const tS=hi[i]>=bU[i],tL=lo[i]<=bDn[i];
          if(tS||tL){
            for(const dir of(tS&&tL?['SHORT','LONG']:tS?['SHORT']:['LONG'])){
              if(dir==='SHORT'&&i-bbLastS<COOLDOWN)continue;
              if(dir==='LONG'&&i-bbLastL<COOLDOWN)continue;
              const mecha=dir==='SHORT'?wickTop>=MECHA_THR:wickBot>=MECHA_THR;
              if(!mecha)continue;
              const notAgainst=!(dir==='SHORT'&&bias==='B+'||dir==='LONG'&&bias==='B-');
              if(!notAgainst||hourUTC>=18)continue;
              const{out,pnl}=simBB(bars,bM,i,dir);
              const t={sym,dir,out,pnl,monthKey,regime:'GRAY_59'};
              allGray59.push(t);mo.gray59.push(t);
            }
          }
        }
        // CI 55-59 preview
        if(ci>55&&ci<=59){
          const tS=hi[i]>=bU[i],tL=lo[i]<=bDn[i];
          if(tS||tL){
            for(const dir of(tS&&tL?['SHORT','LONG']:tS?['SHORT']:['LONG'])){
              if(dir==='SHORT'&&i-bbLastS<COOLDOWN)continue;
              if(dir==='LONG'&&i-bbLastL<COOLDOWN)continue;
              const mecha=dir==='SHORT'?wickTop>=MECHA_THR:wickBot>=MECHA_THR;
              if(!mecha)continue;
              const notAgainst=!(dir==='SHORT'&&bias==='B+'||dir==='LONG'&&bias==='B-');
              if(!notAgainst||hourUTC>=18)continue;
              const{out,pnl}=simBB(bars,bM,i,dir);
              const t={sym,dir,out,pnl,monthKey,regime:'GRAY_55'};
              allGray55.push(t);mo.gray55.push(t);
            }
          }
        }
      }
    }
    // Guardar último régimen
    if(curRegime&&bars.length-regStart>=4)
      regimes.push({regime:curRegime,start:bars[regStart].t,end:bars[bars.length-MAX_B-1].t,bars:bars.length-MAX_B-regStart});
    regimeLog[sym]=regimes;
    process.stdout.write(`  ${sym.replace('USDT','').padEnd(8)} OK — ${regimes.length} regimes\n`);
  }

  // ── HELPERS ───────────────────────────────────────────────────────────────────
  const sc=statsClean;
  const pf=v=>(v>=0?'+':'')+v.toFixed(0);
  const fmtDate=ts=>new Date(ts).toISOString().slice(0,10);

  const sT1ET=sc(allT1ET),sBB=sc(allBB),sG59=sc(allGray59),sG55=sc(allGray55);

  // ── OUTPUT ────────────────────────────────────────────────────────────────────
  console.log('\n'+'═'.repeat(90));
  console.log('  BACKTEST COMBINADO — T1+ET + BB DUAL v2 | 17 símbolos | 13.2m | $200×10x');
  console.log('═'.repeat(90));
  console.log(`\n  T1+ET (CI<45):        N=${(sT1ET.n/MONTHS).toFixed(1)}/mes  WR=${sT1ET.wr.toFixed(1)}%  $${pf(sT1ET.pnl/MONTHS)}/mes  (${sT1ET.tp}W ${sT1ET.sl}L)`);
  console.log(`  BB dual v2 (CI>62):   N=${(sBB.n/MONTHS).toFixed(1)}/mes  WR=${sBB.wr.toFixed(1)}%  $${pf(sBB.pnl/MONTHS)}/mes  (${sBB.tp}W ${sBB.sl}L)`);
  console.log(`  ─────────────────────────────────────────────────────────────────`);
  const totN=(sT1ET.n+sBB.n)/MONTHS,totPnl=(sT1ET.pnl+sBB.pnl)/MONTHS;
  const totWR=(sT1ET.tp+sBB.tp)/(sT1ET.tp+sT1ET.sl+sBB.tp+sBB.sl)*100;
  console.log(`  COMBINADO:            N=${totN.toFixed(1)}/mes  WR=${totWR.toFixed(1)}%  $${pf(totPnl)}/mes  ← sin gray zone`);
  console.log(`\n  GRAY ZONE preview (mismos gates BB dual v2, solo CI más bajo):`);
  console.log(`  + CI 59-62:           N=${(sG59.n/MONTHS).toFixed(1)}/mes  WR=${sG59.wr.toFixed(1)}%  $${pf(sG59.pnl/MONTHS)}/mes  (validar antes de activar)`);
  console.log(`  + CI 55-59:           N=${(sG55.n/MONTHS).toFixed(1)}/mes  WR=${sG55.wr.toFixed(1)}%  $${pf(sG55.pnl/MONTHS)}/mes  (más risky, WR puede degradar)`);

  // ── P&L MENSUAL COMBINADO ─────────────────────────────────────────────────────
  console.log('\n'+'─'.repeat(90));
  console.log('  P&L MENSUAL COMBINADO');
  console.log('─'.repeat(90));
  console.log('  Mes        │ T1+ET N  WR%  PnL │ BBv2  N  WR%  PnL │ TOTAL   PnL │ Acum');
  console.log('  '+'─'.repeat(85));
  let acum=0;
  for(const mk of [...byMonth.keys()].sort()){
    const mo=byMonth.get(mk);
    const st=sc(mo.t1et),sb=sc(mo.bb);
    const tot=st.pnl+sb.pnl;acum+=tot;
    const bar=tot>=0?'▓'.repeat(Math.min(Math.round(tot/15),12)):'░'.repeat(Math.min(Math.round(-tot/15),12));
    const col=tot>=0?'\x1b[32m':'\x1b[31m';
    console.log(
      `  ${mk}  │`+
      ` ${String(st.n).padStart(3)} ${st.wr.toFixed(0).padStart(3)}% $${pf(st.pnl).padStart(4)}`+
      ` │ ${String(sb.n).padStart(3)} ${sb.wr.toFixed(0).padStart(3)}% $${pf(sb.pnl).padStart(4)}`+
      ` │ ${col}$${pf(tot).padStart(5)}\x1b[0m`+
      ` │ $${pf(acum).padStart(6)}`+
      `  ${col}${bar}\x1b[0m`
    );
  }

  // ── RÉGIMEN TIMELINE — SOL como ejemplo ───────────────────────────────────────
  console.log('\n'+'─'.repeat(90));
  console.log('  RÉGIMEN TIMELINE — SOLUSDT (últimos 60 períodos)');
  console.log('  T1ET=momentum | GRAY=transición | BBDUAL=lateral puro');
  console.log('─'.repeat(90));
  const solRegimes=regimeLog['SOLUSDT']||[];
  const last60=solRegimes.slice(-60);
  for(const r of last60){
    const days=(r.end-r.start)/86400000;
    const icon=r.regime==='T1ET'?'📈':r.regime==='BBDUAL'?'↔️ ':'⬜';
    const bar=r.regime==='T1ET'?'▓'.repeat(Math.min(Math.round(days),20)):
              r.regime==='BBDUAL'?'░'.repeat(Math.min(Math.round(days),20)):
              '·'.repeat(Math.min(Math.round(days),20));
    console.log(`  ${icon} ${r.regime.padEnd(7)} ${fmtDate(r.start)} → ${fmtDate(r.end)}  (${days.toFixed(1)}d, ${r.bars}v)  ${bar}`);
  }

  // ── DISTRIBUCIÓN DE REGÍMENES ─────────────────────────────────────────────────
  console.log('\n'+'─'.repeat(90));
  console.log('  DISTRIBUCIÓN DE REGÍMENES (todas las barras, 17 símbolos)');
  console.log('─'.repeat(90));
  let totT1ET=0,totBBDUAL=0,totGRAY=0,totAll=0;
  for(const sym of SYMBOLS){
    const regs=regimeLog[sym]||[];
    for(const r of regs){
      totAll+=r.bars;
      if(r.regime==='T1ET')totT1ET+=r.bars;
      else if(r.regime==='BBDUAL')totBBDUAL+=r.bars;
      else totGRAY+=r.bars;
    }
  }
  console.log(`  T1ET (CI<45):    ${(totT1ET/totAll*100).toFixed(1)}%  (${totT1ET.toLocaleString()} velas)`);
  console.log(`  GRAY (45-62):    ${(totGRAY/totAll*100).toFixed(1)}%  (${totGRAY.toLocaleString()} velas)`);
  console.log(`  BBDUAL (CI>62):  ${(totBBDUAL/totAll*100).toFixed(1)}%  (${totBBDUAL.toLocaleString()} velas)`);

  // ── VALIDACIÓN: SIN SOLAPAMIENTO ──────────────────────────────────────────────
  const overlap=allT1ET.filter(t=>allBB.some(b=>b.sym===t.sym&&b.monthKey===t.monthKey&&Math.abs(0)===0)).length;
  console.log(`\n  ✅ Solapamiento de señales T1+ET ∩ BBv2: ${overlap===0?'NINGUNO — diseño correcto':'DETECTADO — revisar'}`);
  console.log(`  ✅ T1+ET solo activa en CI<45 | BBv2 solo activa en CI>62 — separación garantizada`);

  console.log('\n'+'═'.repeat(90)+'\n');
})();
