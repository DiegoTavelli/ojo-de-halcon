'use strict';
// validate-btc-momentum.cjs
// Simula el impacto de penalizar -1 punto cuando BTC 1h es adverso al trade.
//
// Datos: pressure-data JSONL (1084 trades) + BTC 1h klines históricas.
// Timestamp proxy: fecha del archivo + 12:00 UTC.
//
// Simulación: si claudeScore - 1 < threshold → el trade hubiera sido vetado.
// Thresholds por defecto por convicción (los mismos que usa el motor):
//   ALTA=8, MEDIA=6, BAJA=4 (aproximación — en prod cada símbolo tiene su threshold)
//
// Uso: node validate-btc-momentum.cjs

const fs    = require('fs');
const path  = require('path');
const https = require('https');
require('dotenv').config({ path: path.resolve(__dirname, '../../../build/.env') });

const PRESSURE_DIR = path.join(__dirname, 'pressure-data');
const SYMBOLS      = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const MARGIN       = 200;
const LEVERAGE     = 10;

// Threshold mínimo para entrar según score del filtro en el backtest
// claudeScore en los JSONL corresponde al scoring del backtest (no exactamente al motor live)
// Usamos el mismo rango que el motor: threshold ≈ 5 (MEDIA)
const ENTRY_THRESHOLD = 5;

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

async function getBtc1hCandle(timestampMs) {
  const startTime = timestampMs - 3_600_000;
  const url = `/fapi/v1/klines?symbol=BTCUSDT&interval=1h&startTime=${startTime}&limit=3`;
  const klines = await fetchJSON(url);
  if (!klines.length) return null;
  const c = klines.find(k => k[0] <= timestampMs && timestampMs < k[6]) ?? klines[klines.length - 1];
  const open  = parseFloat(c[1]);
  const close = parseFloat(c[4]);
  return {
    dir: close >= open ? 1 : -1,
    pct: parseFloat(((close - open) / open * 100).toFixed(3)),
  };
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

  return {
    file: path.basename(filePath),
    symbol: open.symbol,
    direction: open.direction,
    entryPrice: open.entryPrice,
    claudeScore: open.claudeScore ?? open.score ?? 0,
    openTs,
    candles,
    originalOutcome: close.outcome,
  };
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
    if (m <= -SL)                         return { outcome: 'SL_HIT',       pnlPct: -SL };
    if (locked && m < slFloor)            return { outcome: 'LOCK_HIT',     pnlPct: slFloor };
    if (m >= TP)                          return { outcome: 'TP_HIT',       pnlPct: TP };
    if (m <= -PRESSURE_MIN && c.exitScore >= PRESSURE_TH)
                                          return { outcome: 'PRESSURE_EXIT', pnlPct: m };
  }
  const last = candles[candles.length - 1];
  return { outcome: 'TIMEOUT', pnlPct: last ? fav(last.price) : 0 };
}

