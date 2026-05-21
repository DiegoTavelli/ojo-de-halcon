'use strict';
// validate-btc-momentum-near.cjs
// Valida si el veto BTC RSI 1h > 57 mejora o empeora los SHORTs de NEAR.
// Lee los JSONL de pressure-data/NEARUSDT, obtiene BTC RSI 1h en el momento
// de entrada y compara WR/PnL entre trades vetados vs. pasados.

const fs = require('fs');
const path = require('path');
const https = require('https');

// ─── Config ─────────────────────────────────────────────────────────────────
const DATA_DIR = path.join(__dirname, 'pressure-data', 'NEARUSDT');
const RSI_THRESHOLD = 57;
const RSI_PERIOD = 14;
const KLINES_LIMIT = RSI_PERIOD + 16; // warmup para RSI Wilder
const BASE = 'https://fapi.binance.com';

// PnL por trade simulado con capital fijo $20 margen × leverage
// En backtest no hay leverage real — usamos outcome + pnl directamente del JSONL
// (pnl ya está en USD dado el sizing del backtest).

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fetchKlines(symbol, interval, endTime, limit) {
  return new Promise((resolve, reject) => {
    const url = `${BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&endTime=${endTime}&limit=${limit}`;
    https.get(url, (res) => {
      let raw = '';
      res.on('data', (d) => (raw += d));
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); }
        catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function calcRSI(closes, period) {
  if (closes.length < period + 1) return 50;
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) avgGain += d; else avgLoss += Math.abs(d);
  }
  avgGain /= period; avgLoss /= period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
  }
  return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
}

// Date string "2025-05-13" → ms UTC midnight
function dateStrToMs(str) {
  return new Date(str + 'T00:00:00Z').getTime();
}

// ─── Parse JSONL files ────────────────────────────────────────────────────────

