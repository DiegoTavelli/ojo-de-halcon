'use strict';
// validate-btc-trend.cjs
// Hipótesis: BTC en tendencia fuerte (velas 1h consecutivas o RSI 1h alto)
// predice peor outcome en SHORTs y LONGs contrarios.
//
// Señales testeadas:
//   A) BTC velas 1h consecutivas verdes/rojas (2 o 3+)
//   B) BTC RSI 1h al momento de entrada (>55, >60, >65)
//
// Timestamp proxy: fecha del archivo + 12:00 UTC (igual que otros backtests).

const fs    = require('fs');
const path  = require('path');
const https = require('https');
require('dotenv').config({ path: path.resolve(__dirname, '../../../build/.env') });

const PRESSURE_DIR = path.join(__dirname, 'pressure-data');
const SYMBOLS      = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const MARGIN       = 200;
const LEVERAGE     = 10;

// ─── API ──────────────────────────────────────────────────────────────────────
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

// Retorna las últimas N velas 1h de BTC antes del timestamp + RSI 1h
async function getBtcContext(timestampMs) {
  // Pedimos 20 velas 1h para calcular RSI 14 y tener suficiente historial
  const startTime = timestampMs - 20 * 3_600_000;
  const klines = await fetchJSON(
    `/fapi/v1/klines?symbol=BTCUSDT&interval=1h&startTime=${startTime}&limit=22`
  );
  if (klines.length < 5) return null;

  // Velas cerradas antes del timestamp
  const closed = klines.filter(k => k[6] < timestampMs);
  if (closed.length < 4) return null;

  // Velas recientes (las últimas 5 cerradas)
  const recent = closed.slice(-5);
  const dirs   = recent.map(k => parseFloat(k[4]) >= parseFloat(k[1]) ? 1 : -1);

  // Racha consecutiva en la última dirección
  const lastDir = dirs[dirs.length - 1];
  let streak = 0;
  for (let i = dirs.length - 1; i >= 0; i--) {
    if (dirs[i] === lastDir) streak++;
    else break;
  }

  // RSI 1h Wilder sobre los cierres de las velas cerradas
  const closes = closed.map(k => parseFloat(k[4]));
  const rsi1h  = calcRSI(closes, 14);

  // Dirección de la última vela cerrada
  const lastClose = closed[closed.length - 1];
  const lastCandleDir = parseFloat(lastClose[4]) >= parseFloat(lastClose[1]) ? 1 : -1;
  const lastCandlePct = parseFloat(
    ((parseFloat(lastClose[4]) - parseFloat(lastClose[1])) / parseFloat(lastClose[1]) * 100).toFixed(3)
  );

  return { streak, lastDir, rsi1h, lastCandleDir, lastCandlePct, dirs };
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

// ─── Leer trade ───────────────────────────────────────────────────────────────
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
  return { file: path.basename(filePath), symbol: open.symbol,
           direction: open.direction, entryPrice: open.entryPrice,
           claudeScore: open.claudeScore ?? open.score ?? 0, openTs, candles };
}

// ─── Simular outcome ──────────────────────────────────────────────────────────
function simulate(candles, entryPrice, direction) {
  const fav = direction === 'LONG'
    ? p => (p - entryPrice) / entryPrice
    : p => (entryPrice - p) / entryPrice;
  const TP = 0.010, SL = 0.010;
  const LOCK_TRIGGER = 0.008, LOCK_FLOOR = 0.007;
  const PRESSURE_MIN = 0.003, PRESSURE_TH = 5;
  let slFloor = -SL, locked = false;
  for (const c of candles) {
    const m = fav(c.price);
    if (!locked && m >= LOCK_TRIGGER) { locked = true; slFloor = LOCK_FLOOR; }
    if (m <= -SL)                          return { outcome: 'SL_HIT',       pnlPct: -SL };
    if (locked && m < slFloor)             return { outcome: 'LOCK_HIT',     pnlPct: slFloor };
    if (m >= TP)                           return { outcome: 'TP_HIT',       pnlPct: TP };
    if (m <= -PRESSURE_MIN && c.exitScore >= PRESSURE_TH)
                                           return { outcome: 'PRESSURE_EXIT', pnlPct: m };
  }
  const last = candles[candles.length - 1];
  return { outcome: 'TIMEOUT', pnlPct: last ? fav(last.price) : 0 };
}

