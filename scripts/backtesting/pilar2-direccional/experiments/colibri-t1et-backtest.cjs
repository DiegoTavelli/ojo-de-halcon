'use strict';
/**
 * colibri-t1et-backtest.cjs — Exportador de trades T1+ET para populate.ts
 *
 * Replica exactamente el modelo ema-scanner-v2 (T1+ET+Squeeze+MACD) y genera
 * un archivo de trades compatible con populate.ts — misma interfaz que
 * colibri-smcbb-backtest.cjs pero con señales T1/ET en lugar de BB dual v1.
 *
 * Cada trade incluye todos los campos que populate.ts necesita:
 *   direction, entry, tp, sl, pnl, outcome
 *   volRatio, mechaPct, hourUTC, monthUTC, openTs
 *   btcBias (MACD 4h BTC), rsi15m, rsi1h
 *   source ('T1' | 'ET')
 *
 * Uso:
 *   node colibri-t1et-backtest.cjs --symbol=LDOUSDT --export
 *   node colibri-t1et-backtest.cjs --symbol=ARBUSDT --days=365 --export
 *   node colibri-t1et-backtest.cjs --symbol=SEIUSDT --export  (solo SHORT por SEI LONG veto)
 *
 * Lee klines desde sim/data/SYMBOL-15m.json si existe, sino las descarga de Binance API.
 * BTC 4h siempre se descarga de Binance para calcular btcBias exacto.
 *
 * Exporta a: binance-front/public/pilar2/colibri-smcbb-SYMBOL-trades.json
 * (misma ruta que populate.ts espera)
 */

const https = require('https');
const path  = require('path');
const fs    = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../../../build/.env') });

// ─── CLI ──────────────────────────────────────────────────────────────────────
const args   = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v]=a.replace('--','').split('='); return [k,v.join('=')]; })
);
const SYMBOL  = (args.symbol || 'LDOUSDT').toUpperCase();
const DAYS    = parseInt(args.days || 400);
const EXPORT  = 'export' in args;
const END_TS  = args.to ? new Date(args.to).getTime() : Date.now();

// ─── Leer colibri-params.json ─────────────────────────────────────────────────
const PARAMS_PATH = path.resolve(__dirname, '../../../motor/data/colibri-params.json');
const colibriParams = fs.existsSync(PARAMS_PATH)
  ? JSON.parse(fs.readFileSync(PARAMS_PATH, 'utf-8'))
  : { symbols: {} };
const symParams = colibriParams.symbols?.[SYMBOL] ?? {};

const CAPITAL  = parseFloat(args.capital  ?? symParams.capital  ?? 100);
const LEVERAGE = parseInt(  args.leverage ?? symParams.leverage ?? 10);
const TP_PCT   = parseFloat(args.tp       ?? symParams.tp_pct   ?? 1.0) / 100;
const SL_PCT   = parseFloat(args.sl       ?? symParams.sl_pct   ?? 1.0) / 100;

const WIN    = CAPITAL * LEVERAGE * TP_PCT;
const LOSS   = CAPITAL * LEVERAGE * SL_PCT;
const MAX_B  = 96; // max velas para resolver trade

// ─── Modelo T1+ET (mismos parámetros que ema-scanner-v2) ─────────────────────
const BB_L=20, BB_M=2, KC_P=20, KC_M=1.5, CI_L=14, CI_T=45, SQZ_ET=6;
const LONG_THR=0.030; // ET LONG: 3% dentro de la banda baja

// ─── API Binance ──────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname:'fapi.binance.com', path:urlPath, headers:{'X-MBX-APIKEY': process.env.BINANCE_API_KEY||''} },
      res => { let d=''; res.on('data',c=>d+=c); res.on('end',()=>{ try{resolve(JSON.parse(d));}catch(e){reject(e);} }); }
    ).on('error', reject);
  });
}

