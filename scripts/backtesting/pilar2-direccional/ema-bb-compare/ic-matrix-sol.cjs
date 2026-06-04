'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// IC MATRIX — SOLUSDT
// ═══════════════════════════════════════════════════════════════════════════════
//
// PREGUNTA: Para SOLUSDT, ¿qué combinación de factores predice mejor el precio?
//
// MÉTODO: Information Coefficient (IC)
//   Para cada vela 1h (N≈9360), registrar todos los factores y el retorno futuro.
//   IC = correlación entre el factor y el retorno → sin TP/SL artificiales.
//
// FACTORES EVALUADOS:
//   Screen 1:  impulse_4h     (BULL/BEAR/NEUTRAL — MACD 4h SOL propio)
//   Screen 2:  ci_zone        (LATERAL/GRIS_CLEAN/GRIS_NOISY/TRENDING)
//              adx_zone       (LOW:<20 / MED:20-35 / HIGH:>35)
//   RSI:       rsi_zone       (EXTREME_OB/PLATEAU_OB/OB_APPROACH/NEUTRAL/OS_APPROACH/PLATEAU_OS/EXTREME_OS)
//              rsi_slope      (UP/DOWN/FLAT — RSI 15m delta 3 velas)
//   Precio:    bb_position    (UPPER_TOUCH/LOWER_TOUCH/MIDDLE/NONE)
//              mecha_dir      (REJECTION_UP/REJECTION_DOWN/NONE — mecha ≥30%)
//   Externo:   btc_impulse    (BULL/BEAR/NEUTRAL — MACD 4h BTC)
//
// HORIZONTE DE RETORNO: 1h, 4h, 8h, 24h
//
// OUTPUT:
//   1. Top combinaciones por IC(4h) con N≥20
//   2. Tabla Screen1 × RSI_zone con IC y frecuencia
//   3. mag_win y mag_loss por combinación (para calibrar SL/TP)
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const SYMBOL = 'SOLUSDT';
const END_MS   = Date.now();
const START_MS = END_MS - (13 * 30 * 24 * 60 * 60 * 1000);
const HORIZONS = [1, 4, 8, 24]; // horas
const MIN_N    = 20;             // mínimo observaciones para reportar
const MIN_IC   = 0.08;          // IC mínimo para considerar señal válida

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval) {
  const all=[], step=interval==='4h'?14400000:interval==='15m'?900000:3600000;
  let cursor=START_MS;
  while(cursor<END_MS){
    const url=`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${END_MS}&limit=1000`;
    const batch=await new Promise((res,rej)=>
      https.get({hostname:'fapi.binance.com',path:url,headers:{'X-MBX-APIKEY':process.env.BINANCE_API_KEY||''}},
        r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d));}catch(e){rej(e);}});}).on('error',rej)
    );
    if(!Array.isArray(batch)||batch.length===0)break;
    for(const b of batch)all.push({t:+b[0],h:+b[2],l:+b[3],c:+b[4],v:+b[5]});
    if(batch.length<1000)break;
    cursor=+batch[batch.length-1][0]+step;
    await new Promise(r=>setTimeout(r,80));
  }
  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

function ema(c,p){const k=2/(p+1),o=[...c];for(let i=1;i<c.length;i++)o[i]=c[i]*k+o[i-1]*(1-k);return o;}

function calcRsi(c,p=14){
  const r=new Array(c.length).fill(50);if(c.length<=p)return r;
  let ag=0,al=0;
  for(let i=1;i<=p;i++){const d=c[i]-c[i-1];if(d>0)ag+=d;else al-=d;}
  ag/=p;al/=p;r[p]=al===0?100:100-100/(1+ag/al);
  for(let i=p+1;i<c.length;i++){const d=c[i]-c[i-1];ag=(ag*13+Math.max(d,0))/p;al=(al*13+Math.max(-d,0))/p;r[i]=al===0?100:100-100/(1+ag/al);}
  return r;
}

