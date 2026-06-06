'use strict';
// Simulación concreta: BTC Regime Gate en las operaciones del 2026-06-04

const https = require('https');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../../../build/.env') });

const START = new Date('2026-05-20').getTime(); // warmup para MACD
const END   = Date.now();
const KEY   = process.env.BINANCE_API_KEY || '';

function fetchKlines(symbol, interval, start, end, limit=1000) {
  return new Promise((res, rej) => {
    const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${start}&endTime=${end}&limit=${limit}`;
    https.get({ hostname: 'fapi.binance.com', path: url, headers: { 'X-MBX-APIKEY': KEY } },
      r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch(e) { rej(e); } }); }
    ).on('error', rej);
  });
}

function ema(c, p) {
  const k = 2/(p+1), o = [...c];
  for (let i=1; i<c.length; i++) o[i] = c[i]*k + o[i-1]*(1-k);
  return o;
}

function calcRsi(c, p=14) {
  const r = new Array(c.length).fill(50);
  if (c.length <= p) return r;
  let ag=0, al=0;
  for (let i=1; i<=p; i++) { const d=c[i]-c[i-1]; if(d>0) ag+=d; else al-=d; }
  ag/=p; al/=p;
  r[p] = al===0 ? 100 : 100-100/(1+ag/al);
  for (let i=p+1; i<c.length; i++) {
    const d=c[i]-c[i-1];
    ag=(ag*13+Math.max(d,0))/p; al=(al*13+Math.max(-d,0))/p;
    r[i] = al===0 ? 100 : 100-100/(1+ag/al);
  }
  return r;
}

function buildS1Map(bars4h) {
  const c = bars4h.map(b => +b[4]);
  const e13 = ema(c, 13);
  const ml = ema(c,12).map((v,i) => v - ema(c,26)[i]);
  const sig = ema(ml, 9);
  const hist = ml.map((v,i) => v - sig[i]);
  const map = new Map();
  bars4h.forEach((b, i) => {
    if (i < 30) { map.set(+b[0], 'NEUTRAL'); return; }
    const bull = e13[i] > e13[i-1] && hist[i] > hist[i-1];
    const bear = !(e13[i] > e13[i-1]) && !(hist[i] > hist[i-1]);
    map.set(+b[0], bull ? 'BULL' : bear ? 'BEAR' : 'NEUTRAL');
  });
  return map;
}

function getS1AtTime(ts, s1map) {
  const slot = Math.floor(ts / 14400000) * 14400000;
  let best = 'NEUTRAL', bt = -Infinity;
  for (const [t, s] of s1map) if (t <= slot && t > bt) { bt = t; best = s; }
  return best;
}

// También calcular MACD histogram de BTC 1h para un proxy más rápido
function buildMacd1hMap(bars1h) {
  const c = bars1h.map(b => +b[4]);
  const ml = ema(c,12).map((v,i) => v - ema(c,26)[i]);
  const sig = ema(ml, 9);
  const hist = ml.map((v,i) => v - sig[i]);
  // positivo = alcista, negativo = bajista
  return bars1h.map((b, i) => ({ ts: +b[0], hist: hist[i], rising: i > 0 && hist[i] > hist[i-1] }));
}

async function main() {
  process.stdout.write('Fetching BTC 1h...');
  const btc1hRaw = await fetchKlines('BTCUSDT', '1h', START, END);
  process.stdout.write(` ${btc1hRaw.length} velas\n`);

  process.stdout.write('Fetching BTC 4h...');
  const btc4hRaw = await fetchKlines('BTCUSDT', '4h', START, END);
  process.stdout.write(` ${btc4hRaw.length} velas\n`);

  const s1map = buildS1Map(btc4hRaw);
  const btcC  = btc1hRaw.map(b => +b[4]);
  const btcRsi1h = calcRsi(btcC);
  const btcMacd1h = buildMacd1hMap(btc1hRaw);

  // ── BTC 1h por hora el Jun 4 ──────────────────────────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(' BTC 1h — 2026-06-04 — contexto completo');
  console.log('══════════════════════════════════════════════════════════════════════');
  console.log(' UTC | Precio   | RSI1h | MACD1h hist | S1(4h)  | Señal IC Matrix en este cierre');
  console.log('─'.repeat(85));

  const icEntries = {
    4:  ['PENDLE-4794 (re-entry)'],
    8:  ['PENDLE-8762', 'NEAR-6836', 'JUP-1515', 'OP-9627'],
    12: ['AVAX-7894', 'LDO-0434'],
  };

  for (const b of btc1hRaw) {
    const ts = +b[0];
    const dt = new Date(ts);
    if (dt.getUTCFullYear() !== 2026 || dt.getUTCMonth() !== 5 || dt.getUTCDate() !== 4) continue;
    const h = dt.getUTCHours();
    if (h > 15) continue;

    const idx = btc1hRaw.indexOf(b);
    const rsi  = btcRsi1h[idx].toFixed(1);
    const macd = btcMacd1h[idx];
    const s1   = getS1AtTime(ts, s1map);
    const price = (+b[4]).toFixed(0);
    const macdStr = (macd.hist > 0 ? '+' : '') + macd.hist.toFixed(1) + (macd.rising ? '↑' : '↓');
    const trades = icEntries[h] ? ' ← ' + icEntries[h].join(', ') : '';
    const hStr = String(h).padStart(2, '0') + ':00';

    // Highlight entry rows
    const mark = icEntries[h] ? '>>>' : '   ';
    console.log(` ${mark} ${hStr} | $${price.padStart(6)} | ${rsi.padStart(5)} | ${macdStr.padStart(11)} | ${s1.padEnd(7)} |${trades}`);
  }

  // ── SIMULACIÓN FILTRO ─────────────────────────────────────────────────────
  // Datos reales de hoy
  const TRADES = [
    // ts = timestamp del cierre 4h que generó la señal IC
    { id: 'PENDLE-4794', ts: new Date('2026-06-04T04:00:00Z').getTime(), pnl: -1.71 + (-0.57), dir: 'SHORT', note: '2 órdenes (1er entry + retry)' },
    { id: 'PENDLE-8762', ts: new Date('2026-06-04T08:00:00Z').getTime(), pnl: -9.34, dir: 'SHORT', note: '' },
    { id: 'RUNE-0483',   ts: new Date('2026-06-04T04:00:00Z').getTime(), pnl: +11.66, dir: 'SHORT', note: 'GANADOR — TP' },
    { id: 'NEAR-6836',   ts: new Date('2026-06-04T08:00:00Z').getTime(), pnl: -26.44, dir: 'SHORT', note: 'mayor pérdida' },
    { id: 'JUP-1515',    ts: new Date('2026-06-04T08:00:00Z').getTime(), pnl: -21.03, dir: 'SHORT', note: '' },
    { id: 'OP-9627',     ts: new Date('2026-06-04T08:00:00Z').getTime(), pnl: -23.78, dir: 'SHORT', note: '' },
    { id: 'AVAX-7894',   ts: new Date('2026-06-04T12:00:00Z').getTime(), pnl: -8.38, dir: 'SHORT', note: '' },
    { id: 'LDO-0434',    ts: new Date('2026-06-04T12:00:00Z').getTime(), pnl: -18.12, dir: 'SHORT', note: '' },
  ];

  // Definir 3 variantes de filtro para comparar
  const FILTERS = [
    {
      name: 'F1: S1=BULL bloquea (simple)',
      fn: (s1, rsi1h, macdHist, macdRising) => s1 === 'BULL',
    },
    {
      name: 'F2: S1=BULL OR (NEUTRAL + RSI>50)',
      fn: (s1, rsi1h, macdHist, macdRising) => s1 === 'BULL' || (s1 === 'NEUTRAL' && rsi1h > 50),
    },
    {
      name: 'F3: BEAR only (solo entrar si S1=BEAR)',
      fn: (s1, rsi1h, macdHist, macdRising) => s1 !== 'BEAR',
    },
  ];

  console.log('\n\n══════════════════════════════════════════════════════════════════════');
  console.log(' SIMULACIÓN — 3 variantes de filtro BTC Regime Gate');
  console.log('══════════════════════════════════════════════════════════════════════\n');

  for (const filter of FILTERS) {
    console.log(`\n── ${filter.name} ──────────────────────────────────────────────────`);
    console.log(' Trade            | PnL real | S1  | RSI | MACD | Bloqueado? | PnL adj');
    console.log('─'.repeat(78));

    let totalReal = 0, totalAdj = 0, blocked = 0, allowed = 0;

    for (const t of TRADES) {
      const s1  = getS1AtTime(t.ts, s1map);
      const idx = btc1hRaw.findIndex(b => +b[0] === t.ts);
      const rsi = idx >= 0 ? btcRsi1h[idx] : 50;
      const macdEntry = idx >= 0 ? btcMacd1h[idx] : { hist: 0, rising: false };

      const isBlocked = filter.fn(s1, rsi, macdEntry.hist, macdEntry.rising);
      const adjPnl = isBlocked ? 0 : t.pnl;

      totalReal += t.pnl;
      totalAdj  += adjPnl;
      if (isBlocked) blocked++; else allowed++;

      const sign = t.pnl >= 0 ? '+' : '';
      const adjStr = isBlocked ? '  $0 (saved)' : (sign + adjPnl.toFixed(2));
      const blockStr = isBlocked ? 'BLOCK ✓' : 'ALLOW';

      console.log(` ${t.id.padEnd(17)}| ${(sign + t.pnl.toFixed(2)).padStart(8)} | ${s1.padEnd(4)}| ${rsi.toFixed(0).padStart(3)} | ${(macdEntry.hist > 0 ? '+' : '') + macdEntry.hist.toFixed(0).padStart(4)} | ${blockStr.padEnd(10)} | ${adjStr}`);
    }

    console.log('─'.repeat(78));
    const saved = totalAdj - totalReal;
    console.log(` PnL real total: ${totalReal.toFixed(2)}`);
    console.log(` PnL filtrado:   ${totalAdj.toFixed(2)}  (${saved >= 0 ? '+' : ''}${saved.toFixed(2)} salvado)`);
    console.log(` Trades bloqueados: ${blocked}/${TRADES.length}  |  Allowed: ${allowed}`);
    console.log(` RUNE (ganador) bloqueado: ${filter.fn(getS1AtTime(TRADES[2].ts, s1map), btcRsi1h[btc1hRaw.findIndex(b => +b[0] === TRADES[2].ts)] || 50, 0, false) ? 'SÍ ← costo del filtro' : 'NO ← filtro no captura ganadores'}`);
  }

  // ── ANÁLISIS ESPECÍFICO: qué pasó en BTC en la ventana 04h-14h ──────────
  console.log('\n\n══════════════════════════════════════════════════════════════════════');
  console.log(' ANÁLISIS DE LA REVERSIÓN — ¿Cuándo cambió BTC de régimen?');
  console.log('══════════════════════════════════════════════════════════════════════');

  // Mostrar BTC 4h de los últimos 5 cierres
  console.log('\n BTC 4h — últimas 5 velas con S1:');
  const recent4h = btc4hRaw.slice(-10);
  const c4h = btc4hRaw.map(b => +b[4]);
  const e13 = ema(c4h, 13);
  const ml4 = ema(c4h,12).map((v,i) => v - ema(c4h,26)[i]);
  const sig4 = ema(ml4, 9);
  const hist4 = ml4.map((v,i) => v - sig4[i]);

  for (let i = btc4hRaw.length - 8; i < btc4hRaw.length; i++) {
    const b = btc4hRaw[i];
    const ts = +b[0];
    const dt = new Date(ts).toISOString().slice(5, 16);
    const s1 = s1map.get(ts) || 'NEUTRAL';
    const price = (+b[4]).toFixed(0);
    const h = hist4[i].toFixed(2);
    const e = e13[i].toFixed(0);
    const ePrev = e13[i-1].toFixed(0);
    const hDir = hist4[i] > hist4[i-1] ? '↑' : '↓';
    const eDir = e13[i] > e13[i-1] ? '↑' : '↓';
    console.log(`  ${dt} | $${price.padStart(6)} | MACD hist=${h}${hDir} | EMA13=${e}(${eDir}) | S1=${s1}`);
  }
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
