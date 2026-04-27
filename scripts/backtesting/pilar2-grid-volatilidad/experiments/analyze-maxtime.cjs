const https = require('https');
const fs    = require('fs');
const path  = require('path');

const envRaw  = fs.readFileSync(path.join(__dirname, '../../../build/.env'), 'utf8');
const API_KEY = envRaw.match(/BINANCE_API_KEY=(.+)/)?.[1]?.trim();

function get(urlPath) {
  return new Promise((res, rej) => {
    const req = https.request(
      { hostname: 'fapi.binance.com', path: urlPath, method: 'GET',
        headers: { 'X-MBX-APIKEY': API_KEY } },
      r => { let d=''; r.on('data',c=>d+=c); r.on('end',()=>res(JSON.parse(d))); }
    );
    req.on('error', rej); req.end();
  });
}

async function fetchAll(symbol, interval, startTime) {
  const all = []; let from = startTime; let calls = 0;
  while (from < Date.now()) {
    const p = new URLSearchParams({ symbol, interval, limit: '1000', startTime: String(from) });
    const batch = await get('/fapi/v1/klines?' + p);
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch); calls++;
    if (calls % 20 === 0) process.stdout.write('  ' + all.length + ' velas...\r');
    if (batch.length < 1000) break;
    from = parseInt(batch[batch.length-1][0]) + 1;
    await new Promise(r => setTimeout(r, 220));
  }
  return all;
}

function calcRSI(closes, p=14) {
  const rsi = new Array(closes.length).fill(null);
  if (closes.length < p+1) return rsi;
  let ag=0, al=0;
  for (let i=1;i<=p;i++) { const d=closes[i]-closes[i-1]; if(d>0) ag+=d/p; else al-=d/p; }
  rsi[p] = al===0 ? 100 : 100-100/(1+ag/al);
  for (let i=p+1;i<closes.length;i++) {
    const d=closes[i]-closes[i-1];
    ag=(ag*(p-1)+Math.max(d,0))/p; al=(al*(p-1)+Math.max(-d,0))/p;
    rsi[i]=al===0?100:100-100/(1+ag/al);
  }
  return rsi;
}

function calcER(closes, n=20) {
  const er = new Array(closes.length).fill(null);
  for (let i=n;i<closes.length;i++) {
    const net = Math.abs(closes[i]-closes[i-n]);
    let path = 0;
    for (let j=i-n+1;j<=i;j++) path += Math.abs(closes[j]-closes[j-1]);
    er[i] = path===0 ? 0 : net/path;
  }
  return er;
}

function calcATRpct(klines, p=14) {
  const atr = new Array(klines.length).fill(null);
  let prev = null;
  for (let i=1;i<klines.length;i++) {
    const h=parseFloat(klines[i][2]),l=parseFloat(klines[i][3]),c=parseFloat(klines[i-1][4]);
    const tr = Math.max(h-l,Math.abs(h-c),Math.abs(l-c));
    if (i<p) continue;
    if (i===p) { let s=0; for(let j=1;j<=p;j++){const hj=parseFloat(klines[j][2]),lj=parseFloat(klines[j][3]),pj=parseFloat(klines[j-1][4]);s+=Math.max(hj-lj,Math.abs(hj-pj),Math.abs(lj-pj));} prev=s/p; }
    else if (prev!==null) prev=(prev*(p-1)+tr)/p;
    if (prev!==null) atr[i]=prev/parseFloat(klines[i][4]);
  }
  return atr;
}

const CAPITAL=200, LEVERAGE=12, GRIDS=30, RANGE_PCT=0.15, MAX_HOURS=48;
const STOP_LOSS=10, TAKE_PROFIT=30, FEE_RT=0.0008;
const GRID_SPACING=RANGE_PCT/GRIDS;
const NOTIONAL_TOTAL=CAPITAL*LEVERAGE;
const NOTIONAL_GRID=NOTIONAL_TOTAL/GRIDS;
const PROFIT_CYCLE_NET=GRID_SPACING*NOTIONAL_GRID-FEE_RT*NOTIONAL_GRID;
const RSI_MIN=35, RSI_MAX=65, ER_MAX=0.15, CHG_LOOKBACK=96, CHG_MAX=0.05, MIN_NEUTRAL=8;
const MIN_BETWEEN=Math.ceil(MAX_HOURS*4);

function simulateGrid(klines, entryIdx) {
  const entry=parseFloat(klines[entryIdx][4]);
  const rMin=entry*(1-RANGE_PCT/2), rMax=entry*(1+RANGE_PCT/2);
  const maxC=Math.ceil(MAX_HOURS*4);
  let realized=0, candlesRun=0;
  for (let i=entryIdx+1;i<klines.length&&candlesRun<maxC;i++) {
    candlesRun++;
    const high=Math.min(parseFloat(klines[i][2]),rMax), low=Math.max(parseFloat(klines[i][3]),rMin), close=parseFloat(klines[i][4]);
    if (high>low) realized+=Math.floor((high-low)/entry/GRID_SPACING)*PROFIT_CYCLE_NET;
    const pos=Math.max(0,Math.min(1,(close-rMin)/(rMax-rMin)));
    const lf=pos<0.5?(0.5-pos)*2:0;
    const unreal=-(lf*NOTIONAL_TOTAL*0.5*Math.abs(close-entry)/entry);
    const total=realized+unreal;
    if (total<=-STOP_LOSS) return { realized, total:-STOP_LOSS, candlesRun, exit:'sl', entry, rMin, rMax, closePrice:close, closePct:((close-entry)/entry*100) };
    if (total>=TAKE_PROFIT) return { realized, total:TAKE_PROFIT, candlesRun, exit:'tp', entry, rMin, rMax, closePrice:close, closePct:((close-entry)/entry*100) };
  }
  const lc=parseFloat(klines[Math.min(entryIdx+candlesRun,klines.length-1)][4]);
  const pos=Math.max(0,Math.min(1,(lc-rMin)/(rMax-rMin)));
  const lf=pos<0.5?(0.5-pos)*2:0;
  const un=-(lf*NOTIONAL_TOTAL*0.5*Math.abs(lc-entry)/entry);
  return { realized, total:realized+un, candlesRun, exit:'max_time', entry, rMin, rMax, closePrice:lc, closePct:((lc-entry)/entry*100) };
}