function pnl(trades) { return trades.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0); }
function wr(trades)  {
  if (!trades.length) return '-';
  return (trades.filter(r => r.pnlPct > 0).length / trades.length * 100).toFixed(1) + '%';
}
function row(label, trades) {
  const n = trades.length;
  if (!n) return `  ${label.padEnd(40)}: sin datos`;
  return `  ${label.padEnd(40)}  N=${String(n).padStart(3)}  WR=${wr(trades).padStart(6)}  PnL=$${pnl(trades).toFixed(2).padStart(9)}  avg=$${(pnl(trades)/n).toFixed(2)}`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log('[INFO] Leyendo trades...\n');
  const allTrades = [];
  for (const sym of SYMBOLS) {
    const dir = path.join(PRESSURE_DIR, sym);
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort();
    for (const f of files) {
      const t = readTrade(path.join(dir, f));
      if (t) allTrades.push(t);
    }
  }
  console.log(`[INFO] ${allTrades.length} trades. Fetcheando BTC 1h...\n`);

  const BATCH = 10;
  const results = [];
  for (let i = 0; i < allTrades.length; i += BATCH) {
    const batch = allTrades.slice(i, i + BATCH);
    const fetched = await Promise.allSettled(
      batch.map(async t => {
        const tsMs = new Date(t.openTs).getTime();
        const btc  = await getBtc1hCandle(tsMs);
        if (!btc) return null;
        const sim  = simulate(t.candles, t.entryPrice, t.direction);
        // ¿BTC es adverso a la dirección del trade?
        const btcAdverso = (t.direction === 'SHORT' && btc.dir === 1)
                        || (t.direction === 'LONG'  && btc.dir === -1);
        // Score penalizado
        const scorePenalizado = t.claudeScore - (btcAdverso ? 1 : 0);
        // ¿Hubiera sido vetado con la penalización?
        const vetadoPorPenalty = btcAdverso && scorePenalizado < ENTRY_THRESHOLD;
        return { ...t, ...sim, btcDir: btc.dir, btcPct: btc.pct, btcAdverso, scorePenalizado, vetadoPorPenalty };
      })
    );
    for (const r of fetched) {
      if (r.status === 'fulfilled' && r.value) results.push(r.value);
    }
    process.stdout.write(`\r  Procesados ${Math.min(i + BATCH, allTrades.length)}/${allTrades.length}...`);
    if (i + BATCH < allTrades.length) await new Promise(r => setTimeout(r, 200));
  }
  console.log(`\n[INFO] ${results.length} trades procesados.\n`);

  for (const dir of ['SHORT', 'LONG']) {
    const pool = results.filter(r => r.direction === dir);
    if (!pool.length) continue;

    const pnlTotal = pnl(pool);
    const adversos = pool.filter(r => r.btcAdverso);
    const favorables = pool.filter(r => !r.btcAdverso);
    const vetados = pool.filter(r => r.vetadoPorPenalty);
    const pasanConPenalty = pool.filter(r => !r.vetadoPorPenalty);

    console.log('═'.repeat(76));
    console.log(` ${dir} — ${pool.length} trades  |  PnL total: $${pnlTotal.toFixed(2)}  WR: ${wr(pool)}`);
    console.log('═'.repeat(76));

    console.log('\n  ── Contexto BTC 1h:');
    console.log(row('BTC 1h FAVORABLE a dirección', favorables));
    console.log(row('BTC 1h ADVERSO  a dirección', adversos));

    console.log('\n  ── Trades adversos BTC — ¿ganaban o perdían?');
    const adversosGanan  = adversos.filter(r => r.pnlPct > 0);
    const adversosPierden = adversos.filter(r => r.pnlPct <= 0);
    console.log(row('  Adversos que GANARON  (falsos neg.)', adversosGanan));
    console.log(row('  Adversos que PERDIERON (verdad. neg.)', adversosPierden));

    console.log('\n  ── Simulación penalización -1 punto (threshold=' + ENTRY_THRESHOLD + '):');
    console.log(`  Trades vetados por penalty:    ${vetados.length}  PnL vetado: $${pnl(vetados).toFixed(2)}  WR: ${wr(vetados)}`);
    console.log(row('  Sistema ACTUAL (todos entran)', pool));
    console.log(row('  Con PENALTY -1 (vetados excluidos)', pasanConPenalty));
    const delta = pnl(pasanConPenalty) - pnlTotal;
    console.log(`  Delta PnL: ${delta >= 0 ? '+' : ''}$${delta.toFixed(2)}  (${delta >= 0 ? '✅ mejora' : '❌ empeora'})`);

    // Breakdown por score borderline (score == threshold o threshold+1)
    const borderline = adversos.filter(r => r.claudeScore >= ENTRY_THRESHOLD && r.claudeScore <= ENTRY_THRESHOLD + 2);
    if (borderline.length) {
      console.log(`\n  ── Trades borderline adversos (score ${ENTRY_THRESHOLD}-${ENTRY_THRESHOLD+2}, los más afectados por -1):`);
      console.log(row('  Borderline adversos', borderline));
      console.log(row('    → que perdieron', borderline.filter(r => r.pnlPct <= 0)));
      console.log(row('    → que ganaron',   borderline.filter(r => r.pnlPct > 0)));
    }

    // Breakdown por magnitud BTC 1h adverso
    console.log(`\n  ── Adversos por magnitud BTC 1h:`);
    const magBuckets = [
      { label: 'BTC adverso |%| < 0.3%',   fn: r => r.btcAdverso && Math.abs(r.btcPct) < 0.3 },
      { label: 'BTC adverso |%| 0.3-0.7%', fn: r => r.btcAdverso && Math.abs(r.btcPct) >= 0.3 && Math.abs(r.btcPct) < 0.7 },
      { label: 'BTC adverso |%| 0.7-1.5%', fn: r => r.btcAdverso && Math.abs(r.btcPct) >= 0.7 && Math.abs(r.btcPct) < 1.5 },
      { label: 'BTC adverso |%| > 1.5%',   fn: r => r.btcAdverso && Math.abs(r.btcPct) >= 1.5 },
    ];
    for (const b of magBuckets) console.log(row(b.label, pool.filter(b.fn)));

    console.log();
  }

  // ── Análisis PRESSURE_EXIT en contexto BTC adverso ──────────────────────────
  console.log('═'.repeat(76));
  console.log(' PRESSURE_EXIT — ¿el contexto BTC adverso explica las salidas tempranas?');
  console.log('═'.repeat(76));
  for (const dir of ['SHORT', 'LONG']) {
    const pool = results.filter(r => r.direction === dir);
    const pressures = pool.filter(r => r.outcome === 'PRESSURE_EXIT');
    const pressBtcAdv = pressures.filter(r => r.btcAdverso);
    const pressBtcFav = pressures.filter(r => !r.btcAdverso);
    console.log(`\n  ── ${dir}:`);
    console.log(row('  PRESSURE_EXIT total',          pressures));
    console.log(row('  PRESSURE_EXIT + BTC adverso',  pressBtcAdv));
    console.log(row('  PRESSURE_EXIT + BTC favorable', pressBtcFav));
  }
  console.log('\n' + '═'.repeat(76) + '\n');
})();
