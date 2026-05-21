'use strict';
// validate-taker-ratio.cjs
// Backtest histórico real: ¿predice el taker_buy_ratio el outcome de un trade Colibrí?
//
// Fuente de datos: pressure-data JSONL (trades reales) + Binance klines históricas (taker buy vol)
// Taker Buy Ratio = taker_buy_base_volume / total_volume en la vela 1m del momento de entrada
//   > 0.5 → más compradores agresivos (malo para SHORT, bueno para LONG)
//   < 0.5 → más vendedores agresivos (bueno para SHORT, malo para LONG)
//
// Uso: node validate-taker-ratio.cjs

const fs    = require('fs');
const path  = require('path');
const https = require('https');
require('dotenv').config({ path: path.resolve(__dirname, '../../../build/.env') });

const PRESSURE_DIR = path.join(__dirname, 'pressure-data');
const SYMBOLS      = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const MARGIN       = 200;
const LEVERAGE     = 10;

// ─── API Binance ──────────────────────────────────────────────────────────────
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

// Retorna taker_buy_ratio de la vela en el intervalo que contiene el timestamp
// klines[9] = taker_buy_base_asset_volume, klines[5] = volume
async function getTakerRatio(symbol, interval, timestampMs) {
  const intervalMs = interval === '1m' ? 60_000 : interval === '1h' ? 3_600_000 : 60_000;
  const startTime  = timestampMs - intervalMs;
  const url = `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${startTime}&limit=3`;
  const klines = await fetchJSON(url);
  if (!klines.length) return null;

  const candle = klines.find(k => k[0] <= timestampMs && timestampMs < k[6])
    ?? klines[klines.length - 1]; // fallback a la última

  const totalVol = parseFloat(candle[5]);
  const takerBuy = parseFloat(candle[9]);
  if (totalVol === 0) return null;

  // Dirección de la vela: 1 = verde (close > open), -1 = roja
  const open  = parseFloat(candle[1]);
  const close = parseFloat(candle[4]);
  const dir   = close >= open ? 1 : -1;

  return {
    ratio: parseFloat((takerBuy / totalVol).toFixed(3)),
    dir,   // 1 alcista / -1 bajista
    pct: parseFloat(((close - open) / open * 100).toFixed(2)),
  };
}

// ─── Leer trade de JSONL ──────────────────────────────────────────────────────
// Timestamp: si el OPEN tiene ts/openTs lo usamos. Si no, lo derivamos del nombre
// del archivo (formato YYYY-MM-DD-DIR-price-idN.jsonl) asumiendo 12:00 UTC.
function readTrade(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l));
  const open  = lines.find(l => l.type === 'OPEN');
  const close = lines.find(l => l.type === 'CLOSE');
  if (!open || !close) return null;
  const candles = lines.filter(l => l.t !== undefined && l.price !== undefined);

  // Derivar timestamp: prioridad → campo en OPEN → nombre del archivo a 12:00 UTC
  let openTs = open.ts ?? open.openTs ?? null;
  if (!openTs) {
    const fname = path.basename(filePath);
    const dateMatch = fname.match(/^(\d{4}-\d{2}-\d{2})/);
    if (dateMatch) openTs = `${dateMatch[1]}T12:00:00.000Z`;
  }

  return {
    file: path.basename(filePath),
    symbol: open.symbol,
    direction: open.direction,
    entryPrice: open.entryPrice,
    openTs,
    candles,
    originalPnl: close.pnl,
    originalWin: close.win,
    originalOutcome: close.outcome,
  };
}

// ─── Simular outcome con la misma lógica del motor ────────────────────────────
function simulate(candles, entryPrice, direction) {
  const favMove = direction === 'LONG'
    ? (p) => (p - entryPrice) / entryPrice
    : (p) => (entryPrice - p) / entryPrice;

  const TP = 0.010, SL = 0.010;
  const LOCK_TRIGGER = 0.008, LOCK_FLOOR = 0.007;
  const PRESSURE_MIN = 0.003, PRESSURE_TH = 5;
  let slFloor = -SL, lockFired = false;

  for (const c of candles) {
    const move = favMove(c.price);
    if (!lockFired && move >= LOCK_TRIGGER) { lockFired = true; slFloor = LOCK_FLOOR; }
    if (move <= -SL)                         return { outcome: 'SL_HIT',       pnlPct: -SL };
    if (lockFired && move < slFloor)         return { outcome: 'LOCK_HIT',     pnlPct: slFloor };
    if (move >= TP)                          return { outcome: 'TP_HIT',       pnlPct: TP };
    if (move <= -PRESSURE_MIN && c.exitScore >= PRESSURE_TH)
                                             return { outcome: 'PRESSURE_EXIT', pnlPct: move };
  }
  const last = candles[candles.length - 1];
  return { outcome: 'TIMEOUT', pnlPct: last ? favMove(last.price) : 0 };
}

