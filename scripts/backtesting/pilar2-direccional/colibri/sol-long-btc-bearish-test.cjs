'use strict';
// sol-long-btc-bearish-test.cjs
// Analiza si BTC BEARISH debería ser veto duro para SOL LONG.
// Compara: A (actual: -2 penalty, pasa si score>=3) vs B (veto duro BTC BEARISH).

const fs   = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'pressure-data', 'SOLUSDT');
const MARGIN   = 200;
const LEVERAGE = 12;

function readTrade(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l));

  const open  = lines.find(l => l.type === 'OPEN');
  const close = lines.find(l => l.type === 'CLOSE');
  if (!open || !close) return null;

  const candles = lines.filter(l => l.t !== undefined && l.price !== undefined);

  return {
    file:        path.basename(filePath),
    direction:   open.direction,
    entryPrice:  open.entryPrice,
    btcBias:     open.btcBias ?? null,
    mechaPct:    open.mechaPct ?? 0,
    score:       open.score ?? 0,
    originalOutcome: close.outcome,
    originalPnl:     close.pnl,
    originalWin:     close.win,
    candles,
  };
}

function simulate(candles, entryPrice) {
  const favMove = (p) => (p - entryPrice) / entryPrice;

  const TP = 0.010, SL = 0.010;
  const LOCK_TRIGGER = 0.008, LOCK_FLOOR = 0.007;
  const PRESSURE_MIN = 0.003, PRESSURE_TH = 5;

  let slFloor = -SL;
  let lockFired = false;

  for (const c of candles) {
    const move = favMove(c.price);

    if (!lockFired && move >= LOCK_TRIGGER) {
      lockFired = true;
      slFloor = LOCK_FLOOR;
    }

    if (move <= -SL)
      return { outcome: 'SL_HIT',       pnlPct: -SL,      lockFired };
    if (lockFired && move < slFloor)
      return { outcome: 'LOCK_HIT',     pnlPct: slFloor,  lockFired };
    if (move >= TP)
      return { outcome: 'TP_HIT',       pnlPct: TP,       lockFired };
    if (move <= -PRESSURE_MIN && c.exitScore >= PRESSURE_TH)
      return { outcome: 'PRESSURE_EXIT', pnlPct: move,    lockFired };
  }

  const last = candles[candles.length - 1];
  return { outcome: 'TIMEOUT', pnlPct: last ? favMove(last.price) : 0, lockFired };
}

function stats(results, label) {
  const n = results.length;
  if (!n) { console.log(`  ${label}: sin datos`); return 0; }
  const wins = results.filter(r => r.pnlPct > 0).length;
  const wr   = (wins / n * 100).toFixed(1);
  const pnl  = results.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
  const avg  = (pnl / n).toFixed(2);

  const byOutcome = {};
  for (const r of results) {
    if (!byOutcome[r.outcome]) byOutcome[r.outcome] = { n: 0, pnl: 0 };
    byOutcome[r.outcome].n++;
    byOutcome[r.outcome].pnl += MARGIN * LEVERAGE * r.pnlPct;
  }

  console.log(`  ${label.padEnd(40)} N=${String(n).padStart(3)}  WR=${wr}%  PnL=$${pnl.toFixed(2)}  avg=$${avg}`);
  for (const [o, d] of Object.entries(byOutcome).sort((a,b) => b[1].n - a[1].n)) {
    console.log(`    ${o.padEnd(16)} N=${String(d.n).padStart(3)} (${(d.n/n*100).toFixed(0)}%)  $${d.pnl.toFixed(2)}`);
  }
  return pnl;
}

