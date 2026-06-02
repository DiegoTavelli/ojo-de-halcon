'use strict';
/**
 * ema-pullback-sim-v2-2026-06.cjs — Multi-setup
 *
 * Compara 4 configuraciones de cómo construir el ColibriSignal
 * que se pasa al filtro productivo:
 *
 * SETUP A — baseline (v1): mechaPct=bbPct×100, volRatio=pullback/baseline
 * SETUP B — fix mechaPct: mechaPct=distEma×100 (0-0.8%), siempre "limpio"
 * SETUP C — fix volRatio: volRatio inverted (1-ratio), vol bajo = alto para el filtro
 * SETUP D — ambos fixes + dirección por símbolo (sweep results)
 *
 * Uso:
 *   node ema-pullback-sim-v2-2026-06.cjs --all --days=90
 *   node ema-pullback-sim-v2-2026-06.cjs --symbol=AVAXUSDT --days=90
 */

const https = require('https');
const fs    = require('fs');
const path  = require('path');

const args  = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v]=a.replace('--','').split('='); return [k,v.join('=')]; })
);
const SYMBOL = (args.symbol||'SOLUSDT').toUpperCase();
const DAYS   = parseInt(args.days||90);
const ALL    = 'all' in args;
const SYMBOLS_ALL = ['SOLUSDT','NEARUSDT','AVAXUSDT','DOTUSDT','LINKUSDT','SUIUSDT','APTUSDT'];

// Dirección permitida por símbolo (del sweep-ci: mejor WR por dirección con CI<42)
const DIR_OVERRIDE = {
  SOLUSDT:  'LONG',    // SHORT 16.7% → ignorar SHORT
  NEARUSDT: 'SHORT',   // LONG 100% pero N=1 → preferir SHORT (60%)
  AVAXUSDT: 'BOTH',    // SHORT 85.7%, LONG 50% → mantener ambos
  DOTUSDT:  'BOTH',    // SHORT 66.7%, LONG 50%
  LINKUSDT: 'LONG',    // SHORT 40% → ignorar SHORT
  SUIUSDT:  'BOTH',    // pocos datos
  APTUSDT:  'SHORT',   // SHORT 83.3% vs LONG 33.3%
};

// ─── Filtros productivos compilados ──────────────────────────────────────────
const DIST = path.resolve(__dirname, '../../../../scripts/motor/dist');
const FILTER_MAP = {
  SOLUSDT:  require(path.join(DIST,'colibri/filters/sol.filter.js')).filterSOL,
  NEARUSDT: require(path.join(DIST,'colibri/filters/near.filter.js')).filterNEAR,
  AVAXUSDT: require(path.join(DIST,'colibri/filters/avax.filter.js')).filterAVAX,
  DOTUSDT:  require(path.join(DIST,'colibri/filters/dot.filter.js')).filterDOT,
  LINKUSDT: require(path.join(DIST,'colibri/filters/link.filter.js')).filterLINK,
  SUIUSDT:  require(path.join(DIST,'colibri/filters/sui.filter.js')).filterSUI,
  APTUSDT:  require(path.join(DIST,'colibri/filters/apt.filter.js')).filterAPT,
};

// ─── Parámetros scanner ───────────────────────────────────────────────────────
const CI_MAX=42, EMA_PERIOD=20, CI_PERIOD=14, MIN_CANDLES=5;
const SLOPE_LB=3, EMA_TOL=0.008;
const RSI_MIN_SHORT=48, RSI_MAX_SHORT=65, RSI_MIN_LONG=35, RSI_MAX_LONG=52;
const VOL_MAX=0.85, COOLDOWN=15;
const TP_PCT=0.01, SL_PCT=0.01, MAX_CANDLES=48;

// ─── API ──────────────────────────────────────────────────────────────────────
const get = url => new Promise((res,rej)=>https.get({hostname:'fapi.binance.com',path:url},r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{try{res(JSON.parse(d))}catch(e){rej(e)}})}).on('error',rej));

async function fetchKlines(symbol, interval, days) {
  const end=Date.now(), start=end-days*86400000;
  let all=[], from=start;
  while(true) {
    const b=await get(`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=1000&startTime=${from}&endTime=${end}`);
    if(!b.length) break;
    all=all.concat(b);
    if(b.length<1000||b[b.length-1][0]>=end) break;
    from=b[b.length-1][0]+1;
    await new Promise(r=>setTimeout(r,150));
  }
  return all.map(k=>({ts:k[0],open:parseFloat(k[1]),high:parseFloat(k[2]),low:parseFloat(k[3]),close:parseFloat(k[4]),volume:parseFloat(k[5])}));
}

