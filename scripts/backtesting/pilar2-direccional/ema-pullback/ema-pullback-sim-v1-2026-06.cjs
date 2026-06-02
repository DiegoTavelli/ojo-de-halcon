'use strict';
/**
 * ema-pullback-sim-v1-2026-06.cjs
 * Backtest EMA Pullback con filtros productivos del motor.
 *
 * La señal EMA detectada se pasa por el filterXXX compilado del motor.
 * Solo los trades APROBADOS por el filtro se simulan con TP/SL.
 * Esto muestra la tasa real que vería producción.
 *
 * Uso:
 *   node ema-pullback-sim-v1-2026-06.cjs --symbol=SOLUSDT --days=90
 */

const https  = require('https');
const fs     = require('fs');
const path   = require('path');

const args   = Object.fromEntries(
  process.argv.slice(2).map(a => { const [k,...v] = a.replace('--','').split('='); return [k, v.join('=')]; })
);
const SYMBOL  = (args.symbol || 'SOLUSDT').toUpperCase();
const DAYS    = parseInt(args.days || 90);

// ─── Importar filtro productivo compilado ─────────────────────────────────────
const DIST = path.resolve(__dirname, '../../../../scripts/motor/dist');

const FILTER_MAP = {
  SOLUSDT:  require(path.join(DIST, 'colibri/filters/sol.filter.js')).filterSOL,
  NEARUSDT: require(path.join(DIST, 'colibri/filters/near.filter.js')).filterNEAR,
  AVAXUSDT: require(path.join(DIST, 'colibri/filters/avax.filter.js')).filterAVAX,
  DOTUSDT:  require(path.join(DIST, 'colibri/filters/dot.filter.js')).filterDOT,
  LINKUSDT: require(path.join(DIST, 'colibri/filters/link.filter.js')).filterLINK,
  SUIUSDT:  require(path.join(DIST, 'colibri/filters/sui.filter.js')).filterSUI,
  APTUSDT:  require(path.join(DIST, 'colibri/filters/apt.filter.js')).filterAPT,
};

const productionFilter = FILTER_MAP[SYMBOL];
if (!productionFilter) {
  console.error(`No hay filtro productivo para ${SYMBOL}`);
  process.exit(1);
}

// ─── Parámetros del scanner (calibrados por sweep) ────────────────────────────
const CI_MAX            = 42;
const EMA_PERIOD        = 20;
const CI_PERIOD         = 14;
const MIN_CANDLES_TREND = 5;
const SLOPE_LOOKBACK    = 3;
const EMA_TOLERANCE_PCT = 0.008;
const RSI_MIN_SHORT     = 48;
const RSI_MAX_SHORT     = 65;
const RSI_MIN_LONG      = 35;
const RSI_MAX_LONG      = 52;
const VOL_RATIO_MAX     = 0.85;
const SIGNAL_COOLDOWN   = 15;

const TP_PCT      = 0.01;
const SL_PCT      = 0.01;
const MAX_CANDLES = 48;

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath },
      res => { let d=''; res.on('data',c=>d+=c); res.on('end',()=>{ try{resolve(JSON.parse(d))}catch(e){reject(e)} }); }
    ).on('error', reject);
  });
}

async function fetchAllKlines(symbol, days) {
  const endTime   = Date.now();
  const startTime = endTime - days * 86400000;
  let   allKlines = [], fromTs = startTime;
  process.stdout.write(`  Descargando ${symbol} (${days}d)...`);
  while (true) {
    const batch = await fetchJSON(`/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=1000&startTime=${fromTs}&endTime=${endTime}`);
    if (!batch.length) break;
    allKlines = allKlines.concat(batch);
    const last = batch[batch.length-1];
    if (batch.length < 1000 || last[0] >= endTime) break;
    fromTs = last[0] + 1;
    await new Promise(r=>setTimeout(r,200));
  }
  process.stdout.write(` ${allKlines.length} velas\n`);
  return allKlines.map(k => ({ ts:k[0], open:parseFloat(k[1]), high:parseFloat(k[2]), low:parseFloat(k[3]), close:parseFloat(k[4]), volume:parseFloat(k[5]) }));
}

// BTC klines para calcular btcBias
async function fetchBtcKlines(days) {
  const endTime   = Date.now();
  const startTime = endTime - days * 86400000;
  let   all = [], fromTs = startTime;
  while (true) {
    const batch = await fetchJSON(`/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=1000&startTime=${fromTs}&endTime=${endTime}`);
    if (!batch.length) break;
    all = all.concat(batch);
    const last = batch[batch.length-1];
    if (batch.length < 1000 || last[0] >= endTime) break;
    fromTs = last[0] + 1;
    await new Promise(r=>setTimeout(r,200));
  }
  return all.map(k => ({ ts:k[0], close:parseFloat(k[4]) }));
}

