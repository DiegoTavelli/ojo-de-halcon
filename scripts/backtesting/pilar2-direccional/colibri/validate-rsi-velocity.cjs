'use strict';
/**
 * validate-rsi-velocity.cjs
 *
 * Hipótesis: el RSI 15m en aceleración (pendiente positiva) antes de una señal SHORT
 * predice peor resultado — el precio está en impulso, no en agotamiento.
 *
 * Método:
 *   Para cada SHORT aprobado por Claude en el backtest smcbb:
 *   1. Fetch de las últimas 20 velas 15m cerradas antes del entry
 *   2. Cálculo de RSI(14) en cada uno de los últimos 5 cierres (= últimas 4 velas × 15m = 1h)
 *   3. Pendiente = rsi[-1] - rsi[-4]  (cambio en los últimos 45 minutos)
 *   4. Correlación pendiente → PnL / WR
 *
 * Uso:
 *   node validate-rsi-velocity.cjs
 *   node validate-rsi-velocity.cjs --symbol=LINKUSDT
 *   node validate-rsi-velocity.cjs --symbol=ALL
 */

const fs    = require('fs');
const path  = require('path');
const https = require('https');

// ─── Args ─────────────────────────────────────────────────────────────────────

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.join('=')];
  })
);

const SYMBOL_ARG  = (args.symbol ?? 'LINKUSDT').toUpperCase();
const ALL_SYMBOLS = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const SYMBOLS     = SYMBOL_ARG === 'ALL' ? ALL_SYMBOLS : [SYMBOL_ARG];

const BASE_FAPI   = 'https://fapi.binance.com';
const TRADES_DIR  = path.resolve(__dirname, '../../../../../../binance bot/binance-front/public/pilar2');
const BATCH       = 8;
const SLEEP_MS    = 300;

// ─── HTTP ─────────────────────────────────────────────────────────────────────

function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      let raw = '';
      res.on('data', d => (raw += d));
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); }
        catch (e) { reject(new Error(`Parse error [${url}]: ${e.message}`)); }
      });
    }).on('error', e => reject(new Error(`HTTP [${url}]: ${e.message}`)));
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ─── RSI Wilder ───────────────────────────────────────────────────────────────

