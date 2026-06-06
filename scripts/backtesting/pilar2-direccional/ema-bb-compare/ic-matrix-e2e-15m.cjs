'use strict';
// Test end-to-end 4h→1h→15m — OPUSDT
// Simula trades reales con SL estructural + TP1/TP2 + timeout
// Capa 0: 4h BEAR+NEUTRAL
// Capa 1: S1_1h=BULL (no stale)
// Capa 2: pico M1 (RSI 15m >60 + local max)
//
// Entry:   close de la vela M1
// SL:      high de la vela M1 + 0.3%
// TP1:     -1.0% desde entry
// TP2:     -2.0% desde entry
// Timeout: vela +8 (2h) si no tocó nada

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const START = new Date('2022-01-01').getTime();
const END   = Date.now();
const KEY   = process.env.BINANCE_API_KEY || '';

function fetchKlines(symbol, interval, start, end, limit = 1000) {
  return new Promise((res, rej) => {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${start}&endTime=${end}&limit=${limit}`;
    https.get({ hostname: 'fapi.binance.com', path: url, headers: { 'X-MBX-APIKEY': KEY } },
      r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
    ).on('error', rej);
  });
}

async function fetchAll(symbol, interval, start, end) {
  const bars = []; let cur = start;
  while (cur < end) {
    const batch = await fetchKlines(symbol, interval, cur, end, 1000);
    if (!Array.isArray(batch) || !batch.length) break;
    bars.push(...batch);
    cur = +batch[batch.length-1][0] + 1;
    if (batch.length < 1000) break;
  }
  return bars;
}

function ema(arr, p) {
  const k = 2/(p+1), out = [...arr];
  for (let i=1; i<arr.length; i++) out[i] = arr[i]*k + out[i-1]*(1-k);
  return out;
}

function calcRsi(closes, p=14) {
  const r = new Array(closes.length).fill(50);
  if (closes.length <= p) return r;
  let ag=0, al=0;
  for (let i=1; i<=p; i++) { const d=closes[i]-closes[i-1]; if(d>0) ag+=d; else al-=d; }
  ag/=p; al/=p;
  r[p] = al===0?100:100-100/(1+ag/al);
  for (let i=p+1; i<closes.length; i++) {
    const d=closes[i]-closes[i-1];
    ag=(ag*(p-1)+Math.max(d,0))/p; al=(al*(p-1)+Math.max(-d,0))/p;
    r[i] = al===0?100:100-100/(1+ag/al);
  }
  return r;
}

function buildS1Map(bars) {
  const c = bars.map(b => +b[4]);
  const e13 = ema(c,13);
  const ml  = ema(c,12).map((v,i) => v - ema(c,26)[i]);
  const sig = ema(ml,9);
  const hist = ml.map((v,i) => v - sig[i]);
  const map = new Map();
  bars.forEach((b,i) => {
    if (i<30) { map.set(+b[0],'NEUTRAL'); return; }
    const bull = e13[i]>e13[i-1] && hist[i]>hist[i-1];
    const bear = e13[i]<e13[i-1] && hist[i]<hist[i-1];
    map.set(+b[0], bull?'BULL': bear?'BEAR':'NEUTRAL');
  });
  return map;
}

// Simula el trade candle a candle usando high/low/close de cada vela post-entrada
// Devuelve: { outcome, pnlPct, mae, mfe, barsHeld }
function simulateTrade(bars15m, entryIdx, entryPrice, slPrice, tp1Price, tp2Price, maxBars=8) {
  let mae = 0, mfe = 0;

  for (let k=1; k<=maxBars && entryIdx+k < bars15m.length; k++) {
    const bar = bars15m[entryIdx+k];
    const high = +bar[2];
    const low  = +bar[3];
    const close= +bar[4];

    // En SHORT: adverse = precio sube, favorable = precio baja
    const adversePct  = (high - entryPrice) / entryPrice * 100;
    const favorPct    = (entryPrice - low)  / entryPrice * 100;

    if (adversePct > mae) mae = adversePct;
    if (favorPct   > mfe) mfe = favorPct;

    // SL hit (precio subió hasta slPrice)
    if (high >= slPrice) {
      const pnl = (entryPrice - slPrice) / entryPrice * 100;
      return { outcome:'SL', pnlPct:pnl, mae, mfe, barsHeld:k };
    }

    // TP2 hit primero (asumimos que si low toca TP2, el trade cierra en TP2)
    if (low <= tp2Price) {
      const pnl = (entryPrice - tp2Price) / entryPrice * 100;
      return { outcome:'TP2', pnlPct:pnl, mae, mfe, barsHeld:k };
    }

    // TP1 hit
    if (low <= tp1Price) {
      const pnl = (entryPrice - tp1Price) / entryPrice * 100;
      return { outcome:'TP1', pnlPct:pnl, mae, mfe, barsHeld:k };
    }

    // Timeout: última vela
    if (k === maxBars) {
      const pnl = (entryPrice - close) / entryPrice * 100;
      return { outcome:'TIMEOUT', pnlPct:pnl, mae, mfe, barsHeld:k };
    }
  }

  // Fin de datos
  const last = bars15m[Math.min(entryIdx+maxBars, bars15m.length-1)];
  const pnl = (entryPrice - +last[4]) / entryPrice * 100;
  return { outcome:'TIMEOUT', pnlPct:pnl, mae, mfe, barsHeld:maxBars };
}

function stats(trades) {
  if (!trades.length) return null;
  const n = trades.length;
  const wins = trades.filter(t => t.pnlPct > 0).length;
  const totalPnl = trades.reduce((a,t) => a+t.pnlPct, 0);
  const avgPnl = totalPnl / n;
  const avgMae = trades.reduce((a,t) => a+t.mae, 0) / n;
  const avgMfe = trades.reduce((a,t) => a+t.mfe, 0) / n;
  const slCount = trades.filter(t=>t.outcome==='SL').length;
  const tp1Count = trades.filter(t=>t.outcome==='TP1').length;
  const tp2Count = trades.filter(t=>t.outcome==='TP2').length;
  const toCount  = trades.filter(t=>t.outcome==='TIMEOUT').length;
  return { n, wins, wr: wins/n*100, totalPnl, avgPnl, avgMae, avgMfe, slCount, tp1Count, tp2Count, toCount };
}

function printStats(label, s) {
  if (!s || s.n < 5) { console.log(` ${label}: N<5`); return; }
  console.log(` ${label.padEnd(35)} N=${String(s.n).padStart(4)}  WR=${s.wr.toFixed(1).padStart(5)}%  avgPnL=${s.avgPnl.toFixed(3).padStart(7)}%  SL=${s.slCount}(${(s.slCount/s.n*100).toFixed(0)}%)  TP1=${s.tp1Count}  TP2=${s.tp2Count}  TO=${s.toCount}  MAE=${s.avgMae.toFixed(2)}%  MFE=${s.avgMfe.toFixed(2)}%`);
}

async function main() {
  const SYM = 'OPUSDT';
  process.stdout.write(`Fetching ${SYM} 4h...`);
  const bars4h = await fetchAll(SYM, '4h', START, END);
  process.stdout.write(` ${bars4h.length}\n`);

  process.stdout.write(`Fetching ${SYM} 1h...`);
  const bars1h = await fetchAll(SYM, '1h', START, END);
  process.stdout.write(` ${bars1h.length}\n`);

  process.stdout.write(`Fetching ${SYM} 15m...`);
  const bars15m = await fetchAll(SYM, '15m', START, END);
  process.stdout.write(` ${bars15m.length}\n`);

  const s1_4h = buildS1Map(bars4h);
  const s1_1h = buildS1Map(bars1h);

  const closes15m = bars15m.map(b => +b[4]);
  const rsi15m    = calcRsi(closes15m);

  const SLOT_4H = 4*3600*1000;
  const SLOT_1H =   3600*1000;

  function getS1_4h(ts) {
    const slot = Math.floor(ts/SLOT_4H)*SLOT_4H;
    let best='NEUTRAL', bt=-Infinity;
    for (const [t,s] of s1_4h) if (t<=slot && t>bt) { bt=t; best=s; }
    return best;
  }
  function getS1_1h(ts) {
    const slot = Math.floor(ts/SLOT_1H)*SLOT_1H;
    return s1_1h.get(slot) || 'NEUTRAL';
  }

  const SL_BUFFER = 0.003;  // 0.3% sobre el high del pico
  const TP1_PCT   = 0.010;  // 1.0% abajo del entry
  const TP2_PCT   = 0.020;  // 2.0% abajo del entry
  const TIMEOUT   = 8;      // velas 15m = 2h

  const LOOKBACK = 40;

  const trades = [];

  for (let i=LOOKBACK+1; i<bars15m.length-(TIMEOUT+2); i++) {
    const ts = +bars15m[i][0];

    if (getS1_4h(ts) === 'BULL') continue;
    if (getS1_1h(ts) === 'BEAR') continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i-1];
    const rNext = rsi15m[i+1];
    if (rNow < 60) continue;
    if (!(rNow > rPrev && rNow > rNext)) continue;

    const entryPrice = +bars15m[i][4];
    const peakHigh   = +bars15m[i][2];
    const slPrice    = peakHigh * (1 + SL_BUFFER);
    const tp1Price   = entryPrice * (1 - TP1_PCT);
    const tp2Price   = entryPrice * (1 - TP2_PCT);

    // Métricas del swing (para segmentación)
    let troughIdx = -1, troughRsi = Infinity;
    for (let j=i-1; j>=Math.max(0,i-LOOKBACK); j--) {
      if (rsi15m[j] < 45 && rsi15m[j] < troughRsi) {
        troughRsi = rsi15m[j]; troughIdx = j;
      }
    }

    let peakCount = 0, priceRsiRatio = null, rsiSwing = null;
    if (troughIdx !== -1) {
      rsiSwing = rNow - troughRsi;
      const troughPrice = +bars15m[troughIdx][4];
      const priceSwingPct = (entryPrice - troughPrice) / troughPrice * 100;
      priceRsiRatio = rsiSwing === 0 ? 0 : priceSwingPct / rsiSwing;
      for (let j=troughIdx+1; j<i; j++) {
        if (rsi15m[j] > 55 && rsi15m[j] > rsi15m[j-1] && rsi15m[j] > rsi15m[j+1]) peakCount++;
      }
    }

    const result = simulateTrade(bars15m, i, entryPrice, slPrice, tp1Price, tp2Price, TIMEOUT);

    trades.push({
      ts, rNow, entryPrice, slPrice,
      slDistPct: (slPrice - entryPrice) / entryPrice * 100,
      peakCount, priceRsiRatio, rsiSwing,
      ...result
    });
  }

  const s = stats(trades);

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' E2E — OPUSDT 4h→1h→15m | SL=high+0.3% | TP1=1% | TP2=2% | TO=2h');
  console.log('══════════════════════════════════════════════════════════════════════');
  printStats('TOTAL (Capa 0+1+2)', s);
  console.log(`\n  SL promedio dist entry:  ${(trades.reduce((a,t)=>a+t.slDistPct,0)/trades.length).toFixed(2)}%`);
  console.log(`  Distribución outcomes:   SL ${s.slCount} | TP1 ${s.tp1Count} | TP2 ${s.tp2Count} | TO ${s.toCount}`);

  // ── Por RSI height del pico ────────────────────────────────────────
  console.log('\n── Por RSI height del pico M1');
  const rsiZones = [
    { label:'RSI 60–65', fn: t => t.rNow>=60 && t.rNow<65 },
    { label:'RSI 65–70', fn: t => t.rNow>=65 && t.rNow<70 },
    { label:'RSI 70–75', fn: t => t.rNow>=70 && t.rNow<75 },
    { label:'RSI 75+',   fn: t => t.rNow>=75 },
  ];
  rsiZones.forEach(z => printStats(z.label, stats(trades.filter(z.fn))));

  // ── Por peak count ─────────────────────────────────────────────────
  console.log('\n── Por peak count del swing');
  [
    { label:'peakCount 0',   fn: t => t.peakCount === 0 },
    { label:'peakCount 1',   fn: t => t.peakCount === 1 },
    { label:'peakCount 2',   fn: t => t.peakCount === 2 },
    { label:'peakCount 3+',  fn: t => t.peakCount >= 3 },
  ].forEach(z => printStats(z.label, stats(trades.filter(z.fn))));

  // ── Por Price/RSI ratio ────────────────────────────────────────────
  const withRatio = trades.filter(t => t.priceRsiRatio !== null);
  console.log('\n── Por Price/RSI ratio (divergencia estructural)');
  [
    { label:'ratio < 0.15',       fn: t => t.priceRsiRatio < 0.15 },
    { label:'ratio 0.15–0.25',    fn: t => t.priceRsiRatio >= 0.15 && t.priceRsiRatio < 0.25 },
    { label:'ratio 0.25–0.40',    fn: t => t.priceRsiRatio >= 0.25 && t.priceRsiRatio < 0.40 },
    { label:'ratio >= 0.40',      fn: t => t.priceRsiRatio >= 0.40 },
  ].forEach(z => printStats(z.label, stats(withRatio.filter(z.fn))));

  // ── MAE distribution — cuánto fue en contra antes de ir a favor ───
  console.log('\n── MAE distribution (cuánto sube el precio antes de bajar)');
  const maeBuckets = [0.3, 0.5, 0.8, 1.2];
  maeBuckets.forEach(threshold => {
    const pct = trades.filter(t => t.mae <= threshold).length / trades.length * 100;
    console.log(`  MAE <= ${threshold.toFixed(1)}%:  ${pct.toFixed(1)}% de señales`);
  });
  console.log(`  MAE promedio:  ${(trades.reduce((a,t)=>a+t.mae,0)/trades.length).toFixed(2)}%`);
  console.log(`  MFE promedio:  ${(trades.reduce((a,t)=>a+t.mfe,0)/trades.length).toFixed(2)}%`);

  // ── Combinación RSI height + peakCount ────────────────────────────
  console.log('\n── Combinaciones RSI height + peakCount');
  [
    { label:'RSI>=65 + peakCount>=2', fn: t => t.rNow>=65 && t.peakCount>=2 },
    { label:'RSI>=70 + peakCount>=2', fn: t => t.rNow>=70 && t.peakCount>=2 },
    { label:'RSI>=65 + peakCount>=3', fn: t => t.rNow>=65 && t.peakCount>=3 },
    { label:'RSI>=70 + ratio>=0.25',  fn: t => t.rNow>=70 && t.priceRsiRatio !== null && t.priceRsiRatio>=0.25 },
  ].forEach(z => printStats(z.label, stats(trades.filter(z.fn))));

  // ── PnL acumulado (sin sizing, 1 unidad por trade) ─────────────────
  console.log('\n── PnL acumulado neto (1 unidad por trade, sin leverage)');
  let cum = 0;
  const pnlByZone = {};
  rsiZones.forEach(z => { pnlByZone[z.label] = 0; });
  trades.forEach(t => {
    cum += t.pnlPct;
    rsiZones.forEach(z => { if(z.fn(t)) pnlByZone[z.label] += t.pnlPct; });
  });
  console.log(`  TOTAL acumulado:  ${cum.toFixed(2)}%`);
  rsiZones.forEach(z => {
    const n = trades.filter(z.fn).length;
    if (n >= 5) console.log(`  ${z.label}: ${pnlByZone[z.label].toFixed(2)}%  (${n} trades)`);
  });
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
