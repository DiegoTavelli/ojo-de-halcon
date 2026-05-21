'use strict';
// sol-long-mecha-test.cjs
// Testa vetos de mecha en SOL LONG usando los JSONL de pressure-data.
// Simula el outcome real del trade (TP/SL/PRESSURE/TIMEOUT) sobre las velas 1m.
//
// Configs:
//   A (actual):  sin veto mecha para LONG
//   B:           veto mecha ≥ 60%
//   C:           veto mecha ≥ 50%
//   D:           veto mecha ≥ 40%
//
// Además muestra distribución WR/PnL por bucket de mecha para encontrar el umbral óptimo.

const fs   = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'pressure-data', 'SOLUSDT');
const MARGIN   = 50;
const LEVERAGE = 12;

// ─── Leer JSONL ───────────────────────────────────────────────────────────────

function readTrade(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l));

  const open  = lines.find(l => l.type === 'OPEN');
  const close = lines.find(l => l.type === 'CLOSE');
  if (!open || !close) return null;

  const candles = lines.filter(l => l.t !== undefined && l.price !== undefined);

  return {
    file:       path.basename(filePath),
    direction:  open.direction,
    entryPrice: open.entryPrice,
    mechaPct:   open.mechaPct ?? 0,
    volRatio:   open.volRatio ?? 0,
    rsi15m:     open.rsi15m ?? 50,
    originalOutcome: close.outcome,
    originalPnl:     close.pnl,
    originalWin:     close.win,
    candles,
  };
}

// ─── Simular trade con params actuales de producción ─────────────────────────
// TP=1%, SL=1%, lock 0.8%→0.7%, pressure threshold=5 @ ≥0.3% pérdida

function simulate(candles, entryPrice, direction) {
  const favMove = direction === 'LONG'
    ? (p) => (p - entryPrice) / entryPrice
    : (p) => (entryPrice - p) / entryPrice;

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

// ─── Stats ────────────────────────────────────────────────────────────────────

function stats(results, label) {
  const n = results.length;
  if (!n) { console.log(`  ${label}: sin datos`); return; }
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

  console.log(`  ${label.padEnd(38)} N=${String(n).padStart(3)}  WR=${wr}%  PnL=$${pnl.toFixed(2)}  avg=$${avg}`);
  for (const [o, d] of Object.entries(byOutcome).sort((a,b) => b[1].n - a[1].n)) {
    console.log(`    ${o.padEnd(16)} N=${String(d.n).padStart(3)} (${(d.n/n*100).toFixed(0)}%)  $${d.pnl.toFixed(2)}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const files = fs.readdirSync(DATA_DIR)
    .filter(f => f.endsWith('.jsonl') && f.includes('-LONG-'))
    .sort();

  const trades = files
    .map(f => readTrade(path.join(DATA_DIR, f)))
    .filter(t => t && t.direction === 'LONG' && t.candles.length > 0);

  console.log(`\n${'═'.repeat(64)}`);
  console.log(` SOL LONG — ANÁLISIS MECHA — ${trades.length} trades`);
  console.log(` Margen ref: $${MARGIN} × ${LEVERAGE}x`);
  console.log(`${'═'.repeat(64)}\n`);

  // Simular todos
  const results = trades.map(t => ({
    ...t,
    ...simulate(t.candles, t.entryPrice, 'LONG'),
  }));

  // ─── Distribución por bucket de mecha ─────────────────────────────────────
  console.log('── DISTRIBUCIÓN POR MECHA (todos los LONGs):\n');
  const buckets = [
    { label: 'mecha  0-20%', fn: r => r.mechaPct < 20 },
    { label: 'mecha 20-40%', fn: r => r.mechaPct >= 20 && r.mechaPct < 40 },
    { label: 'mecha 40-60%', fn: r => r.mechaPct >= 40 && r.mechaPct < 60 },
    { label: 'mecha 60-80%', fn: r => r.mechaPct >= 60 && r.mechaPct < 80 },
    { label: 'mecha  80%+ ', fn: r => r.mechaPct >= 80 },
  ];

  for (const b of buckets) {
    stats(results.filter(b.fn), b.label);
  }

  // ─── Configs A / B / C / D ─────────────────────────────────────────────────
  const VETOS = [
    { name: 'A — sin veto mecha     (actual)', threshold: 999 },
    { name: 'B — veto mecha ≥ 60%',           threshold: 60  },
    { name: 'C — veto mecha ≥ 50%',           threshold: 50  },
    { name: 'D — veto mecha ≥ 40%',           threshold: 40  },
  ];

  for (const cfg of VETOS) {
    const pass   = results.filter(r => r.mechaPct <  cfg.threshold);
    const vetoed = results.filter(r => r.mechaPct >= cfg.threshold);

    const pnlPass  = pass.reduce((s,r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
    const pnlVeto  = vetoed.reduce((s,r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
    const wrPass   = pass.length   ? (pass.filter(r=>r.pnlPct>0).length   / pass.length   * 100).toFixed(1) : '-';
    const wrVeto   = vetoed.length ? (vetoed.filter(r=>r.pnlPct>0).length / vetoed.length * 100).toFixed(1) : '-';

    console.log(`\n${'─'.repeat(64)}`);
    console.log(` CONFIG ${cfg.name}`);
    console.log(`${'─'.repeat(64)}`);
    console.log(`  Pasan   N=${String(pass.length).padStart(3)}  WR=${wrPass}%  PnL=$${pnlPass.toFixed(2)}`);
    console.log(`  Vetados N=${String(vetoed.length).padStart(3)}  WR=${wrVeto}%  PnL evitado=$${pnlVeto.toFixed(2)}`);

    if (cfg.threshold < 999) {
      const delta = pnlPass - results.reduce((s,r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
      const sign = delta >= 0 ? '+' : '';
      console.log(`  Δ vs actual: ${sign}$${delta.toFixed(2)}`);
    }
  }

  // ─── Detalle de trades con mecha alta ─────────────────────────────────────
  console.log(`\n${'═'.repeat(64)}`);
  console.log(` DETALLE — LONGs con mecha ≥ 60%`);
  console.log(`${'─'.repeat(64)}`);
  const highMecha = results.filter(r => r.mechaPct >= 60)
    .sort((a,b) => b.mechaPct - a.mechaPct);

  if (!highMecha.length) {
    console.log('  Sin trades con mecha ≥ 60%');
  } else {
    console.log(`  ${'Fecha'.padEnd(22)} ${'Mecha'.padEnd(8)} ${'Vol'.padEnd(6)} ${'RSI'.padEnd(6)} ${'Outcome'.padEnd(14)} ${'PnL'}`);
    for (const t of highMecha) {
      const pnl = MARGIN * LEVERAGE * t.pnlPct;
      const sign = pnl >= 0 ? '+' : '';
      console.log(`  ${t.file.replace('.jsonl','').padEnd(22)} ${(t.mechaPct.toFixed(1)+'%').padEnd(8)} ${t.volRatio.toFixed(2).padEnd(6)} ${t.rsi15m.toFixed(1).padEnd(6)} ${t.outcome.padEnd(14)} ${sign}$${pnl.toFixed(2)}`);
    }
  }
  console.log(`${'═'.repeat(64)}\n`);
}

main();