async function fetchKlines(symbol, interval, days) {
  const msPerC = {'15m':900000,'1h':3600000,'4h':14400000}[interval]||900000;
  const total  = Math.ceil(days*86400000/msPerC);
  const batches= Math.ceil(total/1000);
  let all=[], endTime=END_TS;
  process.stdout.write(`  Descargando ${symbol} ${interval}: ~${total} velas en ${batches} lotes...\n`);
  for(let b=0;b<batches;b++){
    let url=`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1000`;
    if(endTime) url+=`&endTime=${endTime}`;
    const batch=await fetchJSON(url);
    if(!batch.length) break;
    all=[...batch,...all];
    endTime=batch[0][0]-1;
    await new Promise(r=>setTimeout(r,150));
  }
  process.stdout.write(`  ${symbol} ${interval}: ${all.length} velas OK\n`);
  return all.map(b=>({t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}));
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function sma(arr,p){const o=new Array(arr.length).fill(NaN);for(let i=p-1;i<arr.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=arr[j];o[i]=s/p;}return o;}
function std(arr,p){const m=sma(arr,p),o=new Array(arr.length).fill(NaN);for(let i=p-1;i<arr.length;i++){let s=0;for(let j=i-p+1;j<=i;j++)s+=(arr[j]-m[i])**2;o[i]=Math.sqrt(s/p);}return o;}
function ema(arr,p){const k=2/(p+1),o=[...arr];for(let i=1;i<arr.length;i++)o[i]=arr[i]*k+o[i-1]*(1-k);return o;}
function atrF(h,l,c,p){const t=c.map((v,i)=>i===0?h[i]-l[i]:Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])));return ema(t,p);}

function ciF(h,l,c,p){
  const o=new Array(c.length).fill(50);
  for(let i=p-1;i<c.length;i++){
    let s=0;
    for(let j=i-p+1;j<=i;j++){const pv=j===0?c[j]:c[j-1];s+=Math.max(h[j]-l[j],Math.abs(h[j]-pv),Math.abs(l[j]-pv));}
    const r=Math.max(...h.slice(i-p+1,i+1))-Math.min(...l.slice(i-p+1,i+1));
    o[i]=r>0?Math.max(0,Math.min(100,100*Math.log10(s/r)/Math.log10(p))):50;
  }
  return o;
}

function calcRSI(closes, period=14){
  if(closes.length<period+1) return Array(closes.length).fill(50);
  const out=new Array(closes.length).fill(NaN);
  let ag=0,al=0;
  for(let i=1;i<=period;i++){const d=closes[i]-closes[i-1];if(d>0)ag+=d;else al-=d;}
  ag/=period;al/=period;
  out[period]=al===0?100:100-100/(1+ag/al);
  for(let i=period+1;i<closes.length;i++){
    const d=closes[i]-closes[i-1];
    ag=(ag*(period-1)+Math.max(d,0))/period;
    al=(al*(period-1)+Math.max(-d,0))/period;
    out[i]=al===0?100:100-100/(1+ag/al);
  }
  return out;
}

// MACD 1h por vela 15m: agrupa 15m en 1h y calcula MACD sobre los cierres 1h
function macd1hPerBar(bars15m){
  const bk=new Map();
  for(const b of bars15m){
    const k=Math.floor(b.t/3600000)*3600000;
    if(!bk.has(k))bk.set(k,[]);
    bk.get(k).push(b.c);
  }
  const ks=[...bk.keys()].sort((a,b)=>a-b);
  const cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];});
  const fa=ema(cl,12),sl=ema(cl,26),ln=fa.map((f,i)=>f-sl[i]),sg=ema(ln,9),ht=ln.map((m,i)=>m-sg[i]);
  const bK=new Map(),pK=new Map();
  ks.forEach((k,i)=>{bK.set(k,ht[i]);pK.set(k,i>0?ht[i-1]:NaN);});
  return bars15m.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return{h:bK.get(k)??NaN,p:pK.get(k)??NaN};});
}

// RSI 1h por vela 15m: toma el valor RSI de la vela 1h correspondiente
function rsi1hPerBar(bars15m){
  const bk=new Map();
  for(const b of bars15m){
    const k=Math.floor(b.t/3600000)*3600000;
    if(!bk.has(k))bk.set(k,[]);
    bk.get(k).push(b.c);
  }
  const ks=[...bk.keys()].sort((a,b)=>a-b);
  const cl=ks.map(k=>{const v=bk.get(k);return v[v.length-1];});
  const rsiArr=calcRSI(cl);
  const bK=new Map();
  ks.forEach((k,i)=>{bK.set(k,rsiArr[i]);});
  return bars15m.map(b=>{const k=Math.floor(b.t/3600000)*3600000;return bK.get(k)??50;});
}

