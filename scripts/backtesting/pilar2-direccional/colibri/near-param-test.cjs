'use strict';
// near-param-test.cjs
// Simula dos configuraciones de salida sobre los JSONL de NEAR y compara resultados.
//
// CONFIG A (actual):   TP=1%  SL=0.5%  profitLock trigger=0.8% → floor=0.7%  pressureExit=exitScore>1.8
// CONFIG B (nuevo):    TP=2%  SL=1%    profitLock trigger=1.1% → floor=1.0%  pressureExit: precio<-0.3% AND exitScore>1.5
//
// Los JSONL solo tienen close 1m (no high/low intrabar), así que usamos close como proxy.
// Esto subestima ligeramente los hits intrabar, pero es consistente entre ambas configs.

const fs   = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'pressure-data', 'NEARUSDT');

// ─── Configuraciones ──────────────────────────────────────────────────────────

const CONFIGS = [
  {
    name: 'A — actual   (TP 1% / SL 1%)',
    tp:           0.010,   // +1% → salida TP
    sl:           0.010,   // -1% → salida SL
    lockTrigger:  0.008,   // precio llega a +0.8% → activa profit lock
    lockFloor:    0.007,   // floor SL en +0.7%
    pressureMinLoss: 0.003, // activa si precio ≥0.3% en contra (igual producción)
    pressureScore: 5.0,    // exitScore threshold actual (EXIT_SCORE_THRESHOLD=5)
  },
  {
    name: 'B — nuevo    (TP 2% / SL 1%)',
    tp:           0.020,   // +2% → salida TP
    sl:           0.010,   // -1% → salida SL (igual)
    lockTrigger:  0.011,   // precio llega a +1.1% → activa profit lock
    lockFloor:    0.010,   // floor SL en +1%
    pressureMinLoss: 0.003, // mismo requisito de pérdida mínima
    pressureScore: 5.0,    // mismo threshold que A
  },
];

// ─── Simulate one trade ───────────────────────────────────────────────────────

function simulate(candles, entryPrice, direction, cfg) {
  // Para SHORT: ganamos cuando precio baja
  // favMove = (entry - price) / entry para SHORT
  // favMove = (price - entry) / entry para LONG
  const favMove = direction === 'SHORT'
    ? (p) => (entryPrice - p) / entryPrice
    : (p) => (p - entryPrice) / entryPrice;

  let slFloor = -cfg.sl;     // SL inicial (negativo = pérdida)
  let lockFired = false;
  let bestFav = 0;

  for (const c of candles) {
    const move = favMove(c.price);

    // Actualizar mejor favorable (para tracking)
    if (move > bestFav) bestFav = move;

    // Profit lock: si llegamos al trigger por primera vez, subir floor
    if (!lockFired && move >= cfg.lockTrigger) {
      lockFired = true;
      slFloor = cfg.lockFloor;  // floor en positivo (ganancia garantizada)
    }

    // Verificar SL (floor dinámico si lock activado)
    if (move <= -cfg.sl) {
      // SL duro
      const pnlPct = -cfg.sl;
      return { outcome: 'SL_HIT', pnlPct, candle: c.t, lockFired };
    }
    if (lockFired && move < slFloor) {
      // Lock floor hit
      const pnlPct = slFloor;
      return { outcome: 'LOCK_HIT', pnlPct, candle: c.t, lockFired };
    }

    // Verificar TP
    if (move >= cfg.tp) {
      return { outcome: 'TP_HIT', pnlPct: cfg.tp, candle: c.t, lockFired };
    }

    // Pressure exit: precio ≥ pressureMinLoss% en contra Y exitScore alto
    // (replica: inLossZone && exitScore >= threshold)
    const inLossZone = move <= -cfg.pressureMinLoss;
    if (inLossZone && c.exitScore >= cfg.pressureScore) {
      return { outcome: 'PRESSURE_EXIT', pnlPct: move, candle: c.t, lockFired };
    }
  }

  // TIMEOUT — retornar el movimiento final
  const lastCandle = candles[candles.length - 1];
  const finalMove = lastCandle ? favMove(lastCandle.price) : 0;
  return { outcome: 'TIMEOUT', pnlPct: finalMove, candle: candles.length, lockFired };
}

// ─── Read JSONL ───────────────────────────────────────────────────────────────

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
    originalOutcome: close.outcome,
    originalPnl: close.pnl,
    originalWin: close.win,
    candles,
  };
}

// ─── Stats ────────────────────────────────────────────────────────────────────

