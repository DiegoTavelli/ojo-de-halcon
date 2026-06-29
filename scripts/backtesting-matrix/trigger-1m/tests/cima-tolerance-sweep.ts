/**
 * trigger-1m/tests/cima-tolerance-sweep.ts
 *
 * Sweep de tolerancia del buffer gate para CIMA en SOLUSDT y 1000PEPEUSDT.
 *
 * Sweepea cancelTolerance de 0.5 a 5.0pp (en pasos de 0.5pp).
 * Para cada nivel muestra: WR de entradas, cobertura, WR de canceladas en baseline.
 *
 * El nivel correcto es donde:
 *   - WR canceladas en baseline < WR baseline (descarta señales malas)
 *   - Cobertura razonable (no descarta todo)
 *   - WR entradas ≥ baseline
 *
 * Condiciones: sin floor de SL (igual que framework 15m).
 * SL = |m1High - entry1m| + ATR4h × 0.2 — idéntico a producción.
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators';
import { simulateTrigger, slice1mWindow }       from '../framework/trigger-sim';
import type { Candle }                          from '../../framework/indicators';

const SYMBOLS = ['SOLUSDT', '1000PEPEUSDT'];
const TO      = Date.now();
const FROM    = TO - 90 * 86_400_000;
const CTX     = 60  * 86_400_000;

const TOLERANCES = [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0];

interface Row {
  tol:        number;
  nEntry:     number; tp: number; sl: number;
  nCancelled: number; cancelBaseTP: number; cancelBaseSL: number;
  nMiss:      number;
  dirS_tp:    number; dirS_sl: number;
  dirL_tp:    number; dirL_sl: number;
}

function makeRows(): Row[] {
  return TOLERANCES.map(tol => ({
    tol, nEntry:0, tp:0, sl:0,
    nCancelled:0, cancelBaseTP:0, cancelBaseSL:0,
    nMiss:0,
    dirS_tp:0, dirS_sl:0, dirL_tp:0, dirL_sl:0,
  }));
}

const wr  = (tp: number, sl: number, open=0) => (tp+sl+open) ? tp/(tp+sl+open)*100 : NaN;
const pct = (a: number, b: number) => b ? (a/b*100).toFixed(1)+'%' : '─';

async function runSymbol(sym: string) {
  console.log(`\n  ${sym} — descargando...`);
  const [b15m, b1h, b4h, b1m] = await Promise.all([
    fetchCandles(sym, '15m', FROM - CTX, TO),
    fetchCandles(sym, '1h',  FROM - CTX, TO),
    fetchCandles(sym, '4h',  FROM - CTX, TO),
    fetchCandles(sym, '1m',  FROM, TO),
  ]);
  console.log(`  15m:${b15m.length} 1m:${b1m.length}`);

  const map4h        = build4hContextMap(b4h);
  const map1h        = build1hContextMap(b1h);
  const sigs         = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });
  const closes15mAll = b15m.map((c: Candle) => c.c);
  const rsi15mAll    = calcWilderRsi(closes15mAll, 14);
  const b15mMs       = b15m.map((c: Candle) => ({ ...c, ts: c.ts < 1e12 ? c.ts*1000 : c.ts }));

  const rows       = makeRows();
  let   totalCima  = 0;
  let   baseTP = 0, baseSL = 0, baseOpen = 0;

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
    if (baseResult.result==='TP') baseTP++; else if(baseResult.result==='SL') baseSL++; else baseOpen++;

    const dropTs          = b15mMs[dropIdx].ts;
    const nextTs          = dropTs + 15*60_000;
    const closes15mClosed = closes15mAll.slice(0, dropIdx+1);
    const window1m        = slice1mWindow(b1m, dropTs, nextTs);

    for (const row of rows) {
      if (window1m.length === 0) { row.nMiss++; continue; }

      const dec = simulateTrigger(closes15mClosed, pivotRsi, dir, window1m, {
        cancelTolerance: row.tol,
        entryBuffer:     0.0,
        minWaitMinutes:  0,
        timeoutMinutes:  15,
      });

      if (dec.type === 'CANCELLED') {
        row.nCancelled++;
        if (baseResult.result==='TP') row.cancelBaseTP++; else if(baseResult.result==='SL') row.cancelBaseSL++;
        continue;
      }
      if (dec.type === 'MISS') { row.nMiss++; continue; }

      // ENTER
      const peakBar = b15m[sig.m1Idx];
      const entry   = dec.entryPrice;
      const m1Ext   = dir==='SHORT' ? peakBar.h : peakBar.l;
      const atr     = sig.ctx4h?.atr ?? 0;
      const slDist  = Math.abs(m1Ext - entry) + atr*0.20;
      if (slDist <= 0) { row.nMiss++; continue; }

      const slPrice = dir==='SHORT' ? entry+slDist : entry-slDist;
      const tpPrice = dir==='SHORT' ? entry-slDist : entry+slDist;

      let result = 'OPEN';
      for (let k = dropIdx+1; k < b15m.length && k-dropIdx <= 192; k++) {
        const b = b15m[k];
        if (dir==='SHORT') {
          if (b.h >= slPrice) { result='SL'; break; }
          if (b.l <= tpPrice) { result='TP'; break; }
        } else {
          if (b.l <= slPrice) { result='SL'; break; }
          if (b.h >= tpPrice) { result='TP'; break; }
        }
      }

      row.nEntry++;
      if (result==='TP') {
        row.tp++;
        if (dir==='SHORT') row.dirS_tp++; else row.dirL_tp++;
      } else if (result==='SL') {
        row.sl++;
        if (dir==='SHORT') row.dirS_sl++; else row.dirL_sl++;
      }
    }
  }

  // ── Reporte símbolo ─────────────────────────────────────────────────────────
  const baseWR   = wr(baseTP, baseSL, baseOpen);
  const baseN    = baseTP + baseSL + baseOpen;
  const bar      = '─'.repeat(105);

  console.log(`\n  ── ${sym} | n CIMA=${totalCima} | Baseline WR ${baseWR.toFixed(1)}% (n=${baseN}) ──`);
  console.log(`  ${'Tol'.padEnd(5)} ${'n ent'.padStart(6)} ${'WR%'.padStart(7)} ${'S WR%'.padStart(7)} ${'L WR%'.padStart(7)} ${'Δvs base'.padStart(9)} ${'cobertura'.padStart(10)} ${'canceladas'.padStart(11)} ${'WR canceladas(base)'.padStart(20)} ${'miss'.padStart(6)}`);
  console.log(`  ${bar}`);

  for (const row of rows) {
    const entWR    = wr(row.tp, row.sl);
    const canWR    = wr(row.cancelBaseTP, row.cancelBaseSL);
    const delta    = isNaN(entWR) ? '  ─' : (entWR-baseWR >= 0 ? '+' : '') + (entWR-baseWR).toFixed(1);
    const wrSdir   = wr(row.dirS_tp, row.dirS_sl);
    const wrLdir   = wr(row.dirL_tp, row.dirL_sl);
    const mark     = !isNaN(canWR) && canWR < baseWR - 3 ? ' ◄' : '';  // canceladas realmente peores

    console.log(
      `  ${row.tol.toFixed(1).padEnd(5)} ` +
      `${String(row.nEntry).padStart(6)} ` +
      `${isNaN(entWR)?'  ─':entWR.toFixed(1)+'%'.padStart(7)} ` +
      `${isNaN(wrSdir)?'  ─':wrSdir.toFixed(1)+'%'.padStart(7)} ` +
      `${isNaN(wrLdir)?'  ─':wrLdir.toFixed(1)+'%'.padStart(7)} ` +
      `${delta.padStart(9)} ` +
      `${pct(row.nEntry, totalCima).padStart(10)} ` +
      `${String(row.nCancelled).padStart(11)} ` +
      `${isNaN(canWR)?'─'.padStart(20):(`${canWR.toFixed(1)}% (n=${row.nCancelled})`).padStart(20)}` +
      `${String(row.nMiss).padStart(6)}` +
      mark
    );
  }
  console.log(`  (◄ = canceladas en baseline tienen WR >3pp peor que baseline → gate válido en ese nivel)`);
}

async function main() {
  console.log(`\nCIMA Tolerance Sweep — SOL + PEPE | 90 días | tol 0.5pp → 5.0pp`);

  for (const sym of SYMBOLS) {
    await runSymbol(sym);
  }

  console.log('\n');
}

main().catch(console.error);
