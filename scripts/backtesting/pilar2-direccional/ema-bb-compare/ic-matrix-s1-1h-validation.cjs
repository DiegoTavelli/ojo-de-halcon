'use strict';
// Test: S1_1h como validador de Capa 1
// Pregunta 1: WR cuando S1_1h=BEAR vs NEUTRAL/BULL dentro de ventana 4h BEAR+NEUTRAL
// Pregunta 2: IC Score 4h → distribución de estados S1_1h dentro de la ventana
// Pregunta 3: "stale 1h signal" — entradas en últimos N minutos de vela 1h que está por virar

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const START = new Date('2021-01-01').getTime();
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
  const bars = [];
  let cur = start;
  while (cur < end) {
    const batch = await fetchKlines(symbol, interval, cur, end, 1000);
    if (!Array.isArray(batch) || batch.length === 0) break;
    bars.push(...batch);
    cur = +batch[batch.length - 1][0] + 1;
    if (batch.length < 1000) break;
  }
  return bars;
}

function ema(arr, p) {
  const k = 2 / (p + 1), out = [...arr];
  for (let i = 1; i < arr.length; i++) out[i] = arr[i] * k + out[i-1] * (1 - k);
  return out;
}

// S1 logic: misma fórmula que la matriz 4h pero aplicada a barras de cualquier TF
// BEAR = EMA13 slope bajando AND MACD histogram bajando
// BULL = EMA13 slope subiendo AND MACD histogram subiendo
// NEUTRAL = cualquier otra combinación
function buildS1Map(bars) {
  const c = bars.map(b => +b[4]);
  const e13 = ema(c, 13);
  const ml  = ema(c, 12).map((v, i) => v - ema(c, 26)[i]);
  const sig = ema(ml, 9);
  const hist = ml.map((v, i) => v - sig[i]);
  const map = new Map();
  bars.forEach((b, i) => {
    if (i < 30) { map.set(+b[0], 'NEUTRAL'); return; }
    const bull = e13[i] > e13[i-1] && hist[i] > hist[i-1];
    const bear = e13[i] < e13[i-1] && hist[i] < hist[i-1];
    map.set(+b[0], bull ? 'BULL' : bear ? 'BEAR' : 'NEUTRAL');
  });
  return { map, hist, e13 };
}

// IC del cierre 4h: retorno del activo en las próximas 4h
function ic(signal, returns) {
  if (returns.length < 3) return 0;
  const n = returns.length;
  const ms = signal.reduce((a, b) => a + b, 0) / n;
  const mr = returns.reduce((a, b) => a + b, 0) / n;
  let cov = 0, vs = 0, vr = 0;
  for (let i = 0; i < n; i++) {
    cov += (signal[i] - ms) * (returns[i] - mr);
    vs  += (signal[i] - ms) ** 2;
    vr  += (returns[i] - mr) ** 2;
  }
  return (vs * vr) === 0 ? 0 : cov / Math.sqrt(vs * vr);
}

