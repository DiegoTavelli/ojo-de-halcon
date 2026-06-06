'use strict';
// ═══════════════════════════════════════════════════════════════════════════════
// IC MATRIX — 1000PEPEUSDT — LIFETIME COMPLETO
// ═══════════════════════════════════════════════════════════════════════════════
//
// Misma lógica que ic-matrix-sol.cjs pero con toda la historia disponible.
// Fecha inicio: 14 Sep 2020 (primer dato de SOL en Binance Futures)
//
// DIFERENCIA vs versión 13 meses:
//   - Incluye: bull run 2021 ($2→$260), crash 2022, recovery 2023,
//              bull run 2024 ($100-250), corrección 2025-2026
//   - Sin 15m RSI slope (demasiadas velas para fetch, factor menor)
//   - N esperado: ~40.000+ observaciones vs 8.900 anteriores
//   - IC más confiable: múltiples ciclos completos de mercado
// ═══════════════════════════════════════════════════════════════════════════════

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const SYMBOL   = '1000PEPEUSDT';
const END_MS   = Date.now();
const START_MS = new Date('2020-09-14').getTime(); // Primer dato disponible en Futures
const HORIZONS = [1, 4, 8, 24];
const MIN_N    = 30;   // exigimos más N dado el mayor dataset
const MIN_IC   = 0.08;

// ── FETCH ─────────────────────────────────────────────────────────────────────