// ─── Stats ────────────────────────────────────────────────────────────────────
function statsRow(trades, label) {
  const n = trades.length;
  if (!n) return `  ${label.padEnd(28)}: sin datos`;
  const wins = trades.filter(r => r.pnlPct > 0).length;
  const wr   = (wins / n * 100).toFixed(1);
  const pnl  = trades.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
  const avg  = (pnl / n).toFixed(2);
  return `  ${label.padEnd(28)}  N=${String(n).padStart(3)}  WR=${wr.padStart(5)}%  PnL=$${pnl.toFixed(2).padStart(8)}  avg=$${avg}`;
}

// ─── Buckets por taker_buy_ratio ──────────────────────────────────────────────
// Para SHORT: bajo ratio = más vendedores = bueno
// Para LONG:  alto ratio = más compradores = bueno
const BUCKETS = [
  { label: 'taker_buy < 0.35',        fn: r => r.takerRatio < 0.35 },
  { label: 'taker_buy 0.35-0.45',     fn: r => r.takerRatio >= 0.35 && r.takerRatio < 0.45 },
  { label: 'taker_buy 0.45-0.55',     fn: r => r.takerRatio >= 0.45 && r.takerRatio < 0.55 },
  { label: 'taker_buy 0.55-0.65',     fn: r => r.takerRatio >= 0.55 && r.takerRatio < 0.65 },
  { label: 'taker_buy > 0.65',        fn: r => r.takerRatio >= 0.65 },
];