function stats(results, label, margin, leverage) {
  const n = results.length;
  if (!n) return;

  const wins   = results.filter(r => r.pnlPct > 0).length;
  const wr     = (wins / n * 100).toFixed(1);

  // PnL en USD: margen × leverage × pnlPct
  const totalUsd = results.reduce((s, r) => s + margin * leverage * r.pnlPct, 0);
  const avgUsd   = totalUsd / n;

  const byOutcome = {};
  for (const r of results) {
    if (!byOutcome[r.outcome]) byOutcome[r.outcome] = { count: 0, pnlSum: 0 };
    byOutcome[r.outcome].count++;
    byOutcome[r.outcome].pnlSum += margin * leverage * r.pnlPct;
  }

  console.log(`\n${'─'.repeat(54)}`);
  console.log(` ${label}`);
  console.log(`${'─'.repeat(54)}`);
  console.log(` N=${n}  WR=${wr}%  PnL total=$${totalUsd.toFixed(2)}  avg=$${avgUsd.toFixed(2)}`);
  for (const [out, d] of Object.entries(byOutcome).sort((a,b) => b[1].count - a[1].count)) {
    const pct = (d.count / n * 100).toFixed(0);
    console.log(`   ${out.padEnd(14)} N=${String(d.count).padStart(3)} (${pct}%)  PnL=$${d.pnlSum.toFixed(2)}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

function main() {
  // Parámetros de sizing para mostrar PnL en USD
  const MARGIN   = 50;   // margen referencia por trade
  const LEVERAGE = 12;

  const files = fs.readdirSync(DATA_DIR)
    .filter(f => f.endsWith('.jsonl'))
    .sort();

  const trades = files.map(f => readTrade(path.join(DATA_DIR, f))).filter(Boolean);
  const shorts = trades.filter(t => t.direction === 'SHORT');
  const longs  = trades.filter(t => t.direction === 'LONG');

  console.log(`\n${'═'.repeat(54)}`);
  console.log(` NEAR PARAM TEST — ${trades.length} trades (${shorts.length} SHORT / ${longs.length} LONG)`);
  console.log(` Margen referencia: $${MARGIN} × ${LEVERAGE}x`);
  console.log(`${'═'.repeat(54)}`);

  for (const cfg of CONFIGS) {
    console.log(`\n\n══ CONFIG ${cfg.name} ══`);
    console.log(`   TP ${(cfg.tp*100).toFixed(1)}%  SL ${(cfg.sl*100).toFixed(1)}%  lock@${(cfg.lockTrigger*100).toFixed(1)}%→${(cfg.lockFloor*100).toFixed(1)}%  pressure≥${cfg.pressureScore}${cfg.pressureMinLoss > -0.9 ? ` si pérd≥${Math.abs(cfg.pressureMinLoss*100).toFixed(1)}%` : ''}`);

    const shortResults = shorts.map(t => {
      const r = simulate(t.candles, t.entryPrice, 'SHORT', cfg);
      return { ...r, file: t.file };
    });

    const longResults = longs.map(t => {
      const r = simulate(t.candles, t.entryPrice, 'LONG', cfg);
      return { ...r, file: t.file };
    });

    stats(shortResults, 'SHORTs', MARGIN, LEVERAGE);
    stats(longResults,  'LONGs',  MARGIN, LEVERAGE);
    stats([...shortResults, ...longResults], 'TOTAL', MARGIN, LEVERAGE);

    // Trades que cambian de outcome vs original (solo SHORTs para el análisis BTC)
    const changed = shorts.filter((t, i) => {
      const orig = t.originalOutcome;
      const sim  = shortResults[i].outcome;
      // Normalizar: LOCK_HIT → TP en términos de ganancia
      const origWin = orig === 'TP_HIT' || orig === 'TIMEOUT' && t.originalWin;
      const simWin  = shortResults[i].pnlPct > 0;
      return origWin !== simWin;
    });

    if (changed.length) {
      console.log(`\n   ⚠️  ${changed.length} SHORTs cambian de resultado vs backtest original:`);
      for (let i = 0; i < Math.min(changed.length, 8); i++) {
        const t = changed[i];
        const idx = shorts.indexOf(t);
        console.log(`     ${t.file.replace('.jsonl','')} → ${t.originalOutcome} orig | ${shortResults[idx].outcome} sim`);
      }
      if (changed.length > 8) console.log(`     ... y ${changed.length - 8} más`);
    }
  }

  // Comparación directa A vs B en SHORTs
  console.log(`\n\n${'═'.repeat(54)}`);
  console.log(` COMPARACIÓN DIRECTA — SHORTs`);
  console.log(`${'─'.repeat(54)}`);

  const resA = shorts.map(t => simulate(t.candles, t.entryPrice, 'SHORT', CONFIGS[0]));
  const resB = shorts.map(t => simulate(t.candles, t.entryPrice, 'SHORT', CONFIGS[1]));

  const pnlA = resA.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
  const pnlB = resB.reduce((s, r) => s + MARGIN * LEVERAGE * r.pnlPct, 0);
  const wrA  = (resA.filter(r => r.pnlPct > 0).length / resA.length * 100).toFixed(1);
  const wrB  = (resB.filter(r => r.pnlPct > 0).length / resB.length * 100).toFixed(1);

  console.log(` Config A:  WR=${wrA}%  PnL=$${pnlA.toFixed(2)}`);
  console.log(` Config B:  WR=${wrB}%  PnL=$${pnlB.toFixed(2)}`);
  console.log(` Diferencia: ${pnlB >= pnlA ? '+' : ''}$${(pnlB - pnlA).toFixed(2)} a favor de ${pnlB >= pnlA ? 'B (nuevo)' : 'A (actual)'}`);
  console.log(`${'═'.repeat(54)}\n`);
}

main();
