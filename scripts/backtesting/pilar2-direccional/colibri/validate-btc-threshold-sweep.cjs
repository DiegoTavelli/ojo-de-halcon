'use strict';
// validate-btc-threshold-sweep.cjs
// Compara thresholds 57/58/59/60 para BTC RSI 1h (vela fresca) en NEAR SHORTs.

const fs    = require('fs');
const path  = require('path');
const https = require('https');

const DATA_DIR     = path.join(__dirname, 'pressure-data', 'NEARUSDT');
const RSI_PERIOD   = 14;
const KLINES_LIMIT = RSI_PERIOD + 16;
const BASE         = 'https://fapi.binance.com';
const THRESHOLDS   = [57, 58, 59, 60];
const ENTRY_OFFSET = 6 * 60 * 60 * 1000; // proxy +6h UTC

function fetchKlines(endTime) {
  return new Promise((resolve, reject) => {
    const url = `${BASE}/fapi/v1/klines?symbol=BTCUSDT&interval=1h&endTime=${endTime}&limit=${KLINES_LIMIT}`;
    https.get(url, (res) => {
      let raw = '';
      res.on('data', d => raw += d);
      res.on('end', () => { try { resolve(JSON.parse(raw)); } catch(e) { reject(e); } });
    }).on('error', reject);
  });
}

function calcRSI(closes, period) {
  if (closes.length < period + 1) return 50;
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i-1];
    if (d > 0) avgGain += d; else avgLoss += Math.abs(d);
  }
  avgGain /= period; avgLoss /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i-1];
    avgGain = (avgGain * (period-1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period-1) + Math.max(-d, 0)) / period;
  }
  return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
}

function parseTrades() {
  return fs.readdirSync(DATA_DIR)
    .filter(f => f.endsWith('.jsonl') && f.includes('-SHORT-'))
    .map(file => {
      const lines = fs.readFileSync(path.join(DATA_DIR, file), 'utf8')
        .split('\n').filter(Boolean).map(l => JSON.parse(l));
      const open  = lines.find(l => l.type === 'OPEN');
      const close = lines.find(l => l.type === 'CLOSE');
      if (!open || !close) return null;
      const dateStr = file.slice(0, 10);
      return {
        dateStr,
        entryTs: new Date(dateStr + 'T00:00:00Z').getTime() + ENTRY_OFFSET,
        pnl: close.pnl, win: close.win, outcome: close.outcome,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.entryTs - b.entryTs);
}

async function main() {
  const trades = parseTrades();
  console.log(`\nNEARUSDT SHORTs: ${trades.length} | vela fresca | proxy +6h UTC\n`);

  // Fetch RSI una sola vez por fecha
  const rsiCache = new Map();
  for (const t of trades) {
    if (rsiCache.has(t.dateStr)) continue;
    process.stdout.write(`  Fetching ${t.dateStr} ... `);
    try {
      const klines = await fetchKlines(t.entryTs + 60_000);
      const closes = klines.map(k => parseFloat(k[4])); // fresca = sin slice
      rsiCache.set(t.dateStr, calcRSI(closes, RSI_PERIOD));
      process.stdout.write(`RSI=${rsiCache.get(t.dateStr).toFixed(1)}\n`);
      await new Promise(r => setTimeout(r, 200));
    } catch(e) {
      process.stdout.write(`ERROR\n`);
      rsiCache.set(t.dateStr, null);
    }
  }

  // Comparar thresholds
  console.log('\n' + '═'.repeat(72));
  console.log(' SWEEP — BTC RSI 1h FRESCA — NEAR SHORTs 365d');
  console.log('═'.repeat(72));
  console.log(` ${'TH'.padEnd(4)} ${'N pass'.padEnd(8)} ${'WR%'.padEnd(8)} ${'PnL'.padEnd(10)} ${'N vetado'.padEnd(10)} ${'WR veto%'.padEnd(10)} ${'PnL veto'}`);
  console.log('─'.repeat(72));

  for (const th of THRESHOLDS) {
    const pass   = trades.filter(t => (rsiCache.get(t.dateStr) ?? 999) <= th);
    const vetoed = trades.filter(t => (rsiCache.get(t.dateStr) ?? 999) >  th);

    const wrPass  = pass.length   ? (pass.filter(r=>r.win).length   / pass.length   * 100).toFixed(1) : '-';
    const wrVeto  = vetoed.length ? (vetoed.filter(r=>r.win).length / vetoed.length * 100).toFixed(1) : '-';
    const pnlPass  = pass.reduce((s,r)   => s + (r.pnl ?? 0), 0);
    const pnlVeto  = vetoed.reduce((s,r) => s + (r.pnl ?? 0), 0);

    const marker = th === 57 ? ' ← actual' : '';
    console.log(
      ` ${String(th).padEnd(4)} ${String(pass.length).padEnd(8)} ${String(wrPass+'%').padEnd(8)} ${('$'+pnlPass.toFixed(2)).padEnd(10)} ${String(vetoed.length).padEnd(10)} ${String(wrVeto+'%').padEnd(10)} $${pnlVeto.toFixed(2)}${marker}`
    );
  }

  console.log('═'.repeat(72));
  console.log('\n⚠️  Proxy +6h UTC — sin timestamp exacto de entrada\n');
}

main().catch(console.error);