function calcCI(h,l,c,p=14){
  const ci=new Array(c.length).fill(55);
  for(let i=p;i<c.length;i++){let s=0,mxH=-Infinity,mnL=Infinity;for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));if(h[j]>mxH)mxH=h[j];if(l[j]<mnL)mnL=l[j];}const r=mxH-mnL;ci[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):55;}
  return ci;
}

function calcADX(h,l,c,p=14){
  const adx=new Array(c.length).fill(15);if(c.length<p*2+2)return adx;
  const tr=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));
  const dmP=h.map((v,i)=>{if(i===0)return 0;const u=v-h[i-1],d=l[i-1]-l[i];return u>d&&u>0?u:0;});
  const dmM=l.map((v,i)=>{if(i===0)return 0;const u=h[i]-h[i-1],d=l[i-1]-v;return d>u&&d>0?d:0;});
  let a14=tr.slice(1,p+1).reduce((s,v)=>s+v,0),p14=dmP.slice(1,p+1).reduce((s,v)=>s+v,0),m14=dmM.slice(1,p+1).reduce((s,v)=>s+v,0);
  const dx=[];let adxSum=0;
  for(let i=p+1;i<c.length;i++){a14=a14-a14/p+tr[i];p14=p14-p14/p+dmP[i];m14=m14-m14/p+dmM[i];const dp=a14>0?p14/a14*100:0,dm=a14>0?m14/a14*100:0,s=dp+dm,d=s>0?Math.abs(dp-dm)/s*100:0;dx.push(d);if(dx.length<p)adxSum+=d;else if(dx.length===p){adxSum+=d;adx[i]=adxSum/p;}else adx[i]=(adx[i-1]*(p-1)+d)/p;}
  return adx;
}

function calcBB(c,p=20,mult=2){
  const mid=new Array(c.length).fill(NaN),up=new Array(c.length).fill(NaN),lo=new Array(c.length).fill(NaN);
  for(let i=p-1;i<c.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=c[j];const m=s/p;let v=0;for(let j=i-p+1;j<=i;j++)v+=(c[j]-m)**2;const sd=Math.sqrt(v/p);mid[i]=m;up[i]=m+mult*sd;lo[i]=m-mult*sd;}
  return{mid,up,lo};
}

function calcImpulse(bars4h){
  const c=bars4h.map(b=>b.c),e13=ema(c,13),ml=ema(c,12).map((v,i)=>v-ema(c,26)[i]),sig=ema(ml,9),hist=ml.map((v,i)=>v-sig[i]);
  const map=new Map();
  bars4h.forEach((b,i)=>{if(i<30){map.set(b.t,'NEUTRAL');return;}map.set(b.t,e13[i]>e13[i-1]&&hist[i]>hist[i-1]?'BULL':!(e13[i]>e13[i-1])&&!(hist[i]>hist[i-1])?'BEAR':'NEUTRAL');});
  return map;
}

function getImpulse(ts,map){const slot=Math.floor(ts/14400000)*14400000;let best='NEUTRAL',bt=-Infinity;for(const[t,s]of map)if(t<=slot&&t>bt){bt=t;best=s;}return best;}

// ── CLASIFICADORES ────────────────────────────────────────────────────────────

function getCiZone(ci,adx){
  if(ci>62&&adx<25)return'LATERAL';
  if(ci>=50&&ci<=62&&adx<20)return'GRIS_CLEAN';
  if(ci>=50&&ci<=62&&adx>=20)return'GRIS_NOISY';
  if(ci<50)return'TRENDING';
  return null;
}

function getAdxZone(adx){return adx<20?'LOW':adx<=35?'MED':'HIGH';}

function getRsiZone(rsi){
  if(rsi>72)return'EXTREME_OB';
  if(rsi>=58&&rsi<=72)return'PLATEAU_OB';
  if(rsi>60&&rsi<72)return'OB_APPROACH';
  if(rsi>=40&&rsi<=60)return'NEUTRAL';
  if(rsi>=28&&rsi<40)return'OS_APPROACH';
  if(rsi>=28&&rsi<=42)return'PLATEAU_OS';
  if(rsi<28)return'EXTREME_OS';
  return'NEUTRAL';
}

