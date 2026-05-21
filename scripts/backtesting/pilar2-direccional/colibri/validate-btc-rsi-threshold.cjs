'use strict';
// validate-btc-rsi-threshold.cjs
// ¿Qué threshold de BTC RSI 1h y qué tipo de vela (fresca vs cerrada) optimizan el resultado?
//
// Dimensiones:
//   - Threshold: 55, 57, 59, 61, 63
//   - Candle type: FRESH (incluye vela en curso) vs CLOSED (solo velas cerradas)
//
// Solo SHORT — el veto BTC RSI aplica solo a SHORTs.

const fs    = require('fs');
const path  = require('path');
const https = require('https');
require('dotenv').config({ path: path.resolve(__dirname, '../../../build/.env') });

const PRESSURE_DIR = path.join(__dirname, 'pressure-data');
const SYMBOLS      = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const MARGIN       = 200;
const LEVERAGE     = 10;
const THRESHOLDS   = [55, 57, 59, 61, 63];

function fetchJSON(urlPath) {
  return new Promise((resolve, reject) => {
    https.get(
      { hostname: 'fapi.binance.com', path: urlPath,
        headers: { 'X-MBX-APIKEY': process.env.BINANCE_API_KEY || '' } },
      res => {
        let d = '';
        res.on('data', c => (d += c));
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { reject(e); } });
      }
    ).on('error', reject);
  });
}

// Retorna RSI con vela fresca Y con vela cerrada para el mismo timestamp
async function getBtcRsi1h(timestampMs) {
  const startTime = timestampMs - 32 * 3_600_000;
  const klines = await fetchJSON(
    `/fapi/v1/klines?symbol=BTCUSDT&interval=1h&startTime=${startTime}&limit=34`
  );
  if (klines.length < 16) return null;

  // Velas completamente cerradas antes del timestamp (closeTime < timestamp)
  const closed = klines.filter(k => k[6] < timestampMs);
  if (closed.length < 15) return null;

  const closedPrices = closed.map(k => parseFloat(k[4]));

  // Vela en curso al momento del timestamp (si existe)
  const current = klines.find(k => k[0] <= timestampMs && timestampMs < k[6]);
  const freshPrices = current
    ? [...closedPrices, parseFloat(current[4])]
    : closedPrices;

  return {
    rsiFresh:  calcRSI(freshPrices,  14),
    rsiClosed: calcRSI(closedPrices, 14),
  };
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

function readTrade(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l));
  const open  = lines.find(l => l.type === 'OPEN');
  const close = lines.find(l => l.type === 'CLOSE');
  if (!open || !close) return null;
  const candles = lines.filter(l => l.t !== undefined && l.price !== undefined);
  let openTs = open.ts ?? open.openTs ?? null;
  if (!openTs) {
    const m = path.basename(filePath).match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) openTs = `${m[1]}T12:00:00.000Z`;
  }
  return { symbol: open.symbol, direction: open.direction,
           entryPrice: open.entryPrice, openTs, candles };
}

function simulate(candles, entryPrice, direction) {
  const fav = direction === 'LONG'
    ? p => (p - entryPrice) / entryPrice
    : p => (entryPrice - p) / entryPrice;
  const TP = 0.010, SL = 0.010, LOCK_TRIGGER = 0.008, LOCK_FLOOR = 0.007;
  const PRESSURE_MIN = 0.003, PRESSURE_TH = 5;
  let slFloor = -SL, locked = false;
  for (const c of candles) {
    const m = fav(c.price);
    if (!locked && m >= LOCK_TRIGGER) { locked = true; slFloor = LOCK_FLOOR; }
    if (m <= -SL)                          return { pnlPct: -SL };
    if (locked && m < slFloor)             return { pnlPct: slFloor };
    if (m >= TP)                           return { pnlPct: TP };
    if (m <= -PRESSURE_MIN && c.exitScore >= PRESSURE_TH) return { pnlPct: m };
  }
  const last = candles[candles.length - 1];
  return { pnlPct: last ? fav(last.price) : 0 };
}

function stats(trades) {
  const n   = trades.length;
  const p   = trades.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
  const wr  = n ? (trades.filter(r => r.pnlPct > 0).length / n * 100).toFixed(1) : '-';
  return { n, pnl: p, wr, avg: n ? p / n : 0 };
}

