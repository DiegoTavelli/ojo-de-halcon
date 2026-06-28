/**
 * trigger-1m/framework/sweep-engine.ts
 *
 * Engine centralizado de sweep de tolerancia para el buffer gate CIMA.
 *
 * Uso: importar runToleranceSweep() en cualquier test, pasarle símbolo + config.
 * No hay que repetir lógica entre tests — solo cambiar símbolo, período, tolerancias.
 *
 * Output estandarizado: SweepResult con todas las filas, listo para imprimir o comparar.
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators';
import { simulateTrigger, slice1mWindow }       from './trigger-sim';
import type { Candle }                          from '../../framework/indicators';

// ─── Config del engine ────────────────────────────────────────────────────────

export interface SweepConfig {
  symbol:       string;
  from:         number;   // timestamp ms — inicio período OOS
  to:           number;   // timestamp ms — fin período OOS
  ctxMs?:       number;   // contexto previo para RSI (default: 60 días)
  tolerances?:  number[]; // array de cancelTolerance a testear (default: 0.5..5.0 paso 0.5)
  entryBuffer?: number;   // pp por debajo del pivot para entrar (default: 0.0)
  minWaitMin?:  number;   // minutos mínimos antes de entrar (default: 0)
  verbose?:     boolean;  // imprimir progreso de descarga (default: true)
}

// ─── Tipos de resultado ───────────────────────────────────────────────────────

export interface SweepRow {
  tol:          number;
  nEntry:       number;
  tp:           number;
  sl:           number;
  nCancelled:   number;
  cancelBaseTP: number;
  cancelBaseSL: number;
  nMiss:        number;
  // por dirección
  sTP: number; sSL: number;
  lTP: number; lSL: number;
}

export interface SweepResult {
  symbol:    string;
  from:      number;
  to:        number;
  totalCima: number;
  baseTP:    number;
  baseSL:    number;
  baseOpen:  number;
  rows:      SweepRow[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export const wr = (tp: number, sl: number, open = 0) =>
  (tp + sl + open) ? tp / (tp + sl + open) * 100 : NaN;

const DEFAULT_TOLERANCES = [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0];

// ─── Engine principal ─────────────────────────────────────────────────────────

export async function runToleranceSweep(cfg: SweepConfig): Promise<SweepResult> {
  const {
    symbol,
    from,
    to,
    ctxMs       = 60 * 86_400_000,
    tolerances  = DEFAULT_TOLERANCES,
    entryBuffer = 0.0,
    minWaitMin  = 0,
    verbose     = true,
  } = cfg;

  if (verbose) console.log(`\n  ${symbol} — descargando...`);

  const [b15m, b1h, b4h, b1m] = await Promise.all([
    fetchCandles(symbol, '15m', from - ctxMs, to),
    fetchCandles(symbol, '1h',  from - ctxMs, to),
    fetchCandles(symbol, '4h',  from - ctxMs, to),
    fetchCandles(symbol, '1m',  from, to),
  ]);

  if (verbose) console.log(`  15m:${b15m.length} 1m:${b1m.length}`);

  const map4h        = build4hContextMap(b4h);
  const map1h        = build1hContextMap(b1h);
  const sigs         = scanSignals(b15m, map4h, map1h, { from, to });
  const closes15mAll = b15m.map((c: Candle) => c.c);
  const rsi15mAll    = calcWilderRsi(closes15mAll, 14);
  const b15mMs       = b15m.map((c: Candle) => ({ ...c, ts: c.ts < 1e12 ? c.ts * 1000 : c.ts }));

  const rows: SweepRow[] = tolerances.map(tol => ({
    tol, nEntry: 0, tp: 0, sl: 0,
    nCancelled: 0, cancelBaseTP: 0, cancelBaseSL: 0,
    nMiss: 0,
    sTP: 0, sSL: 0, lTP: 0, lSL: 0,
  }));

  let totalCima = 0, baseTP = 0, baseSL = 0, baseOpen = 0;

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA') continue;
    const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
    if (!ev.gate) continue;
    totalCima++;

    const dropIdx = sig.m1Idx + 1;
    if (dropIdx >= b15m.length) continue;
    const pivotRsi = rsi15mAll[dropIdx];
    if (isNaN(pivotRsi)) continue;

    const dir        = sig.dir;
    const baseResult = simulateTrade(sig, b15m);
    if      (baseResult.result === 'TP') baseTP++;
    else if (baseResult.result === 'SL') baseSL++;
    else                                  baseOpen++;

    const dropTs          = b15mMs[dropIdx].ts;
    const nextTs          = dropTs + 15 * 60_000;
    const closes15mClosed = closes15mAll.slice(0, dropIdx + 1);
    const window1m        = slice1mWindow(b1m, dropTs, nextTs);

    for (const row of rows) {
      if (window1m.length === 0) { row.nMiss++; continue; }

      const dec = simulateTrigger(closes15mClosed, pivotRsi, dir, window1m, {
        cancelTolerance: row.tol,
        entryBuffer,
        minWaitMinutes:  minWaitMin,
        timeoutMinutes:  15,
      });

      if (dec.type === 'CANCELLED') {
        row.nCancelled++;
        if (baseResult.result === 'TP') row.cancelBaseTP++;
        else if (baseResult.result === 'SL') row.cancelBaseSL++;
        continue;
      }
      if (dec.type === 'MISS') { row.nMiss++; continue; }

      // ENTER — simular resultado en velas 15m posteriores
      const peakBar = b15m[sig.m1Idx];
      const entry   = dec.entryPrice;
      const m1Ext   = dir === 'SHORT' ? peakBar.h : peakBar.l;
      const atr     = sig.ctx4h?.atr ?? 0;
      const slDist  = Math.abs(m1Ext - entry) + atr * 0.20;
      if (slDist <= 0) { row.nMiss++; continue; }

      const slPrice = dir === 'SHORT' ? entry + slDist : entry - slDist;
      const tpPrice = dir === 'SHORT' ? entry - slDist : entry + slDist;

      let result = 'OPEN';
      for (let k = dropIdx + 1; k < b15m.length && k - dropIdx <= 192; k++) {
        const b = b15m[k];
        if (dir === 'SHORT') {
          if (b.h >= slPrice) { result = 'SL'; break; }
          if (b.l <= tpPrice) { result = 'TP'; break; }
        } else {
          if (b.l <= slPrice) { result = 'SL'; break; }
          if (b.h >= tpPrice) { result = 'TP'; break; }
        }
      }

      row.nEntry++;
      if (result === 'TP') {
        row.tp++;
        if (dir === 'SHORT') row.sTP++; else row.lTP++;
      } else if (result === 'SL') {
        row.sl++;
        if (dir === 'SHORT') row.sSL++; else row.lSL++;
      }
    }
  }

  return { symbol, from, to, totalCima, baseTP, baseSL, baseOpen, rows };
}

// ─── Printer estandarizado ────────────────────────────────────────────────────

export function printSweepResult(r: SweepResult): void {
  const baseWR  = wr(r.baseTP, r.baseSL, r.baseOpen);
  const baseN   = r.baseTP + r.baseSL + r.baseOpen;
  const thresh  = baseWR - 3;   // umbral para marcar ◄

  console.log(`\n  ── ${r.symbol} | n CIMA=${r.totalCima} | Baseline WR ${baseWR.toFixed(1)}% (n=${baseN}) ──`);
  console.log(
    `  ${'Tol'.padEnd(5)} ` +
    `${'n ent'.padStart(6)} ` +
    `${'WR%'.padStart(6)} ` +
    `${'S WR%'.padStart(7)} ` +
    `${'L WR%'.padStart(7)} ` +
    `${'Δbase'.padStart(7)} ` +
    `${'cob%'.padStart(6)} ` +
    `${'cancel'.padStart(7)} ` +
    `${'WR_cancel(base)'.padStart(16)} ` +
    `${'miss'.padStart(5)}`
  );
  console.log(`  ${'─'.repeat(90)}`);

  for (const row of r.rows) {
    const entWR  = wr(row.tp, row.sl);
    const canWR  = wr(row.cancelBaseTP, row.cancelBaseSL);
    const delta  = isNaN(entWR) ? '  ─' : (entWR - baseWR >= 0 ? '+' : '') + (entWR - baseWR).toFixed(1);
    const wrS    = wr(row.sTP, row.sSL);
    const wrL    = wr(row.lTP, row.lSL);
    const cob    = r.totalCima ? (row.nEntry / r.totalCima * 100).toFixed(1) : '─';
    const mark   = !isNaN(canWR) && canWR < thresh ? ' ◄' : '';
    const nEntry = row.nEntry;

    console.log(
      `  ${row.tol.toFixed(1).padEnd(5)} ` +
      `${String(nEntry).padStart(6)} ` +
      `${isNaN(entWR) ? '  ─   ' : (entWR.toFixed(1) + '%').padStart(6)} ` +
      `${isNaN(wrS)   ? '   ─   ' : (wrS.toFixed(1)  + '%').padStart(7)} ` +
      `${isNaN(wrL)   ? '   ─   ' : (wrL.toFixed(1)  + '%').padStart(7)} ` +
      `${delta.padStart(7)} ` +
      `${(cob + '%').padStart(6)} ` +
      `${String(row.nCancelled).padStart(7)} ` +
      `${isNaN(canWR) ? '─'.padStart(16) : (`${canWR.toFixed(1)}%(n=${row.nCancelled})`).padStart(16)} ` +
      `${String(row.nMiss).padStart(5)}` +
      mark
    );
  }

  console.log(`  (◄ = canceladas en baseline tienen WR >3pp peor → gate filtra señales malas)`);
}

// ─── Función de resumen comparativo (para usar cuando se corren varios símbolos) ──

export function printComparativeSummary(results: SweepResult[], optimalTol = 2.5): void {
  console.log(`\n${'═'.repeat(80)}`);
  console.log(` RESUMEN COMPARATIVO — tolerancia óptima: ${optimalTol}pp`);
  console.log(`${'═'.repeat(80)}`);
  console.log(
    `  ${'Símbolo'.padEnd(16)} ` +
    `${'Base WR'.padStart(8)} ` +
    `${'WR@tol'.padStart(8)} ` +
    `${'Delta'.padStart(7)} ` +
    `${'Cob%'.padStart(6)} ` +
    `${'n ent'.padStart(6)} ` +
    `${'Gate?'.padStart(7)}`
  );
  console.log(`  ${'─'.repeat(65)}`);

  for (const r of results) {
    const baseWR = wr(r.baseTP, r.baseSL, r.baseOpen);
    const row    = r.rows.find(rw => rw.tol === optimalTol);
    if (!row) continue;
    const entWR = wr(row.tp, row.sl);
    const canWR = wr(row.cancelBaseTP, row.cancelBaseSL);
    const delta  = isNaN(entWR) ? '─' : (entWR - baseWR >= 0 ? '+' : '') + (entWR - baseWR).toFixed(1);
    const cob    = r.totalCima ? (row.nEntry / r.totalCima * 100).toFixed(1) : '─';
    const gate   = !isNaN(canWR) && canWR < baseWR - 3 ? 'VÁLIDO ◄' : 'débil';

    console.log(
      `  ${r.symbol.padEnd(16)} ` +
      `${(baseWR.toFixed(1) + '%').padStart(8)} ` +
      `${(isNaN(entWR) ? '─' : entWR.toFixed(1) + '%').padStart(8)} ` +
      `${delta.padStart(7)} ` +
      `${(cob + '%').padStart(6)} ` +
      `${String(row.nEntry).padStart(6)} ` +
      `${gate.padStart(7)}`
    );
  }

  console.log(`\n  Interpretación de "Gate válido":`)
  console.log(`  - VÁLIDO ◄: las señales canceladas eran >3pp peores en baseline → el gate discrimina`);
  console.log(`  - débil:    las señales canceladas eran buenas → la tolerancia descarta señal real`);
  console.log(`${'═'.repeat(80)}\n`);
}