async function fetchKlines(symbol, interval) {
  const all = [];
  const step = interval === '4h' ? 14400000 : 3600000;
  let cursor = START_MS;
  let reqCount = 0;

  while (cursor < END_MS) {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${END_MS}&limit=1000`;
    const batch = await new Promise((res, rej) =>
      https.get({ hostname: 'fapi.binance.com', path: url,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
        r => { let d = ''; r.on('data', c => d += c);
               r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
      ).on('error', rej)
    );

    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const b of batch) all.push({ t: +b[0], h: +b[2], l: +b[3], c: +b[4] });
    if (batch.length < 1000) break;
    cursor = +batch[batch.length-1][0] + step;
    reqCount++;
    if (reqCount % 10 === 0) process.stdout.write(`.`);
    await new Promise(r => setTimeout(r, 60));
  }

  return all;
}

// ── INDICADORES ───────────────────────────────────────────────────────────────

function ema(c, p) {
  const k = 2/(p+1), o = [...c];
  for (let i=1; i<c.length; i++) o[i] = c[i]*k + o[i-1]*(1-k);
  return o;
}

function calcRsi(c, p=14) {
  const r = new Array(c.length).fill(50);
  if (c.length <= p) return r;
  let ag=0, al=0;
  for (let i=1; i<=p; i++) { const d=c[i]-c[i-1]; if(d>0)ag+=d; else al-=d; }
  ag/=p; al/=p;
  r[p] = al===0 ? 100 : 100-100/(1+ag/al);
  for (let i=p+1; i<c.length; i++) {
    const d=c[i]-c[i-1];
    ag=(ag*13+Math.max(d,0))/p; al=(al*13+Math.max(-d,0))/p;
    r[i] = al===0 ? 100 : 100-100/(1+ag/al);
  }
  return r;
}

function calcCI(h, l, c, p=14) {
  const ci = new Array(c.length).fill(55);
  for (let i=p; i<c.length; i++) {
    let s=0, mxH=-Infinity, mnL=Infinity;
    for (let j=i-p+1; j<=i; j++) {
      const pv = j===0 ? c[j] : c[j-1];
      s += Math.max(h[j]-l[j], Math.abs(h[j]-pv), Math.abs(l[j]-pv));
      if (h[j]>mxH) mxH=h[j]; if (l[j]<mnL) mnL=l[j];
    }
    const r = mxH-mnL;
    ci[i] = r>0 ? Math.max(0, Math.min(100, 100*Math.log10(s/r)/Math.log10(p))) : 55;
  }
  return ci;
}

function calcADX(h, l, c, p=14) {
  const adx = new Array(c.length).fill(15);
  if (c.length < p*2+2) return adx;
  const tr  = c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));
  const dmP = h.map((v,i)=>{if(i===0)return 0;const u=v-h[i-1],d=l[i-1]-l[i];return u>d&&u>0?u:0;});
  const dmM = l.map((v,i)=>{if(i===0)return 0;const u=h[i]-h[i-1],d=l[i-1]-v;return d>u&&d>0?d:0;});
  let a14=tr.slice(1,p+1).reduce((s,v)=>s+v,0);
  let p14=dmP.slice(1,p+1).reduce((s,v)=>s+v,0);
  let m14=dmM.slice(1,p+1).reduce((s,v)=>s+v,0);
  const dx=[]; let adxSum=0;
  for (let i=p+1; i<c.length; i++) {
    a14=a14-a14/p+tr[i]; p14=p14-p14/p+dmP[i]; m14=m14-m14/p+dmM[i];
    const dp=a14>0?p14/a14*100:0, dm=a14>0?m14/a14*100:0;
    const s=dp+dm, d=s>0?Math.abs(dp-dm)/s*100:0;
    dx.push(d);
    if (dx.length<p) adxSum+=d;
    else if (dx.length===p) { adxSum+=d; adx[i]=adxSum/p; }
    else adx[i]=(adx[i-1]*(p-1)+d)/p;
  }
  return adx;
}

function calcBB(c, p=20, mult=2) {
  const mid=new Array(c.length).fill(NaN), up=new Array(c.length).fill(NaN), lo=new Array(c.length).fill(NaN);
  for (let i=p-1; i<c.length; i++) {
    let s=0; for(let j=i-p+1;j<=i;j++) s+=c[j];
    const m=s/p; let v=0; for(let j=i-p+1;j<=i;j++) v+=(c[j]-m)**2;
    const sd=Math.sqrt(v/p); mid[i]=m; up[i]=m+mult*sd; lo[i]=m-mult*sd;
  }
  return { mid, up, lo };
}

function calcImpulse(bars4h) {
  const c=bars4h.map(b=>b.c), e13=ema(c,13);
  const ml=ema(c,12).map((v,i)=>v-ema(c,26)[i]);
  const sig=ema(ml,9), hist=ml.map((v,i)=>v-sig[i]);
  const map=new Map();
  bars4h.forEach((b,i)=>{
    if(i<30) { map.set(b.t,'NEUTRAL'); return; }
    map.set(b.t, e13[i]>e13[i-1]&&hist[i]>hist[i-1]?'BULL':!( e13[i]>e13[i-1])&&!(hist[i]>hist[i-1])?'BEAR':'NEUTRAL');
  });
  return map;
}

function getImpulse(ts, map) {
  const slot=Math.floor(ts/14400000)*14400000;
  let best='NEUTRAL', bt=-Infinity;
  for(const[t,s]of map) if(t<=slot&&t>bt){bt=t;best=s;}
  return best;
}

// ── CLASIFICADORES ────────────────────────────────────────────────────────────

function getCiZone(ci, adx) {
  if(ci>62&&adx<25) return 'LATERAL';
  if(ci>=50&&ci<=62&&adx<20) return 'GRIS_CLEAN';
  if(ci>=50&&ci<=62&&adx>=20) return 'GRIS_NOISY';
  if(ci<50) return 'TRENDING';
  return null;
}

function getRsiZone(rsiArr, i) {
  const r=rsiArr[i];
  if(r>75) return 'EXTREME_OB';
  if(r<25) return 'EXTREME_OS';
  let obS=0, osS=0;
  for(let j=i;j>=0&&rsiArr[j]>=58&&rsiArr[j]<=72;j--) obS++;
  for(let j=i;j>=0&&rsiArr[j]>=28&&rsiArr[j]<=42;j--) osS++;
  if(obS>=3) return 'PLATEAU_OB';
  if(osS>=3) return 'PLATEAU_OS';
  if(r>60&&r<=72) return 'OB_APPROACH';
  if(r>=28&&r<40) return 'OS_APPROACH';
  return 'NEUTRAL';
}

function getBBPosition(bar, bb, i) {
  if(!bb.up[i]||isNaN(bb.up[i])) return 'NONE';
  const h=bar.h,l=bar.l,o=bar.o||bar.c,c=bar.c;
  const range=h-l; if(range===0) return 'NONE';
  if(h>=bb.up[i]) { const m=(h-Math.max(o,c))/range*100; return m>=30?'UPPER_REJECT':'UPPER_TOUCH'; }
  if(l<=bb.lo[i]) { const m=(Math.min(o,c)-l)/range*100; return m>=30?'LOWER_REJECT':'LOWER_TOUCH'; }
  const pos=(bar.c-bb.lo[i])/(bb.up[i]-bb.lo[i]);
  return pos>0.6?'MID_HIGH':pos<0.4?'MID_LOW':'MID';
}

// ── IC ANALYSIS ───────────────────────────────────────────────────────────────

function analyzeCategory(arr, targetH=4) {
  const labels=new Set(arr.map(d=>d.label));
  const results=[];
  for(const lbl of labels) {
    const rows=arr.filter(d=>d.label===lbl);
    const returns=rows.map(d=>d.rets[targetH]);
    const n=returns.length;
    if(n<MIN_N) continue;

    const positive=returns.filter(r=>r>0.3);
    const negative=returns.filter(r=>r<-0.3);
    const dirRate=positive.length/n;
    const ic=(dirRate-0.5)*2;

    const magWin=positive.length ? positive.reduce((s,v)=>s+v,0)/positive.length : 0;
    const magLoss=negative.length ? Math.abs(negative.reduce((s,v)=>s+v,0)/negative.length) : 0;

    // IC en 8h
    const rets8=rows.map(d=>d.rets[8]);
    const pos8=rets8.filter(r=>r>0.3).length;
    const ic8=(pos8/rets8.length-0.5)*2;

    // IC en 24h
    const rets24=rows.map(d=>d.rets[24]);
    const pos24=rets24.filter(r=>r>0.3).length;
    const ic24=(pos24/rets24.length-0.5)*2;

    // ICIR (estabilidad): calcular IC por mes y medir std
    const byMonth={};
    rows.forEach(r=>{
      const m=new Date(r.ts||0).toISOString().slice(0,7);
      if(!byMonth[m])byMonth[m]=[];
      byMonth[m].push(r.rets[targetH]);
    });
    const monthlyIC=Object.values(byMonth).map(mrs=>{
      const p=mrs.filter(r=>r>0.3).length;
      return(p/mrs.length-0.5)*2;
    }).filter(v=>!isNaN(v));
    const icMean=monthlyIC.reduce((s,v)=>s+v,0)/Math.max(monthlyIC.length,1);
    const icStd=Math.sqrt(monthlyIC.reduce((s,v)=>s+(v-icMean)**2,0)/Math.max(monthlyIC.length,1));
    const icir=icStd>0?Math.abs(icMean)/icStd:0;

    results.push({ label:lbl, n, ic4:ic, ic8, ic24, dirRate, magWin:magWin.toFixed(2), magLoss:magLoss.toFixed(2), icir:icir.toFixed(2) });
  }
  return results.sort((a,b)=>Math.abs(b.ic4)-Math.abs(a.ic4));
}

// ── MAIN ──────────────────────────────────────────────────────────────────────

async function main() {
  const startDate=new Date(START_MS).toISOString().slice(0,10);
  const endDate=new Date(END_MS).toISOString().slice(0,10);
  const years=((END_MS-START_MS)/(365*24*3600000)).toFixed(1);

  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log(' IC MATRIX — 1000PEPEUSDT — LIFETIME COMPLETO');
  console.log(`  Período: ${startDate} → ${endDate} (${years} años)`);
  console.log('  Incluye: bull run 2021, crash 2022, recovery 2023, bull 2024, corrección 2025-26');
  console.log('═══════════════════════════════════════════════════════════════════════\n');

  process.stdout.write(`Fetching ${SYMBOL} 1h`);
  const bars1h = await fetchKlines(SYMBOL, '1h');
  process.stdout.write(` → ${bars1h.length} velas\n`);

  process.stdout.write(`Fetching ${SYMBOL} 4h`);
  const bars4h = await fetchKlines(SYMBOL, '4h');
  process.stdout.write(` → ${bars4h.length} velas\n`);

  process.stdout.write(`Fetching BTCUSDT 4h`);
  const bars4hBtc = await fetchKlines('BTCUSDT', '4h');
  process.stdout.write(` → ${bars4hBtc.length} velas\n`);

  // Calcular indicadores
  const c=bars1h.map(b=>b.c), h=bars1h.map(b=>b.h), l=bars1h.map(b=>b.l);
  console.log('\nCalculando indicadores...');
  const rsi1h  = calcRsi(c);
  const ci1h   = calcCI(h,l,c);
  const adx1h  = calcADX(h,l,c);
  const bb1h   = calcBB(c);
  const impSol = calcImpulse(bars4h);
  const impBtc = calcImpulse(bars4hBtc);

  const warmup=50, maxH=Math.max(...HORIZONS);
  const data = {
    impulse_sol:[], impulse_btc:[], ci_zone:[], adx_zone:[],
    rsi_zone:[], bb_pos:[], s1_s2:[], s1_rsi:[], s1_s2_rsi:[],
    btc_s2:[], btc_rsi:[], btc_s1_rsi:[]
  };

  console.log('Registrando observaciones...');
  let obs=0;
  for (let i=warmup; i<bars1h.length-maxH; i++) {
    const bar=bars1h[i];
    const ci=ci1h[i], adx=adx1h[i], rsi=rsi1h[i];
    const ciZone=getCiZone(ci,adx); if(!ciZone) continue;

    const impSolVal=getImpulse(bar.t, impSol);
    const impBtcVal=getImpulse(bar.t, impBtc);
    const adxZone=adx<20?'LOW':adx<=35?'MED':'HIGH';
    const rsiZone=getRsiZone(rsi1h,i);
    const bbPos=getBBPosition(bar,bb1h,i);

    const rets={};
    for(const hh of HORIZONS){
      const fi=Math.min(i+hh,bars1h.length-1);
      rets[hh]=(bars1h[fi].c-bar.c)/bar.c*100;
    }
    const ts=bar.t;

    data.impulse_sol.push({label:impSolVal,rets,ts});
    data.impulse_btc.push({label:impBtcVal,rets,ts});
    data.ci_zone.push({label:ciZone,rets,ts});
    data.adx_zone.push({label:adxZone,rets,ts});
    data.rsi_zone.push({label:rsiZone,rets,ts});
    data.bb_pos.push({label:bbPos,rets,ts});
    data.s1_s2.push({label:`${impSolVal}+${ciZone}`,rets,ts});
    data.s1_rsi.push({label:`${impSolVal}+${rsiZone}`,rets,ts});
    data.s1_s2_rsi.push({label:`${impSolVal}+${ciZone}+${rsiZone}`,rets,ts});
    data.btc_s2.push({label:`${impBtcVal}+${ciZone}`,rets,ts});
    data.btc_rsi.push({label:`${impBtcVal}+${rsiZone}`,rets,ts});
    data.btc_s1_rsi.push({label:`${impBtcVal}+${impSolVal}+${rsiZone}`,rets,ts});
    obs++;
  }
  console.log(`Observaciones totales: ${obs}\n`);

  // ── IMPRIMIR RESULTADOS ────────────────────────────────────────────────────

  const SECTIONS=[
    {name:'SCREEN 1 SOL propio (MACD 4h)',key:'impulse_sol'},
    {name:'SCREEN 1 BTC (MACD 4h)',key:'impulse_btc'},
    {name:'CI + ADX — Régimen (Screen 2)',key:'ci_zone'},
    {name:'RSI 1h zona',key:'rsi_zone'},
    {name:'BB posición (1h)',key:'bb_pos'},
    {name:'SOL S1 × Régimen (S1×S2)',key:'s1_s2'},
    {name:'SOL S1 × RSI (S1×RSI)',key:'s1_rsi'},
    {name:'BTC S1 × RSI',key:'btc_rsi'},
    {name:'BTC S1 × SOL S1 × RSI (doble macro)',key:'btc_s1_rsi'},
    {name:'TRIPLE SCREEN: SOL S1 × S2 × RSI',key:'s1_s2_rsi'},
  ];

  for(const sec of SECTIONS){
    const results=analyzeCategory(data[sec.key]).filter(r=>Math.abs(r.ic4)>=MIN_IC);
    if(results.length===0){console.log(`\n${sec.name}: sin señales IC≥${MIN_IC}\n`);continue;}
    console.log(`\n${'─'.repeat(75)}`);
    console.log(` ${sec.name}`);
    console.log('─'.repeat(75));
    console.log(` Label                              |   N  | IC(4h)  | IC(8h) |IC(24h)| Dir% | ICIR | +mov  | -mov`);
    console.log('─'.repeat(95));
    for(const r of results.slice(0,12)){
      const icBar=Math.abs(r.ic4)>0.3?'★★★':Math.abs(r.ic4)>0.15?'★★ ':Math.abs(r.ic4)>0.08?'★  ':'   ';
      const dirSign=r.ic4>0?'↑':'↓';
      const icirStr=parseFloat(r.icir)>0.5?r.icir+' ✓':r.icir;
      console.log(` ${r.label.padEnd(35)}| ${String(r.n).padStart(5)}| ${r.ic4.toFixed(3).padStart(7)} ${icBar}| ${r.ic8.toFixed(3).padStart(6)} | ${r.ic24.toFixed(3).padStart(5)} | ${(r.dirRate*100).toFixed(0).padStart(4)}%${dirSign}| ${icirStr.padStart(6)}| +${r.magWin}% | -${r.magLoss}%`);
    }
  }

  // ── RESUMEN EJECUTIVO ───────────────────────────────────────────────────────
  console.log('\n\n═══════════════════════════════════════════════════════════════════════');
  console.log(' RESUMEN EJECUTIVO — Lifetime completo 1000PEPEUSDT');
  console.log('═══════════════════════════════════════════════════════════════════════');
  console.log(' IC > 0.30 ★★★: implementar  |  IC 0.15-0.30 ★★: validar  |  ICIR>0.5 ✓: señal estable\n');

  const topSignals=analyzeCategory(data['s1_s2_rsi'])
    .filter(r=>Math.abs(r.ic4)>=0.20&&r.n>=MIN_N)
    .slice(0,10);

  if(topSignals.length>0){
    console.log(' Top señales Triple Screen (IC≥0.20, N≥30) con SL/TP derivados:\n');
    console.log(` Combinación                                     | N   | IC4h  | Dir%  | +mov  | -mov  | SL*1.2 | TP*0.8`);
    console.log('─'.repeat(105));
    for(const r of topSignals){
      const sl=(parseFloat(r.magLoss)*1.2).toFixed(1);
      const tp=(parseFloat(r.magWin)*0.8).toFixed(1);
      const dir=r.ic4>0?'LONG ↑':'SHORT↓';
      const kelly=(parseFloat(r.dirRate)-(1-parseFloat(r.dirRate))/(parseFloat(r.magWin)/parseFloat(r.magLoss))).toFixed(2);
      console.log(` ${r.label.padEnd(49)}| ${String(r.n).padStart(4)}| ${r.ic4.toFixed(3).padStart(5)} | ${(r.dirRate*100).toFixed(0).padStart(4)}% | +${r.magWin}% | -${r.magLoss}% |   ${sl}%  |   ${tp}%`);
    }
  }

  // Comparar con período de 13 meses
  console.log('\n\n── Comparativa: 13 meses vs lifetime ──────────────────────────────────');
  console.log(' Señal               | IC 13m (bear period) | IC lifetime | Diferencia');
  console.log('─'.repeat(70));
  const compPairs=[
    {label:'BEAR (SOL S1)',key:'impulse_sol',target:'BEAR'},
    {label:'BULL (SOL S1)',key:'impulse_sol',target:'BULL'},
    {label:'BTC BULL+OS',key:'btc_rsi',target:'BULL+PLATEAU_OS'},
    {label:'LATERAL',key:'ci_zone',target:'LATERAL'},
  ];
  const ic13m={BEAR:-0.401,BULL:0.0,BTCBULLOS:0.556,LATERAL:-0.275};
  const ic13mLabels={'BEAR (SOL S1)':-0.401,'BULL (SOL S1)':0.0,'BTC BULL+OS':0.556,'LATERAL':-0.275};
  for(const cp of compPairs){
    const res=analyzeCategory(data[cp.key]).find(r=>r.label===cp.target);
    if(!res)continue;
    const diff=(res.ic4-ic13mLabels[cp.label]).toFixed(3);
    const sign=parseFloat(diff)>0?'+':'';
    console.log(` ${cp.label.padEnd(20)}| ${ic13mLabels[cp.label].toFixed(3).padStart(20)} | ${res.ic4.toFixed(3).padStart(11)} | ${sign}${diff}`);
  }
}

main().catch(e=>{console.error('ERROR:',e.message,e.stack);process.exit(1);});
