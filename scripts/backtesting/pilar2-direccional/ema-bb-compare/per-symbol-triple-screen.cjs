'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// PER-SYMBOL TRIPLE SCREEN ANALYZER
// ═══════════════════════════════════════════════════════════════════════════════
// Misma lógica que triple-screen-compositor pero output por símbolo individual.
// Responde: ¿qué símbolo tiene las señales más fuertes y más frecuentes?
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','AVAXUSDT','DOTUSDT','LINKUSDT','APTUSDT','SUIUSDT',
  'OPUSDT','ATOMUSDT','ARBUSDT','LDOUSDT','PENDLEUSDT',
  'INJUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT',
];
const END_MS   = Date.now();
const START_MS = END_MS - (13 * 30 * 24 * 60 * 60 * 1000);
const MIN_N = 8, BIAS_THR = 63, MONTHS = 13;

async function fetchKlines(symbol, interval) {
  const all=[], step=interval==='4h'?14400000:3600000; let cursor=START_MS;
  while(cursor<END_MS){
    const url=`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${END_MS}&limit=1000`;
    const batch=await new Promise((res,rej)=>https.get({hostname:'fapi.binance.com',path:url,headers:{'X-MBX-APIKEY':process.env.BINANCE_API_KEY||''}},r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d));}catch(e){rej(e);}});}).on('error',rej));
    if(!Array.isArray(batch)||batch.length===0)break;
    for(const b of batch)all.push({t:+b[0],h:+b[2],l:+b[3],c:+b[4]});
    if(batch.length<1000)break;
    cursor=+batch[batch.length-1][0]+step;
    await new Promise(r=>setTimeout(r,80));
  }
  return all;
}