function getRsiZonePrecise(rsi,rsiArr,i){
  const r=rsi[i];
  if(r>75)return'EXTREME_OB';
  if(r<25)return'EXTREME_OS';
  // Plateau: ≥3 velas consecutivas
  let obS=0,osS=0;for(let j=i;j>=0&&rsiArr[j]>=58&&rsiArr[j]<=72;j--)obS++;
  for(let j=i;j>=0&&rsiArr[j]>=28&&rsiArr[j]<=42;j--)osS++;
  if(obS>=3)return'PLATEAU_OB';
  if(osS>=3)return'PLATEAU_OS';
  if(r>60&&r<=72)return'OB_APPROACH';
  if(r>=28&&r<40)return'OS_APPROACH';
  if(r>=40&&r<=60)return'NEUTRAL';
  return'NEUTRAL';
}

function getBBPosition(bar,bb,i){
  if(!bb.up[i]||isNaN(bb.up[i]))return'NONE';
  const range=bb.up[i]-bb.lo[i];if(range===0)return'NONE';
  const h=bar.h,l=bar.l,o=bar.o,c=bar.c;
  const barRange=h-l;if(barRange===0)return'NONE';
  if(h>=bb.up[i]){const mecha=(h-Math.max(o,c))/barRange*100;return mecha>=30?'UPPER_REJECT':'UPPER_TOUCH';}
  if(l<=bb.lo[i]){const mecha=(Math.min(o,c)-l)/barRange*100;return mecha>=30?'LOWER_REJECT':'LOWER_TOUCH';}
  const pos=(bar.c-bb.lo[i])/range;
  return pos>0.6?'MID_HIGH':pos<0.4?'MID_LOW':'MID';
}

function getRsiSlope(rsi15m_map,ts){
  const slot=Math.floor(ts/900000)*900000;
  const series=[];
  for(const[t,v]of rsi15m_map){if(t>=slot-3*900000&&t<=slot)series.push(v);}
  if(series.length<2)return'FLAT';
  const delta=series[series.length-1]-series[0];
  return delta>2?'UP':delta<-2?'DOWN':'FLAT';
}

// ── IC CALCULATION ────────────────────────────────────────────────────────────

// Rank correlation (Spearman) entre factor numérico y retorno
// Usamos una versión simplificada: correlación de Pearson sobre los ranks
function spearmanIC(factorArr, returnArr) {
  if(factorArr.length<10)return 0;
  const n=factorArr.length;
  // Rankear
  const rankOf=(arr)=>{
    const sorted=[...arr].map((v,i)=>({v,i})).sort((a,b)=>a.v-b.v);
    const ranks=new Array(n);
    sorted.forEach((s,r)=>ranks[s.i]=r+1);
    return ranks;
  };
  const rf=rankOf(factorArr),rr=rankOf(returnArr);
  const mf=rf.reduce((s,v)=>s+v,0)/n,mr=rr.reduce((s,v)=>s+v,0)/n;
  let num=0,df=0,dr=0;
  for(let i=0;i<n;i++){num+=(rf[i]-mf)*(rr[i]-mr);df+=(rf[i]-mf)**2;dr+=(rr[i]-mr)**2;}
  return df>0&&dr>0?num/Math.sqrt(df*dr):0;
}

