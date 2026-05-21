'use strict';
// validate-bbpct-proxy.cjs
// Valida si mechaPct (proxy de bb_pct) predice el outcome.
// Hipótesis: mecha baja = entrada ciega sin confirmación de rechazo = peor WR/PnL.
// Corre en los 5 símbolos, SHORT y LONG separados.

const fs   = require('fs');
const path = require('path');

const PRESSURE_DIR = path.join(__dirname, 'pressure-data');
const SYMBOLS      = ['SOLUSDT', 'NEARUSDT', 'AVAXUSDT', 'DOTUSDT', 'LINKUSDT'];
const MARGIN       = 200;
const LEVERAGE     = 10;

function readTrade(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l));
  const open  = lines.find(l => l.type === 'OPEN');
  const close = lines.find(l => l.type === 'CLOSE');
  if (!open || !close) return null;
  const candles = lines.filter(l => l.t !== undefined && l.price !== undefined);
  return {
    file: path.basename(filePath),
    direction: open.direction,
    entryPrice: open.entryPrice,
    mechaPct: open.mechaPct ?? 0,
    candles,
    originalPnl: close.pnl,
    originalWin: close.win,
    originalOutcome: close.outcome,
  };
}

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
    if (move <= -SL)          return { outcome: 'SL_HIT',       pnlPct: -SL };
    if (lockFired && move < slFloor) return { outcome: 'LOCK_HIT', pnlPct: slFloor };
    if (move >= TP)           return { outcome: 'TP_HIT',       pnlPct: TP };
    if (move <= -PRESSURE_MIN && c.exitScore >= PRESSURE_TH)
                              return { outcome: 'PRESSURE_EXIT', pnlPct: move };
  }
  const last = candles[candles.length - 1];
  return { outcome: 'TIMEOUT', pnlPct: last ? favMove(last.price) : 0 };
}

function statsRow(trades, label) {
  const n = trades.length;
  if (!n) return `  ${label.padEnd(22)}: sin datos`;
  const wins = trades.filter(r => r.pnlPct > 0).length;
  const wr   = (wins / n * 100).toFixed(1);
  const pnl  = trades.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
  const avg  = (pnl / n).toFixed(2);
  return `  ${label.padEnd(22)}  N=${String(n).padStart(3)}  WR=${wr.padStart(5)}%  PnL=$${pnl.toFixed(2).padStart(8)}  avg=$${avg}`;
}

const BUCKETS = [
  { label: 'mecha  0-10%',  fn: r => r.mechaPct < 10 },
  { label: 'mecha 10-20%',  fn: r => r.mechaPct >= 10 && r.mechaPct < 20 },
  { label: 'mecha 20-35%',  fn: r => r.mechaPct >= 20 && r.mechaPct < 35 },
  { label: 'mecha 35-60%',  fn: r => r.mechaPct >= 35 && r.mechaPct < 60 },
  { label: 'mecha  60%+',   fn: r => r.mechaPct >= 60 },
];

// Totales globales por bucket para el resumen final
const globalTotals = { SHORT: {}, LONG: {} };
for (const b of BUCKETS) {
  globalTotals.SHORT[b.label] = [];
  globalTotals.LONG[b.label]  = [];
}

for (const sym of SYMBOLS) {
  const dir = path.join(PRESSURE_DIR, sym);
  if (!fs.existsSync(dir)) continue;

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort();
  const trades = files
    .map(f => readTrade(path.join(dir, f)))
    .filter(Boolean)
    .map(t => ({ ...t, ...simulate(t.candles, t.entryPrice, t.direction) }));

  const shorts = trades.filter(t => t.direction === 'SHORT');
  const longs  = trades.filter(t => t.direction === 'LONG');

  console.log(`\n${'═'.repeat(72)}`);
  console.log(` ${sym}  —  ${shorts.length} SHORTs  /  ${longs.length} LONGs`);

  for (const dir of ['SHORT', 'LONG']) {
    const pool = dir === 'SHORT' ? shorts : longs;
    if (!pool.length) continue;
    console.log(`\n  ── ${dir}:`);
    for (const b of BUCKETS) {
      const subset = pool.filter(b.fn);
      console.log(statsRow(subset, b.label));
      globalTotals[dir][b.label].push(...subset);
    }
  }
}

// ─── Resumen global 5 símbolos ────────────────────────────────────────────────
console.log(`\n${'═'.repeat(72)}`);
console.log(' RESUMEN GLOBAL — 5 símbolos combinados');

for (const dir of ['SHORT', 'LONG']) {
  console.log(`\n  ── ${dir}:`);
  for (const b of BUCKETS) {
    console.log(statsRow(globalTotals[dir][b.label], b.label));
  }
}

// ─── Umbrales de corte — ¿conviene vetar mecha < X? ──────────────────────────
console.log(`\n${'═'.repeat(72)}`);
console.log(' ANÁLISIS DE CORTE — ¿vetar entradas con mecha baja?');

for (const dir of ['SHORT', 'LONG']) {
  console.log(`\n  ── ${dir}:`);
  const all = Object.values(globalTotals[dir]).flat();
  const pnlAll = all.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);

  for (const threshold of [5, 10, 15, 20, 25]) {
    const pass   = all.filter(r => r.mechaPct >= threshold);
    const vetoed = all.filter(r => r.mechaPct <  threshold);
    const pnlPass  = pass.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
    const pnlVeto  = vetoed.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
    const wrPass   = pass.length ? (pass.filter(r => r.pnlPct > 0).length / pass.length * 100).toFixed(1) : '-';
    const delta    = pnlPass - pnlAll;
    const sign     = delta >= 0 ? '+' : '';
    console.log(`  veto mecha<${String(threshold).padStart(2)}%  pasan=${String(pass.length).padStart(3)}  WR=${wrPass.padStart(5)}%  PnL=$${pnlPass.toFixed(2).padStart(8)}  Δ=${sign}$${delta.toFixed(2)}  (vetados=${vetoed.length} PnL=$${pnlVeto.toFixed(2)})`);
  }
}
console.log(`\n${'═'.repeat(72)}\n`);