function ema(c,p){const k=2/(p+1),o=[...c];for(let i=1;i<c.length;i++)o[i]=c[i]*k+o[i-1]*(1-k);return o;}
function calcRsi(c,p=14){const r=new Array(c.length).fill(50);if(c.length<=p)return r;let ag=0,al=0;for(let i=1;i<=p;i++){const d=c[i]-c[i-1];if(d>0)ag+=d;else al-=d;}ag/=p;al/=p;r[p]=al===0?100:100-100/(1+ag/al);for(let i=p+1;i<c.length;i++){const d=c[i]-c[i-1];ag=(ag*(p-1)+Math.max(d,0))/p;al=(al*(p-1)+Math.max(-d,0))/p;r[i]=al===0?100:100-100/(1+ag/al);}return r;}
function calcCI(h,l,c,p=14){const ci=new Array(c.length).fill(50);for(let i=p;i<c.length;i++){let s=0,mxH=-Infinity,mnL=Infinity;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));if(h[j]>mxH)mxH=h[j];if(l[j]<mnL)mnL=l[j];}const r=mxH-mnL;ci[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;}return ci;}
function calcADX(h,l,c,p=14){const adx=new Array(c.length).fill(20);if(c.length<p*2+2)return adx;const tr=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));const dmP=h.map((v,i)=>{if(i===0)return 0;const u=v-h[i-1],d=l[i-1]-l[i];return u>d&&u>0?u:0;});const dmM=l.map((v,i)=>{if(i===0)return 0;const u=h[i]-h[i-1],d=l[i-1]-v;return d>u&&d>0?d:0;});let a14=tr.slice(1,p+1).reduce((s,v)=>s+v,0),p14=dmP.slice(1,p+1).reduce((s,v)=>s+v,0),m14=dmM.slice(1,p+1).reduce((s,v)=>s+v,0);const dx=[];let adxSum=0;for(let i=p+1;i<c.length;i++){a14=a14-a14/p+tr[i];p14=p14-p14/p+dmP[i];m14=m14-m14/p+dmM[i];const dp=a14>0?p14/a14*100:0,dm=a14>0?m14/a14*100:0,s=dp+dm,d=s>0?Math.abs(dp-dm)/s*100:0;dx.push({i,d});if(dx.length<p)adxSum+=d;else if(dx.length===p){adxSum+=d;adx[i]=adxSum/p;}else adx[i]=(adx[i-1]*(p-1)+d)/p;}return adx;}
function calcImpulse(bars4h){const c=bars4h.map(b=>b.c),e13=ema(c,13),ml=ema(c,12).map((v,i)=>v-ema(c,26)[i]),sig=ema(ml,9),hist=ml.map((v,i)=>v-sig[i]),map=new Map();bars4h.forEach((b,i)=>{if(i<30){map.set(b.t,'NEUTRAL');return;}map.set(b.t,e13[i]>e13[i-1]&&hist[i]>hist[i-1]?'BULL':!( e13[i]>e13[i-1])&&!(hist[i]>hist[i-1])?'BEAR':'NEUTRAL');});return map;}
function getImpulse(ts,map){const slot=Math.floor(ts/14400000)*14400000;let best='NEUTRAL',bt=-Infinity;for(const[t,s]of map)if(t<=slot&&t>bt){bt=t;best=s;}return best;}
function getRegime(ci,adx){if(ci>62&&adx<25)return'LATERAL';if(ci>=50&&ci<=62&&adx<20)return'GRIS_CLEAN';if(ci>=50&&ci<=62&&adx>=20)return'GRIS_NOISY';if(ci<50)return'TRENDING';return null;}
function pS(rsi,i,mn,mx){let s=0;for(let j=i;j>=0&&rsi[j]>=mn&&rsi[j]<=mx;j--)s++;return s;}
function dFS(rsi,i,lb=14){const st=Math.max(0,i-lb);for(let m1=i-2;m1>=st+2;m1--){if(rsi[m1]<55||rsi[m1]<=rsi[m1-1]||rsi[m1]<=rsi[m1+1])continue;let pb=Infinity,pi=-1;for(let k=m1+1;k<=i;k++)if(rsi[k]<pb){pb=rsi[k];pi=k;}if(pi<0||pb>=rsi[m1]-3)continue;let m2=-Infinity;for(let k=pi+1;k<=i;k++)if(rsi[k]>m2)m2=rsi[k];if(m2>0&&m2<rsi[m1])return rsi[i]<pb?'FS_TOP_CONF':'FS_TOP_FORM';}for(let m1=i-2;m1>=st+2;m1--){if(rsi[m1]>45||rsi[m1]>=rsi[m1-1]||rsi[m1]>=rsi[m1+1])continue;let pb=-Infinity,pi=-1;for(let k=m1+1;k<=i;k++)if(rsi[k]>pb){pb=rsi[k];pi=k;}if(pi<0||pb<=rsi[m1]+3)continue;let m2=Infinity;for(let k=pi+1;k<=i;k++)if(rsi[k]<m2)m2=rsi[k];if(m2<100&&m2>rsi[m1])return rsi[i]>pb?'FS_BOT_CONF':'FS_BOT_FORM';}return null;}
function cRsi(rsi,i){if(i<20)return null;const r=rsi[i],rp=rsi[i-1];if(r>75)return'EXTREME_OB';if(r<25)return'EXTREME_OS';const obs=pS(rsi,i,58,72),oss=pS(rsi,i,28,42);if(obs>=3)return'PLATEAU_OB';if(oss>=3)return'PLATEAU_OS';const obp=pS(rsi,i-1,58,72),osp=pS(rsi,i-1,28,42);if(obp>=3&&r<58)return'PLATEAU_OB_END';if(osp>=3&&r>42)return'PLATEAU_OS_END';if(rp<50&&r>=50)return'CC_UP';if(rp>50&&r<=50)return'CC_DOWN';const fs=dFS(rsi,i);if(fs)return fs;if(r>=40&&r<=60)return'NEUTRAL';return r>60?'OB_APPROACH':'OS_APPROACH';}
function outcome(bars,i,h){const fi=Math.min(i+h,bars.length-1),pct=(bars[fi].c-bars[i].c)/bars[i].c*100;return pct>0.5?'UP':pct<-0.5?'DOWN':'FLAT';}

