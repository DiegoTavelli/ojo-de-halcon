'use strict';
// Capa 3 "La Lupa" — Tests de swing OS→pico M1 en 15m (OPUSDT)
//
// Test 1 — RSI swing size:      rsi_peak - rsi_trough (desde OS hasta el pico)
// Test 2 — Price/RSI ratio:     (price_swing%) / rsi_swing → divergencia estructural
// Test 3 — Kaufman ER del rally: eficiencia del movimiento precio en el swing
//
// Metodología: mismas ventanas Capa 0+1 que capa3-15m.cjs
// Para cada pico M1, buscar el trough RSI más reciente (<40) en ventana [-40, pico]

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

// Kaufman Efficiency Ratio sobre slice de precios
function kaufmanER(prices) {
  if (prices.length < 2) return 0;
  const net = Math.abs(prices[prices.length-1] - prices[0]);
  let path = 0;
  for (let i=1; i<prices.length; i++) path += Math.abs(prices[i]-prices[i-1]);
  return path === 0 ? 0 : net / path;
}

function bucket(val, edges) {
  for (let i=0; i<edges.length; i++) if (val < edges[i]) return i;
  return edges.length;
}

function printBuckets(label, buckets, edges, peaks) {
  console.log(`\n── ${label}`);
  const labels = edges.map((e,i) => i===0 ? `< ${e}` : `${edges[i-1]}–${e}`).concat([`>= ${edges[edges.length-1]}`]);
  labels.forEach((lbl, bi) => {
    const obs = peaks.filter(p => p._bucket === bi);
    if (obs.length < 5) { if (obs.length) console.log(`  ${lbl.padEnd(14)} N=${obs.length} — insuficiente`); return; }
    const wr = obs.filter(p=>p.win).length / obs.length * 100;
    console.log(`  ${lbl.padEnd(14)} N=${String(obs.length).padStart(4)}  WR=${wr.toFixed(1).padStart(5)}%`);
  });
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

  const LOOKBACK = 40; // velas 15m hacia atrás para buscar el trough del swing

  const peaks = [];

  for (let i=LOOKBACK+1; i<bars15m.length-5; i++) {
    const ts = +bars15m[i][0];

    const s4 = getS1_4h(ts);
    if (s4 !== 'BEAR' && s4 !== 'NEUTRAL') continue;

    const s1 = getS1_1h(ts);
    if (s1 === 'BEAR') continue;

    // M1: RSI > 60 + local max
    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i-1];
    const rNext = rsi15m[i+1];
    if (rNow < 60) continue;
    if (!(rNow > rPrev && rNow > rNext)) continue;

    // Retorno SHORT en próximas 4 velas
    const entryPrice = +bars15m[i][4];
    const exitPrice  = +bars15m[i+4][4];
    const ret = (exitPrice - entryPrice) / entryPrice;
    const win = ret < 0;

    // ── Buscar trough (RSI mínimo en ventana lookback, con RSI < 45) ──────────
    let troughIdx = -1, troughRsi = Infinity;
    for (let j=i-1; j>=Math.max(0,i-LOOKBACK); j--) {
      if (rsi15m[j] < 45 && rsi15m[j] < troughRsi) {
        troughRsi = rsi15m[j]; troughIdx = j;
      }
    }

    // Si no encontramos trough válido (<45), descartar este pico del análisis swing
    if (troughIdx === -1) {
      // igual lo guardamos pero sin métricas swing — solo para base
      peaks.push({ ts, rNow, ret, win, hasSwing: false });
      continue;
    }

    const troughPrice = +bars15m[troughIdx][4];
    const swingBars   = i - troughIdx; // duración del rally en velas

    // TEST 1 — RSI swing size
    const rsiSwing = rNow - troughRsi;

    // TEST 2 — Price/RSI ratio (divergencia estructural)
    const priceSwingPct = (entryPrice - troughPrice) / troughPrice * 100;
    const priceRsiRatio = rsiSwing === 0 ? 0 : priceSwingPct / rsiSwing;

    // TEST 3 — Kaufman ER del rally
    const swingPrices = closes15m.slice(troughIdx, i+1);
    const er = kaufmanER(swingPrices);

    // Cardwell: bars_above_55 (H1 Lupa)
    let barsAbove55 = 0;
    for (let j=troughIdx; j<=i; j++) if (rsi15m[j] > 55) barsAbove55++;

    // Peak count (H2 Lupa): picos RSI > 55 en la ventana del swing
    let peakCount = 0;
    for (let j=troughIdx+1; j<i; j++) {
      if (rsi15m[j] > 55 && rsi15m[j] > rsi15m[j-1] && rsi15m[j] > rsi15m[j+1]) peakCount++;
    }

    peaks.push({ ts, rNow, ret, win, hasSwing: true,
      rsiSwing, priceSwingPct, priceRsiRatio, er, barsAbove55, peakCount, swingBars });
  }

  const withSwing = peaks.filter(p => p.hasSwing);
  const baseWR = peaks.filter(p=>p.win).length / peaks.length * 100;

  console.log(`\nPicos M1 detectados:   ${peaks.length}`);
  console.log(`Con swing válido (<45): ${withSwing.length}  (${(withSwing.length/peaks.length*100).toFixed(0)}%)`);
  console.log(`WR base (todos):        ${baseWR.toFixed(1)}%`);
  console.log(`WR base (con swing):    ${(withSwing.filter(p=>p.win).length/withSwing.length*100).toFixed(1)}%`);

  // ══════════════════════════════════════════════════════════════════
  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(' TEST 1 — RSI Swing Size (rsi_pico - rsi_trough)');
  console.log(' Hipótesis: swing más grande = rally más sobreextendido = mejor SHORT');
  console.log('══════════════════════════════════════════════════════════════════');

  const edges1 = [15, 20, 25, 30];
  withSwing.forEach(p => { p._bucket = bucket(p.rsiSwing, edges1); });
  printBuckets('RSI swing size', null, edges1, withSwing);

  // ══════════════════════════════════════════════════════════════════
  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(' TEST 2 — Price/RSI Ratio (divergencia estructural del swing)');
  console.log(' Hipótesis: ratio bajo (precio subió poco vs RSI) → mejor SHORT');
  console.log('   ratio alto (precio subió mucho vs RSI) → divergencia alcista → peor SHORT');
  console.log('══════════════════════════════════════════════════════════════════');

  const edges2 = [0.08, 0.15, 0.25, 0.40];
  withSwing.forEach(p => { p._bucket = bucket(p.priceRsiRatio, edges2); });
  printBuckets('Price/RSI ratio', null, edges2, withSwing);

  // Separar casos donde precio subió mucho más que RSI (divergencia bearish genuina)
  console.log('\n── Price/RSI ratio extremo (> 0.5) — ¿precio despegó del RSI?');
  const highRatio = withSwing.filter(p => p.priceRsiRatio > 0.5);
  if (highRatio.length >= 5) {
    const wr = highRatio.filter(p=>p.win).length / highRatio.length * 100;
    console.log(`  ratio > 0.5  N=${highRatio.length}  WR=${wr.toFixed(1)}%`);
  }

  // ══════════════════════════════════════════════════════════════════
  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(' TEST 3 — Kaufman Efficiency Ratio del rally');
  console.log(' Hipótesis: ER bajo (rally zigzag ineficiente) → distribución caótica → mejor SHORT');
  console.log('══════════════════════════════════════════════════════════════════');

  const edges3 = [0.25, 0.40, 0.55, 0.70];
  withSwing.forEach(p => { p._bucket = bucket(p.er, edges3); });
  printBuckets('Kaufman ER', null, edges3, withSwing);

  // ══════════════════════════════════════════════════════════════════
  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(' CARDWELL H1 — Bars above 55 (tiempo en techo bajista)');
  console.log(' Hipótesis: más tiempo en techo = distribución sostenida = mejor SHORT');
  console.log('══════════════════════════════════════════════════════════════════');

  const edges4 = [2, 4, 7, 11];
  withSwing.forEach(p => { p._bucket = bucket(p.barsAbove55, edges4); });
  printBuckets('Bars above 55', null, edges4, withSwing);

  // ══════════════════════════════════════════════════════════════════
  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(' CARDWELL H2 — Peak count (intentos previos antes del M1 actual)');
  console.log(' Hipótesis: pico N=2+ = negative reversal de Cardwell = mejor SHORT');
  console.log('══════════════════════════════════════════════════════════════════');

  const edges5 = [1, 2, 3];
  withSwing.forEach(p => { p._bucket = bucket(p.peakCount, edges5); });
  printBuckets('Peak count en el swing', null, edges5, withSwing);

  // ══════════════════════════════════════════════════════════════════
  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(' COMBINACIONES — mejores candidatos cruzados');
  console.log('══════════════════════════════════════════════════════════════════');

  const combos = [
    { name: 'rsiSwing > 20 + ER < 0.4',         fn: p => p.rsiSwing > 20 && p.er < 0.4 },
    { name: 'rsiSwing > 25 + barsAbove55 >= 4',  fn: p => p.rsiSwing > 25 && p.barsAbove55 >= 4 },
    { name: 'peakCount >= 2 + rsiSwing > 20',    fn: p => p.peakCount >= 2 && p.rsiSwing > 20 },
    { name: 'ER < 0.4 + barsAbove55 >= 4',       fn: p => p.er < 0.4 && p.barsAbove55 >= 4 },
    { name: 'peakCount >= 2 + ER < 0.4',         fn: p => p.peakCount >= 2 && p.er < 0.4 },
    { name: 'ratio < 0.15 + rsiSwing > 20',      fn: p => p.priceRsiRatio < 0.15 && p.rsiSwing > 20 },
    { name: 'rsiSwing>25 + peakCount>=2 + ER<0.5', fn: p => p.rsiSwing > 25 && p.peakCount >= 2 && p.er < 0.5 },
  ];

  const baseSwingWR = withSwing.filter(p=>p.win).length / withSwing.length * 100;
  console.log(` ${'Combo'.padEnd(40)} |   N  |  WR%  | ΔWR`);
  console.log('─'.repeat(70));
  for (const c of combos) {
    const obs = withSwing.filter(c.fn);
    if (obs.length < 5) { console.log(` ${c.name.padEnd(40)} | N<5`); continue; }
    const wr = obs.filter(p=>p.win).length / obs.length * 100;
    const dwr = wr - baseSwingWR;
    const sign = dwr >= 0 ? '+' : '';
    console.log(` ${c.name.padEnd(40)} | ${String(obs.length).padStart(4)} | ${wr.toFixed(1).padStart(5)}% | ${sign+dwr.toFixed(1)}pp`);
  }

  // ══════════════════════════════════════════════════════════════════
  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(' RESUMEN EJECUTIVO — ranking por WR de métricas individuales');
  console.log('══════════════════════════════════════════════════════════════════');

  const summaryTests = [
    { name: 'rsiSwing > 25',       obs: withSwing.filter(p=>p.rsiSwing>25) },
    { name: 'rsiSwing > 20',       obs: withSwing.filter(p=>p.rsiSwing>20) },
    { name: 'ER < 0.30',           obs: withSwing.filter(p=>p.er<0.30) },
    { name: 'ER < 0.40',           obs: withSwing.filter(p=>p.er<0.40) },
    { name: 'barsAbove55 >= 4',    obs: withSwing.filter(p=>p.barsAbove55>=4) },
    { name: 'barsAbove55 >= 7',    obs: withSwing.filter(p=>p.barsAbove55>=7) },
    { name: 'peakCount >= 2',      obs: withSwing.filter(p=>p.peakCount>=2) },
    { name: 'peakCount >= 3',      obs: withSwing.filter(p=>p.peakCount>=3) },
    { name: 'ratio < 0.15',        obs: withSwing.filter(p=>p.priceRsiRatio<0.15) },
    { name: 'Sin filtro (base)',    obs: withSwing },
  ];

  summaryTests
    .filter(t => t.obs.length >= 5)
    .map(t => ({ name: t.name, n: t.obs.length, wr: t.obs.filter(p=>p.win).length/t.obs.length*100 }))
    .sort((a,b) => b.wr - a.wr)
    .forEach((t,i) => {
      const dwr = t.wr - baseSwingWR;
      const sign = dwr >= 0 ? '+' : '';
      const mark = i===0 ? ' ← MEJOR' : (t.name === 'Sin filtro (base)' ? ' ← BASE' : '');
      console.log(` #${i+1} ${t.name.padEnd(22)} N=${String(t.n).padStart(4)}  WR=${t.wr.toFixed(1).padStart(5)}%  ΔWR=${sign+dwr.toFixed(1)}pp${mark}`);
    });
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