function calcRSI(closes, period = 14) {
  if (closes.length < period + 1) return null;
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

// ─── RSI 15m history antes del entry ──────────────────────────────────────────
// Retorna array de los últimos N valores de RSI calculados sobre velas 15m cerradas.
// Cada elemento corresponde a un cierre de vela 15m (más reciente al final).

async function getRsiHistory(symbol, entryTimeMs, count = 5) {
  // Pedimos 20 velas para tener warmup del RSI (14 períodos) + los últimos count valores
  const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=15m&endTime=${entryTimeMs}&limit=20`;
  const rows = await fetchJSON(url);

  // Solo velas completamente cerradas antes del entry
  const closed = rows.filter(r => r[6] < entryTimeMs);
  if (closed.length < 16) return null;

  const allCloses = closed.map(r => parseFloat(r[4]));

  // Calcular RSI en cada ventana de las últimas `count` velas
  const history = [];
  for (let i = count - 1; i >= 0; i--) {
    const slice = allCloses.slice(0, allCloses.length - i);
    const rsi   = calcRSI(slice, 14);
    if (rsi !== null) history.push(parseFloat(rsi.toFixed(2)));
  }

  if (history.length < count) return null;

  // Pendiente: diferencia entre el RSI más reciente y el de hace (count-1) velas
  // count=5 → compara rsi[-1] vs rsi[-5] = cambio en los últimos 60 minutos (4 × 15m)
  const slope = history[history.length - 1] - history[0];

  return { history, slope, rsiAtEntry: history[history.length - 1] };
}

// ─── Cargar trades ────────────────────────────────────────────────────────────

function loadShorts(symbols) {
  const trades = [];
  for (const sym of symbols) {
    const file = path.join(TRADES_DIR, `colibri-smcbb-${sym}-trades.json`);
    if (!fs.existsSync(file)) { console.warn(`  ⚠️  No encontrado: ${file}`); continue; }
    const raw   = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const list  = Array.isArray(raw) ? raw : raw.trades;
    list
      .filter(t => t.direction === 'SHORT' && t.claudeDecision === 'ENTRAR' && t.entryTime)
      .forEach(t => trades.push({ ...t, symbol: sym }));
  }
  return trades;
}

// ─── Stats ────────────────────────────────────────────────────────────────────

function stats(group) {
  const n   = group.length;
  if (!n) return { n: 0, wr: '-', pnl: 0, avg: '-' };
  const pnl = group.reduce((s, t) => s + t.pnl, 0);
  const wr  = (group.filter(t => t.pnl > 0).length / n * 100).toFixed(1);
  return { n, wr, pnl, avg: (pnl / n).toFixed(2) };
}

function row(label, group, base) {
  const s     = stats(group);
  const delta = base !== undefined ? s.pnl - stats(base).pnl : null;
  const sign  = delta !== null && delta >= 0 ? '+' : '';
  const d     = delta !== null ? `  Δ=${sign}$${delta.toFixed(0)}` : '';
  return (
    label.padEnd(30) +
    `N=${String(s.n).padStart(4)}  ` +
    `WR=${String(s.wr).padStart(5)}%  ` +
    `PnL=$${String(s.pnl.toFixed(0)).padStart(6)}  ` +
    `avg=$${String(s.avg).padStart(6)}${d}`
  );
}

const SEP  = '═'.repeat(76);
const SEP2 = '─'.repeat(76);

// ─── Main ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log(`\n${SEP}`);
  console.log(' Colibrí — RSI Velocity Backtest');
  console.log(` Símbolo: ${SYMBOLS.join(', ')}  |  Período RSI: 14  |  Ventana slope: 4 velas × 15m = 60min`);
  console.log(SEP);

  // 1. Cargar trades
  const trades = loadShorts(SYMBOLS);
  console.log(`\n  Trades SHORT aprobados: ${trades.length}`);

  // 2. Fetch RSI history por trade (batch)
  console.log(`  Fetching RSI 15m history (${trades.length} trades, batch ${BATCH})...\n`);

  const results = [];
  for (let i = 0; i < trades.length; i += BATCH) {
    const batch   = trades.slice(i, i + BATCH);
    const fetched = await Promise.allSettled(
      batch.map(async t => {
        const entryMs  = t.entryTime * 1000;
        const rsiData  = await getRsiHistory(t.symbol, entryMs, 5);
        if (!rsiData) return null;
        return { ...t, ...rsiData };
      })
    );
    for (const r of fetched) {
      if (r.status === 'fulfilled' && r.value) results.push(r.value);
    }
    process.stdout.write(`\r  Procesados: ${Math.min(i + BATCH, trades.length)}/${trades.length}...`);
    if (i + BATCH < trades.length) await sleep(SLEEP_MS);
  }
  console.log(`\n  Con datos RSI: ${results.length}  |  Sin datos (omitidos): ${trades.length - results.length}`);

  // 3. Análisis

  // ── A. Distribución por slope ──────────────────────────────────────────────
  console.log(`\n${SEP}`);
  console.log(' A — Distribución por pendiente RSI 15m (últimos 60 min antes de entrar)');
  console.log(SEP);
  console.log('  Pendiente = rsi_actual - rsi_hace_60min (4 velas × 15m)\n');

  const slopeBuckets = [
    { label: 'Cayendo fuerte  < -8',  fn: t => t.slope < -8  },
    { label: 'Cayendo         -8 a -4', fn: t => t.slope >= -8 && t.slope < -4 },
    { label: 'Cayendo leve    -4 a -1', fn: t => t.slope >= -4 && t.slope < -1 },
    { label: 'Plano           -1 a +1', fn: t => t.slope >= -1 && t.slope <= 1 },
    { label: 'Subiendo leve  +1 a +4', fn: t => t.slope > 1  && t.slope <= 4 },
    { label: 'Subiendo        +4 a +8', fn: t => t.slope > 4  && t.slope <= 8 },
    { label: 'Subiendo fuerte > +8',    fn: t => t.slope > 8  },
  ];

  console.log(`  ${'Pendiente'.padEnd(30)} ${'N'.padStart(4)}  ${'WR'.padStart(6)}  ${'PnL'.padStart(8)}  ${'avg'.padStart(7)}`);
  console.log(`  ${SEP2}`);
  for (const b of slopeBuckets) {
    const g = results.filter(b.fn);
    if (!g.length) continue;
    console.log('  ' + row(b.label, g, results));
  }

  // ── B. Cortes: veto si pendiente > X ──────────────────────────────────────
  console.log(`\n${SEP}`);
  console.log(' B — Cortes: veto SHORT si pendiente RSI > X (RSI acelerando en contra)');
  console.log(SEP);
  console.log(`  BASE: ${row('', results)}\n`);

  for (const th of [2, 3, 4, 5, 6, 8, 10]) {
    const blocked = results.filter(t => t.slope > th);
    const pass    = results.filter(t => t.slope <= th);
    const bs      = stats(blocked);
    const ps      = stats(pass);
    const delta   = ps.pnl - stats(results).pnl;
    const verdict = delta > 50 ? '✅ mejora' : delta > 0 ? '✅ leve' : delta > -50 ? '⚠️  marginal' : '❌ empeora';
    console.log(
      `  slope > ${String(th).padEnd(3)}` +
      `  bloquea=${String(blocked.length).padStart(4)} (WR ${String(bs.wr).padStart(5)}%)` +
      `  pasan: N=${String(ps.n).padStart(4)} WR=${String(ps.wr).padStart(5)}% PnL=$${ps.pnl.toFixed(0).padStart(6)} avg=$${ps.avg.padStart(6)}` +
      `  Δ=${(delta >= 0 ? '+' : '')}$${delta.toFixed(0).padStart(6)}  ${verdict}`
    );
  }

  // ── C. Slope + RSI absoluto combinado ─────────────────────────────────────
  console.log(`\n${SEP}`);
  console.log(' C — Combinado: pendiente > X AND rsi_entry > Y');
  console.log(SEP);
  console.log('  (ambas condiciones deben cumplirse para vetar)\n');

  const combos = [
    { sl: 3, ri: 63 },
    { sl: 3, ri: 65 },
    { sl: 4, ri: 63 },
    { sl: 4, ri: 65 },
    { sl: 5, ri: 60 },
    { sl: 5, ri: 63 },
    { sl: 5, ri: 65 },
    { sl: 6, ri: 65 },
    { sl: 8, ri: 65 },
  ];

  for (const { sl, ri } of combos) {
    const blocked = results.filter(t => t.slope > sl && t.rsiAtEntry > ri);
    const pass    = results.filter(t => !(t.slope > sl && t.rsiAtEntry > ri));
    const bs      = stats(blocked);
    const ps      = stats(pass);
    const delta   = ps.pnl - stats(results).pnl;
    const verdict = delta > 50 ? '✅ mejora' : delta > 0 ? '✅ leve' : delta > -50 ? '⚠️  marginal' : '❌ empeora';
    console.log(
      `  slope>${sl} + RSI>${ri}` +
      `  bloquea=${String(blocked.length).padStart(4)} (WR ${String(bs.wr).padStart(5)}%)` +
      `  pasan: N=${String(ps.n).padStart(4)} WR=${String(ps.wr).padStart(5)}% PnL=$${ps.pnl.toFixed(0).padStart(6)}` +
      `  Δ=${(delta >= 0 ? '+' : '')}$${delta.toFixed(0).padStart(6)}  ${verdict}`
    );
  }

  // ── D. Detalle de los peores trades — ¿qué pendiente tenían? ──────────────
  console.log(`\n${SEP}`);
  console.log(' D — Top 15 peores trades: pendiente RSI que tenían al entrar');
  console.log(SEP);

  const worst = [...results].sort((a, b) => a.pnl - b.pnl).slice(0, 15);
  console.log(`  ${'SYM'.padEnd(11)} ${'PnL'.padStart(7)}  ${'RSI entry'.padStart(10)}  ${'Slope 60min'.padStart(12)}  ${'RSI history (4 prev → entry)'}  Outcome`);
  console.log(`  ${SEP2}`);
  for (const t of worst) {
    const hist = t.history.map(v => v.toFixed(1)).join(' → ');
    const sDir = t.slope > 2 ? '📈' : t.slope < -2 ? '📉' : '➡️';
    console.log(
      `  ${t.symbol.padEnd(11)}` +
      `${'$' + t.pnl.toFixed(2)}`.padStart(8) + '  ' +
      `${t.rsiAtEntry.toFixed(1).padStart(10)}  ` +
      `${sDir} ${(t.slope >= 0 ? '+' : '') + t.slope.toFixed(1)}`.padStart(12) + '  ' +
      `[${hist}]  ` +
      (t.result ?? t.outcome ?? '-')
    );
  }

  // ── E. Mejores trades — ¿qué pendiente tenían? ────────────────────────────
  console.log(`\n${SEP}`);
  console.log(' E — Top 15 mejores trades: pendiente RSI que tenían al entrar');
  console.log(SEP);

  const best = [...results].sort((a, b) => b.pnl - a.pnl).slice(0, 15);
  console.log(`  ${'SYM'.padEnd(11)} ${'PnL'.padStart(7)}  ${'RSI entry'.padStart(10)}  ${'Slope 60min'.padStart(12)}  ${'RSI history (4 prev → entry)'}  Outcome`);
  console.log(`  ${SEP2}`);
  for (const t of best) {
    const hist = t.history.map(v => v.toFixed(1)).join(' → ');
    const sDir = t.slope > 2 ? '📈' : t.slope < -2 ? '📉' : '➡️';
    console.log(
      `  ${t.symbol.padEnd(11)}` +
      `${'$' + t.pnl.toFixed(2)}`.padStart(8) + '  ' +
      `${t.rsiAtEntry.toFixed(1).padStart(10)}  ` +
      `${sDir} ${(t.slope >= 0 ? '+' : '') + t.slope.toFixed(1)}`.padStart(12) + '  ' +
      `[${hist}]  ` +
      (t.result ?? t.outcome ?? '-')
    );
  }

  // ── F. Correlación slope → win/loss (resumen) ─────────────────────────────
  console.log(`\n${SEP}`);
  console.log(' F — Correlación visual slope → resultado');
  console.log(SEP);

  const winners = results.filter(t => t.pnl > 0);
  const losers  = results.filter(t => t.pnl <= 0);
  const avgSlopeWin  = (winners.reduce((s, t) => s + t.slope, 0) / winners.length).toFixed(2);
  const avgSlopeLoss = (losers.reduce((s, t)  => s + t.slope, 0) / losers.length).toFixed(2);
  const sorted       = [...results].sort((a,b) => a.slope - b.slope);
  const medSlope     = sorted.length ? sorted[Math.floor(sorted.length/2)].slope.toFixed(2) : 'n/a';

  console.log(`\n  Pendiente promedio en ganadores:  ${avgSlopeWin}`);
  console.log(`  Pendiente promedio en perdedores: ${avgSlopeLoss}`);
  console.log(`  Pendiente mediana (todos):        ${medSlope}`);

  const slopeHigh = results.filter(t => t.slope > 5);
  const slopeLow  = results.filter(t => t.slope < -5);
  const slopeFlat = results.filter(t => t.slope >= -5 && t.slope <= 5);
  console.log(`\n  RSI acelerando (slope > +5):  WR=${stats(slopeHigh).wr}%  N=${slopeHigh.length}`);
  console.log(`  RSI plano (-5 a +5):          WR=${stats(slopeFlat).wr}%  N=${slopeFlat.length}`);
  console.log(`  RSI cayendo (slope < -5):     WR=${stats(slopeLow).wr}%   N=${slopeLow.length}`);

  console.log(`\n${SEP}\n`);
})();