function main() {
  const files = fs.readdirSync(DATA_DIR)
    .filter(f => f.endsWith('.jsonl') && f.includes('-LONG-'))
    .sort();

  const trades = files
    .map(f => readTrade(path.join(DATA_DIR, f)))
    .filter(t => t && t.direction === 'LONG' && t.candles.length > 0);

  // Simular todos
  const results = trades.map(t => ({
    ...t,
    ...simulate(t.candles, t.entryPrice),
  }));

  // Separar por btcBias
  const withBias  = results.filter(r => r.btcBias !== null);
  const noBias    = results.filter(r => r.btcBias === null);
  const bullish   = withBias.filter(r => r.btcBias === 'BULLISH');
  const neutral   = withBias.filter(r => r.btcBias === 'NEUTRAL');
  const bearish   = withBias.filter(r => r.btcBias === 'BEARISH');

  console.log(`\n${'═'.repeat(68)}`);
  console.log(` SOL LONG — BTC BIAS ANALYSIS — ${trades.length} trades`);
  console.log(` Margen ref: $${MARGIN} × ${LEVERAGE}x`);
  console.log(`${'═'.repeat(68)}\n`);

  console.log('── DISTRIBUCIÓN POR BTC BIAS:\n');
  console.log(`  Total trades:     ${results.length}`);
  console.log(`  Sin btcBias data: ${noBias.length}`);
  console.log(`  Con btcBias data: ${withBias.length}\n`);

  stats(bullish,  'BTC BULLISH');
  console.log();
  stats(neutral,  'BTC NEUTRAL');
  console.log();
  stats(bearish,  'BTC BEARISH');
  console.log();
  stats(withBias, 'TODOS (con btcBias)');

  // ─── Config A vs B ───────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(68)}`);
  console.log(` CONFIG A (actual) vs CONFIG B (veto duro BEARISH)`);
  console.log(`${'═'.repeat(68)}\n`);

  const pnlA = results.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
  const winsA = results.filter(r => r.pnlPct > 0).length;
  console.log(`  A — sin veto BEARISH  N=${results.length}  WR=${(winsA/results.length*100).toFixed(1)}%  PnL=$${pnlA.toFixed(2)}`);

  // Config B: veta todos los BEARISH (que tienen btcBias data)
  const passB   = results.filter(r => r.btcBias !== 'BEARISH');
  const vetoB   = results.filter(r => r.btcBias === 'BEARISH');
  const pnlB    = passB.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
  const pnlVetoB = vetoB.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
  const winsB   = passB.filter(r => r.pnlPct > 0).length;
  const delta   = pnlB - pnlA;
  const sign    = delta >= 0 ? '+' : '';
  console.log(`  B — veto BTC BEARISH  N=${passB.length}  WR=${(winsB/passB.length*100).toFixed(1)}%  PnL=$${pnlB.toFixed(2)}  Δ vs A: ${sign}$${delta.toFixed(2)}`);
  console.log(`  Vetados: N=${vetoB.length}  PnL evitado=$${pnlVetoB.toFixed(2)}`);

  // ─── Detalle trades BEARISH ───────────────────────────────────────────────
  console.log(`\n${'═'.repeat(68)}`);
  console.log(` DETALLE — LONGs con BTC BEARISH (N=${bearish.length})`);
  console.log(`${'─'.repeat(68)}`);
  if (!bearish.length) {
    console.log('  Sin trades con BTC BEARISH');
  } else {
    console.log(`  ${'Fecha/File'.padEnd(34)} ${'Mecha'.padEnd(7)} ${'Score'.padEnd(6)} ${'Outcome'.padEnd(15)} ${'PnL'}`);
    const sorted = [...bearish].sort((a,b) => a.file.localeCompare(b.file));
    for (const t of sorted) {
      const pnl  = MARGIN * LEVERAGE * t.pnlPct;
      const sign = pnl >= 0 ? '+' : '';
      console.log(`  ${t.file.replace('.jsonl','').padEnd(34)} ${(t.mechaPct.toFixed(1)+'%').padEnd(7)} ${String(t.score).padEnd(6)} ${t.outcome.padEnd(15)} ${sign}$${pnl.toFixed(2)}`);
    }
  }
  console.log(`${'═'.repeat(68)}\n`);
}

main();
