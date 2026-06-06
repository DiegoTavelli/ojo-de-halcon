'use strict';
// IC Matrix — Test E2E completo v2
// 4h→1h→15m | Bidireccional | SL/TP dinámico ATR 4h | Leverage 7x
//
// SHORT: 4h BEAR+NEUTRAL | S1_1h=BULL | M1 peak RSI>60 + local max
// LONG:  4h BULL+NEUTRAL | S1_1h=BEAR | L1 trough RSI<40 + local min
//
// SL = peak_extreme ± ATR_4h × 0.4  (contexto de volatilidad macro)
// TP1 = entry ∓ ATR_4h × 0.6
// TP2 = entry ∓ ATR_4h × 1.2
// Timeout = 8 velas 15m (2h)
// Leverage = 7x aplicado al PnL

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const START = new Date('2022-01-01').getTime();
const END   = Date.now();
const KEY   = process.env.BINANCE_API_KEY || '';
const LEVERAGE = 7;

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
  const r = new Array(closes.length).fill(null);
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

function calcATR(bars, p=14) {
  const atr = new Array(bars.length).fill(null);
  for (let i=1; i<bars.length; i++) {
    const h=+bars[i][2], l=+bars[i][3], pc=+bars[i-1][4];
    const tr = Math.max(h-l, Math.abs(h-pc), Math.abs(l-pc));
    if (i < p) { atr[i] = tr; continue; }
    if (i === p) {
      let sum=0;
      for (let j=1; j<=p; j++) {
        const hj=+bars[j][2], lj=+bars[j][3], pj=+bars[j-1][4];
        sum += Math.max(hj-lj, Math.abs(hj-pj), Math.abs(lj-pj));
      }
      atr[i] = sum/p; continue;
    }
    atr[i] = (atr[i-1]*(p-1)+tr)/p;
  }
  return atr;
}

// Construye mapa S1 + MACD hist + RSI_1h — sin fallbacks silenciosos
function buildS1Full(bars) {
  const c = bars.map(b => +b[4]);
  const e13 = ema(c,13);
  const ml  = ema(c,12).map((v,i) => v - ema(c,26)[i]);
  const sig = ema(ml,9);
  const hist = ml.map((v,i) => v - sig[i]);
  const rsi  = calcRsi(c);
  const map  = new Map(); // ts → { s1, macdHist, rsi }

  bars.forEach((b,i) => {
    if (i < 30) return; // warmup — no datos confiables, no agregar al mapa
    const bull = e13[i]>e13[i-1] && hist[i]>hist[i-1];
    const bear = e13[i]<e13[i-1] && hist[i]<hist[i-1];
    const s1 = bull?'BULL': bear?'BEAR':'NEUTRAL';
    map.set(+b[0], { s1, macdHist: hist[i], rsi: rsi[i] });
  });
  return map;
}

const SLOT_4H = 4*3600*1000;
const SLOT_1H =   3600*1000;

// Sin fallback — lanza error si no hay dato
function get4h(ts, map4h) {
  const slot = Math.floor(ts/SLOT_4H)*SLOT_4H;
  let best = null, bt = -Infinity;
  for (const [t, v] of map4h) {
    if (t <= slot && t > bt) { bt = t; best = v; }
  }
  if (best === null) throw new Error(`Sin dato 4h para ts=${new Date(ts).toISOString()}`);
  return best;
}

function get1h(ts, map1h) {
  const slot = Math.floor(ts/SLOT_1H)*SLOT_1H;
  if (!map1h.has(slot)) throw new Error(`Sin dato 1h para slot=${new Date(slot).toISOString()}`);
  return map1h.get(slot);
}

// Hora dentro de la ventana 4h (H0-H3)
function hourIn4hWindow(ts) {
  const offset = ts % SLOT_4H;
  return Math.floor(offset / SLOT_1H); // 0,1,2,3
}

// Kaufman ER
function kaufmanER(prices) {
  if (prices.length < 2) return null;
  const net = Math.abs(prices[prices.length-1] - prices[0]);
  let path = 0;
  for (let i=1; i<prices.length; i++) path += Math.abs(prices[i]-prices[i-1]);
  return path === 0 ? 0 : net / path;
}