// Para variables categóricas: IC como (pct_correct - 0.5) × 2
// Mide cuánto mejor que azar predice la categoría la dirección del retorno
function categoricalIC(labels, returns, positiveLabel) {
  const pairs=labels.map((l,i)=>({l,r:returns[i]})).filter(p=>p.l!==null&&!isNaN(p.r));
  if(pairs.length<MIN_N)return{ic:0,n:0,magWin:0,magLoss:0,dirRate:0};
  const relevant=pairs.filter(p=>p.l===positiveLabel);
  if(relevant.length<MIN_N)return{ic:0,n:relevant.length,magWin:0,magLoss:0,dirRate:0};
  const correct=relevant.filter(p=>p.r>0);
  const dirRate=correct.length/relevant.length;
  const magWin=correct.length?correct.reduce((s,p)=>s+p.r,0)/correct.length:0;
  const wrong=relevant.filter(p=>p.r<=0);
  const magLoss=wrong.length?Math.abs(wrong.reduce((s,p)=>s+p.r,0)/wrong.length):0;
  const ic=(dirRate-0.5)*2; // normaliza a [-1,1]
  return{ic,n:relevant.length,magWin,magLoss,dirRate};
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main(){
  console.log('═════════════════════════════════════════════════════════════════════');
  console.log(' IC MATRIX — SOLUSDT (13 meses, klines 1h)');
  console.log(' Pregunta: ¿qué combinación de factores predice mejor el precio?');
  console.log(' Método: Information Coefficient (IC) = correlación factor→retorno');
  console.log('═════════════════════════════════════════════════════════════════════\n');

  process.stdout.write('Fetching klines...');
  const [bars1h, bars4h, bars4hBtc] = await Promise.all([
    fetchKlines(SYMBOL,'1h'),
    fetchKlines(SYMBOL,'4h'),
    fetchKlines('BTCUSDT','4h'),
  ]);
  process.stdout.write(` SOL: ${bars1h.length}×1h ${bars4h.length}×4h | BTC: ${bars4hBtc.length}×4h\n`);

  // Fetching 15m for RSI slope
  process.stdout.write('Fetching 15m RSI...');
  const bars15m = await fetchKlines(SYMBOL,'15m');
  process.stdout.write(` ${bars15m.length}×15m\n`);

  // Calcular indicadores
  const c1h=bars1h.map(b=>b.c),h1h=bars1h.map(b=>b.h),l1h=bars1h.map(b=>b.l);
  const rsi1h = calcRsi(c1h);
  const ci1h  = calcCI(h1h,l1h,c1h);
  const adx1h = calcADX(h1h,l1h,c1h);
  const bb1h  = calcBB(c1h);

  const impSol = calcImpulse(bars4h);
  const impBtc = calcImpulse(bars4hBtc);

  // RSI 15m para slope
  const rsi15m = calcRsi(bars15m.map(b=>b.c));
  const rsi15mMap = new Map();
  bars15m.forEach((b,i)=>rsi15mMap.set(b.t, rsi15m[i]));

  const warmup = 50;
  const maxHorizon = Math.max(...HORIZONS);

  // Matrices de datos para IC
  // Para cada factor: array de {label, retornos[]}
  const data = {
    impulse_sol: [],     // BULL/BEAR/NEUTRAL
    impulse_btc: [],     // BULL/BEAR/NEUTRAL
    ci_zone:     [],     // LATERAL/GRIS_CLEAN/GRIS_NOISY/TRENDING
    adx_zone:    [],     // LOW/MED/HIGH
    rsi_zone:    [],     // EXTREME_OB/PLATEAU_OB/OB_APPROACH/NEUTRAL/OS_APPROACH/PLATEAU_OS/EXTREME_OS
    rsi_slope:   [],     // UP/DOWN/FLAT
    bb_pos:      [],     // UPPER_REJECT/UPPER_TOUCH/LOWER_REJECT/LOWER_TOUCH/MID_HIGH/MID_LOW/MID/NONE
    // Combinaciones clave
    s1_s2:       [],     // impulse_sol + ci_zone
    s1_rsi:      [],     // impulse_sol + rsi_zone
    s1_s2_rsi:   [],     // impulse_sol + ci_zone + rsi_zone (triple screen)
    btc_s2:      [],     // impulse_btc + ci_zone
    btc_rsi:     [],     // impulse_btc + rsi_zone
  };
  const returns_all = []; // retornos por horizonte en paralelo

  for(let i=warmup; i<bars1h.length-maxHorizon; i++){
    const bar=bars1h[i];
    const ci=ci1h[i], adx=adx1h[i], rsi=rsi1h[i];
    const ciZone=getCiZone(ci,adx);
    if(!ciZone)continue;

    const impSolVal=getImpulse(bar.t,impSol);
    const impBtcVal=getImpulse(bar.t,impBtc);
    const adxZone=getAdxZone(adx);
    const rsiZone=getRsiZonePrecise(rsi,rsi1h,i);
    const bbPos=getBBPosition(bar,bb1h,i);
    const rsiSlope=getRsiSlope(rsi15mMap,bar.t);

    // Retornos forward
    const rets={};
    for(const h of HORIZONS){
      const fi=Math.min(i+h,bars1h.length-1);
      rets[h]=(bars1h[fi].c-bar.c)/bar.c*100;
    }

    data.impulse_sol.push({label:impSolVal, rets});
    data.impulse_btc.push({label:impBtcVal, rets});
    data.ci_zone.push({label:ciZone, rets});
    data.adx_zone.push({label:adxZone, rets});
    data.rsi_zone.push({label:rsiZone, rets});
    data.rsi_slope.push({label:rsiSlope, rets});
    data.bb_pos.push({label:bbPos, rets});
    data.s1_s2.push({label:`${impSolVal}+${ciZone}`, rets});
    data.s1_rsi.push({label:`${impSolVal}+${rsiZone}`, rets});
    data.s1_s2_rsi.push({label:`${impSolVal}+${ciZone}+${rsiZone}`, rets});
    data.btc_s2.push({label:`${impBtcVal}+${ciZone}`, rets});
    data.btc_rsi.push({label:`${impBtcVal}+${rsiZone}`, rets});
  }

  console.log(`\nObservaciones registradas: ${data.impulse_sol.length}\n`);

  // ── CALCULAR IC POR COMBINACIÓN ─────────────────────────────────────────────

  // Para cada categoría única, calcular IC(4h) y IC(8h)
  function analyzeCategory(arr, targetH=4) {
    // Obtener todas las etiquetas únicas
    const labels=new Set(arr.map(d=>d.label));
    const results=[];
    for(const lbl of labels){
      const returns=arr.filter(d=>d.label===lbl).map(d=>d.rets[targetH]);
      const n=returns.length;
      if(n<MIN_N)continue;
      const positive=returns.filter(r=>r>0.3);
      const negative=returns.filter(r=>r<-0.3);
      const dirRate=positive.length/n;
      const ic=(dirRate-0.5)*2;
      const magWin=positive.length?positive.reduce((s,v)=>s+v,0)/positive.length:0;
      const magLoss=negative.length?Math.abs(negative.reduce((s,v)=>s+v,0)/negative.length):0;
      // IC(8h)
      const rets8=arr.filter(d=>d.label===lbl).map(d=>d.rets[8]);
      const pos8=rets8.filter(r=>r>0.3).length;
      const ic8=(pos8/rets8.length-0.5)*2;
      results.push({label:lbl, n, ic4:ic, ic8, dirRate, magWin:magWin.toFixed(2), magLoss:magLoss.toFixed(2)});
    }
    return results.sort((a,b)=>Math.abs(b.ic4)-Math.abs(a.ic4));
  }

  // ── IMPRIMIR RESULTADOS ──────────────────────────────────────────────────────

  const SECTIONS = [
    { name: 'SCREEN 1 SOL (MACD 4h de SOL)', key: 'impulse_sol' },
    { name: 'SCREEN 1 BTC (MACD 4h de BTC)', key: 'impulse_btc' },
    { name: 'CI + ADX (Screen 2)', key: 'ci_zone' },
    { name: 'RSI 1h zona', key: 'rsi_zone' },
    { name: 'BB posición', key: 'bb_pos' },
    { name: 'SOL Impulse × CI Zone (S1×S2)', key: 's1_s2' },
    { name: 'SOL Impulse × RSI Zone (S1×RSI)', key: 's1_rsi' },
    { name: 'BTC Impulse × RSI Zone', key: 'btc_rsi' },
    { name: 'TRIPLE SCREEN: SOL S1 × CI Zone × RSI (S1×S2×RSI)', key: 's1_s2_rsi' },
  ];

  for(const sec of SECTIONS){
    const results=analyzeCategory(data[sec.key]).filter(r=>Math.abs(r.ic4)>=MIN_IC);
    if(results.length===0){console.log(`\n${sec.name}: sin señales IC≥${MIN_IC}\n`);continue;}
    console.log(`\n${'─'.repeat(70)}`);
    console.log(` ${sec.name}`);
    console.log('─'.repeat(70));
    console.log(` Label                              | N    | IC(4h)  | IC(8h)  | Dir%  | +mov  | -mov`);
    console.log('─'.repeat(85));
    for(const r of results.slice(0,12)){
      const icBar=Math.abs(r.ic4)>0.3?'★★★':Math.abs(r.ic4)>0.15?'★★ ':Math.abs(r.ic4)>0.08?'★  ':'   ';
      const dirSign=r.ic4>0?'↑':'↓';
      console.log(` ${r.label.padEnd(35)}| ${String(r.n).padStart(4)} | ${r.ic4.toFixed(3).padStart(7)} ${icBar} | ${r.ic8.toFixed(3).padStart(7)} | ${(r.dirRate*100).toFixed(0).padStart(4)}%${dirSign}| +${r.magWin}% | -${r.magLoss}%`);
    }
  }

  // ── RESUMEN EJECUTIVO ────────────────────────────────────────────────────────
  console.log('\n\n═════════════════════════════════════════════════════════════════════');
  console.log(' RESUMEN EJECUTIVO — Top señales para SOLUSDT');
  console.log('═════════════════════════════════════════════════════════════════════');
  console.log(' IC > 0.30 (★★★): señal muy fuerte — implementar');
  console.log(' IC 0.15-0.30 (★★ ): señal buena — validar con más datos');
  console.log(' IC 0.08-0.15 (★  ): señal modesta — usar como scoring factor\n');

  const allTriple=analyzeCategory(data['s1_s2_rsi']).filter(r=>Math.abs(r.ic4)>=0.15&&r.n>=MIN_N);
  if(allTriple.length>0){
    console.log(` Top Triple Screen (S1×S2×RSI) con IC≥0.15 y N≥${MIN_N}:\n`);
    console.log(` Combinación                                     | N  | IC(4h) | Dir% | +mov   | -mov   | SL sugerido | TP sugerido`);
    console.log('─'.repeat(110));
    for(const r of allTriple.slice(0,10)){
      const sl=(parseFloat(r.magLoss)*1.2).toFixed(1);
      const tp=(parseFloat(r.magWin)*0.8).toFixed(1);
      const dir=r.ic4>0?'LONG ↑':'SHORT↓';
      console.log(` ${r.label.padEnd(49)}| ${String(r.n).padStart(3)}| ${r.ic4.toFixed(3).padStart(6)} | ${(r.dirRate*100).toFixed(0).padStart(4)}% | +${r.magWin}% | -${r.magLoss}% | SL ${sl}%      | TP ${tp}%`);
    }
    console.log('\n CÓMO LEER:');
    console.log('   IC(4h) > 0: sesgo alcista a 4h | IC(4h) < 0: sesgo bajista');
    console.log('   +mov = movimiento promedio cuando acierta | -mov = cuando falla');
    console.log('   SL sugerido = -mov × 1.2 | TP sugerido = +mov × 0.8');
    console.log('\n PRÓXIMO PASO:');
    console.log('   Las combinaciones con IC≥0.30 y N≥30 son candidatas directas');
    console.log('   para implementar como estrategias con los SL/TP sugeridos.');
  } else {
    console.log(' No hay combinaciones triple screen con IC≥0.15 y N≥20');
    console.log(' → SOL puede necesitar parámetros más amplios o es menos predecible');
    console.log(' → Ver tablas individuales arriba para señales parciales');
  }
}

main().catch(e=>{console.error('ERROR:',e.message,e.stack);process.exit(1);});
