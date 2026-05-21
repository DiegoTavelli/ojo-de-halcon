'use strict';
// validate-btc-rsi-live-vs-closed.cjs
// Compara el impacto del filtro BTC RSI 1h en NEAR SHORTs usando dos métodos:
//
//   MÉTODO A (actual producción): RSI sobre velas 1h CERRADAS (slice -1)
//     → Excluye la vela en curso. Más conservador, nunca usa datos parciales.
//
//   MÉTODO B (vela fresca): RSI incluyendo la vela 1h EN CURSO
//     → Si BTC está girando dentro de la vela, puede habilitar señales que A bloquea.
//
// Limitación importante: los JSONL solo tienen fecha (no hora exacta de entrada).
// Usamos medianoche UTC + 6h como proxy del horario medio de operación.
// Para el análisis de "hoy" (intraday) la diferencia es la más relevante.

const fs    = require('fs');
const path  = require('path');
const https = require('https');

const DATA_DIR      = path.join(__dirname, 'pressure-data', 'NEARUSDT');
const RSI_THRESHOLD = 57;
const RSI_PERIOD    = 14;
const KLINES_LIMIT  = RSI_PERIOD + 16; // warmup
const BASE          = 'https://fapi.binance.com';

// Offset horario para simular entrada intraday (6h UTC = hora media de Asia/Europa)
const ENTRY_HOUR_OFFSET_MS = 6 * 60 * 60 * 1000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fetchKlines(symbol, interval, endTime, limit) {
  return new Promise((resolve, reject) => {
    const url = `${BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&endTime=${endTime}&limit=${limit}`;
    https.get(url, (res) => {
      let raw = '';
      res.on('data', d => raw += d);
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

function dateStrToMs(str) {
  return new Date(str + 'T00:00:00Z').getTime();
}

// ─── Parse trades ─────────────────────────────────────────────────────────────

function parseTrades() {
  const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.jsonl'));
  const trades = [];

  for (const file of files) {
    const parts = file.replace('.jsonl', '').split('-');
    const dateStr = parts.slice(0, 3).join('-');
    if (parts[3] !== 'SHORT') continue;

    const lines = fs.readFileSync(path.join(DATA_DIR, file), 'utf8')
      .split('\n').filter(Boolean).map(l => JSON.parse(l));

    const openLine  = lines.find(l => l.type === 'OPEN');
    const closeLine = lines.find(l => l.type === 'CLOSE');
    if (!openLine || !closeLine) continue;

    trades.push({
      file,
      dateStr,
      // Proxy: medianoche UTC + 6h (hora media de Asia/Europa)
      entryTs: dateStrToMs(dateStr) + ENTRY_HOUR_OFFSET_MS,
      pnl: closeLine.pnl,
      win: closeLine.win,
      outcome: closeLine.outcome,
    });
  }

  trades.sort((a, b) => a.entryTs - b.entryTs);
  return trades;
}

// ─── Stats ────────────────────────────────────────────────────────────────────

function stats(group, label) {
  if (!group.length) { console.log(`${label}: sin datos`); return; }
  const wins = group.filter(r => r.win).length;
  const wr   = (wins / group.length * 100).toFixed(1);
  const pnl  = group.reduce((s, r) => s + (r.pnl ?? 0), 0);
  const avg  = (pnl / group.length).toFixed(2);
  console.log(`  ${label.padEnd(42)} N=${String(group.length).padStart(3)}  WR=${wr}%  PnL=$${pnl.toFixed(2)}  avg=$${avg}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const trades = parseTrades();
  console.log(`\nNEARUSDT SHORTs: ${trades.length} trades`);
  console.log(`Proxy entrada: medianoche UTC + 6h (simulación Asia/Europa)\n`);

  // Cache por fecha para no llamar 2× la misma fecha
  // Guardamos la respuesta completa de klines (con última vela)
  const klinesCache = new Map(); // dateStr → klines[] completo

  const results = [];

  for (const trade of trades) {
    process.stdout.write(`  ${trade.dateStr} ... `);

    let klines = klinesCache.get(trade.dateStr);
    if (!klines) {
      try {
        const endTime = trade.entryTs + 60_000; // +1 min para incluir vela "en curso"
        klines = await fetchKlines('BTCUSDT', '1h', endTime, KLINES_LIMIT);
        klinesCache.set(trade.dateStr, klines);
        await new Promise(r => setTimeout(r, 200));
      } catch (e) {
        console.log(`ERROR: ${e.message}`);
        results.push({ ...trade, rsiClosed: null, rsiFresh: null });
        continue;
      }
    }

    // Método A: solo velas cerradas (excluye última = vela en curso)
    const closesClosed = klines.slice(0, -1).map(k => parseFloat(k[4]));
    const rsiClosed    = calcRSI(closesClosed, RSI_PERIOD);

    // Método B: incluye vela en curso (usa el close actual de la vela parcial)
    const closesFresh  = klines.map(k => parseFloat(k[4]));
    const rsiFresh     = calcRSI(closesFresh, RSI_PERIOD);

    const passA = rsiClosed <= RSI_THRESHOLD;
    const passB = rsiFresh  <= RSI_THRESHOLD;

    const marker = passA === passB ? '   ' : passA ? '🔴' : '🟢';
    console.log(
      `rsiClosed=${rsiClosed.toFixed(1)} ${passA ? '✅' : '🚫'}  rsiFresh=${rsiFresh.toFixed(1)} ${passB ? '✅' : '🚫'} ${marker} ${trade.outcome} pnl=$${(trade.pnl ?? 0).toFixed(2)}`
    );

    results.push({ ...trade, rsiClosed, rsiFresh });
  }

  // ─── Clasificar por método ─────────────────────────────────────────────────
  const withData = results.filter(r => r.rsiClosed !== null);

  // Método A
  const A_pass   = withData.filter(r => r.rsiClosed <= RSI_THRESHOLD);
  const A_veto   = withData.filter(r => r.rsiClosed >  RSI_THRESHOLD);

  // Método B
  const B_pass   = withData.filter(r => r.rsiFresh  <= RSI_THRESHOLD);
  const B_veto   = withData.filter(r => r.rsiFresh  >  RSI_THRESHOLD);

  // Trades que CAMBIAN de estado entre A y B
  const AvetoBpass = withData.filter(r => r.rsiClosed > RSI_THRESHOLD && r.rsiFresh <= RSI_THRESHOLD);
  const ApassBveto = withData.filter(r => r.rsiClosed <= RSI_THRESHOLD && r.rsiFresh > RSI_THRESHOLD);

  console.log('\n\n' + '═'.repeat(70));
  console.log(' RESULTADOS — BTC RSI 1h: vela cerrada vs vela fresca (NEAR SHORTs)');
  console.log('═'.repeat(70));
  console.log(`  Threshold: btcRsi1h > ${RSI_THRESHOLD} → VETO\n`);

  console.log('── MÉTODO A (vela cerrada, producción actual):');
  stats(A_pass, `✅ Pasa filtro (rsi ≤ ${RSI_THRESHOLD})`);
  stats(A_veto, `🚫 Vetado (rsi > ${RSI_THRESHOLD})`);

  console.log('\n── MÉTODO B (vela fresca, incluye en curso):');
  stats(B_pass, `✅ Pasa filtro (rsi ≤ ${RSI_THRESHOLD})`);
  stats(B_veto, `🚫 Vetado (rsi > ${RSI_THRESHOLD})`);

  console.log('\n── TRADES QUE CAMBIAN DE ESTADO:');
  console.log(`  🟢 A veta pero B habilita: N=${AvetoBpass.length}`);
  if (AvetoBpass.length) {
    const wins = AvetoBpass.filter(r => r.win).length;
    const pnl  = AvetoBpass.reduce((s, r) => s + (r.pnl ?? 0), 0);
    console.log(`     WR=${(wins/AvetoBpass.length*100).toFixed(1)}%  PnL=$${pnl.toFixed(2)}`);
    console.log(`     → Si usáramos vela fresca, estos trades ENTRARÍAN`);
    for (const t of AvetoBpass) {
      console.log(`       ${t.dateStr}  rsiClosed=${t.rsiClosed.toFixed(1)} rsiFresh=${t.rsiFresh.toFixed(1)}  ${t.outcome}  $${(t.pnl??0).toFixed(2)}`);
    }
  }

  console.log(`\n  🔴 A habilita pero B veta: N=${ApassBveto.length}`);
  if (ApassBveto.length) {
    const wins = ApassBveto.filter(r => r.win).length;
    const pnl  = ApassBveto.reduce((s, r) => s + (r.pnl ?? 0), 0);
    console.log(`     WR=${(wins/ApassBveto.length*100).toFixed(1)}%  PnL=$${pnl.toFixed(2)}`);
    console.log(`     → Si usáramos vela fresca, estos trades SE PERDERÍAN`);
  }

  // Veredicto
  const pnlA_pass = A_pass.reduce((s, r) => s + (r.pnl ?? 0), 0);
  const pnlB_pass = B_pass.reduce((s, r) => s + (r.pnl ?? 0), 0);
  const wrA = A_pass.length ? (A_pass.filter(r => r.win).length / A_pass.length * 100).toFixed(1) : 'n/a';
  const wrB = B_pass.length ? (B_pass.filter(r => r.win).length / B_pass.length * 100).toFixed(1) : 'n/a';

  console.log('\n' + '═'.repeat(70));
  console.log(' VEREDICTO');
  console.log('─'.repeat(70));
  console.log(`  Método A (actual):   ${A_pass.length} trades pasan  WR=${wrA}%  PnL=$${pnlA_pass.toFixed(2)}`);
  console.log(`  Método B (fresco):   ${B_pass.length} trades pasan  WR=${wrB}%  PnL=$${pnlB_pass.toFixed(2)}`);
  console.log(`  Diferencia PnL:      ${pnlB_pass >= pnlA_pass ? '+' : ''}$${(pnlB_pass - pnlA_pass).toFixed(2)} a favor de ${pnlB_pass >= pnlA_pass ? 'B (fresco)' : 'A (actual)'}`);
  console.log(`  Trades extra con B:  ${B_pass.length - A_pass.length > 0 ? '+' : ''}${B_pass.length - A_pass.length}`);
  console.log('═'.repeat(70) + '\n');

  console.log('⚠️  LIMITACIÓN: sin timestamp exacto de entrada usamos +6h UTC como proxy.');
  console.log('   La diferencia real en producción puede ser mayor o menor según la hora de las señales.\n');
}

main().catch(console.error);
