'use strict';
// validate-btc-threshold-all-symbols.cjs
// Compara thresholds BTC RSI 1h (57 vs 59, vela fresca) en los 5 símbolos Colibrí.
// Solo SHORTs (donde aplica el filtro).

const fs    = require('fs');
const path  = require('path');
const https = require('https');

const PRESSURE_DIR = path.join(__dirname, 'pressure-data');
const SYMBOLS      = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const THRESHOLDS   = [57, 59];
const RSI_PERIOD   = 14;
const KLINES_LIMIT = RSI_PERIOD + 16;
const BASE         = 'https://fapi.binance.com';
const ENTRY_OFFSET = 6 * 60 * 60 * 1000;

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

function parseTrades(symbol) {
  const dir = path.join(PRESSURE_DIR, symbol);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.jsonl') && f.includes('-SHORT-'))
    .map(file => {
      const lines = fs.readFileSync(path.join(dir, file), 'utf8')
        .split('\n').filter(Boolean).map(l => JSON.parse(l));
      const open  = lines.find(l => l.type === 'OPEN');
      const close = lines.find(l => l.type === 'CLOSE');
      if (!open || !close) return null;
      const dateStr = file.slice(0, 10);
      return {
        dateStr,
        entryTs: new Date(dateStr + 'T00:00:00Z').getTime() + ENTRY_OFFSET,
        pnl: close.pnl, win: close.win,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.entryTs - b.entryTs);
}

function row(trades, th) {
  const pass   = trades.filter(t => t._rsi !== null && t._rsi <= th);
  const vetoed = trades.filter(t => t._rsi !== null && t._rsi >  th);
  const wr     = pass.length ? (pass.filter(r=>r.win).length / pass.length * 100).toFixed(1) : '-';
  const wrV    = vetoed.length ? (vetoed.filter(r=>r.win).length / vetoed.length * 100).toFixed(1) : '-';
  const pnl    = pass.reduce((s,r) => s + (r.pnl ?? 0), 0);
  const pnlV   = vetoed.reduce((s,r) => s + (r.pnl ?? 0), 0);
  return { n: pass.length, wr, pnl, nV: vetoed.length, wrV, pnlV };
}

async function main() {
  // Cache global de fechas BTC RSI — compartido entre símbolos
  const rsiCache = new Map();

  // Recolectar todas las fechas únicas de todos los símbolos
  const allTrades = {};
  for (const sym of SYMBOLS) {
    allTrades[sym] = parseTrades(sym);
  }

  const allDates = new Set();
  for (const sym of SYMBOLS) {
    for (const t of allTrades[sym]) allDates.add(t.dateStr + '|' + t.entryTs);
  }

  console.log(`\nFetching BTC RSI 1h para ${allDates.size} fechas únicas...\n`);

  for (const key of [...allDates].sort()) {
    const [dateStr, entryTsStr] = key.split('|');
    if (rsiCache.has(dateStr)) continue;
    process.stdout.write(`  ${dateStr} ... `);
    try {
      const klines = await fetchKlines(Number(entryTsStr) + 60_000);
      const closes = klines.map(k => parseFloat(k[4]));
      const rsi = calcRSI(closes, RSI_PERIOD);
      rsiCache.set(dateStr, rsi);
      process.stdout.write(`${rsi.toFixed(1)}\n`);
      await new Promise(r => setTimeout(r, 180));
    } catch(e) {
      process.stdout.write(`ERROR\n`);
      rsiCache.set(dateStr, null);
    }
  }

  // Asignar RSI a cada trade
  for (const sym of SYMBOLS) {
    for (const t of allTrades[sym]) t._rsi = rsiCache.get(t.dateStr) ?? null;
  }

  // ─── Resultados por símbolo ───────────────────────────────────────────────
  console.log('\n\n' + '═'.repeat(80));
  console.log(' RESULTADOS POR SÍMBOLO — BTC RSI 1h FRESCA — SHORTs');
  console.log('═'.repeat(80));

  const totals = { 57: { pass:[], veto:[] }, 59: { pass:[], veto:[] } };

  for (const sym of SYMBOLS) {
    const trades = allTrades[sym].filter(t => t._rsi !== null);
    if (!trades.length) { console.log(`\n${sym}: sin datos`); continue; }

    console.log(`\n── ${sym} (${trades.length} SHORTs)`);
    console.log(`   ${'TH'.padEnd(5)} ${'N'.padEnd(5)} ${'WR%'.padEnd(8)} ${'PnL'.padEnd(10)} | ${'N veto'.padEnd(8)} ${'WR veto'.padEnd(10)} ${'PnL veto'.padEnd(10)} ${'Δ PnL'}`);

    let prevPnl = null;
    for (const th of THRESHOLDS) {
      const r = row(trades, th);
      const delta = prevPnl !== null ? (r.pnl - prevPnl) : null;
      const deltaStr = delta !== null ? (delta >= 0 ? `+$${delta.toFixed(2)}` : `-$${Math.abs(delta).toFixed(2)}`) : '';
      const marker = th === 57 ? ' ←' : '';
      console.log(
        `   ${String(th).padEnd(5)} ${String(r.n).padEnd(5)} ${(r.wr+'%').padEnd(8)} ${('$'+r.pnl.toFixed(2)).padEnd(10)} | ${String(r.nV).padEnd(8)} ${(r.wrV+'%').padEnd(10)} ${('$'+r.pnlV.toFixed(2)).padEnd(10)} ${deltaStr}${marker}`
      );
      trades.filter(t => t._rsi <= th).forEach(t => totals[th].pass.push(t));
      trades.filter(t => t._rsi >  th).forEach(t => totals[th].veto.push(t));
      prevPnl = r.pnl;
    }
  }

  // ─── Total global ─────────────────────────────────────────────────────────
  console.log('\n\n' + '═'.repeat(80));
  console.log(' TOTAL GLOBAL — 5 símbolos combinados');
  console.log('─'.repeat(80));
  console.log(`   ${'TH'.padEnd(5)} ${'N'.padEnd(6)} ${'WR%'.padEnd(8)} ${'PnL total'.padEnd(12)} ${'N veto'.padEnd(8)} ${'WR veto'.padEnd(10)} ${'PnL veto'}`);

  for (const th of THRESHOLDS) {
    // Deduplicate (un trade puede aparecer en varios símbolos si mismo día — no aplica acá)
    const pass   = totals[th].pass;
    const vetoed = totals[th].veto;
    const wr     = pass.length   ? (pass.filter(r=>r.win).length   / pass.length   * 100).toFixed(1) : '-';
    const wrV    = vetoed.length ? (vetoed.filter(r=>r.win).length / vetoed.length * 100).toFixed(1) : '-';
    const pnl    = pass.reduce((s,r) => s + (r.pnl ?? 0), 0);
    const pnlV   = vetoed.reduce((s,r) => s + (r.pnl ?? 0), 0);
    const marker = th === 57 ? ' ← actual' : ' ← nuevo';
    console.log(
      `   ${String(th).padEnd(5)} ${String(pass.length).padEnd(6)} ${(wr+'%').padEnd(8)} ${('$'+pnl.toFixed(2)).padEnd(12)} ${String(vetoed.length).padEnd(8)} ${(wrV+'%').padEnd(10)} $${pnlV.toFixed(2)}${marker}`
    );
  }
  console.log('═'.repeat(80));
  console.log('\n⚠️  Proxy +6h UTC — sin timestamp exacto de entrada\n');
}

main().catch(console.error);