// Simula un trade con SL/TP usando high/low intra-vela
// direction: 'SHORT' o 'LONG'
function simulateTrade(bars15m, entryIdx, entry, sl, tp1, tp2, direction, maxBars=8) {
  let mae=0, mfe=0;
  for (let k=1; k<=maxBars && entryIdx+k < bars15m.length; k++) {
    const bar = bars15m[entryIdx+k];
    const high=+bar[2], low=+bar[3], close=+bar[4];

    const adverse = direction==='SHORT'
      ? (high - entry) / entry * 100
      : (entry - low)  / entry * 100;
    const favor   = direction==='SHORT'
      ? (entry - low)  / entry * 100
      : (high - entry) / entry * 100;

    if (adverse > mae) mae = adverse;
    if (favor   > mfe) mfe = favor;

    if (direction === 'SHORT') {
      if (high >= sl)  return { outcome:'SL',      pnl:(entry-sl)/entry*100,  mae, mfe, bars:k };
      if (low  <= tp2) return { outcome:'TP2',     pnl:(entry-tp2)/entry*100, mae, mfe, bars:k };
      if (low  <= tp1) return { outcome:'TP1',     pnl:(entry-tp1)/entry*100, mae, mfe, bars:k };
    } else {
      if (low  <= sl)  return { outcome:'SL',      pnl:(sl-entry)/entry*100,  mae, mfe, bars:k };
      if (high >= tp2) return { outcome:'TP2',     pnl:(tp2-entry)/entry*100, mae, mfe, bars:k };
      if (high >= tp1) return { outcome:'TP1',     pnl:(tp1-entry)/entry*100, mae, mfe, bars:k };
    }
    if (k === maxBars) {
      const pnl = direction==='SHORT'
        ? (entry-close)/entry*100
        : (close-entry)/entry*100;
      return { outcome:'TIMEOUT', pnl, mae, mfe, bars:k };
    }
  }
  const last = bars15m[Math.min(entryIdx+maxBars, bars15m.length-1)];
  const pnl = direction==='SHORT'
    ? (entry-+last[4])/entry*100
    : (+last[4]-entry)/entry*100;
  return { outcome:'TIMEOUT', pnl, mae, mfe, bars:maxBars };
}

// Score de la señal en el momento de entrada (predictor compuesto)
function signalScore(rsiVal, peakCount, ratio, h4window, direction) {
  let s = 0;
  if (direction === 'SHORT') {
    if (rsiVal >= 75) s += 3;
    else if (rsiVal >= 70) s += 2;
    else if (rsiVal >= 65) s += 1;
  } else {
    if (rsiVal <= 25) s += 3;
    else if (rsiVal <= 30) s += 2;
    else if (rsiVal <= 35) s += 1;
  }
  if (peakCount >= 3) s += 2;
  else if (peakCount >= 2) s += 1;
  if (ratio !== null) {
    if (ratio >= 0.25) s += 2;
    else if (ratio >= 0.15) s += 1;
  }
  if (h4window <= 1) s += 1; // H0 o H1 — no tarde en la ventana
  return s;
}

function stats(trades) {
  if (!trades.length) return null;
  const n = trades.length;
  const wins = trades.filter(t=>t.pnl > 0).length;
  const totalPnl = trades.reduce((a,t)=>a+t.pnl, 0);
  const totalPnlLev = trades.reduce((a,t)=>a+t.pnlLev, 0);
  const slN = trades.filter(t=>t.outcome==='SL').length;
  const tp1N = trades.filter(t=>t.outcome==='TP1').length;
  const tp2N = trades.filter(t=>t.outcome==='TP2').length;
  const toN  = trades.filter(t=>t.outcome==='TIMEOUT').length;
  const avgMae = trades.reduce((a,t)=>a+t.mae,0)/n;
  const avgMfe = trades.reduce((a,t)=>a+t.mfe,0)/n;
  const avgPnl = totalPnl/n;
  return { n, wins, wr:wins/n*100, avgPnl, totalPnl, totalPnlLev, avgMae, avgMfe,
           slN, tp1N, tp2N, toN };
}