(async () => {
  process.stdout.write('Descargando SOLUSDT 15m...\n');
  const klines = await fetchAll('SOLUSDT', '15m', new Date('2022-08-01').getTime());
  process.stdout.write('\n');
  const closes = klines.map(k=>parseFloat(k[4]));
  const rsi=calcRSI(closes,14), er=calcER(closes,20), atr=calcATRpct(klines,14);

  const results=[]; let lastExit=0;
  for (let i=100;i<klines.length-MIN_BETWEEN-1;i++) {
    if (i<lastExit||!rsi[i]||!er[i]) continue;
    let streak=0;
    for (let j=i-MIN_NEUTRAL+1;j<=i;j++) if(rsi[j]&&rsi[j]>=RSI_MIN&&rsi[j]<=RSI_MAX) streak++;
    if (streak<MIN_NEUTRAL||er[i]>ER_MAX) continue;
    const chg24=i>=CHG_LOOKBACK?Math.abs((closes[i]-closes[i-CHG_LOOKBACK])/closes[i-CHG_LOOKBACK]):0;
    if (chg24>CHG_MAX) continue;
    const sim=simulateGrid(klines,i);
    results.push(sim);
    lastExit=i+sim.candlesRun+1;
  }

  const mt    = results.filter(r=>r.exit==='max_time');
  const mtWin = mt.filter(r=>r.total>0);
  const mtLoss= mt.filter(r=>r.total<=0);
  const mtPnl = mt.reduce((s,r)=>s+r.total,0);
  const avgW  = mtWin.length  ? mtWin.reduce((s,r)=>s+r.total,0)/mtWin.length   : 0;
  const avgL  = mtLoss.length ? mtLoss.reduce((s,r)=>s+r.total,0)/mtLoss.length : 0;

  const aboveEntry = mt.filter(r=>r.closePct>0).length;
  const belowEntry = mt.filter(r=>r.closePct<=0).length;
  const avgPct     = mt.reduce((s,r)=>s+r.closePct,0)/mt.length;

  const buckets={'negativo':0,'$0–5':0,'$5–10':0,'$10–15':0,'$15–20':0,'$20–25':0,'$25–30':0};
  mt.forEach(r=>{
    const p=r.total;
    if (p<0)       buckets['negativo']++;
    else if (p<5)  buckets['$0–5']++;
    else if (p<10) buckets['$5–10']++;
    else if (p<15) buckets['$10–15']++;
    else if (p<20) buckets['$15–20']++;
    else if (p<25) buckets['$20–25']++;
    else           buckets['$25–30']++;
  });

  console.log('\n' + '═'.repeat(56));
  console.log(' ANÁLISIS max_time — 12x / SL$10 / TP$30 / 48h');
  console.log('═'.repeat(56));
  console.log(' Total max_time:     ' + mt.length + '  (' + ((mt.length/results.length)*100).toFixed(0) + '% de todos los trades)');
  console.log(' Positivos:          ' + mtWin.length + '  (' + ((mtWin.length/mt.length)*100).toFixed(0) + '%)  avg +$' + avgW.toFixed(2));
  console.log(' Negativos:          ' + mtLoss.length + '  (' + ((mtLoss.length/mt.length)*100).toFixed(0) + '%)  avg -$' + Math.abs(avgL).toFixed(2));
  console.log(' PnL total aportado: +$' + mtPnl.toFixed(2));
  console.log('─'.repeat(56));
  console.log(' Precio cierre vs entrada:');
  console.log('  Por encima:  ' + aboveEntry + ' (' + ((aboveEntry/mt.length)*100).toFixed(0) + '%)');
  console.log('  Por debajo:  ' + belowEntry + ' (' + ((belowEntry/mt.length)*100).toFixed(0) + '%)');
  console.log('  Promedio:    ' + (avgPct>=0?'+':'') + avgPct.toFixed(2) + '% vs entrada');
  console.log('─'.repeat(56));
  console.log(' Distribución PnL al cierre:');
  Object.entries(buckets).forEach(([k,v])=>{
    const pct = ((v/mt.length)*100).toFixed(0);
    const bar = '█'.repeat(Math.round(v/mt.length*30));
    console.log('  ' + k.padEnd(10) + String(v).padEnd(5) + ' (' + String(pct).padStart(2) + '%)  ' + bar);
  });
  console.log('═'.repeat(56));
})();