// ─── Engines (idénticos al productivo) ───────────────────────────────────────
function calcEma(closes, period) {
  if (closes.length < period) return [];
  const k = 2/(period+1);
  const seed = closes.slice(0,period).reduce((s,v)=>s+v,0)/period;
  const r = [seed];
  for (let i=period;i<closes.length;i++) r.push(closes[i]*k+r[r.length-1]*(1-k));
  return r;
}

function calcRsi(closes, period=14) {
  if (closes.length < period+1) return [];
  let ag=0,al=0;
  for (let i=1;i<=period;i++) { const d=closes[i]-closes[i-1]; if(d>0)ag+=d; else al-=d; }
  ag/=period; al/=period;
  const r=[];
  for (let i=period;i<closes.length;i++) {
    if (i>period) {
      const d=closes[i]-closes[i-1];
      ag=(ag*(period-1)+(d>0?d:0))/period;
      al=(al*(period-1)+(d<0?-d:0))/period;
    }
    r.push(parseFloat((100-100/(1+(al===0?100:ag/al))).toFixed(2)));
  }
  return r;
}

function calcCI(bars, period=14) {
  if (bars.length < period+1) return 50;
  const w=bars.slice(-(period+1));
  let s=0;
  for (let i=1;i<w.length;i++) {
    const c=w[i], p=w[i-1].close;
    s+=Math.max(c.high-c.low,Math.abs(c.high-p),Math.abs(c.low-p));
  }
  const pw=w.slice(1);
  const range=Math.max(...pw.map(b=>b.high))-Math.min(...pw.map(b=>b.low));
  if (!range||!s) return 50;
  return parseFloat(((100*Math.log10(s/range))/Math.log10(period)).toFixed(2));
}

function calcBbPct(closes, period=20, mult=2) {
  if (closes.length<period) return 0;
  const sl=closes.slice(-period);
  const mean=sl.reduce((s,v)=>s+v,0)/period;
  const std=Math.sqrt(sl.reduce((s,v)=>s+(v-mean)**2,0)/period);
  const upper=mean+mult*std;
  return upper===mean ? 0 : (closes[closes.length-1]-mean)/(upper-mean);
}

function evalTrend(bars) {
  const closes=bars.map(b=>b.close);
  const ev=calcEma(closes,EMA_PERIOD);
  if (ev.length<SLOPE_LOOKBACK+1) return {direction:'NONE',ema20:0};
  const now=ev[ev.length-1], prev=ev[ev.length-1-SLOPE_LOOKBACK];
  const slope=(now-prev)/prev;
  const FLAT=0.0001;
  let down=0,up=0;
  for (let i=bars.length-1;i>=0;i--) {
    const ei=ev.length-(bars.length-i);
    if (ei<0) break;
    const e=ev[ei];
    if (bars[i].close<e) { if(up>0)break; down++; }
    else if (bars[i].close>e) { if(down>0)break; up++; }
    else break;
  }
  if (slope<-FLAT&&down>=MIN_CANDLES_TREND) return {direction:'DOWN',ema20:now,candles:down};
  if (slope> FLAT&&up  >=MIN_CANDLES_TREND) return {direction:'UP',  ema20:now,candles:up};
  return {direction:'NONE',ema20:now};
}

// BTC RSI 1h → btcBias
function getBtcBias(btcBars, tsMs) {
  const idx = btcBars.findIndex(b => b.ts > tsMs) - 1;
  if (idx < 15) return 'NEUTRAL';
  const slice = btcBars.slice(Math.max(0,idx-28), idx+1).map(b=>b.close);
  const rsiArr = calcRsi(slice,14);
  const rsi = rsiArr[rsiArr.length-1];
  if (rsi >= 55) return 'BULLISH';
  if (rsi <= 45) return 'BEARISH';
  return 'NEUTRAL';
}