function pnl(t)  { return t.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0); }
function wr(t)   { return !t.length ? '  -  ' : (t.filter(r => r.pnlPct > 0).length / t.length * 100).toFixed(1) + '%'; }
function row(label, t) {
  if (!t.length) return `  ${label.padEnd(42)}: sin datos`;
  return `  ${label.padEnd(42)}  N=${String(t.length).padStart(3)}  WR=${wr(t).padStart(6)}  PnL=$${pnl(t).toFixed(2).padStart(9)}  avg=$${(pnl(t)/t.length).toFixed(2)}`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  const allTrades = [];
  for (const sym of SYMBOLS) {
    const dir = path.join(PRESSURE_DIR, sym);
    if (!fs.existsSync(dir)) continue;
    fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort()
      .forEach(f => { const t = readTrade(path.join(dir, f)); if (t) allTrades.push(t); });
  }
  console.log(`[INFO] ${allTrades.length} trades. Fetcheando contexto BTC 1h...\n`);

  const BATCH = 8;
  const results = [];
  for (let i = 0; i < allTrades.length; i += BATCH) {
    const batch = allTrades.slice(i, i + BATCH);
    const fetched = await Promise.allSettled(
      batch.map(async t => {
        const tsMs = new Date(t.openTs).getTime();
        const btc  = await getBtcContext(tsMs);
        if (!btc) return null;
        const sim  = simulate(t.candles, t.entryPrice, t.direction);
        // ¿BTC en tendencia adversa?
        const btcTrendAdverso2 = (t.direction === 'SHORT' && btc.lastDir === 1  && btc.streak >= 2)
                              || (t.direction === 'LONG'  && btc.lastDir === -1 && btc.streak >= 2);
        const btcTrendAdverso3 = (t.direction === 'SHORT' && btc.lastDir === 1  && btc.streak >= 3)
                              || (t.direction === 'LONG'  && btc.lastDir === -1 && btc.streak >= 3);
        return { ...t, ...sim, ...btc, btcTrendAdverso2, btcTrendAdverso3 };
      })
    );
    for (const r of fetched) if (r.status === 'fulfilled' && r.value) results.push(r.value);
    process.stdout.write(`\r  Procesados ${Math.min(i + BATCH, allTrades.length)}/${allTrades.length}...`);
    if (i + BATCH < allTrades.length) await new Promise(r => setTimeout(r, 250));
  }
  console.log(`\n[INFO] ${results.length} trades procesados.\n`);

  for (const dir of ['SHORT', 'LONG']) {
    const pool = results.filter(r => r.direction === dir);
    if (!pool.length) continue;

    console.log('═'.repeat(76));
    console.log(` ${dir} — ${pool.length} trades  WR: ${wr(pool)}  PnL: $${pnl(pool).toFixed(2)}`);
    console.log('═'.repeat(76));

    // ── A) Racha de velas BTC 1h consecutivas ─────────────────────────────────
    console.log('\n  ── A) Racha velas BTC 1h consecutivas adversas:');
    for (const n of [1, 2, 3, 4, 5]) {
      const adversos = dir === 'SHORT'
        ? pool.filter(r => r.lastDir === 1  && r.streak >= n)
        : pool.filter(r => r.lastDir === -1 && r.streak >= n);
      const favorables = pool.filter(r => !adversos.includes(r));
      console.log(row(`  BTC ${n}+ velas adversas consecutivas`, adversos));
      if (n === 2 || n === 3) {
        const deltaText = adversos.length
          ? `  → vetar daría Δ PnL: ${(pnl(favorables) - pnl(pool) >= 0 ? '+' : '')}$${(pnl(favorables) - pnl(pool)).toFixed(2)}`
          : '';
        if (deltaText) console.log(deltaText);
      }
    }

    console.log('\n  ── A) Sin racha adversa (pasan el filtro si vetamos 2+):');
    const sinRacha2 = dir === 'SHORT'
      ? pool.filter(r => !(r.lastDir === 1  && r.streak >= 2))
      : pool.filter(r => !(r.lastDir === -1 && r.streak >= 2));
    const sinRacha3 = dir === 'SHORT'
      ? pool.filter(r => !(r.lastDir === 1  && r.streak >= 3))
      : pool.filter(r => !(r.lastDir === -1 && r.streak >= 3));
    console.log(row('  Pasan (veto racha≥2)', sinRacha2));
    console.log(row('  Pasan (veto racha≥3)', sinRacha3));

    // ── B) BTC RSI 1h ─────────────────────────────────────────────────────────
    console.log('\n  ── B) BTC RSI 1h al momento de entrada:');
    const rsiBuckets = [
      { label: 'BTC RSI 1h < 40',      fn: r => r.rsi1h < 40 },
      { label: 'BTC RSI 1h 40-50',     fn: r => r.rsi1h >= 40 && r.rsi1h < 50 },
      { label: 'BTC RSI 1h 50-55',     fn: r => r.rsi1h >= 50 && r.rsi1h < 55 },
      { label: 'BTC RSI 1h 55-60',     fn: r => r.rsi1h >= 55 && r.rsi1h < 60 },
      { label: 'BTC RSI 1h 60-65',     fn: r => r.rsi1h >= 60 && r.rsi1h < 65 },
      { label: 'BTC RSI 1h 65-70',     fn: r => r.rsi1h >= 65 && r.rsi1h < 70 },
      { label: 'BTC RSI 1h > 70',      fn: r => r.rsi1h >= 70 },
    ];
    for (const b of rsiBuckets) console.log(row(b.label, pool.filter(b.fn)));

    console.log('\n  ── B) Análisis de corte RSI BTC 1h:');
    const rsiThresholds = dir === 'SHORT'
      ? [55, 58, 60, 63, 65]  // veto SHORT si BTC RSI 1h >  threshold
      : [35, 38, 40, 43, 45]; // veto LONG  si BTC RSI 1h <= threshold
    for (const th of rsiThresholds) {
      const adversos = dir === 'SHORT'
        ? pool.filter(r => r.rsi1h >= th)
        : pool.filter(r => r.rsi1h <= th);
      const pasan = pool.filter(r => !adversos.includes(r));
      const delta = pnl(pasan) - pnl(pool);
      const sign  = delta >= 0 ? '+' : '';
      console.log(`  veto ${dir} si BTC RSI1h ${dir === 'SHORT' ? '>=' : '<='} ${th}  pasan=${String(pasan.length).padStart(3)}  WR=${wr(pasan).padStart(6)}  PnL=$${pnl(pasan).toFixed(2).padStart(9)}  Δ=${sign}$${delta.toFixed(2)}  (vetados=${adversos.length} WR=${wr(adversos)})`);
    }

    // ── COMBO: racha + RSI ────────────────────────────────────────────────────
    console.log('\n  ── COMBO racha≥2 + RSI adverso:');
    const rsiAdv = dir === 'SHORT' ? 60 : 40;
    const combo = dir === 'SHORT'
      ? pool.filter(r => r.btcTrendAdverso2 && r.rsi1h >= rsiAdv)
      : pool.filter(r => r.btcTrendAdverso2 && r.rsi1h <= rsiAdv);
    const pasanCombo = pool.filter(r => !combo.includes(r));
    const deltaCombo = pnl(pasanCombo) - pnl(pool);
    console.log(row(`  Vetados por combo (racha≥2 + RSI${dir === 'SHORT' ? '>=' : '<='}${rsiAdv})`, combo));
    console.log(row('  Pasan combo', pasanCombo));
    console.log(`  Delta combo: ${deltaCombo >= 0 ? '+' : ''}$${deltaCombo.toFixed(2)}  (${deltaCombo >= 0 ? '✅ mejora' : '❌ empeora'})`);

    console.log();
  }
})();