async function main(){
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(' PER-SYMBOL TRIPLE SCREEN — 17 símbolos');
  console.log(' ¿Qué símbolo tiene las señales más fuertes?');
  console.log('═══════════════════════════════════════════════════════════════\n');

  const symResults = {};

  for(const symbol of SYMBOLS){
    process.stdout.write(`⟳ ${symbol}...`);
    let b1,b4;
    try{[b1,b4]=await Promise.all([fetchKlines(symbol,'1h'),fetchKlines(symbol,'4h')]);}
    catch(e){process.stdout.write(` ERR\n`);continue;}
    process.stdout.write(` ${b1.length}h\n`);

    const c=b1.map(b=>b.c),h=b1.map(b=>b.h),l=b1.map(b=>b.l);
    const rsi=calcRsi(c),ci=calcCI(h,l,c),adx=calcADX(h,l,c),imp=calcImpulse(b4);

    // Para este símbolo: contar señales top y su sesgo
    const topPatterns = [
      {s1:'BEAR',s2:'TRENDING',rsi:'PLATEAU_OB',dir:'DOWN'},
      {s1:'BULL',s2:'TRENDING',rsi:'PLATEAU_OS',dir:'UP'},
      {s1:'BEAR',s2:'GRIS_NOISY',rsi:'PLATEAU_OB',dir:'DOWN'},
      {s1:'BULL',s2:'GRIS_NOISY',rsi:'PLATEAU_OS',dir:'UP'},
      {s1:'BEAR',s2:'LATERAL',rsi:'FS_TOP_FORM',dir:'DOWN'},
      {s1:'BULL',s2:'LATERAL',rsi:'FS_BOT_FORM',dir:'UP'},
      {s1:'BEAR',s2:'GRIS_CLEAN',rsi:'CC_UP',dir:'DOWN'},
      {s1:'BULL',s2:'GRIS_CLEAN',rsi:'CC_DOWN',dir:'UP'},
    ];

    // Acumulador general: todas las combinaciones
    const matrix = {};
    for(let i=50;i<b1.length-8;i++){
      const s2=getRegime(ci[i],adx[i]);if(!s2)continue;
      const rsiPat=cRsi(rsi,i);if(!rsiPat)continue;
      const s1=getImpulse(b1[i].t,imp);
      const key=`${s1}|${s2}|${rsiPat}`;
      if(!matrix[key])matrix[key]={UP:0,DOWN:0,FLAT:0};
      matrix[key][outcome(b1,i,8)]++;
    }

    // Encontrar combinaciones fuertes en este símbolo
    const strong = [];
    for(const[key,d]of Object.entries(matrix)){
      const n=d.UP+d.DOWN+d.FLAT;if(n<MIN_N)continue;
      const up=d.UP/n*100,dn=d.DOWN/n*100,mx=Math.max(up,dn);
      if(mx<BIAS_THR)continue;
      const [s1,s2,pat]=key.split('|');
      strong.push({s1,s2,pat,bias:mx.toFixed(0),dir:up>dn?'UP':'DOWN',n});
    }
    strong.sort((a,b)=>parseFloat(b.bias)-parseFloat(a.bias));

    // Contar señales top
    let topCount = 0, topCorrect = 0;
    for(let i=50;i<b1.length-8;i++){
      const s2=getRegime(ci[i],adx[i]);if(!s2)continue;
      const rsiPat=cRsi(rsi,i);if(!rsiPat)continue;
      const s1=getImpulse(b1[i].t,imp);
      for(const tp of topPatterns){
        if(tp.s1===s1&&tp.s2===s2&&tp.rsi===rsiPat){
          topCount++;
          const out=outcome(b1,i,8);
          if(out===tp.dir)topCorrect++;
        }
      }
    }

    symResults[symbol]={
      topCount,
      topWR: topCount>0?(topCorrect/topCount*100).toFixed(0):0,
      topPerMonth: topCount>0?(topCount/MONTHS).toFixed(1):0,
      strongCount: strong.length,
      top3: strong.slice(0,3)
    };
  }

  // ── RANKING DE SÍMBOLOS ──────────────────────────────────────────────────

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' RANKING: símbolo con más señales top (8 patrones × Screen1/2/RSI)');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(' Símbolo   | Top señales/mes | WR top | N total | Combinaciones ≥63%');
  console.log('─'.repeat(75));

  const sorted = Object.entries(symResults)
    .filter(([,v])=>v.topCount>0)
    .sort(([,a],[,b])=>parseFloat(b.topWR)-parseFloat(a.topWR));

  for(const[sym,r]of sorted){
    console.log(` ${sym.padEnd(10)}| ${String(r.topPerMonth).padStart(6)}/mes      | ${String(r.topWR).padStart(4)}%  | ${String(r.topCount).padStart(5)}   | ${r.strongCount} combinaciones`);
  }

  console.log('\n\n══════════════════════════════════════════════════════════════');
  console.log(' TOP 3 SEÑALES POR SÍMBOLO (combinaciones ≥63%, 8h)');
  console.log('══════════════════════════════════════════════════════════════\n');

  for(const[sym,r]of sorted.slice(0,8)){
    if(r.top3.length===0)continue;
    console.log(` ${sym}:`);
    for(const s of r.top3){
      console.log(`   ${s.s1}+${s.s2}+${s.pat} → ${s.dir} ${s.bias}% (N=${s.n})`);
    }
    console.log('');
  }
}

main().catch(e=>{console.error('ERROR:',e.message);process.exit(1);});