// ─── Engines ──────────────────────────────────────────────────────────────────
const ema=(closes,p)=>{if(closes.length<p)return[];const k=2/(p+1);const r=[closes.slice(0,p).reduce((s,v)=>s+v,0)/p];for(let i=p;i<closes.length;i++)r.push(closes[i]*k+r[r.length-1]*(1-k));return r;};
function rsi(closes,p=14){if(closes.length<p+1)return[];let ag=0,al=0;for(let i=1;i<=p;i++){const d=closes[i]-closes[i-1];if(d>0)ag+=d;else al-=d;}ag/=p;al/=p;const r=[];for(let i=p;i<closes.length;i++){if(i>p){const d=closes[i]-closes[i-1];ag=(ag*(p-1)+(d>0?d:0))/p;al=(al*(p-1)+(d<0?-d:0))/p;}r.push(parseFloat((100-100/(1+(al===0?100:ag/al))).toFixed(2)));}return r;}
function ci(bars,p=14){if(bars.length<p+1)return 50;const w=bars.slice(-(p+1));let s=0;for(let i=1;i<w.length;i++){const c=w[i],pc=w[i-1].close;s+=Math.max(c.high-c.low,Math.abs(c.high-pc),Math.abs(c.low-pc));}const pw=w.slice(1);const rng=Math.max(...pw.map(b=>b.high))-Math.min(...pw.map(b=>b.low));return(!rng||!s)?50:parseFloat(((100*Math.log10(s/rng))/Math.log10(p)).toFixed(2));}
function bbPct(closes,p=20,m=2){if(closes.length<p)return 0;const sl=closes.slice(-p);const mn=sl.reduce((s,v)=>s+v,0)/p;const std=Math.sqrt(sl.reduce((s,v)=>s+(v-mn)**2,0)/p);const u=mn+m*std;return u===mn?0:(closes[closes.length-1]-mn)/(u-mn);}
function btcBias(btcBars, tsMs){const idx=btcBars.findIndex(b=>b.ts>tsMs)-1;if(idx<15)return'NEUTRAL';const sl=btcBars.slice(Math.max(0,idx-28),idx+1).map(b=>b.close);const r=rsi(sl,14);const v=r[r.length-1];return v>=55?'BULLISH':v<=45?'BEARISH':'NEUTRAL';}

function trend(bars){
  const closes=bars.map(b=>b.close);
  const ev=ema(closes,EMA_PERIOD);
  if(ev.length<SLOPE_LB+1) return{direction:'NONE',ema20:0};
  const now=ev[ev.length-1],prev=ev[ev.length-1-SLOPE_LB];
  const slope=(now-prev)/prev,FLAT=0.0001;
  let dn=0,up=0;
  for(let i=bars.length-1;i>=0;i--){const ei=ev.length-(bars.length-i);if(ei<0)break;const e=ev[ei];if(bars[i].close<e){if(up>0)break;dn++;}else if(bars[i].close>e){if(dn>0)break;up++;}else break;}
  if(slope<-FLAT&&dn>=MIN_CANDLES)return{direction:'DOWN',ema20:now,candles:dn};
  if(slope>FLAT&&up>=MIN_CANDLES)return{direction:'UP',ema20:now,candles:up};
  return{direction:'NONE',ema20:now};
}

function detect(bars, i, btcBars) {
  if(i<40) return null;
  const w=bars.slice(0,i+1);
  const closes=w.map(b=>b.close);
  if(ci(w.slice(-15))>=CI_MAX) return null;
  const t=trend(w.slice(-30));
  if(t.direction==='NONE') return null;
  const dir=t.direction==='DOWN'?'SHORT':'LONG';
  const price=closes[closes.length-1];
  const distPct=Math.abs(price-t.ema20)/t.ema20;
  if(distPct>EMA_TOL) return null;
  const l2=w.slice(-2);
  for(const b of l2){if(dir==='SHORT'&&b.close>t.ema20)return null;if(dir==='LONG'&&b.close<t.ema20)return null;}
  const rsiArr=rsi(closes,14);
  const rsiVal=rsiArr[rsiArr.length-1];
  if(dir==='SHORT'&&(rsiVal<RSI_MIN_SHORT||rsiVal>RSI_MAX_SHORT))return null;
  if(dir==='LONG'&&(rsiVal<RSI_MIN_LONG||rsiVal>RSI_MAX_LONG))return null;
  const vols=w.slice(-3).map(b=>b.volume);
  const vol20=w.slice(-20).reduce((s,b)=>s+b.volume,0)/20;
  const volR=vol20>0?(vols.reduce((s,v)=>s+v,0)/vols.length)/vol20:1;
  const bp=bbPct(closes);
  const ts=bars[i].ts;
  return {dir,price,ema20:t.ema20,rsiVal,volR,bp,distPct,ts,hourUTC:new Date(ts).getUTCHours(),monthUTC:new Date(ts).getUTCMonth()+1,bias:btcBias(btcBars,ts),ci:ci(w.slice(-15)),candles:t.candles,score:3+(volR<VOL_MAX?1:0)};
}

