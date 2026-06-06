'use strict';
// Capa 3 — Calidad del pico M1 en 15m (OPUSDT)
// Candidatos a validar por separado y en combinaciones:
//   A: Divergencia precio/RSI en 15m (precio >= peak previo, RSI < peak previo)
//   B: CLV bearish en la vela del pico (close en tercio inferior del rango)
//   C: Volumen relativo elevado en el pico (vol > avg14)
//
// Metodología:
//   1. Para cada vela 15m dentro de ventana Capa 0 activa (4h BEAR+NEUTRAL)
//      Y Capa 1 activa (S1_1h = BULL o NEUTRAL)
//   2. Detectar picos M1: RSI 15m > 60 + local max (subía, ahora cede)
//   3. En cada pico: calcular A, B, C
//   4. Retorno en próximas 4 velas 15m (= 1h) → WR + IC por filtro y combinación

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

function icCorr(signals, returns) {
  const n = signals.length;
  if (n < 10) return 0;
  const ms = signals.reduce((a,b)=>a+b,0)/n;
  const mr = returns.reduce((a,b)=>a+b,0)/n;
  let cov=0,vs=0,vr=0;
  for (let i=0;i<n;i++) {
    cov+=(signals[i]-ms)*(returns[i]-mr);
    vs+=(signals[i]-ms)**2; vr+=(returns[i]-mr)**2;
  }
  return (vs*vr)===0?0:cov/Math.sqrt(vs*vr);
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

  // RSI 15m sobre los cierres
  const closes15m = bars15m.map(b => +b[4]);
  const rsi15m    = calcRsi(closes15m);

  // Helpers de tiempo
  const SLOT_4H = 4*3600*1000;
  const SLOT_1H =   3600*1000;
  const SLOT_15M =   900*1000;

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

  // Construir índice de vol promedio 14 velas 15m
  // volAvg[i] = promedio de vol[i-14..i-1]
  const vols = bars15m.map(b => +b[5]);
  const volAvg = vols.map((_,i) => {
    if (i<14) return vols[i];
    const slice = vols.slice(i-14,i);
    return slice.reduce((a,b)=>a+b,0)/slice.length;
  });

  // Detectar picos M1 en 15m dentro de ventanas válidas Capa 0 + Capa 1
  const peaks = [];

  for (let i=20; i<bars15m.length-5; i++) {
    const ts = +bars15m[i][0];

    // Capa 0: 4h BEAR o NEUTRAL
    const s4 = getS1_4h(ts);
    if (s4 !== 'BEAR' && s4 !== 'NEUTRAL') continue;

    // Capa 1: S1_1h = BULL o NEUTRAL (NOT BEAR — basado en hallazgo de Capa 1)
    const s1 = getS1_1h(ts);
    if (s1 === 'BEAR') continue;

    // Detectar pico M1: RSI 15m > 60 + local max (era creciente, ahora cae)
    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i-1];
    const rNext = rsi15m[i+1];
    if (rNow < 60) continue;
    if (!(rNow > rPrev && rNow > rNext)) continue; // no es local max

    // Retorno próximas 4 velas 15m (=1h) — SHORT gana si precio baja
    const entryClose = +bars15m[i][4];
    const exitClose  = +bars15m[i+4][4];
    const ret = (exitClose - entryClose) / entryClose; // negativo = ganamos en SHORT
    const win = ret < 0;

    // ── CANDIDATO A: Divergencia precio/RSI ──────────────────────────────────
    // Buscar pico RSI previo en las últimas 20 velas 15m (dentro de la sesión)
    let prevPeakRsi = -Infinity, prevPeakPrice = -Infinity;
    for (let j=i-1; j>=Math.max(0,i-20); j--) {
      if (rsi15m[j] > 55 && rsi15m[j] > rsi15m[j-1] && rsi15m[j] > rsi15m[j+1]) {
        prevPeakRsi   = rsi15m[j];
        prevPeakPrice = +bars15m[j][4];
        break;
      }
    }
    // Divergencia bearish: precio actual >= precio peak previo Y RSI actual < RSI peak previo
    const A = prevPeakRsi > 0
      ? (entryClose >= prevPeakPrice * 0.998 && rNow < prevPeakRsi)
      : false;

    // ── CANDIDATO B: CLV bearish en la vela del pico ─────────────────────────
    const high = +bars15m[i][2];
    const low  = +bars15m[i][3];
    const clv  = high === low ? 0 : ((entryClose - low) / (high - low)) * 2 - 1;
    // CLV < 0 → cierra en mitad inferior = bearish en el peak
    const B = clv < 0;

    // ── CANDIDATO C: Volumen relativo elevado en el pico ─────────────────────
    const vol = vols[i];
    const C = vol > volAvg[i] * 1.1; // >10% sobre el promedio de 14 velas

    peaks.push({ ts, rNow, ret, win, A, B, C, s4, s1, clv });
  }

  console.log(`\nPicos M1 detectados (Capa 0+1 activas): ${peaks.length}\n`);

  // ── ANÁLISIS: IC y WR para cada filtro y combinación ────────────────────────
  const combos = [
    { name: 'Sin filtro (base)',  fn: () => true },
    { name: 'A solo (divergencia P/RSI)', fn: p => p.A },
    { name: 'B solo (CLV bearish)',       fn: p => p.B },
    { name: 'C solo (vol elevado)',       fn: p => p.C },
    { name: 'A + B',                      fn: p => p.A && p.B },
    { name: 'A + C',                      fn: p => p.A && p.C },
    { name: 'B + C',                      fn: p => p.B && p.C },
    { name: 'A + B + C (todos)',          fn: p => p.A && p.B && p.C },
  ];

  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(' CAPA 3 — Calidad del pico M1 en 15m (OPUSDT, dentro Capa 0+1)');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(` ${'Filtro'.padEnd(30)} |   N  |  WR%  |  IC    | ΔWR vs base | ΔIC vs base`);
  console.log('─'.repeat(80));

  const base = peaks;
  const baseWR = base.filter(p=>p.win).length / base.length * 100;
  const baseIC = icCorr(base.map(()=>1), base.map(p => -p.ret));

  for (const combo of combos) {
    const obs = peaks.filter(combo.fn);
    if (obs.length < 5) {
      console.log(` ${combo.name.padEnd(30)} | N<5 — insuficiente`);
      continue;
    }
    const wr = obs.filter(p=>p.win).length / obs.length * 100;
    const ic = icCorr(obs.map(()=>1), obs.map(p => -p.ret));
    const dwr = wr - baseWR;
    const dic = ic - baseIC;
    const sign = s => s >= 0 ? '+' : '';
    console.log(` ${combo.name.padEnd(30)} | ${String(obs.length).padStart(4)} | ${wr.toFixed(1).padStart(5)}% | ${ic.toFixed(3).padStart(6)} | ${(sign(dwr)+dwr.toFixed(1)+'pp').padStart(10)} | ${sign(dic)+dic.toFixed(3)}`);
  }

  // ── ANÁLISIS POR FUERZA DEL PICO (rsi del peak) ──────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' RSI del pico M1 → calidad intrínseca');
  console.log('══════════════════════════════════════════════════════════════════════');
  const rsiZones = [
    { label: 'RSI 60-65', fn: p => p.rNow>=60 && p.rNow<65 },
    { label: 'RSI 65-70', fn: p => p.rNow>=65 && p.rNow<70 },
    { label: 'RSI 70-75', fn: p => p.rNow>=70 && p.rNow<75 },
    { label: 'RSI 75+',   fn: p => p.rNow>=75 },
  ];
  for (const z of rsiZones) {
    const obs = peaks.filter(z.fn);
    if (obs.length < 5) continue;
    const wr = obs.filter(p=>p.win).length / obs.length * 100;
    const ic = icCorr(obs.map(()=>1), obs.map(p => -p.ret));
    console.log(` ${z.label.padEnd(12)} N=${String(obs.length).padStart(4)}  WR=${wr.toFixed(1).padStart(5)}%  IC=${ic.toFixed(3)}`);
  }

  // ── ANÁLISIS COMBINADO: RSI del pico + Candidato A ───────────────────────
  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' RSI del pico + Divergencia A — ¿se potencian?');
  console.log('══════════════════════════════════════════════════════════════════════');
  for (const z of rsiZones) {
    const obs = peaks.filter(p => z.fn(p) && p.A);
    if (obs.length < 5) continue;
    const wr = obs.filter(p=>p.win).length / obs.length * 100;
    const ic = icCorr(obs.map(()=>1), obs.map(p => -p.ret));
    console.log(` ${z.label} + A  N=${String(obs.length).padStart(4)}  WR=${wr.toFixed(1).padStart(5)}%  IC=${ic.toFixed(3)}`);
  }

  // ── RESUMEN EJECUTIVO ────────────────────────────────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' RESUMEN — ¿Qué filtro de Capa 3 aporta más IC?');
  console.log('══════════════════════════════════════════════════════════════════════');

  // Ordenar por IC
  const results = combos.map(combo => {
    const obs = peaks.filter(combo.fn);
    if (obs.length < 5) return null;
    const wr = obs.filter(p=>p.win).length / obs.length * 100;
    const ic = icCorr(obs.map(()=>1), obs.map(p => -p.ret));
    return { name: combo.name, n: obs.length, wr, ic };
  }).filter(Boolean).sort((a,b) => b.ic - a.ic);

  results.forEach((r, i) => {
    const mark = i===0 ? ' ← MEJOR' : '';
    console.log(` #${i+1} ${r.name.padEnd(30)} N=${r.n} WR=${r.wr.toFixed(1)}% IC=${r.ic.toFixed(3)}${mark}`);
  });
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