function parseTrades() {
  const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.jsonl'));
  const trades = [];

  for (const file of files) {
    // filename: 2025-05-13-SHORT-3.183-id2.jsonl
    const parts = file.replace('.jsonl', '').split('-');
    const dateStr = parts.slice(0, 3).join('-'); // 2025-05-13
    const direction = parts[3];

    if (direction !== 'SHORT') continue; // solo validamos SHORTs

    const lines = fs.readFileSync(path.join(DATA_DIR, file), 'utf8')
      .split('\n').filter(Boolean).map(l => JSON.parse(l));

    const openLine = lines.find(l => l.type === 'OPEN');
    const closeLine = lines.find(l => l.type === 'CLOSE');
    if (!openLine || !closeLine) continue;

    trades.push({
      file,
      dateStr,
      entryTs: dateStrToMs(dateStr), // usamos medianoche UTC del día como proxy
      entryPrice: openLine.entryPrice,
      outcome: closeLine.outcome,  // TP | SL | TIMEOUT
      pnl: closeLine.pnl,
      win: closeLine.win,
      score: openLine.claudeScore ?? null,
    });
  }

  trades.sort((a, b) => a.entryTs - b.entryTs);
  return trades;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const trades = parseTrades();
  console.log(`\nNEARUSDT SHORTs encontrados: ${trades.length}\n`);

  // Cache BTC klines por hora-epoch para no llamar la API 100+ veces
  // Agrupamos por fecha para obtener las velas 1h del día + warmup
  const rsiCache = new Map(); // dateStr → rsi al inicio del día

  const results = [];

  for (const trade of trades) {
    process.stdout.write(`  ${trade.dateStr} entry=${trade.entryPrice} ... `);

    let rsi = rsiCache.get(trade.dateStr);
    if (rsi === undefined) {
      try {
        // Pedimos velas 1h que cierran ANTES del momento de entrada (endTime = inicio del día + 1min)
        const endTime = trade.entryTs + 60_000; // 00:01 UTC
        const klines = await fetchKlines('BTCUSDT', '1h', endTime, KLINES_LIMIT);
        const closes = klines.slice(0, -1).map(k => parseFloat(k[4])); // excluir vela actual
        rsi = calcRSI(closes, RSI_PERIOD);
        rsiCache.set(trade.dateStr, rsi);
        // Pequeña pausa para no saturar la API
        await new Promise(r => setTimeout(r, 200));
      } catch (e) {
        console.log(`ERROR: ${e.message}`);
        rsi = null;
      }
    }

    const vetoed = rsi !== null && rsi > RSI_THRESHOLD;
    console.log(`btcRsi1h=${rsi !== null ? rsi.toFixed(1) : 'N/A'} ${vetoed ? '🚫 VETADO' : '✅ PASA'} → ${trade.outcome} pnl=$${trade.pnl?.toFixed(2)}`);

    results.push({ ...trade, btcRsi1h: rsi, vetoed });
  }

  // ─── Resumen ───────────────────────────────────────────────────────────────
  const passed = results.filter(r => !r.vetoed);
  const vetoed = results.filter(r => r.vetoed);
  const noData = results.filter(r => r.btcRsi1h === null);

  function stats(group, label) {
    if (!group.length) { console.log(`${label}: sin datos`); return; }
    const wins = group.filter(r => r.win).length;
    const wr = (wins / group.length * 100).toFixed(1);
    const totalPnl = group.reduce((s, r) => s + (r.pnl ?? 0), 0);
    const avgPnl = (totalPnl / group.length).toFixed(2);
    const tpCount = group.filter(r => r.outcome === 'TP').length;
    const slCount = group.filter(r => r.outcome === 'SL').length;
    const toCount = group.filter(r => r.outcome === 'TIMEOUT').length;

    console.log(
      `\n${'─'.repeat(50)}\n` +
      ` ${label}\n` +
      `${'─'.repeat(50)}\n` +
      ` N: ${group.length}  WR: ${wr}%  (${wins} wins)\n` +
      ` PnL total: $${totalPnl.toFixed(2)}  avg: $${avgPnl}\n` +
      ` TP: ${tpCount}  SL: ${slCount}  TIMEOUT: ${toCount}\n` +
      ` RSI rango: ${Math.min(...group.map(r => r.btcRsi1h ?? 0)).toFixed(1)} – ${Math.max(...group.map(r => r.btcRsi1h ?? 0)).toFixed(1)}`
    );

    // Distribución por outcome
    const byOutcome = {};
    for (const r of group) {
      byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + (r.pnl ?? 0);
    }
    for (const [o, p] of Object.entries(byOutcome)) {
      console.log(`   ${o}: $${p.toFixed(2)}`);
    }
  }

  console.log('\n\n' + '═'.repeat(50));
  console.log(' RESULTADOS — BTC RSI 1h veto impacto en NEAR SHORT');
  console.log('═'.repeat(50));
  console.log(` Threshold: btcRsi1h > ${RSI_THRESHOLD} → VETO`);

  stats(passed, `✅ PASARÍA el filtro (rsi ≤ ${RSI_THRESHOLD})`);
  stats(vetoed, `🚫 VETADO por filtro (rsi > ${RSI_THRESHOLD})`);
  if (noData.length) console.log(`\n⚠️  Sin datos RSI: ${noData.length} trades`);

  // Veredicto
  const passedWR = passed.length ? passed.filter(r => r.win).length / passed.length : 0;
  const vetoedWR = vetoed.length ? vetoed.filter(r => r.win).length / vetoed.length : 0;
  const passedPnl = passed.reduce((s, r) => s + (r.pnl ?? 0), 0);
  const vetoedPnl = vetoed.reduce((s, r) => s + (r.pnl ?? 0), 0);

  console.log('\n' + '═'.repeat(50));
  if (vetoed.length === 0) {
    console.log(' ⚠️  No hay trades en zona RSI > 57 para comparar');
  } else {
    const wrDiff = ((passedWR - vetoedWR) * 100).toFixed(1);
    const verdict = parseFloat(wrDiff) > 0
      ? `✅ El filtro MEJORA: trades pasados tienen +${wrDiff}% mejor WR`
      : `❌ El filtro EMPEORA: trades vetados tenían +${Math.abs(parseFloat(wrDiff)).toFixed(1)}% mejor WR`;
    console.log(` VEREDICTO: ${verdict}`);
    console.log(` PnL evitado (trades vetados): $${vetoedPnl.toFixed(2)}`);
    console.log(` PnL habilitado (trades pasados): $${passedPnl.toFixed(2)}`);
  }
  console.log('═'.repeat(50) + '\n');
}

main().catch(console.error);