function sim(bars,i,dir,entry){
  const tp=dir==='SHORT'?entry*(1-TP_PCT):entry*(1+TP_PCT);
  const sl=dir==='SHORT'?entry*(1+SL_PCT):entry*(1-SL_PCT);
  for(let j=i+1;j<bars.length&&j<=i+MAX_CANDLES;j++){
    const b=bars[j];
    if(dir==='SHORT'){if(b.low<=tp)return{result:'TP',exit:tp,c:j-i};if(b.high>=sl)return{result:'SL',exit:sl,c:j-i};}
    else{if(b.high>=tp)return{result:'TP',exit:tp,c:j-i};if(b.low<=sl)return{result:'SL',exit:sl,c:j-i};}
  }
  return{result:'TIMEOUT',exit:bars[Math.min(i+MAX_CANDLES,bars.length-1)].close,c:MAX_CANDLES};
}

// ─── Setup definitions ────────────────────────────────────────────────────────
const SETUPS = {
  A: { name:'A — baseline (v1)',        mechaPct: s=>Math.abs(s.bp)*100,   volRatio: s=>s.volR,       dirFilter:'BOTH'   },
  B: { name:'B — fix mechaPct',         mechaPct: s=>s.distPct*100,        volRatio: s=>s.volR,       dirFilter:'BOTH'   },
  C: { name:'C — fix volRatio (invert)',mechaPct: s=>Math.abs(s.bp)*100,   volRatio: s=>1-s.volR,     dirFilter:'BOTH'   },
  D: { name:'D — ambos fixes + dir',    mechaPct: s=>s.distPct*100,        volRatio: s=>1-s.volR,     dirFilter:'SWEEP'  },
};

// ─── Run one setup for one symbol ────────────────────────────────────────────
function runSetup(bars, btcBars, symbol, setup) {
  const filter = FILTER_MAP[symbol];
  const dirLimit = setup.dirFilter==='SWEEP' ? DIR_OVERRIDE[symbol] : 'BOTH';
  let trades=[], rejected=[], lastIdx=-COOLDOWN;

  for(let i=40;i<bars.length-1;i++){
    if(i-lastIdx<COOLDOWN) continue;
    const s=detect(bars,i,btcBars);
    if(!s) continue;
    if(dirLimit!=='BOTH'&&s.dir!==dirLimit) continue;  // dir filter

    const sig = {
      symbol, direction:s.dir, score:s.score,
      entry:s.price, tp:s.dir==='SHORT'?s.price*(1-TP_PCT):s.price*(1+TP_PCT),
      sl:s.dir==='SHORT'?s.price*(1+SL_PCT):s.price*(1-SL_PCT),
      volRatio: setup.volRatio(s),
      mechaPct: setup.mechaPct(s),
      btcBias: s.bias, rsi15m:s.rsiVal, rsi1h:s.rsiVal,
      hourUTC:s.hourUTC, monthUTC:s.monthUTC, funding:0, bb_pct:s.bp,
    };

    const fr = filter(sig);
    const base = {ts:new Date(s.ts).toISOString(),direction:s.dir,entry:parseFloat(s.price.toFixed(6)),rsi15m:s.rsiVal,ci:s.ci,btcBias:s.bias,hourUTC:s.hourUTC,volR:parseFloat(s.volR.toFixed(3)),distPct:parseFloat(s.distPct.toFixed(4)),filter:{decision:fr.decision,score:fr.score,reason:fr.reason}};

    if(!fr.approved){rejected.push(base);continue;}
    lastIdx=i;
    const r=sim(bars,i,s.dir,s.price);
    const pnl=r.result==='TP'?TP_PCT*100:r.result==='SL'?-SL_PCT*100:parseFloat(((r.exit-s.price)/s.price*(s.dir==='SHORT'?-1:1)*100).toFixed(3));
    trades.push({...base,result:r.result,exit:parseFloat(r.exit.toFixed(6)),pnl_pct:parseFloat(pnl.toFixed(3)),candles:r.c});
  }
  return{trades,rejected};
}

