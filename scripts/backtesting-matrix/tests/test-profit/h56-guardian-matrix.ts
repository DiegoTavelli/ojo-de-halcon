/**
 * h56-guardian-matrix.ts
 *
 * Matriz 2D: trigger × nuevo SL (toward original SL)
 *
 * ── Lógica del guardián ───────────────────────────────────────────────────────
 *
 * Cuando el precio avanza TRIGGER% del camino hacia el TP, el SL se mueve a:
 *
 *   BE (0%):  SL = entry               → cierre en break even si mercado revierte
 *   10%:      SL = entry ± 10% × slDist  → acepta 10% del riesgo original
 *   20%:      SL = entry ± 20% × slDist
 *   30%:      SL = entry ± 30% × slDist
 *
 * Para SHORT: ± = + (SL sube, más cercano al entry)
 * Para LONG:  ± = - (SL baja, más cercano al entry)
 *
 * Ejemplo SHORT: entry=0.436, slDist=0.0048
 *   BE:  nuevo SL = 0.4360
 *   10%: nuevo SL = 0.4365  (acepta $0.0005 de pérdida si revierte)
 *   20%: nuevo SL = 0.4370
 *   30%: nuevo SL = 0.4374
 *
 * ── Parámetros ────────────────────────────────────────────────────────────────
 *   Triggers:  30%, 40%, 50% del camino al TP
 *   SL nuevo:  BE (0%), 10%, 20%, 30% de slDist desde entry
 *
 * ── Framework productivo ──────────────────────────────────────────────────────
 *   Se usa simulateTrade() como base de referencia (baseline).
 *   El guardián se implementa directamente aquí sobre las mismas velas 15m.
 *   NO se modifica el framework — solo se extiende la lógica en este test.
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h56-guardian-matrix.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import type { Candle }                          from '../../framework/indicators';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

const SYMBOLS  = ['SOLUSDT', 'ETHUSDT', 'APTUSDT', 'DOGEUSDT', 'XMRUSDT'];
const TO       = Date.now();
const FROM     = TO - 90 * 86_400_000;
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;
const MAX_BARS = 192;

// ── Parámetros de la matriz ───────────────────────────────────────────────────

// Trigger: fracción del camino al TP para activar el guardián
const TRIGGERS   = [0.30, 0.40, 0.50];

// Nuevo SL: fracción de slDist desde entry (0 = break even, 0.3 = 30% del riesgo original)
const SL_FRACS   = [0.00, 0.10, 0.20, 0.30];

// ── Tipos ─────────────────────────────────────────────────────────────────────

type Outcome = 'TP' | 'SL' | 'BE_EXACT' | 'BE_PARTIAL' | 'OPEN';

interface TradeResult {
  outcome: Outcome;
  pnlNorm: number; // en unidades de tpDist: +1=TP pleno, 0=BE exacto, -0.x=pérdida parcial, -1=SL pleno
}

interface Cell {
  tp: number; sl: number; beExact: number; bePartial: number;
  pnl: number;   // suma de pnlNorm
  n:   number;   // trades resueltos (no OPEN)
}
const mkCell = (): Cell => ({ tp: 0, sl: 0, beExact: 0, bePartial: 0, pnl: 0, n: 0 });

// ── Simulación con guardián ───────────────────────────────────────────────────

function simulateGuardian(
  signal:    RawSignal,
  bars15m:   Candle[],
  trigFrac:  number,   // 0.30 / 0.40 / 0.50
  slFrac:    number,   // 0.00 / 0.10 / 0.20 / 0.30
): TradeResult {
  const { m1Idx, dir, ctx4h } = signal;
  const triggerIdx = m1Idx + 1;
  if (triggerIdx >= bars15m.length) return { outcome: 'OPEN', pnlNorm: 0 };

  const peakBar   = bars15m[m1Idx];
  const entryBar  = bars15m[triggerIdx];
  const entry     = entryBar.c;
  const m1Extreme = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist    = Math.abs(m1Extreme - entry) + ctx4h.atr * ATR_MULT;
  if (slDist <= 0) return { outcome: 'OPEN', pnlNorm: 0 };

  const tpDist    = slDist;                          // R:R 1:1 (igual a producción)
  const slBase    = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - tpDist : entry + tpDist;

  // Precio trigger del guardián (X% del camino al TP)
  const trigPrice = dir === 'SHORT' ? entry - trigFrac * tpDist : entry + trigFrac * tpDist;

  // Nuevo SL cuando dispara el guardián
  // SHORT: SL baja hacia entry (slFrac=0 → entry, slFrac=0.3 → entry + 0.3*slDist)
  // LONG:  SL sube hacia entry (slFrac=0 → entry, slFrac=0.3 → entry - 0.3*slDist)
  const newSL     = dir === 'SHORT' ? entry + slFrac * slDist : entry - slFrac * slDist;

  let currentSL   = slBase;
  let guardFired  = false;

  for (let k = 1; k <= MAX_BARS && triggerIdx + k < bars15m.length; k++) {
    const b = bars15m[triggerIdx + k];

    if (dir === 'SHORT') {
      // ¿Activar guardián? Precio tocó el trigger en el low de esta vela
      if (!guardFired && b.l <= trigPrice) {
        guardFired = true;
        currentSL  = newSL; // siempre < slBase para SHORT ✓
      }
      // SL hit
      if (b.h >= currentSL) {
        if (!guardFired) return { outcome: 'SL',        pnlNorm: -1.0 };
        if (slFrac === 0) return { outcome: 'BE_EXACT',   pnlNorm: 0.0 };
        return { outcome: 'BE_PARTIAL', pnlNorm: -slFrac }; // pérdida = slFrac × tpDist
      }
      // TP hit
      if (b.l <= tpPrice) return { outcome: 'TP', pnlNorm: 1.0 };

    } else {
      if (!guardFired && b.h >= trigPrice) {
        guardFired = true;
        currentSL  = newSL;
      }
      if (b.l <= currentSL) {
        if (!guardFired) return { outcome: 'SL',         pnlNorm: -1.0 };
        if (slFrac === 0) return { outcome: 'BE_EXACT',  pnlNorm: 0.0 };
        return { outcome: 'BE_PARTIAL', pnlNorm: -slFrac };
      }
      if (b.h >= tpPrice) return { outcome: 'TP', pnlNorm: 1.0 };
    }
  }
  return { outcome: 'OPEN', pnlNorm: 0 };
}

// ── Correr un símbolo ─────────────────────────────────────────────────────────

async function runSymbol(sym: string) {
  process.stdout.write(`  ${sym}...`);
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FROM - CTX, TO),
    fetchCandles(sym, '1h',  FROM - CTX, TO),
    fetchCandles(sym, '4h',  FROM - CTX, TO),
  ]);

  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

  // Baseline: simulateTrade() del framework sin guardián
  const baseline: Cell = mkCell();
  // Matriz [trigIdx][slFracIdx]
  const matrix: Cell[][] = TRIGGERS.map(() => SL_FRACS.map(() => mkCell()));

  let nTotal = 0;

  for (const sig of sigs) {
    // Filtro CIMA gate (igual a producción — solo señales que pasarían el gate)
    if (sig.mechanism === 'CIMA') {
      const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
      if (!ev.gate) continue;
    }

    nTotal++;

    // ── Baseline vía framework productivo ──
    const base = simulateTrade(sig, b15m, { atrMult: ATR_MULT, rrRatio: 1.0, maxBars: MAX_BARS });
    if (base.result !== 'OPEN') {
      const pnl = base.result === 'TP' ? 1.0 : -1.0;
      baseline.tp  += base.result === 'TP' ? 1 : 0;
      baseline.sl  += base.result === 'SL' ? 1 : 0;
      baseline.pnl += pnl;
      baseline.n++;
    }

    // ── Matriz ──
    for (let ti = 0; ti < TRIGGERS.length; ti++) {
      for (let si = 0; si < SL_FRACS.length; si++) {
        const r    = simulateGuardian(sig, b15m, TRIGGERS[ti], SL_FRACS[si]);
        const cell = matrix[ti][si];
        if (r.outcome === 'OPEN') continue;
        cell.n++;
        cell.pnl += r.pnlNorm;
        if      (r.outcome === 'TP')         cell.tp++;
        else if (r.outcome === 'SL')         cell.sl++;
        else if (r.outcome === 'BE_EXACT')   cell.beExact++;
        else if (r.outcome === 'BE_PARTIAL') cell.bePartial++;
      }
    }
  }

  console.log(` nTotal=${nTotal} nResueltos=${baseline.n}`);
  return { sym, nTotal, baseline, matrix };
}

// ── Reporte por símbolo ───────────────────────────────────────────────────────

function report(sym: string, baseline: Cell, matrix: Cell[][]) {
  const bWR  = baseline.n ? baseline.tp / baseline.n * 100 : NaN;
  const bPnl = baseline.pnl;

  console.log(`\n  ── ${sym} ──`);
  console.log(`  Baseline: n=${baseline.n} WR=${bWR.toFixed(1)}% PnL=${bPnl.toFixed(1)} (TP=${baseline.tp} SL=${baseline.sl})\n`);

  const cols = SL_FRACS.map(f => f === 0 ? 'BE(0%)' : `SL-${Math.round(f*100)}%`);
  const colW = 12;

  const printRow = (label: string, getter: (c: Cell) => string) => {
    process.stdout.write(`  ${label.padEnd(14)}`);
    for (let ti = 0; ti < TRIGGERS.length; ti++) {
      process.stdout.write(`  trig=${Math.round(TRIGGERS[ti]*100)}%:`);
      for (let si = 0; si < SL_FRACS.length; si++) {
        process.stdout.write(getter(matrix[ti][si]).padStart(colW));
      }
      console.log();
      if (ti < TRIGGERS.length - 1) process.stdout.write(' '.repeat(14 + 10));
    }
  };

  // Header
  process.stdout.write(`  ${''.padEnd(14)}  ${'trig%'}`);
  for (const c of cols) process.stdout.write(c.padStart(colW));
  console.log();
  console.log(`  ${'─'.repeat(14 + 10 + cols.length * colW)}`);

  // Tabla WR (TP / (TP+SL+BE_EXACT+BE_PARTIAL))
  console.log(`  WR (TP+BE como wins):`);
  for (let ti = 0; ti < TRIGGERS.length; ti++) {
    process.stdout.write(`  ${''.padEnd(14)}  trig=${Math.round(TRIGGERS[ti]*100)}%:`);
    for (let si = 0; si < SL_FRACS.length; si++) {
      const c   = matrix[ti][si];
      const wins = c.tp + c.beExact + c.bePartial;
      const wr  = c.n ? wins / c.n * 100 : NaN;
      process.stdout.write((isNaN(wr) ? '─' : wr.toFixed(1)+'%').padStart(colW));
    }
    console.log();
  }

  // Tabla Δ PnL vs baseline
  console.log(`\n  Δ PnL vs baseline:`);
  let bestDelta = -Infinity, bestConf = '';
  for (let ti = 0; ti < TRIGGERS.length; ti++) {
    process.stdout.write(`  ${''.padEnd(14)}  trig=${Math.round(TRIGGERS[ti]*100)}%:`);
    for (let si = 0; si < SL_FRACS.length; si++) {
      const c     = matrix[ti][si];
      const delta = c.pnl - bPnl;
      if (c.n > 10 && delta > bestDelta) {
        bestDelta = delta;
        bestConf  = `trig=${Math.round(TRIGGERS[ti]*100)}% SL-${Math.round(SL_FRACS[si]*100)}%`;
      }
      const s = (delta >= 0 ? '+' : '') + delta.toFixed(1);
      process.stdout.write(s.padStart(colW));
    }
    console.log();
  }

  // Tabla BEs (cuántos SLs salvados = beExact + bePartial)
  console.log(`\n  BEs salvados (beExact / bePartial):`);
  for (let ti = 0; ti < TRIGGERS.length; ti++) {
    process.stdout.write(`  ${''.padEnd(14)}  trig=${Math.round(TRIGGERS[ti]*100)}%:`);
    for (let si = 0; si < SL_FRACS.length; si++) {
      const c = matrix[ti][si];
      const s = `${c.beExact}/${c.bePartial}`;
      process.stdout.write(s.padStart(colW));
    }
    console.log();
  }

  if (bestDelta > 0) {
    console.log(`\n  ★ Mejor: ${bestConf} Δ PnL +${bestDelta.toFixed(1)}`);
  } else {
    console.log(`\n  ✗ Ninguna combinación supera el baseline en PnL`);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nGuardián Matrix — trigger × nuevo SL | 90 días | M1A + CIMA`);
  console.log(`Trigger: precio avanza X% al TP → SL se mueve hacia entry`);
  console.log(`SL nuevo: BE=entry / SL-10%=entry±10%%slDist / SL-20% / SL-30%`);
  console.log(`PnL norm: TP=+1.0 | SL=-1.0 | BE_exact=0 | BE_partial=-slFrac\n`);

  const results = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  for (const r of results) report(r.sym, r.baseline, r.matrix);

  // ── Consolidado ───────────────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(70)}`);
  console.log(` CONSOLIDADO — suma 5 símbolos`);
  console.log(`${'═'.repeat(70)}`);

  const consBase = results.reduce((s, r) => s + r.baseline.pnl, 0);
  const consN    = results.reduce((s, r) => s + r.baseline.n, 0);
  const consTP   = results.reduce((s, r) => s + r.baseline.tp, 0);
  const consMx: Cell[][] = TRIGGERS.map((_, ti) =>
    SL_FRACS.map((_, si) => results.reduce<Cell>((acc, r) => ({
      tp:        acc.tp        + r.matrix[ti][si].tp,
      sl:        acc.sl        + r.matrix[ti][si].sl,
      beExact:   acc.beExact   + r.matrix[ti][si].beExact,
      bePartial: acc.bePartial + r.matrix[ti][si].bePartial,
      pnl:       acc.pnl       + r.matrix[ti][si].pnl,
      n:         acc.n         + r.matrix[ti][si].n,
    }), mkCell()))
  );

  const colW = 12;
  const cols = SL_FRACS.map(f => f === 0 ? 'BE(0%)' : `SL-${Math.round(f*100)}%`);
  console.log(`  Baseline: n=${consN} WR=${consN?(consTP/consN*100).toFixed(1):'─'}% PnL=${consBase.toFixed(1)}\n`);

  console.log(`  Δ PnL consolidado:`);
  let bestPnl = consBase, bestConf = 'baseline';
  for (let ti = 0; ti < TRIGGERS.length; ti++) {
    process.stdout.write(`    trig=${Math.round(TRIGGERS[ti]*100)}%:`);
    for (let si = 0; si < SL_FRACS.length; si++) {
      const v     = consMx[ti][si].pnl;
      const delta = v - consBase;
      if (v > bestPnl) { bestPnl = v; bestConf = `trig=${Math.round(TRIGGERS[ti]*100)}% SL-${Math.round(SL_FRACS[si]*100)}%`; }
      const s = (delta >= 0 ? '+' : '') + delta.toFixed(1);
      process.stdout.write(s.padStart(colW));
    }
    console.log();
  }
  console.log(`\n  ★ Mejor global: ${bestConf} PnL=${bestPnl.toFixed(1)} (baseline=${consBase.toFixed(1)})`);
  console.log(`\n  LEER:`);
  console.log(`  BE_exact   = cierra en break even (PnL=0 ese trade)`);
  console.log(`  BE_partial = cierra con pérdida pequeña (slFrac × slDist)`);
  console.log(`  Un SL salvado como BE_exact = +1.0 PnL norm vs SL = ganancia real`);
  console.log(`  Un TP cortado porque el trigger activó SL demasiado rápido = pérdida`);
}

main().catch(console.error);