// ─── Detect signal ────────────────────────────────────────────────────────────
function detectSignal(bars, i, btcBars) {
  if (i<40) return null;
  const window=bars.slice(0,i+1);
  const closes=window.map(b=>b.close);

  const ci=calcCI(window.slice(-15));
  if (ci>=CI_MAX) return null;

  const trend=evalTrend(window.slice(-30));
  if (trend.direction==='NONE') return null;

  const dir=trend.direction==='DOWN'?'SHORT':'LONG';
  const price=closes[closes.length-1];
  const dist=Math.abs(price-trend.ema20)/trend.ema20;
  if (dist>EMA_TOLERANCE_PCT) return null;

  const last2=window.slice(-2);
  for (const b of last2) {
    if (dir==='SHORT'&&b.close>trend.ema20) return null;
    if (dir==='LONG' &&b.close<trend.ema20) return null;
  }

  const rsiArr=calcRsi(closes,14);
  const rsi=rsiArr[rsiArr.length-1];
  if (dir==='SHORT'&&(rsi<RSI_MIN_SHORT||rsi>RSI_MAX_SHORT)) return null;
  if (dir==='LONG' &&(rsi<RSI_MIN_LONG ||rsi>RSI_MAX_LONG))  return null;

  const vols=window.slice(-3).map(b=>b.volume);
  const vol20=window.slice(-20).reduce((s,b)=>s+b.volume,0)/20;
  const volRatio=vol20>0?(vols.reduce((s,v)=>s+v,0)/vols.length)/vol20:1;
  const volOk=volRatio<VOL_RATIO_MAX;

  const bbPct=calcBbPct(closes);
  const ts=bars[i].ts;
  const hourUTC=new Date(ts).getUTCHours();
  const monthUTC=new Date(ts).getUTCMonth()+1;
  const btcBias=getBtcBias(btcBars, ts);

  return {
    direction: dir,
    entry: price,
    ema20: trend.ema20,
    rsi15m: rsi,
    rsi1h: rsi,          // proxy — en producción viene del fetcher
    btcBias,
    volRatio,
    mechaPct: Math.abs(bbPct)*100, // proxy del contexto BB
    bb_pct: bbPct,
    funding: 0,
    hourUTC,
    monthUTC,
    ci,
    candles: trend.candles,
    volOk,
    score: 3 + (volOk?1:0),
  };
}

