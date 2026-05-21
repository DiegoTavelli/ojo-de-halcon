'use strict';
// test-ob-live.cjs
// Corre N ticks detectando señales BB + OB ratio en tiempo real.
// No toca el motor — solo observa y loguea.
// Uso: node test-ob-live.cjs [--ticks=20] [--interval=60]

const https = require('https');
const path  = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../build/.env') });

const argv = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace('--', '').split('=');
    return [k, v.join('=')];
  })
);

const MAX_TICKS = parseInt(argv.ticks    || 30);
const INTERVAL  = parseInt(argv.interval || 60) * 1000;
const SYMBOLS   = (argv.symbols || 'SOLUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,LINKUSDT').split(',');
const OB_THRESHOLD = parseFloat(argv.ob || 1.0); // OB < threshold → más vendedores → pasa

// ─── API ──────────────────────────────────────────────────────────────────────
function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      {
        hostname: 'fapi.binance.com',
        path: urlPath,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' },
      },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } });
      }
    ).on('error', reject);
  });
}

function getKlines(symbol, interval, limit) {
  return fetchJSON(`/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
}

function getDepth(symbol) {
  return fetchJSON(`/fapi/v1/depth?symbol=${symbol}&limit=20`).then(d => {
    const bidVol = d.bids.reduce((s, [, q]) => s + parseFloat(q), 0);
    const askVol = d.asks.reduce((s, [, q]) => s + parseFloat(q), 0);
    return askVol > 0 ? parseFloat((bidVol / askVol).toFixed(3)) : 1;
  });
}

// ─── Indicadores ──────────────────────────────────────────────────────────────
function calcBB(values, period, stdMult) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const mean  = slice.reduce((a, b) => a + b, 0) / period;
  const std   = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
  return { upper: mean + stdMult * std, lower: mean - stdMult * std, mean };
}

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return 50;
  let ag = 0, al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= period; al /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

// ─── Snapshot ─────────────────────────────────────────────────────────────────
async function buildSnap(symbol) {
  const [raw15m, ob] = await Promise.all([
    getKlines(symbol, '15m', 120),
    getDepth(symbol),
  ]);

  const closes15 = raw15m.map(k => parseFloat(k[4]));
  const opens15  = raw15m.map(k => parseFloat(k[1]));
  const highs15  = raw15m.map(k => parseFloat(k[2]));
  const lows15   = raw15m.map(k => parseFloat(k[3]));
  const vols15   = raw15m.map(k => parseFloat(k[5]));

  const cur = {
    c: closes15.at(-1), o: opens15.at(-1),
    h: highs15.at(-1),  l: lows15.at(-1),  v: vols15.at(-1),
  };

  const bbFast = calcBB(opens15.slice(0, -1),  4, 4);
  const bbSlow = calcBB(closes15.slice(0, -1), 20, 2);

  const range   = cur.h - cur.l;
  const wickTop = cur.h - Math.max(cur.c, cur.o);
  const wickBot = Math.min(cur.c, cur.o) - cur.l;
  const WICK_MIN = 0.002;

  const bbShort = !!(bbFast && bbSlow
    && cur.h >= bbFast.upper && cur.h >= bbSlow.upper
    && cur.c < cur.o
    && range > 0 && (wickTop / range) >= WICK_MIN);

  const bbLong = !!(bbFast && bbSlow
    && cur.l <= bbFast.lower && cur.l <= bbSlow.lower
    && cur.c > cur.o
    && range > 0 && (wickBot / range) >= WICK_MIN);

  const direction = bbShort ? 'SHORT' : bbLong ? 'LONG' : null;

  const mechaPct = range > 0
    ? (direction === 'SHORT' ? wickTop / range : wickBot / range) * 100
    : 0;

  const avg20vol = vols15.slice(-21, -1).reduce((a, b) => a + b, 0) / 20;
  const volRatio = avg20vol > 0 ? cur.v / avg20vol : 0;

  const rsi15m = calcRSI(closes15);

  return { symbol, direction, price: cur.c, ob, mechaPct, volRatio, rsi15m };
}

// ─── Resultado acumulado ───────────────────────────────────────────────────────
const signals = []; // { ts, symbol, direction, ob, mechaPct, volRatio, passesFilter }

// ─── Tick ─────────────────────────────────────────────────────────────────────
let tickN = 0;

async function tick() {
  tickN++;
  const ts = new Date().toISOString().slice(0, 19).replace('T', ' ');

  const results = await Promise.allSettled(SYMBOLS.map(s => buildSnap(s)));

  const tickLines = [];
  let foundSignal = false;

  for (const res of results) {
    if (res.status === 'rejected') {
      tickLines.push(`  ❌ ERROR: ${res.reason?.message ?? '?'}`);
      continue;
    }
    const s = res.value;

    if (!s.direction) {
      tickLines.push(
        `  ${s.symbol.padEnd(10)} NO_SIG  rsi=${s.rsi15m.toFixed(1).padStart(5)}  ob=${s.ob.toFixed(3)}`
      );
      continue;
    }

    foundSignal = true;
    const passes = s.direction === 'SHORT'
      ? s.ob <= OB_THRESHOLD       // SHORT: queremos más vendedores → OB bajo
      : s.ob >= OB_THRESHOLD;      // LONG:  queremos más compradores → OB alto

    const filterTag = passes ? '✅ PASA' : '🚫 VETA';
    const obTag     = s.ob < 0.9 ? '🔴' : s.ob > 1.1 ? '🟢' : '🟡';

    tickLines.push(
      `  ${s.symbol.padEnd(10)} ${s.direction.padEnd(5)} mecha=${s.mechaPct.toFixed(1).padStart(5)}%` +
      `  vol=${s.volRatio.toFixed(2)}x` +
      `  ob=${obTag}${s.ob.toFixed(3)}` +
      `  ${filterTag} (threshold=${OB_THRESHOLD})`
    );

    signals.push({
      ts, symbol: s.symbol, direction: s.direction,
      ob: s.ob, mechaPct: s.mechaPct, volRatio: s.volRatio,
      passesFilter: passes,
    });
  }

  const header = foundSignal
    ? `\n🔔 TICK ${tickN}/${MAX_TICKS} — ${ts} — SEÑAL BB DETECTADA`
    : `\n⬜ TICK ${tickN}/${MAX_TICKS} — ${ts}`;

  console.log(header);
  tickLines.forEach(l => console.log(l));
}

// ─── Resumen final ─────────────────────────────────────────────────────────────
function printSummary() {
  console.log('\n' + '═'.repeat(70));
  console.log(` RESUMEN — ${signals.length} señales BB detectadas en ${tickN} ticks`);
  console.log('═'.repeat(70));

  if (!signals.length) {
    console.log('  Sin señales BB en este período.');
    return;
  }

  const passan = signals.filter(s => s.passesFilter);
  const vetadas = signals.filter(s => !s.passesFilter);

  console.log(`\n  Pasan filtro OB: ${passan.length} / ${signals.length}`);
  console.log(`  Vetadas:         ${vetadas.length} / ${signals.length}`);

  if (passan.length) {
    console.log('\n  ── Señales que PASARÍAN:');
    passan.forEach(s =>
      console.log(`    ${s.ts}  ${s.symbol} ${s.direction}  ob=${s.ob.toFixed(3)}  mecha=${s.mechaPct.toFixed(1)}%  vol=${s.volRatio.toFixed(2)}x`)
    );
  }

  if (vetadas.length) {
    console.log('\n  ── Señales VETADAS (OB contrario a dirección):');
    vetadas.forEach(s =>
      console.log(`    ${s.ts}  ${s.symbol} ${s.direction}  ob=${s.ob.toFixed(3)}  mecha=${s.mechaPct.toFixed(1)}%  vol=${s.volRatio.toFixed(2)}x`)
    );
  }

  // Distribución OB en señales SHORT
  const shorts = signals.filter(s => s.direction === 'SHORT');
  if (shorts.length) {
    console.log(`\n  ── OB en SHORTs (N=${shorts.length}):`);
    const avgOb = shorts.reduce((s, r) => s + r.ob, 0) / shorts.length;
    const below1 = shorts.filter(s => s.ob < 1.0).length;
    console.log(`    avg ob=${avgOb.toFixed(3)}  ob<1.0=${below1}/${shorts.length} (${(below1/shorts.length*100).toFixed(0)}% más vendedores al entrar SHORT)`);
  }

  console.log('\n' + '═'.repeat(70) + '\n');
}

// ─── Run ──────────────────────────────────────────────────────────────────────
console.log(`[START] test-ob-live  symbols=${SYMBOLS.join(',')}  ticks=${MAX_TICKS}  interval=${INTERVAL/1000}s  ob_threshold=${OB_THRESHOLD}`);
console.log(`        Lógica: SHORT pasa si OB ≤ ${OB_THRESHOLD} (más vendedores) | LONG pasa si OB ≥ ${OB_THRESHOLD}\n`);

(async () => {
  await tick();
  if (MAX_TICKS === 1) { printSummary(); return; }

  let done = 1;
  const iv = setInterval(async () => {
    await tick();
    done++;
    if (done >= MAX_TICKS) {
      clearInterval(iv);
      printSummary();
    }
  }, INTERVAL);
})();