(async () => {
  // Cargar trades SHORT
  const allTrades = [];
  for (const sym of SYMBOLS) {
    const dir = path.join(PRESSURE_DIR, sym);
    if (!fs.existsSync(dir)) continue;
    fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort()
      .forEach(f => {
        const t = readTrade(path.join(dir, f));
        if (t && t.direction === 'SHORT') allTrades.push(t);
      });
  }
  console.log(`[INFO] ${allTrades.length} trades SHORT. Fetcheando BTC RSI 1h (fresca + cerrada)...\n`);

  const BATCH = 10;
  const results = [];
  for (let i = 0; i < allTrades.length; i += BATCH) {
    const batch = allTrades.slice(i, i + BATCH);
    const fetched = await Promise.allSettled(
      batch.map(async t => {
        const tsMs = new Date(t.openTs).getTime();
        const rsi  = await getBtcRsi1h(tsMs);
        if (!rsi) return null;
        const sim  = simulate(t.candles, t.entryPrice, t.direction);
        return { ...t, ...sim, rsiFresh: rsi.rsiFresh, rsiClosed: rsi.rsiClosed };
      })
    );
    for (const r of fetched) if (r.status === 'fulfilled' && r.value) results.push(r.value);
    process.stdout.write(`\r  Procesados ${Math.min(i + BATCH, allTrades.length)}/${allTrades.length}...`);
    if (i + BATCH < allTrades.length) await new Promise(r => setTimeout(r, 200));
  }
  console.log(`\n[INFO] ${results.length} trades con RSI obtenido.\n`);

  const base = stats(results);
  console.log(`BASE (sin filtro): N=${base.n}  WR=${base.wr}%  PnL=$${base.pnl.toFixed(2)}  avg=$${base.avg.toFixed(2)}\n`);

  // Tabla comparativa threshold × candle type
  const COL = 14;
  const header = ' Threshold'.padEnd(12) +
    '| FRESH pasan  WR      PnL       avg    Δ'.padEnd(44) +
    '| CLOSED pasan  WR      PnL       avg    Δ';
  console.log('═'.repeat(header.length));
  console.log(header);
  console.log('─'.repeat(header.length));

  for (const th of THRESHOLDS) {
    const passFresh  = results.filter(r => r.rsiFresh  < th);
    const passClosed = results.filter(r => r.rsiClosed < th);
    const sf = stats(passFresh);
    const sc = stats(passClosed);
    const df = sf.pnl - base.pnl;
    const dc = sc.pnl - base.pnl;

    const fCol = ` N=${String(sf.n).padStart(3)}  WR=${sf.wr.padStart(5)}%  $${sf.pnl.toFixed(0).padStart(6)}  ${sf.avg.toFixed(2).padStart(5)}  ${(df>=0?'+':'')}$${df.toFixed(0)}`;
    const cCol = ` N=${String(sc.n).padStart(3)}  WR=${sc.wr.padStart(5)}%  $${sc.pnl.toFixed(0).padStart(6)}  ${sc.avg.toFixed(2).padStart(5)}  ${(dc>=0?'+':'')}$${dc.toFixed(0)}`;
    console.log(` RSI < ${th}    ${fCol.padEnd(43)}|${cCol}`);
  }
  console.log('═'.repeat(header.length));

  // Detalle: distribución RSI fresca vs cerrada
  console.log('\n── Distribución RSI al entrar (fresca vs cerrada) ──');
  const rsiRanges = [[0,50],[50,55],[55,57],[57,59],[59,61],[61,65],[65,100]];
  console.log(' Rango'.padEnd(14) + 'FRESH N  WR%     PnL     |  CLOSED N  WR%     PnL');
  console.log('─'.repeat(65));
  for (const [lo, hi] of rsiRanges) {
    const f = results.filter(r => r.rsiFresh  >= lo && r.rsiFresh  < hi);
    const c = results.filter(r => r.rsiClosed >= lo && r.rsiClosed < hi);
    const sf = stats(f), sc = stats(c);
    console.log(
      ` ${lo}-${hi}`.padEnd(14) +
      `${String(sf.n).padStart(3)}  ${(sf.wr+'%').padStart(6)}  $${sf.pnl.toFixed(0).padStart(6)}  |` +
      `  ${String(sc.n).padStart(3)}  ${(sc.wr+'%').padStart(6)}  $${sc.pnl.toFixed(0).padStart(6)}`
    );
  }

  // ¿Cuántos trades de hoy hubieran sido vetados?
  console.log('\n── Sensibilidad: vetados extra al bajar de 59 → 57 ──');
  const en59  = results.filter(r => r.rsiFresh >= 59);
  const en57  = results.filter(r => r.rsiFresh >= 57);
  const extra = results.filter(r => r.rsiFresh >= 57 && r.rsiFresh < 59);
  const se = stats(extra);
  console.log(`  Vetados con RSI≥59:  ${en59.length}  trades`);
  console.log(`  Vetados con RSI≥57:  ${en57.length}  trades  (+${extra.length} extra)`);
  console.log(`  Esos ${extra.length} trades extra (RSI 57-59):  WR=${se.wr}%  PnL=$${se.pnl.toFixed(2)}  avg=$${se.avg.toFixed(2)}`);
  const veredicto = se.avg > 3 ? '❌ Rentables — bajar a 57 cuesta PnL' :
                    se.avg < 1 ? '✅ Casi neutros — bajar a 57 no duele' :
                                 '⚠️  Zona gris — decisión de riesgo';
  console.log(`  Veredicto: ${veredicto}`);
  console.log();
})();