// ─── Print table row ──────────────────────────────────────────────────────────
const C={G:'\x1b[32m',R:'\x1b[31m',Y:'\x1b[33m',B:'\x1b[1m',D:'\x1b[2m',X:'\x1b[0m'};
function col(s,w){return String(s).padStart(w);}
function stats(trades){
  const n=trades.length;
  const tp=trades.filter(t=>t.result==='TP').length;
  const wr=n>0?((tp/n)*100).toFixed(1):'0.0';
  const pnl=trades.reduce((s,t)=>s+t.pnl_pct,0).toFixed(2);
  return{n,wr:parseFloat(wr),pnl:parseFloat(pnl),tp};
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const symbols = ALL ? SYMBOLS_ALL : [SYMBOL];
  console.log(`\nEMA Pullback SIM v2 — ${DAYS}d — CI<${CI_MAX} — ${symbols.join(', ')}\n`);

  // Pre-fetch
  const klinesMap={}, btcBars = await (async()=>{
    process.stdout.write('  Descargando BTC 1h...');
    const b=await fetchKlines('BTCUSDT','1h',DAYS+2);
    process.stdout.write(` ${b.length} velas\n`);
    return b;
  })();

  for(const sym of symbols){
    process.stdout.write(`  Descargando ${sym} 15m...`);
    klinesMap[sym]=await fetchKlines(sym,'15m',DAYS);
    process.stdout.write(` ${klinesMap[sym].length} velas\n`);
  }

  // Header tabla
  console.log(`\n${C.B}${'Setup'.padEnd(30)} ${'Sym'.padEnd(9)} ${'Aprob'.padStart(6)} ${'Pass%'.padStart(6)} ${'WR%'.padStart(7)} ${'PnL%'.padStart(7)}${C.X}`);
  console.log('─'.repeat(72));

  const summary = {}; // setup → totals

  for(const [key,setup] of Object.entries(SETUPS)){
    summary[key]={trades:[],rejected:[]};

    for(const sym of symbols){
      const {trades,rejected}=runSetup(klinesMap[sym],btcBars,sym,setup);
      summary[key].trades.push(...trades);
      summary[key].rejected.push(...rejected);

      const total=trades.length+rejected.length;
      const passRate=total>0?((trades.length/total)*100).toFixed(1):'0.0';
      const st=stats(trades);
      const wrColor=st.wr>=55?C.G:st.wr>=50?C.Y:C.R;
      const pnlColor=st.pnl>=0?C.G:C.R;

      console.log(
        `${key}: ${setup.name.padEnd(28)} ${sym.padEnd(9)} ` +
        `${col(st.n,6)}  ${col(passRate+'%',6)}  ${wrColor}${col(st.wr+'%',6)}${C.X}  ${pnlColor}${col(st.pnl+'%',6)}${C.X}`
      );
    }

    // Total del setup
    const st=stats(summary[key].trades);
    const tot=summary[key].trades.length+summary[key].rejected.length;
    const pass=tot>0?((summary[key].trades.length/tot)*100).toFixed(1):'0.0';
    const wrColor=st.wr>=55?C.G:st.wr>=50?C.Y:C.R;
    const pnlColor=st.pnl>=0?C.G:C.R;
    console.log(
      `${C.D}${''.padEnd(32)} ${'TOTAL'.padEnd(9)} ${col(st.n,6)}  ${col(pass+'%',6)}  ${wrColor}${col(st.wr+'%',6)}${C.X}  ${pnlColor}${col(st.pnl+'%',6)}${C.X}${C.X}`
    );
    console.log('─'.repeat(72));
  }

  // Guardar JSONs del mejor setup (D por diseño)
  const outDir=path.join(__dirname,'results');
  if(!fs.existsSync(outDir))fs.mkdirSync(outDir,{recursive:true});
  for(const sym of symbols){
    const {trades,rejected}=runSetup(klinesMap[sym],btcBars,sym,SETUPS.D);
    fs.writeFileSync(path.join(outDir,`${sym}-ema-simv2-approved.json`),JSON.stringify(trades,null,2));
    fs.writeFileSync(path.join(outDir,`${sym}-ema-simv2-rejected.json`),JSON.stringify(rejected,null,2));
  }
  console.log(`\n${C.D}  JSONs del setup D guardados en results/${C.X}\n`);
}

main().catch(console.error);