// BTC bias desde barras 4h BTC: MACD histogram > 0 y > prev → BULLISH, etc.
function btcBiasPerBar15m(bars15m, btcBars4h){
  const bk=new Map();
  for(let i=0;i<btcBars4h.length;i++){
    const b=btcBars4h[i];
    const cl=btcBars4h.slice(0,i+1).map(x=>x.c);
    const fa=ema(cl,12),sl=ema(cl,26),ln=fa.map((f,j)=>f-sl[j]),sg=ema(ln,9);
    const h=ln[ln.length-1]-sg[sg.length-1];
    const hp=ln.length>=2?ln[ln.length-2]-sg[sg.length-2]:NaN;
    let bias='NEUTRAL';
    if(!isNaN(hp)){
      if(h>0&&h>hp) bias='BULLISH';
      else if(h<0&&h<hp) bias='BEARISH';
    }
    bk.set(b.t,bias);
  }
  // Mapa: ts de 15m → bias del 4h al que pertenece (lookback)
  return bars15m.map(b=>{
    const slot=Math.floor(b.t/14400000)*14400000;
    // buscar el 4h más reciente ≤ slot
    let best=null,bestT=-Infinity;
    for(const [k,v] of bk){
      if(k<=slot&&k>bestT){bestT=k;best=v;}
    }
    return best??'NEUTRAL';
  });
}