function row(label, s, indent='') {
  if (!s || s.n < 5) { console.log(`${indent}${label}: N<5`); return; }
  const slPct = (s.slN/s.n*100).toFixed(0);
  console.log(
    `${indent}${label.padEnd(36)} N=${String(s.n).padStart(4)}` +
    `  WR=${s.wr.toFixed(1).padStart(5)}%` +
    `  avgPnL=${s.avgPnl.toFixed(3).padStart(7)}%` +
    `  7x avg=${(s.avgPnl*LEVERAGE).toFixed(2).padStart(6)}%` +
    `  SL=${slPct.padStart(2)}%` +
    `  MAE=${s.avgMae.toFixed(2)}%  MFE=${s.avgMfe.toFixed(2)}%` +
    `  [SL=${s.slN} TP1=${s.tp1N} TP2=${s.tp2N} TO=${s.toN}]`
  );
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

  const map4h  = buildS1Full(bars4h);
  const map1h  = buildS1Full(bars1h);
  const atr4h  = calcATR(bars4h);
  const closes15m = bars15m.map(b => +b[4]);
  const rsi15m = calcRsi(closes15m);

  // Mapa ts4h → ATR
  const atrMap = new Map();
  bars4h.forEach((b,i) => { if(atr4h[i] !== null) atrMap.set(+b[0], atr4h[i]); });

  function getATR4h(ts) {
    const slot = Math.floor(ts/SLOT_4H)*SLOT_4H;
    let best=null, bt=-Infinity;
    for (const [t,v] of atrMap) if (t<=slot && t>bt) { bt=t; best=v; }
    if (best === null) throw new Error(`Sin ATR 4h para ts=${new Date(ts).toISOString()}`);
    return best;
  }

  const LOOKBACK = 40;
  const trades = [];
  let skipped = 0;

  for (let i=LOOKBACK+1; i<bars15m.length-10; i++) {
    if (rsi15m[i] === null || rsi15m[i-1] === null || rsi15m[i+1] === null) continue;

    const ts = +bars15m[i][0];

    let ctx4h, ctx1h;
    try {
      ctx4h = get4h(ts, map4h);
      ctx1h = get1h(ts, map1h);
    } catch(e) {
      skipped++; continue; // período de warmup — esperado al inicio
    }

    const { s1: s4, macdHist: hist4h } = ctx4h;
    const { s1: s1h, rsi: rsi1h } = ctx1h;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i-1];
    const rNext = rsi15m[i+1];
    const isLocalMax = rNow > rPrev && rNow > rNext;
    const isLocalMin = rNow < rPrev && rNow < rNext;

    // Determinar dirección del setup
    let direction = null;
    if ((s4==='BEAR'||s4==='NEUTRAL') && s1h==='BULL' && rNow>60 && isLocalMax) direction='SHORT';
    else if ((s4==='BULL'||s4==='NEUTRAL') && s1h==='BEAR' && rNow<40 && isLocalMin) direction='LONG';
    if (!direction) continue;

    const entryPrice = +bars15m[i][4];
    const extremeHigh = +bars15m[i][2]; // para SHORT SL
    const extremeLow  = +bars15m[i][3]; // para LONG SL

    let atr4;
    try { atr4 = getATR4h(ts); } catch(e) { skipped++; continue; }

    // SL/TP dinámico basado en ATR 4h
    let sl, tp1, tp2;
    if (direction === 'SHORT') {
      sl  = extremeHigh + atr4 * 0.4;
      tp1 = entryPrice  - atr4 * 0.6;
      tp2 = entryPrice  - atr4 * 1.2;
    } else {
      sl  = extremeLow  - atr4 * 0.4;
      tp1 = entryPrice  + atr4 * 0.6;
      tp2 = entryPrice  + atr4 * 1.2;
    }

    // Validar que SL y TP son coherentes
    if (direction==='SHORT' && (sl<=entryPrice || tp1>=entryPrice)) { skipped++; continue; }
    if (direction==='LONG'  && (sl>=entryPrice || tp1<=entryPrice)) { skipped++; continue; }

    // IC Score 4h (magnitud del MACD hist normalizado por precio)
    const icScore4h = hist4h / entryPrice * 100; // en % del precio

    // Hora dentro de la ventana 4h
    const h4win = hourIn4hWindow(ts);

    // Swing desde trough (SHORT) o peak (LONG)
    let peakCount=0, priceRsiRatio=null, rsiSwing=null, troughRsi=null;
    if (direction === 'SHORT') {
      let troughIdx=-1, trRsi=Infinity;
      for (let j=i-1; j>=Math.max(0,i-LOOKBACK); j--) {
        if (rsi15m[j]!==null && rsi15m[j]<45 && rsi15m[j]<trRsi) { trRsi=rsi15m[j]; troughIdx=j; }
      }
      troughRsi = trRsi < Infinity ? trRsi : null;
      if (troughIdx !== -1) {
        rsiSwing = rNow - trRsi;
        const priceSwingPct = (entryPrice - +bars15m[troughIdx][4]) / +bars15m[troughIdx][4] * 100;
        priceRsiRatio = rsiSwing===0 ? 0 : priceSwingPct / rsiSwing;
        for (let j=troughIdx+1; j<i; j++) {
          if (rsi15m[j]!==null && rsi15m[j]>55 && rsi15m[j]>rsi15m[j-1] && rsi15m[j]>rsi15m[j+1]) peakCount++;
        }
      }
    } else {
      let peakIdx=-1, pkRsi=-Infinity;
      for (let j=i-1; j>=Math.max(0,i-LOOKBACK); j--) {
        if (rsi15m[j]!==null && rsi15m[j]>55 && rsi15m[j]>pkRsi) { pkRsi=rsi15m[j]; peakIdx=j; }
      }
      if (peakIdx !== -1) {
        rsiSwing = pkRsi - rNow; // cuánto cayó el RSI desde el pico
        const priceSwingPct = (+bars15m[peakIdx][4] - entryPrice) / entryPrice * 100;
        priceRsiRatio = rsiSwing===0 ? 0 : priceSwingPct / rsiSwing;
        for (let j=peakIdx+1; j<i; j++) {
          if (rsi15m[j]!==null && rsi15m[j]<45 && rsi15m[j]<rsi15m[j-1] && rsi15m[j]<rsi15m[j+1]) peakCount++;
        }
      }
    }

    // Setup origin: ¿vino de OS (1h RSI <35) o OB (1h RSI >65)?
    const origin = direction==='SHORT'
      ? (rsi1h !== null && rsi1h < 35 ? 'FROM_OS' : rsi1h !== null && rsi1h > 65 ? 'FROM_OB' : 'NEUTRAL_1H')
      : (rsi1h !== null && rsi1h > 65 ? 'FROM_OB' : rsi1h !== null && rsi1h < 35 ? 'FROM_OS' : 'NEUTRAL_1H');

    const score = signalScore(rNow, peakCount, priceRsiRatio, h4win, direction);
    const slDistPct = Math.abs(sl - entryPrice) / entryPrice * 100;
    const tp1DistPct = Math.abs(tp1 - entryPrice) / entryPrice * 100;
    const rrRatio = tp1DistPct / slDistPct;

    const result = simulateTrade(bars15m, i, entryPrice, sl, tp1, tp2, direction, 8);

    trades.push({
      ts, direction, rNow, entryPrice, sl, tp1, tp2,
      slDistPct, tp1DistPct, rrRatio,
      icScore4h, h4win,
      peakCount, priceRsiRatio, rsiSwing, troughRsi,
      origin, score,
      pnl: result.pnl,
      pnlLev: result.pnl * LEVERAGE,
      outcome: result.outcome,
      mae: result.mae,
      mfe: result.mfe,
      bars: result.bars,
    });
  }

  const shorts = trades.filter(t=>t.direction==='SHORT');
  const longs  = trades.filter(t=>t.direction==='LONG');

  console.log(`\nSkipped (warmup/datos faltantes): ${skipped}`);

  // ══════════════════════════════════════════════════════════════════════
  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(` IC Matrix E2E v2 — OPUSDT | SL/TP dinámico ATR4h | Leverage ${LEVERAGE}x`);
  console.log('══════════════════════════════════════════════════════════════════════');
  row('TOTAL SEÑALES', stats(trades));
  row('  SHORT (4h BEAR+NEUTRAL, 1h BULL, M1)', stats(shorts), '  ');
  row('  LONG  (4h BULL+NEUTRAL, 1h BEAR, L1)', stats(longs),  '  ');

  // ── SL/TP context ─────────────────────────────────────────────────
  if (shorts.length) {
    const avgSL = shorts.reduce((a,t)=>a+t.slDistPct,0)/shorts.length;
    const avgTP1 = shorts.reduce((a,t)=>a+t.tp1DistPct,0)/shorts.length;
    const avgRR  = shorts.reduce((a,t)=>a+t.rrRatio,0)/shorts.length;
    console.log(`\n  SHORT — SL promedio: ${avgSL.toFixed(2)}%  TP1 promedio: ${avgTP1.toFixed(2)}%  R:R promedio: 1:${avgRR.toFixed(2)}`);
  }
  if (longs.length) {
    const avgSL = longs.reduce((a,t)=>a+t.slDistPct,0)/longs.length;
    const avgTP1 = longs.reduce((a,t)=>a+t.tp1DistPct,0)/longs.length;
    const avgRR  = longs.reduce((a,t)=>a+t.rrRatio,0)/longs.length;
    console.log(`  LONG  — SL promedio: ${avgSL.toFixed(2)}%  TP1 promedio: ${avgTP1.toFixed(2)}%  R:R promedio: 1:${avgRR.toFixed(2)}`);
  }

  // ══════════════════════════════════════════════════════════════════════
  console.log('\n── Por RSI del pico/trough (Capa 3: intensidad de la señal 15m)');
  console.log('   SHORT: RSI altura del pico | LONG: RSI profundidad del trough');

  const rsiZonesShort = [
    { label:'SHORT RSI 60–65', fn:t=>t.direction==='SHORT'&&t.rNow>=60&&t.rNow<65 },
    { label:'SHORT RSI 65–70', fn:t=>t.direction==='SHORT'&&t.rNow>=65&&t.rNow<70 },
    { label:'SHORT RSI 70–75', fn:t=>t.direction==='SHORT'&&t.rNow>=70&&t.rNow<75 },
    { label:'SHORT RSI 75+',   fn:t=>t.direction==='SHORT'&&t.rNow>=75 },
  ];
  const rsiZonesLong = [
    { label:'LONG RSI 35–40',  fn:t=>t.direction==='LONG'&&t.rNow>35&&t.rNow<=40 },
    { label:'LONG RSI 30–35',  fn:t=>t.direction==='LONG'&&t.rNow>30&&t.rNow<=35 },
    { label:'LONG RSI 25–30',  fn:t=>t.direction==='LONG'&&t.rNow>25&&t.rNow<=30 },
    { label:'LONG RSI <=25',   fn:t=>t.direction==='LONG'&&t.rNow<=25 },
  ];
  [...rsiZonesShort, ...rsiZonesLong].forEach(z => row(z.label, stats(trades.filter(z.fn)), '  '));

  // ══════════════════════════════════════════════════════════════════════
  console.log('\n── Por hora en ventana 4h (H0=primera, H3=última)');
  [0,1,2,3].forEach(h => {
    row(`H${h} SHORT`, stats(shorts.filter(t=>t.h4win===h)), '  ');
    row(`H${h} LONG`,  stats(longs.filter(t=>t.h4win===h)),  '  ');
  });

  // ══════════════════════════════════════════════════════════════════════
  console.log('\n── Por IC Score 4h (magnitud MACD hist — proxy de fuerza de señal macro)');
  console.log('   SHORT: icScore más negativo = tendencia bajista más fuerte');
  console.log('   LONG:  icScore más positivo = tendencia alcista más fuerte');
  const icBuckets = [
    { label:'SHORT IC muy fuerte (< -0.3%)', fn:t=>t.direction==='SHORT'&&t.icScore4h < -0.3 },
    { label:'SHORT IC fuerte (-0.3 a -0.1%)',fn:t=>t.direction==='SHORT'&&t.icScore4h>=-0.3&&t.icScore4h<-0.1 },
    { label:'SHORT IC moderado (-0.1 a 0%)', fn:t=>t.direction==='SHORT'&&t.icScore4h>=-0.1&&t.icScore4h<0 },
    { label:'SHORT IC neutro (>=0%)',         fn:t=>t.direction==='SHORT'&&t.icScore4h>=0 },
    { label:'LONG IC muy fuerte (> +0.3%)',  fn:t=>t.direction==='LONG'&&t.icScore4h > 0.3 },
    { label:'LONG IC fuerte (+0.1 a +0.3%)', fn:t=>t.direction==='LONG'&&t.icScore4h>=0.1&&t.icScore4h<=0.3 },
    { label:'LONG IC moderado (0 a +0.1%)',  fn:t=>t.direction==='LONG'&&t.icScore4h>=0&&t.icScore4h<0.1 },
    { label:'LONG IC neutro (<=0%)',          fn:t=>t.direction==='LONG'&&t.icScore4h<=0 },
  ];
  icBuckets.forEach(b => row(b.label, stats(trades.filter(b.fn)), '  '));

  // ══════════════════════════════════════════════════════════════════════
  console.log('\n── Por setup origin (¿el 1h vino de OS/OB?)');
  ['SHORT','LONG'].forEach(dir => {
    ['FROM_OS','FROM_OB','NEUTRAL_1H'].forEach(orig => {
      row(`${dir} ${orig}`, stats(trades.filter(t=>t.direction===dir&&t.origin===orig)), '  ');
    });
  });

  // ══════════════════════════════════════════════════════════════════════
  console.log('\n── Por signal score en el momento de entrada (predictor compuesto)');
  console.log('   Score = RSI height/depth(0-3) + peakCount(0-2) + ratio(0-2) + H0/H1(0-1)');
  [
    { label:'Score 0–1 (débil)',    fn:t=>t.score<=1 },
    { label:'Score 2–3 (moderado)', fn:t=>t.score>=2&&t.score<=3 },
    { label:'Score 4–5 (bueno)',    fn:t=>t.score>=4&&t.score<=5 },
    { label:'Score 6–8 (fuerte)',   fn:t=>t.score>=6 },
  ].forEach(b => {
    row(`  ${b.label} — SHORT`, stats(shorts.filter(b.fn)), '  ');
    row(`  ${b.label} — LONG`,  stats(longs.filter(b.fn)),  '  ');
  });

  // ══════════════════════════════════════════════════════════════════════
  console.log('\n── MAE distribution — ¿cuánto va en contra antes de revertir?');
  const showMAE = (label, t) => {
    if (!t.length) return;
    const thresholds = [0.3, 0.5, 0.8, 1.2, 2.0];
    const parts = thresholds.map(th => `≤${th}%: ${(t.filter(x=>x.mae<=th).length/t.length*100).toFixed(0)}%`);
    const avgM = t.reduce((a,x)=>a+x.mae,0)/t.length;
    const avgF = t.reduce((a,x)=>a+x.mfe,0)/t.length;
    console.log(`  ${label}: ${parts.join(' | ')}  MAE avg=${avgM.toFixed(2)}% MFE avg=${avgF.toFixed(2)}%`);
  };
  showMAE('SHORT', shorts);
  showMAE('LONG',  longs);

  // ══════════════════════════════════════════════════════════════════════
  console.log('\n── PnL acumulado sin leverage y con 7x');
  const showPnL = (label, t) => {
    if (!t.length) return;
    const raw = t.reduce((a,x)=>a+x.pnl,0);
    const lev = t.reduce((a,x)=>a+x.pnlLev,0);
    console.log(`  ${label.padEnd(20)}: ${raw.toFixed(1).padStart(8)}% raw | ${lev.toFixed(1).padStart(9)}% 7x  (N=${t.length})`);
  };
  showPnL('TOTAL', trades);
  showPnL('SHORT', shorts);
  showPnL('LONG',  longs);
  rsiZonesShort.forEach(z => showPnL(z.label, trades.filter(z.fn)));
  rsiZonesLong.forEach(z  => showPnL(z.label, trades.filter(z.fn)));

  // ══════════════════════════════════════════════════════════════════════
  console.log('\n── Mejores combinaciones (RSI + IC Score + Hour)');
  const bestCombos = [
    { label:'SHORT RSI>=70 + H0/H1',          fn:t=>t.direction==='SHORT'&&t.rNow>=70&&t.h4win<=1 },
    { label:'SHORT RSI>=65 + IC<-0.1%',        fn:t=>t.direction==='SHORT'&&t.rNow>=65&&t.icScore4h<-0.1 },
    { label:'SHORT RSI>=70 + score>=4',         fn:t=>t.direction==='SHORT'&&t.rNow>=70&&t.score>=4 },
    { label:'SHORT RSI>=65 + peakCount>=2',     fn:t=>t.direction==='SHORT'&&t.rNow>=65&&t.peakCount>=2 },
    { label:'LONG RSI<=30 + H0/H1',            fn:t=>t.direction==='LONG'&&t.rNow<=30&&t.h4win<=1 },
    { label:'LONG RSI<=35 + IC>+0.1%',         fn:t=>t.direction==='LONG'&&t.rNow<=35&&t.icScore4h>0.1 },
    { label:'LONG RSI<=30 + score>=4',          fn:t=>t.direction==='LONG'&&t.rNow<=30&&t.score>=4 },
  ];
  bestCombos.forEach(b => row(b.label, stats(trades.filter(b.fn)), '  '));
}

main().catch(e => { console.error('ERROR:', e.message, e.stack); process.exit(1); });