// ─── Simulate TP/SL ──────────────────────────────────────────────────────────
function simulate(bars, entryIdx, dir, entry) {
  const tp=dir==='SHORT'?entry*(1-TP_PCT):entry*(1+TP_PCT);
  const sl=dir==='SHORT'?entry*(1+SL_PCT):entry*(1-SL_PCT);
  for (let j=entryIdx+1;j<bars.length&&j<=entryIdx+MAX_CANDLES;j++) {
    const b=bars[j];
    if (dir==='SHORT') {
      if (b.low<=tp)  return {result:'TP',exitPrice:tp,candles:j-entryIdx};
      if (b.high>=sl) return {result:'SL',exitPrice:sl,candles:j-entryIdx};
    } else {
      if (b.high>=tp) return {result:'TP',exitPrice:tp,candles:j-entryIdx};
      if (b.low<=sl)  return {result:'SL',exitPrice:sl,candles:j-entryIdx};
    }
  }
  const exit=bars[Math.min(entryIdx+MAX_CANDLES,bars.length-1)].close;
  return {result:'TIMEOUT',exitPrice:exit,candles:MAX_CANDLES};
}

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\nEMA Pullback SIM — ${SYMBOL} — ${DAYS}d — CI<${CI_MAX} — filtros productivos activos\n`);

  const [bars, btcBars] = await Promise.all([
    fetchAllKlines(SYMBOL, DAYS),
    fetchBtcKlines(DAYS + 2),
  ]);

  const trades=[], rejected=[];
  let lastIdx=-SIGNAL_COOLDOWN;

  for (let i=40;i<bars.length-1;i++) {
    if (i-lastIdx<SIGNAL_COOLDOWN) continue;
    const signal=detectSignal(bars,i,btcBars);
    if (!signal) continue;

    // Construir ColibriSignal para el filtro productivo
    const colibriSignal = {
      symbol: SYMBOL,
      direction: signal.direction,
      score: signal.score,
      entry: signal.entry,
      tp: signal.direction==='SHORT'?signal.entry*(1-TP_PCT):signal.entry*(1+TP_PCT),
      sl: signal.direction==='SHORT'?signal.entry*(1+SL_PCT):signal.entry*(1-SL_PCT),
      volRatio: signal.volRatio,
      mechaPct: signal.mechaPct,
      btcBias: signal.btcBias,
      rsi15m: signal.rsi15m,
      rsi1h: signal.rsi1h,
      hourUTC: signal.hourUTC,
      monthUTC: signal.monthUTC,
      funding: 0,
      bb_pct: signal.bb_pct,
    };

    const filterResult = productionFilter(colibriSignal);

    const base = {
      ts:        new Date(bars[i].ts).toISOString(),
      direction: signal.direction,
      entry:     parseFloat(signal.entry.toFixed(6)),
      ema20:     parseFloat(signal.ema20.toFixed(6)),
      rsi15m:    signal.rsi15m,
      bbPct:     parseFloat(signal.bb_pct.toFixed(3)),
      ci:        signal.ci,
      btcBias:   signal.btcBias,
      hourUTC:   signal.hourUTC,
      volRatio:  parseFloat(signal.volRatio.toFixed(3)),
      score_ema: signal.score,
      filter:    { decision: filterResult.decision, conviction: filterResult.conviction, score: filterResult.score, reason: filterResult.reason },
    };

    if (!filterResult.approved) {
      rejected.push(base);
      continue;
    }

    lastIdx=i;
    const sim=simulate(bars,i,signal.direction,signal.entry);
    const pnl=sim.result==='TP'?TP_PCT*100:sim.result==='SL'?-SL_PCT*100:
      parseFloat(((sim.exitPrice-signal.entry)/signal.entry*(signal.direction==='SHORT'?-1:1)*100).toFixed(3));

    trades.push({ ...base, result:sim.result, exit:parseFloat(sim.exitPrice.toFixed(6)), pnl_pct:parseFloat(pnl.toFixed(3)), candles_held:sim.candles });
  }

  // ─── Output ───────────────────────────────────────────────────────────────
  const C={G:'\x1b[32m',R:'\x1b[31m',Y:'\x1b[33m',B:'\x1b[1m',D:'\x1b[2m',X:'\x1b[0m'};

  const n   = trades.length;
  const tp  = trades.filter(t=>t.result==='TP').length;
  const sl  = trades.filter(t=>t.result==='SL').length;
  const to  = trades.filter(t=>t.result==='TIMEOUT').length;
  const wr  = n>0?((tp/n)*100).toFixed(1):'0.0';
  const pnl = trades.reduce((s,t)=>s+t.pnl_pct,0).toFixed(2);
  const wrColor=parseFloat(wr)>=55?C.G:parseFloat(wr)>=50?C.Y:C.R;
  const pnlColor=parseFloat(pnl)>=0?C.G:C.R;

  const totalDetected=trades.length+rejected.length;
  const passRate=totalDetected>0?((n/totalDetected)*100).toFixed(1):'0';

  console.log(`${C.B}─── ${SYMBOL} — con filtros productivos ───────────${C.X}`);
  console.log(`  Detectadas (EMA):  ${totalDetected}`);
  console.log(`  Aprobadas filtro:  ${C.B}${n}${C.X}  (${passRate}% pass rate)`);
  console.log(`  Rechazadas:        ${C.D}${rejected.length}${C.X}`);
  console.log(`  WR trades reales:  ${wrColor}${C.B}${wr}%${C.X}  (TP=${tp} SL=${sl} TIMEOUT=${to})`);
  console.log(`  PnL neto:          ${pnlColor}${C.B}${pnl}%${C.X}`);

  if (n>0) {
    const dirs=['SHORT','LONG'];
    for (const d of dirs) {
      const dt=trades.filter(t=>t.direction===d);
      if (!dt.length) continue;
      const dtp=dt.filter(t=>t.result==='TP').length;
      const dwr=((dtp/dt.length)*100).toFixed(1);
      const dpnl=dt.reduce((s,t)=>s+t.pnl_pct,0).toFixed(2);
      const dwrColor=parseFloat(dwr)>=55?C.G:parseFloat(dwr)>=50?C.Y:C.R;
      console.log(`  ${d}:  n=${dt.length}  WR=${dwrColor}${dwr}%${C.X}  PnL=${dpnl}%`);
    }
  }

  // Top razones de rechazo
  if (rejected.length) {
    const reasons={};
    for (const r of rejected) {
      const k=r.filter.reason?.split('—')[0]?.trim()||r.filter.decision;
      reasons[k]=(reasons[k]||0)+1;
    }
    const top=Object.entries(reasons).sort((a,b)=>b[1]-a[1]).slice(0,5);
    console.log(`\n${C.D}  Top razones de rechazo:`);
    for (const [r,cnt] of top) console.log(`    ${cnt}x → ${r}`);
    console.log(C.X);
  }

  // Guardar JSONs
  const outDir=path.join(__dirname,'results');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir,{recursive:true});
  fs.writeFileSync(path.join(outDir,`${SYMBOL}-ema-sim-approved.json`),JSON.stringify(trades,null,2));
  fs.writeFileSync(path.join(outDir,`${SYMBOL}-ema-sim-rejected.json`),JSON.stringify(rejected,null,2));
  console.log(`${C.D}  → results/${SYMBOL}-ema-sim-approved.json (${n} trades)`);
  console.log(`  → results/${SYMBOL}-ema-sim-rejected.json (${rejected.length} rechazados)${C.X}\n`);
}

main().catch(console.error);