// Simula el trade desde la barra de señal
function sim(bars,i,dir){
  const e=bars[i].c;
  const tp=dir==='SHORT'?e*(1-TP_PCT):e*(1+TP_PCT);
  const sl=dir==='SHORT'?e*(1+SL_PCT):e*(1-SL_PCT);
  for(let j=i+1;j<Math.min(i+MAX_B+1,bars.length);j++){
    if(dir==='SHORT'){if(bars[j].l<=tp)return{outcome:'TP',exit:tp};if(bars[j].h>=sl)return{outcome:'SL',exit:sl};}
    else{if(bars[j].h>=tp)return{outcome:'TP',exit:tp};if(bars[j].l<=sl)return{outcome:'SL',exit:sl};}
  }
  return{outcome:'OPEN',exit:bars[Math.min(i+MAX_B,bars.length-1)].c};
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────
(async()=>{
  console.log(`\n${'═'.repeat(60)}`);
  console.log(` T1+ET Backtest Export | ${SYMBOL} | ${DAYS}d`);
  console.log(`${'═'.repeat(60)}`);

  // ── Cargar 15m ──────────────────────────────────────────────────────────────
  const simDataPath=path.resolve(__dirname,'../../ema-bb-compare/sim/data',`${SYMBOL}-15m.json`);
  let bars15m;
  if(fs.existsSync(simDataPath)){
    const raw=JSON.parse(fs.readFileSync(simDataPath,'utf-8'));
    const isA=Array.isArray(raw[0]);
    bars15m=raw.map(b=>isA?{t:b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4],v:+b[5]}:{t:b.openTime,o:+b.open,h:+b.high,l:+b.low,c:+b.close,v:+b.volume});
    // Filtrar al rango de días pedido
    const since=END_TS-DAYS*86400000;
    bars15m=bars15m.filter(b=>b.t>=since&&b.t<=END_TS);
    console.log(`  15m desde sim/data: ${bars15m.length} velas`);
  } else {
    bars15m=await fetchKlines(SYMBOL,'15m',DAYS);
  }

  // ── BTC 4h para bias ────────────────────────────────────────────────────────
  const btcBars4h=await fetchKlines('BTCUSDT','4h',DAYS);

  // ── Indicadores 15m ────────────────────────────────────────────────────────
  const cl=bars15m.map(b=>b.c),hi=bars15m.map(b=>b.h),lo=bars15m.map(b=>b.l),vl=bars15m.map(b=>b.v);
  const bM=sma(cl,BB_L),bD=std(cl,BB_L),bU=bM.map((m,i)=>m+BB_M*bD[i]),bDn=bM.map((m,i)=>m-BB_M*bD[i]);
  const e20=ema(cl,20),aV=atrF(hi,lo,cl,KC_P),kU=e20.map((e,i)=>e+KC_M*aV[i]),kD=e20.map((e,i)=>e-KC_M*aV[i]);
  const sqO=bU.map((u,i)=>u<=kU[i]&&bDn[i]>=kD[i]);
  const sqE=sqO.map((s,i)=>i>0&&!s&&sqO[i-1]);
  const ciV=ciF(hi,lo,cl,CI_L);
  const vSma=sma(vl,20);
  const slope=cl.map((c,i)=>i<3?0:(e20[i]-e20[i-3])/e20[i-3]);
  const sqD=new Array(bars15m.length).fill(0);let dur=0;
  for(let i=0;i<bars15m.length;i++)sqD[i]=sqO[i]?++dur:(dur=0,0);

  const mh=macd1hPerBar(bars15m);      // MACD 1h por vela 15m
  const rsi15mArr=calcRSI(cl);          // RSI 15m
  const rsi1hArr=rsi1hPerBar(bars15m); // RSI 1h por vela 15m
  const btcBiasArr=btcBiasPerBar15m(bars15m,btcBars4h); // BTC bias 4h

  const MONTHS=DAYS/30;
  const st=Math.max(CI_L,BB_L,KC_P)+2;
  let etLastS=-999,etLastL=-999;
  const trades=[];

  for(let i=st;i<bars15m.length-MAX_B;i++){
    const bar=bars15m[i];
    const mV=mh[i].h,mP=mh[i].p;
    const bull=!isNaN(mV)&&mV>0&&mV>mP;
    const bear=!isNaN(mV)&&mV<0&&mV<mP;

    const range=hi[i]-lo[i];
    const wickTop=range>0?(hi[i]-Math.max(cl[i],bar.o))/range*100:0;
    const wickBot=range>0?(Math.min(cl[i],bar.o)-lo[i])/range*100:0;
    const hourUTC=new Date(bar.t).getUTCHours();
    const monthUTC=new Date(bar.t).getUTCMonth()+1;
    const volRatio=vSma[i]>0?vl[i]/vSma[i]:1;
    const btcBias=btcBiasArr[i];
    const rsi15m=isNaN(rsi15mArr[i])?50:+rsi15mArr[i].toFixed(1);
    const rsi1h=isNaN(rsi1hArr[i])?50:+rsi1hArr[i].toFixed(1);

    const addTrade=(dir,src)=>{
      const mechaPct=dir==='SHORT'?wickTop:wickBot;
      const {outcome,exit}=sim(bars15m,i,dir);
      const pnl=outcome==='TP'?WIN:outcome==='SL'?-LOSS:0;
      trades.push({
        openTs:   new Date(bar.t).toISOString(),
        direction:dir,
        source:   src,
        entry:    +bar.c.toFixed(6),
        tp:       +(dir==='SHORT'?bar.c*(1-TP_PCT):bar.c*(1+TP_PCT)).toFixed(6),
        sl:       +(dir==='SHORT'?bar.c*(1+SL_PCT):bar.c*(1-SL_PCT)).toFixed(6),
        exit:     +exit.toFixed(6),
        outcome,
        pnl:      +pnl.toFixed(2),
        score:    0,
        volRatio: +volRatio.toFixed(3),
        mechaPct: +mechaPct.toFixed(1),
        btcBias,
        rsi15m,
        rsi1h,
        hourUTC,
        monthUTC,
        sqzDur:   sqD[i-1],
        ci14:     +ciV[i].toFixed(1),
      });
    };

    // T1 — sqzEnd + CI<45 + slope + score≥3 + MACD 1h gate
    if(sqE[i]&&ciV[i]<CI_T){
      const sUp=slope[i]>0.0001,sDn=slope[i]<-0.0001;
      if(sUp||sDn){
        const s_ci=ciV[i]<35?1:0,s_sqz=sqD[i-1]>=5?1:0;
        const s_vol=vSma[i]>0&&vl[i]/vSma[i]>=1.2?1:0;
        const s_m=sUp?(bull?1:0):(bear?1:0);
        const score=s_ci+s_sqz+s_vol+s_m;
        if(score>=3){
          if(sUp&&bull) addTrade('LONG','T1');
          if(sDn&&bear) addTrade('SHORT','T1');
        }
      }
    }

    // ET — sqzOn + dur≥6 + CI<45 + MACD 1h + BB touch
    if(sqO[i]&&!sqO[i-1]){etLastS=-999;etLastL=-999;}
    if(sqO[i]&&ciV[i]<CI_T&&sqD[i]>=SQZ_ET&&!isNaN(bU[i])){
      if(hi[i]>=bU[i]&&bear&&i-etLastS>=4){etLastS=i;addTrade('SHORT','ET');}
      if(lo[i]<=bDn[i]*(1+LONG_THR)&&bull&&i-etLastL>=4){etLastL=i;addTrade('LONG','ET');}
    }
  }

  // ─── Estadísticas ────────────────────────────────────────────────────────────
  function stats(arr){
    const n=arr.length,tp=arr.filter(r=>r.outcome==='TP').length,sl=arr.filter(r=>r.outcome==='SL').length;
    const pnl=arr.reduce((s,r)=>s+r.pnl,0);
    return{n,tp,sl,wr:tp+sl>0?tp/(tp+sl)*100:0,pnl};
  }
  const pf=v=>(v>=0?'+':'')+v.toFixed(1);

  const g=stats(trades),gt1=stats(trades.filter(r=>r.source==='T1')),get_=stats(trades.filter(r=>r.source==='ET'));
  const gS=stats(trades.filter(r=>r.direction==='SHORT')),gL=stats(trades.filter(r=>r.direction==='LONG'));

  console.log(`\n  MECÁNICO (sin filtro) — ${MONTHS.toFixed(1)} meses:`);
  console.log(`  Total:  N=${g.n} (${(g.n/MONTHS).toFixed(1)}/mes) | WR=${g.wr.toFixed(1)}% | $${pf(g.pnl/MONTHS)}/mes | $${pf(g.pnl)} total`);
  if(gt1.n) console.log(`  T1:     N=${gt1.n} | WR=${gt1.wr.toFixed(1)}% | $${pf(gt1.pnl/MONTHS)}/mes`);
  if(get_.n) console.log(`  ET:     N=${get_.n} | WR=${get_.wr.toFixed(1)}% | $${pf(get_.pnl/MONTHS)}/mes`);
  if(gS.n) console.log(`  SHORT:  N=${gS.n} | WR=${gS.wr.toFixed(1)}% | $${pf(gS.pnl/MONTHS)}/mes`);
  if(gL.n) console.log(`  LONG:   N=${gL.n} | WR=${gL.wr.toFixed(1)}% | $${pf(gL.pnl/MONTHS)}/mes`);
  console.log(`\n  Próximo paso: npx tsx populate.ts --symbol=${SYMBOL} --simulate`);

  if(!EXPORT){
    console.log('\n  (sin --export: no se escribió archivo)\n');
    return;
  }

  // ─── Export ──────────────────────────────────────────────────────────────────
  const outDir=path.resolve(__dirname,'../../../../../../binance bot/binance-front/public/pilar2');
  if(!fs.existsSync(outDir)){
    console.error(`\n❌ Directorio frontend no encontrado: ${outDir}`);
    console.error('   Verificar que binance-front esté en el path correcto.\n');
    process.exit(1);
  }
  const outPath=path.join(outDir,`colibri-smcbb-${SYMBOL}-trades.json`);
  const output={
    symbol:SYMBOL,
    model:'T1+ET',
    days:DAYS,
    generatedAt:new Date().toISOString(),
    params:{
      capital:CAPITAL,leverage:LEVERAGE,
      tp:TP_PCT*100,sl:SL_PCT*100,
    },
    stats:{total:g,t1:gt1,et:get_,short:gS,long:gL},
    trades,
  };
  fs.writeFileSync(outPath,JSON.stringify(output,null,2));
  console.log(`\n  ✅ Exportado: ${outPath}`);
  console.log(`  ${trades.length} trades listos para populate.ts\n`);
  console.log(`  Ejecutar:`);
  console.log(`    npx tsx populate.ts --symbol=${SYMBOL} --simulate`);
  console.log(`    npx tsx populate.ts --symbol=${SYMBOL}\n`);
})();