// ─── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log('[INFO] Leyendo trades de pressure-data...\n');

  // 1. Leer todos los trades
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
  console.log(`[INFO] ${allTrades.length} trades encontrados.`);

  // 2. Filtrar los que tienen openTs (necesario para buscar la vela histórica)
  const withTs = allTrades.filter(t => t.openTs);
  const withoutTs = allTrades.length - withTs.length;
  if (withoutTs > 0) console.log(`[WARN] ${withoutTs} trades sin openTs — omitidos.`);
  console.log(`[INFO] ${withTs.length} trades con timestamp → fetcheando taker ratios de Binance...\n`);

  // 3. Fetchear taker ratio + BTC 1h en paralelo (batches de 10)
  const BATCH = 10;
  const results = [];
  for (let i = 0; i < withTs.length; i += BATCH) {
    const batch = withTs.slice(i, i + BATCH);
    const fetched = await Promise.allSettled(
      batch.map(async t => {
        const tsMs = new Date(t.openTs).getTime();
        const [symData, btcData] = await Promise.all([
          getTakerRatio(t.symbol,   '1m', tsMs),
          getTakerRatio('BTCUSDT',  '1h', tsMs),
        ]);
        if (!symData || !btcData) return null;
        const sim = simulate(t.candles, t.entryPrice, t.direction);
        return {
          ...t, ...sim,
          takerRatio:   symData.ratio,
          symCandleDir: symData.dir,
          btcTaker1h:   btcData.ratio,
          btcDir1h:     btcData.dir,    // 1 = vela 1h BTC verde, -1 = roja
          btcPct1h:     btcData.pct,    // % de la vela 1h BTC
        };
      })
    );
    for (const r of fetched) {
      if (r.status === 'fulfilled' && r.value !== null) {
        results.push(r.value);
      }
    }
    process.stdout.write(`\r  Procesados ${Math.min(i + BATCH, withTs.length)}/${withTs.length}...`);
    if (i + BATCH < withTs.length) await new Promise(r => setTimeout(r, 200));
  }
  console.log(`\n[INFO] ${results.length} trades con taker ratio obtenido.\n`);

  if (!results.length) {
    console.log('Sin datos suficientes para analizar.');
    return;
  }

  // ─── Análisis por dirección ──────────────────────────────────────────────────
  const shorts = results.filter(r => r.direction === 'SHORT');
  const longs  = results.filter(r => r.direction === 'LONG');

  for (const [dir, pool] of [['SHORT', shorts], ['LONG', longs]]) {
    if (!pool.length) continue;
    console.log('═'.repeat(72));
    console.log(` ${dir} — ${pool.length} trades`);
    console.log('═'.repeat(72));
    for (const b of BUCKETS) {
      const subset = pool.filter(b.fn);
      // Para SHORT: bajo taker_buy = más vendedores = "alineado"
      // Para LONG:  alto taker_buy = más compradores = "alineado"
      const aligned = dir === 'SHORT' ? subset.filter(r => r.takerRatio < 0.50) : subset.filter(r => r.takerRatio >= 0.50);
      console.log(statsRow(subset, b.label));
    }

    // Análisis de corte — igual al validate-bbpct-proxy
    console.log(`\n  ── Análisis de corte (¿vetar entradas con taker_buy contrario?):`);
    const pnlAll = pool.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);

    if (dir === 'SHORT') {
      // Para SHORT: vetar si taker_buy_ratio >= threshold (demasiados compradores)
      for (const th of [0.50, 0.55, 0.60, 0.65]) {
        const pass   = pool.filter(r => r.takerRatio < th);
        const vetoed = pool.filter(r => r.takerRatio >= th);
        const pnlPass  = pass.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
        const pnlVeto  = vetoed.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
        const wrPass   = pass.length ? (pass.filter(r => r.pnlPct > 0).length / pass.length * 100).toFixed(1) : '-';
        const delta    = pnlPass - pnlAll;
        const sign     = delta >= 0 ? '+' : '';
        console.log(`  veto SHORT si taker_buy≥${th}  pasan=${String(pass.length).padStart(3)}  WR=${wrPass.padStart(5)}%  PnL=$${pnlPass.toFixed(2).padStart(8)}  Δ=${sign}$${delta.toFixed(2)}  (vetados=${vetoed.length} PnL=$${pnlVeto.toFixed(2)})`);
      }
    } else {
      // Para LONG: vetar si taker_buy_ratio <= threshold (demasiados vendedores)
      for (const th of [0.35, 0.40, 0.45, 0.50]) {
        const pass   = pool.filter(r => r.takerRatio > th);
        const vetoed = pool.filter(r => r.takerRatio <= th);
        const pnlPass  = pass.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
        const pnlVeto  = vetoed.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
        const wrPass   = pass.length ? (pass.filter(r => r.pnlPct > 0).length / pass.length * 100).toFixed(1) : '-';
        const delta    = pnlPass - pnlAll;
        const sign     = delta >= 0 ? '+' : '';
        console.log(`  veto LONG si taker_buy≤${th}  pasan=${String(pass.length).padStart(3)}  WR=${wrPass.padStart(5)}%  PnL=$${pnlPass.toFixed(2).padStart(8)}  Δ=${sign}$${delta.toFixed(2)}  (vetados=${vetoed.length} PnL=$${pnlVeto.toFixed(2)})`);
      }
    }
    console.log();
  }

  // ─── Distribución de taker_buy en todos los trades ───────────────────────────
  console.log('═'.repeat(72));
  console.log(' DISTRIBUCIÓN TAKER_BUY_RATIO — todos los trades');
  console.log('═'.repeat(72));
  const avg = results.reduce((s, r) => s + r.takerRatio, 0) / results.length;
  const below50 = results.filter(r => r.takerRatio < 0.50).length;
  console.log(`  avg=${avg.toFixed(3)}  taker_buy<0.5=${below50}/${results.length} (${(below50/results.length*100).toFixed(0)}% más vendedores al entrar)`);
  console.log();
  for (const b of BUCKETS) {
    const n = results.filter(b.fn).length;
    const bar = '█'.repeat(Math.round(n / results.length * 40));
    console.log(`  ${b.label.padEnd(24)} ${String(n).padStart(3)} ${bar}`);
  }

  // ─── BTC 1h context — el contexto que faltaba ─────────────────────────────
  console.log('\n' + '═'.repeat(72));
  console.log(' BTC 1H CONTEXT — ¿importa si BTC subía o bajaba al entrar?');
  console.log('═'.repeat(72));

  for (const [dir, pool] of [['SHORT', results.filter(r => r.direction === 'SHORT')],
                               ['LONG',  results.filter(r => r.direction === 'LONG')]]) {
    if (!pool.length) continue;
    const btcGreen = pool.filter(r => r.btcDir1h === 1);
    const btcRed   = pool.filter(r => r.btcDir1h === -1);

    console.log(`\n  ── ${dir} según vela 1h BTC al momento de entrada:`);
    console.log(statsRow(btcGreen, 'BTC 1h VERDE (alcista)'));
    console.log(statsRow(btcRed,   'BTC 1h ROJA  (bajista)'));

    // Buckets por magnitud de la vela BTC
    console.log(`\n  ── ${dir} por magnitud vela 1h BTC (|pct|):`);
    const btcBuckets = [
      { label: 'BTC 1h |%| < 0.3%',   fn: r => Math.abs(r.btcPct1h) < 0.3 },
      { label: 'BTC 1h |%| 0.3-0.7%', fn: r => Math.abs(r.btcPct1h) >= 0.3 && Math.abs(r.btcPct1h) < 0.7 },
      { label: 'BTC 1h |%| 0.7-1.2%', fn: r => Math.abs(r.btcPct1h) >= 0.7 && Math.abs(r.btcPct1h) < 1.2 },
      { label: 'BTC 1h |%| > 1.2%',   fn: r => Math.abs(r.btcPct1h) >= 1.2 },
    ];
    for (const b of btcBuckets) {
      const subset = pool.filter(b.fn);
      // Para SHORT: verde BTC es adverso, roja es favorable
      const aligned = dir === 'SHORT'
        ? subset.filter(r => r.btcDir1h === -1).length
        : subset.filter(r => r.btcDir1h === 1).length;
      const row = statsRow(subset, b.label);
      const alignedTag = subset.length ? ` (BTC alineado: ${aligned}/${subset.length})` : '';
      console.log(row + alignedTag);
    }

    // Análisis de corte: ¿vale la pena vetar cuando BTC 1h es adverso?
    console.log(`\n  ── ${dir} veto si BTC 1h es contrario a la dirección:`);
    const pnlAll   = pool.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
    const adverso  = dir === 'SHORT' ? btcGreen : btcRed;   // BTC verde = adverso para SHORT
    const favorable = dir === 'SHORT' ? btcRed  : btcGreen;
    const pnlFav   = favorable.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
    const pnlAdv   = adverso.reduce((s, r)   => s + MARGIN * LEVERAGE * r.pnlPct, 0);
    const wrFav    = favorable.length ? (favorable.filter(r => r.pnlPct > 0).length / favorable.length * 100).toFixed(1) : '-';
    const delta    = pnlFav - pnlAll;
    const sign     = delta >= 0 ? '+' : '';
    console.log(`  veto si BTC 1h contrario   pasan=${String(favorable.length).padStart(3)}  WR=${wrFav.padStart(5)}%  PnL=$${pnlFav.toFixed(2).padStart(8)}  Δ=${sign}$${delta.toFixed(2)}  (vetados=${adverso.length} PnL=$${pnlAdv.toFixed(2)})`);

    // ¿Y si además combinamos BTC 1h adverso + taker_buy adverso?
    const dobleVeto = dir === 'SHORT'
      ? pool.filter(r => r.btcDir1h === 1 && r.takerRatio > 0.55)
      : pool.filter(r => r.btcDir1h === -1 && r.takerRatio < 0.45);
    const pasanDoble = pool.filter(r => !dobleVeto.includes(r));
    const pnlDoble   = pasanDoble.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
    const wrDoble    = pasanDoble.length ? (pasanDoble.filter(r => r.pnlPct > 0).length / pasanDoble.length * 100).toFixed(1) : '-';
    const deltaDoble = pnlDoble - pnlAll;
    const signD      = deltaDoble >= 0 ? '+' : '';
    console.log(`  veto BTC+taker combo        pasan=${String(pasanDoble.length).padStart(3)}  WR=${wrDoble.padStart(5)}%  PnL=$${pnlDoble.toFixed(2).padStart(8)}  Δ=${signD}$${deltaDoble.toFixed(2)}  (vetados=${dobleVeto.length} PnL=${(pnlAll - pnlDoble).toFixed(2)})`);
  }

  console.log('\n' + '═'.repeat(72) + '\n');
})();