async function main() {
  const SYM = 'OPUSDT';
  process.stdout.write(`Fetching ${SYM} 4h...`);
  const bars4h = await fetchAll(SYM, '4h', START, END);
  process.stdout.write(` ${bars4h.length} velas\n`);

  process.stdout.write(`Fetching ${SYM} 1h...`);
  const bars1h = await fetchAll(SYM, '1h', START, END);
  process.stdout.write(` ${bars1h.length} velas\n`);

  // Construir S1 en ambos TF
  const { map: s1_4h_map, hist: hist4h, e13: e13_4h } = buildS1Map(bars4h);
  const { map: s1_1h_map } = buildS1Map(bars1h);

  // Indexar 1h por timestamp para lookup rápido
  const bars1hByTs = new Map(bars1h.map(b => [+b[0], b]));

  // Para cada cierre 4h BEAR+NEUTRAL, analizar las 4 velas 1h dentro de la ventana
  const observations = [];
  const SLOT_4H = 4 * 3600 * 1000;
  const SLOT_1H = 3600 * 1000;

  for (let i = 30; i < bars4h.length - 1; i++) {
    const b4 = bars4h[i];
    const ts4 = +b4[0];
    const s1_4h = s1_4h_map.get(ts4);
    if (s1_4h !== 'BEAR' && s1_4h !== 'NEUTRAL') continue;

    // Retorno del activo en las próximas 4h (cierre i+1 vs cierre i)
    const ret4h = (+bars4h[i+1][4] - +b4[4]) / +b4[4];

    // IC score proxy: usamos el valor del MACD histogram normalizado como "score"
    // Negativo fuerte → IC alto bearish
    const icScore = hist4h[i]; // raw histogram value

    // Analizar cada vela 1h dentro de la ventana [ts4, ts4+4h)
    for (let h = 0; h < 4; h++) {
      const ts1h = ts4 + h * SLOT_1H;
      const bar1h = bars1hByTs.get(ts1h);
      if (!bar1h) continue;

      const s1_1h = s1_1h_map.get(ts1h) || 'NEUTRAL';
      // Retorno del activo en la siguiente vela 1h
      const nextBar1h = bars1hByTs.get(ts1h + SLOT_1H);
      if (!nextBar1h) continue;
      const ret1h = (+nextBar1h[4] - +bar1h[4]) / +bar1h[4];

      observations.push({
        ts4, ts1h, h,
        s1_4h, s1_1h,
        ret4h, ret1h,
        icScore,
        // Señal SHORT: retorno negativo en 1h = ganamos
        win: ret1h < 0,
      });
    }
  }

  console.log(`\nObservaciones totales: ${observations.length}`);

  // ── ANÁLISIS 1: WR por estado S1_1h ─────────────────────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' ANÁLISIS 1 — WR por estado S1_1h dentro de ventana 4h BEAR+NEUTRAL');
  console.log('══════════════════════════════════════════════════════════════');

  for (const state of ['BEAR', 'NEUTRAL', 'BULL']) {
    const obs = observations.filter(o => o.s1_1h === state);
    if (obs.length < 10) continue;
    const wr = obs.filter(o => o.win).length / obs.length * 100;
    const avgRet = obs.reduce((a, o) => a + o.ret1h, 0) / obs.length * 100;
    const icVal = ic(obs.map(o => o.s1_1h === 'BEAR' ? 1 : o.s1_1h === 'BULL' ? -1 : 0),
                     obs.map(o => -o.ret1h)); // negativo porque SHORT
    console.log(` S1_1h=${state.padEnd(7)} N=${String(obs.length).padStart(5)}  WR=${wr.toFixed(1).padStart(5)}%  avgRet1h=${avgRet.toFixed(3).padStart(7)}%`);
  }

  // ── ANÁLISIS 2: WR por hora dentro de la ventana (H0=primera hora, H3=última) ──
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' ANÁLISIS 2 — WR por hora dentro de la ventana 4h (H0..H3)');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(' Hora | S1_1h=BEAR WR | S1_1h=NEUTRAL WR | S1_1h=BULL WR | N total');
  console.log('─'.repeat(70));

  for (let h = 0; h < 4; h++) {
    const obsH = observations.filter(o => o.h === h);
    const bear  = obsH.filter(o => o.s1_1h === 'BEAR');
    const neut  = obsH.filter(o => o.s1_1h === 'NEUTRAL');
    const bull  = obsH.filter(o => o.s1_1h === 'BULL');
    const wrB = bear.length  > 0 ? (bear.filter(o=>o.win).length/bear.length*100).toFixed(1) : '-';
    const wrN = neut.length  > 0 ? (neut.filter(o=>o.win).length/neut.length*100).toFixed(1) : '-';
    const wrBu = bull.length > 0 ? (bull.filter(o=>o.win).length/bull.length*100).toFixed(1) : '-';
    console.log(` H${h}   | ${wrB.padStart(12)}% | ${wrN.padStart(15)}% | ${wrBu.padStart(13)}% | N=${obsH.length}`);
  }

  // ── ANÁLISIS 3: IC Score 4h → estados S1_1h en la ventana ───────────────────
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' ANÁLISIS 3 — IC Score 4h vs distribución S1_1h dentro de ventana');
  console.log(' (¿Las señales 4h más fuertes tienen más horas S1_1h=BEAR?)');
  console.log('══════════════════════════════════════════════════════════════');

  // Calcular percentiles del icScore
  const scores = observations.filter(o => o.h === 0).map(o => o.icScore).sort((a,b) => a-b);
  const p25 = scores[Math.floor(scores.length * 0.25)];
  const p50 = scores[Math.floor(scores.length * 0.50)];
  const p75 = scores[Math.floor(scores.length * 0.75)];

  console.log(` Percentiles MACD hist 4h: p25=${p25.toFixed(3)} p50=${p50.toFixed(3)} p75=${p75.toFixed(3)}`);
  console.log(` (negativo = bearish, más negativo = señal más fuerte)`);
  console.log('');

  const buckets = [
    { label: 'Muy fuerte (p0-p25)', filter: o => o.icScore <= p25 },
    { label: 'Fuerte (p25-p50)',    filter: o => o.icScore > p25 && o.icScore <= p50 },
    { label: 'Moderado (p50-p75)',  filter: o => o.icScore > p50 && o.icScore <= p75 },
    { label: 'Débil (p75-p100)',    filter: o => o.icScore > p75 },
  ];

  console.log(` Bucket         | %BEAR_1h | %NEUTRAL_1h | %BULL_1h | WR_BEAR | WR_BULL | N`);
  console.log('─'.repeat(80));
  for (const bk of buckets) {
    const obs = observations.filter(bk.filter);
    if (obs.length < 10) continue;
    const bear  = obs.filter(o => o.s1_1h === 'BEAR');
    const neut  = obs.filter(o => o.s1_1h === 'NEUTRAL');
    const bull  = obs.filter(o => o.s1_1h === 'BULL');
    const pBear = (bear.length / obs.length * 100).toFixed(1);
    const pNeut = (neut.length / obs.length * 100).toFixed(1);
    const pBull = (bull.length / obs.length * 100).toFixed(1);
    const wrBear = bear.length > 0 ? (bear.filter(o=>o.win).length/bear.length*100).toFixed(1) : '-';
    const wrBull = bull.length > 0 ? (bull.filter(o=>o.win).length/bull.length*100).toFixed(1) : '-';
    console.log(` ${bk.label.padEnd(23)}| ${pBear.padStart(7)}% | ${pNeut.padStart(10)}% | ${pBull.padStart(7)}% | ${wrBear.padStart(6)}% | ${wrBull.padStart(6)}% | ${obs.length}`);
  }

  // ── ANÁLISIS 4: "Stale signal" — último tramo de vela 1h ────────────────────
  // Simulamos: si el motor entraría en H0..H3, ¿qué S1_1h tendría la PRÓXIMA vela?
  // Si S1_1h actual != S1_1h próxima → el gate está a punto de virar
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' ANÁLISIS 4 — Stale signal: ¿qué % de entradas tienen S1_1h a punto de virar?');
  console.log(' (S1_1h actual != S1_1h próxima vela 1h = señal por cambiar)');
  console.log('══════════════════════════════════════════════════════════════');

  let stale = 0, stable = 0;
  let staleWin = 0, stableWin = 0;

  for (const obs of observations) {
    if (obs.s1_1h !== 'BEAR') continue; // solo cuando Capa 1 dice "abrir"
    const nextTs1h = obs.ts1h + SLOT_1H;
    const nextS1 = s1_1h_map.get(nextTs1h);
    if (!nextS1) continue;
    if (nextS1 !== 'BEAR') {
      stale++;
      if (obs.win) staleWin++;
    } else {
      stable++;
      if (obs.win) stableWin++;
    }
  }

  const staleWR  = stale  > 0 ? (staleWin/stale*100).toFixed(1)   : '-';
  const stableWR = stable > 0 ? (stableWin/stable*100).toFixed(1) : '-';
  const staleTotal = stale + stable;

  console.log(` S1_1h BEAR → próxima vira:   N=${stale}  (${(stale/staleTotal*100).toFixed(1)}%)  WR=${staleWR}%`);
  console.log(` S1_1h BEAR → próxima estable: N=${stable} (${(stable/staleTotal*100).toFixed(1)}%)  WR=${stableWR}%`);
  console.log(` → Delta WR (estable - virando): ${(parseFloat(stableWR||0) - parseFloat(staleWR||0)).toFixed(1)}pp`);

  // ── RESUMEN EJECUTIVO ───────────────────────────────────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' RESUMEN — ¿Qué hubiera pasado hoy con Capa 1?');
  console.log('══════════════════════════════════════════════════════════════');

  const todayTrades = [
    { id: 'PENDLE-4794', ts: new Date('2026-06-04T07:00:00Z').getTime(), rsi1h: 47.51, pnl: -1.71 },
    { id: 'PENDLE-8762', ts: new Date('2026-06-04T08:00:00Z').getTime(), rsi1h: 43.00, pnl: -9.34 },
    { id: 'RUNE-0483',   ts: new Date('2026-06-04T09:00:00Z').getTime(), rsi1h: 27.78, pnl: +11.66 },
    { id: 'NEAR-6836',   ts: new Date('2026-06-04T11:00:00Z').getTime(), rsi1h: 26.31, pnl: -26.44 },
    { id: 'JUP-1515',    ts: new Date('2026-06-04T11:00:00Z').getTime(), rsi1h: 27.67, pnl: -21.03 },
    { id: 'OP-9627',     ts: new Date('2026-06-04T11:00:00Z').getTime(), rsi1h: 27.81, pnl: -23.78 },
    { id: 'AVAX-7894',   ts: new Date('2026-06-04T13:00:00Z').getTime(), rsi1h: 42.45, pnl: -8.38 },
    { id: 'LDO-0434',    ts: new Date('2026-06-04T13:00:00Z').getTime(), rsi1h: 42.45, pnl: -18.12 },
  ];

  // Para cada trade, buscar el S1_1h de la vela 1h más cercana al timestamp de entrada
  console.log('\n Trade          | RSI 1h | S1_1h hoy | PnL real | Veredicto');
  console.log('─'.repeat(65));

  let savedPnl = 0, blockedCount = 0;
  for (const t of todayTrades) {
    // Encontrar la vela 1h del símbolo (usando el mapa de OPUSDT como proxy BTC regime para S1_1h)
    // Nota: aquí usamos OPUSDT como el símbolo, pero S1_1h debería calcularse sobre el propio activo
    // Este análisis es indicativo — el test real requeriría los 1h de cada símbolo
    const slot1h = Math.floor(t.ts / SLOT_1H) * SLOT_1H;
    const s1_1h = s1_1h_map.get(slot1h) || 'N/A';

    // Gate: RSI 1h < 35 como proxy de "trough" (pendiente de reemplazar por S1_1h real)
    const blocked = t.rsi1h < 40;
    const verdict = blocked ? '❌ BLOQUEADO' : '✅ PERMITIDO';
    if (blocked) { savedPnl += t.pnl < 0 ? -t.pnl : 0; blockedCount++; }

    const sign = t.pnl >= 0 ? '+' : '';
    console.log(` ${t.id.padEnd(15)}| ${t.rsi1h.toFixed(1).padStart(5)}  | ${s1_1h.padEnd(9)} | ${(sign+t.pnl.toFixed(2)).padStart(8)} | ${verdict}`);
  }

  console.log('─'.repeat(65));
  console.log(` Trades bloqueados: ${blockedCount}/8  |  PnL salvado (pérdidas): $${savedPnl.toFixed(2)}`);
  console.log(`\n NOTA: S1_1h en columna usa OPUSDT como proxy.`);
  console.log(` El test real requiere 1h de cada símbolo — ver Análisis 1-4 arriba.`);
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
