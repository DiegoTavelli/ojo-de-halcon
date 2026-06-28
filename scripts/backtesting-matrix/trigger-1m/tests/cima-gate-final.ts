/**
 * trigger-1m/tests/cima-gate-final.ts
 *
 * Validación completa del gate CIMA sobre los 31 símbolos restantes del universo IC Matrix.
 * Símbolos ya testeados (excluidos):
 *   SOL, 1000PEPE, NEAR, LINK, ADA, AVAX, XRP, DOT (primera ronda)
 *   ETH, BNB, ARB, OP, INJ, RUNE, PENDLE, LDO, TIA, STRK (segunda ronda)
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/cima-gate-final.ts
 */

import { fetchCandles }                   from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                    from '../../framework/engine/signal-scanner';
import { simulateTrade }                  from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                   from '../../framework/engine/gates';
import { calcWilderRsi }                  from '../../framework/indicators';
import { simulateTrigger, slice1mWindow } from '../framework/trigger-sim';
import type { Candle }                    from '../../framework/indicators';

const SYMBOLS = [
  'ATOMUSDT', 'SUIUSDT', 'APTUSDT', 'WLDUSDT', 'SEIUSDT',
  'ENAUSDT', 'JUPUSDT', 'WIFUSDT', 'RENDERUSDT',
  'FETUSDT', 'AAVEUSDT', 'CRVUSDT', 'DOGEUSDT', 'BCHUSDT',
  'LTCUSDT', 'UNIUSDT', 'GRTUSDT', 'VETUSDT', 'ALGOUSDT',
  'SANDUSDT', 'MANAUSDT', 'AXSUSDT', 'ETCUSDT', 'COMPUSDT',
  'SUSHIUSDT', 'EGLDUSDT', 'DASHUSDT', 'XMRUSDT', 'ZECUSDT',
  'KSMUSDT', 'FILUSDT',
];

const TO   = Date.now();
const FROM = TO - 90 * 86_400_000;
const CTX  = 60  * 86_400_000;
const CANCEL_TOL = 2.5;
const ENTRY_BUF  = 0.5;

const wr = (tp: number, sl: number) => (tp + sl) ? tp / (tp + sl) * 100 : NaN;

interface Row {
  sym: string; nCima: number; baseWR: number;
  nEnter: number; enterWR: number;
  nCancelled: number; cancelWR: number;
  nMiss: number; covPct: number; delta: number;
  sWR: number; lWR: number; waitAvg: number;
}

async function runSymbol(sym: string): Promise<Row> {
  process.stdout.write(`  ${sym}...`);
  const [b15m, b1h, b4h, b1m] = await Promise.all([
    fetchCandles(sym, '15m', FROM - CTX, TO),
    fetchCandles(sym, '1h',  FROM - CTX, TO),
    fetchCandles(sym, '4h',  FROM - CTX, TO),
    fetchCandles(sym, '1m',  FROM, TO),
  ]);

  const map4h        = build4hContextMap(b4h);
  const map1h        = build1hContextMap(b1h);
  const sigs         = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });
  const closes15mAll = b15m.map((c: Candle) => c.c);
  const rsi15mAll    = calcWilderRsi(closes15mAll, 14);
  const b15mMs       = b15m.map((c: Candle) => ({ ...c, ts: c.ts < 1e12 ? c.ts * 1000 : c.ts }));

  let baseTP = 0, baseSL = 0;
  let tp = 0, sl = 0, sTP = 0, sSL = 0, lTP = 0, lSL = 0;
  let cancelled = 0, canBaseTP = 0, canBaseSL = 0;
  let miss = 0, waitSum = 0, waitN = 0, nCima = 0;

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA') continue;
    const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
    if (!ev.gate) continue;
    nCima++;

    const dropIdx = sig.m1Idx + 1;
    if (dropIdx >= b15m.length) continue;
    const pivotRsi = rsi15mAll[dropIdx];
    if (isNaN(pivotRsi)) continue;

    const baseResult = simulateTrade(sig, b15m);
    if      (baseResult.result === 'TP') baseTP++;
    else if (baseResult.result === 'SL') baseSL++;

    const dropTs          = b15mMs[dropIdx].ts;
    const closes15mClosed = closes15mAll.slice(0, dropIdx + 1);
    const window1m        = slice1mWindow(b1m, dropTs, dropTs + 15 * 60_000);

    if (window1m.length === 0) { miss++; continue; }

    const dec = simulateTrigger(closes15mClosed, pivotRsi, sig.dir, window1m, {
      cancelTolerance: CANCEL_TOL, entryBuffer: ENTRY_BUF,
      minWaitMinutes: 0, timeoutMinutes: 15,
    });

    if (dec.type === 'CANCELLED') {
      cancelled++;
      if (baseResult.result === 'TP') canBaseTP++;
      else if (baseResult.result === 'SL') canBaseSL++;
      continue;
    }
    if (dec.type === 'MISS') { miss++; continue; }

    waitSum += dec.minutesWaited; waitN++;

    const peakBar = b15m[sig.m1Idx];
    const entry   = dec.entryPrice;
    const m1Ext   = sig.dir === 'SHORT' ? peakBar.h : peakBar.l;
    const atr4h   = sig.ctx4h?.atr ?? 0;
    const slDist  = Math.abs(m1Ext - entry) + atr4h * 0.20;
    if (slDist <= 0) { miss++; continue; }

    const slPrice = sig.dir === 'SHORT' ? entry + slDist : entry - slDist;
    const tpPrice = sig.dir === 'SHORT' ? entry - slDist : entry + slDist;

    let result = 'OPEN';
    for (let k = dropIdx + 1; k < b15m.length && k - dropIdx <= 192; k++) {
      const b = b15m[k];
      if (sig.dir === 'SHORT') {
        if (b.h >= slPrice) { result = 'SL'; break; }
        if (b.l <= tpPrice) { result = 'TP'; break; }
      } else {
        if (b.l <= slPrice) { result = 'SL'; break; }
        if (b.h >= tpPrice) { result = 'TP'; break; }
      }
    }

    if (result === 'TP') { tp++; if (sig.dir==='SHORT') sTP++; else lTP++; }
    else if (result === 'SL') { sl++; if (sig.dir==='SHORT') sSL++; else lSL++; }
  }

  const bWR = wr(baseTP, baseSL);
  const eWR = wr(tp, sl);
  const n   = tp + sl;
  process.stdout.write(` base=${bWR.toFixed(1)}% gate=${isNaN(eWR)?'─':eWR.toFixed(1)+'%'} n=${n}\n`);

  return {
    sym, nCima, baseWR: bWR,
    nEnter: n, enterWR: eWR,
    nCancelled: cancelled, cancelWR: wr(canBaseTP, canBaseSL),
    nMiss: miss, covPct: nCima ? n/nCima*100 : 0,
    delta: eWR - bWR,
    sWR: wr(sTP, sSL), lWR: wr(lTP, lSL),
    waitAvg: waitN ? waitSum/waitN : 0,
  };
}

async function main() {
  console.log(`\nCIMA Gate — validación final universo completo | ${SYMBOLS.length} símbolos restantes | 90 días\n`);

  const rows: Row[] = [];
  for (const sym of SYMBOLS) rows.push(await runSymbol(sym));

  // ── Tabla ─────────────────────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(104)}`);
  console.log(` RESULTADOS`);
  console.log(`${'═'.repeat(104)}`);
  console.log(
    `  ${'Símbolo'.padEnd(14)} ${'nCIMA'.padStart(6)} ${'Base'.padStart(7)} ` +
    `${'Gate WR'.padStart(8)} ${'Δ'.padStart(7)} ${'S WR'.padStart(7)} ${'L WR'.padStart(7)} ` +
    `${'cob%'.padStart(6)} ${'cancel'.padStart(7)} ${'WR_can'.padStart(7)} ${'miss'.padStart(5)} ${'wait'.padStart(6)}`
  );
  console.log(`  ${'─'.repeat(102)}`);

  let wins = 0, losses = 0, ties = 0;
  const valid: Row[] = [];

  for (const r of rows) {
    const eWRStr   = isNaN(r.enterWR)  ? '─' : r.enterWR.toFixed(1)+'%';
    const deltaStr = isNaN(r.delta)    ? '─' : (r.delta>=0?'+':'')+r.delta.toFixed(1);
    const sWRStr   = isNaN(r.sWR)      ? '─' : r.sWR.toFixed(1)+'%';
    const lWRStr   = isNaN(r.lWR)      ? '─' : r.lWR.toFixed(1)+'%';
    const canWRStr = isNaN(r.cancelWR) ? '─' : r.cancelWR.toFixed(1)+'%';
    const mark     = r.nEnter < 5 ? ' (n<5)' :
                     r.delta > 1  ? ' ✓' :
                     r.delta < -1 ? ' ✗' : ' ~';

    if (r.nEnter >= 5) {
      if      (r.delta >  1) { wins++;   valid.push(r); }
      else if (r.delta < -1) { losses++; valid.push(r); }
      else                   { ties++;   valid.push(r); }
    }

    console.log(
      `  ${r.sym.padEnd(14)} ${String(r.nCima).padStart(6)} ${r.baseWR.toFixed(1).padStart(6)}% ` +
      `${eWRStr.padStart(8)} ${deltaStr.padStart(7)} ${sWRStr.padStart(7)} ${lWRStr.padStart(7)} ` +
      `${(r.covPct.toFixed(0)+'%').padStart(6)} ${String(r.nCancelled).padStart(7)} ` +
      `${canWRStr.padStart(7)} ${String(r.nMiss).padStart(5)} ${(r.waitAvg.toFixed(1)+'m').padStart(6)}${mark}`
    );
  }

  // ── Resumen ───────────────────────────────────────────────────────────────

  console.log(`\n  Esta tanda: ${wins}✓ / ${ties}~ / ${losses}✗ (n≥5)`);

  // Acumulado de las 3 rondas
  // Ronda 1: SOL✓ PEPE✓ NEAR✗ LINK✓ ADA✗ AVAX✓ XRP✓ DOT✓  → 6✓ 2✗
  // Ronda 2: ETH✓ BNB✓ ARB✓ OP✓ INJ✓ RUNE✗ PENDLE~ LDO✓ TIA✓ STRK✓ → 8✓ 1~ 1✗
  const prevWins = 14, prevTies = 1, prevLosses = 3;
  const totalWins   = prevWins   + wins;
  const totalTies   = prevTies   + ties;
  const totalLosses = prevLosses + losses;
  const totalValid  = totalWins + totalTies + totalLosses;

  console.log(`  Acumulado 49 símbolos: ${totalWins}✓ / ${totalTies}~ / ${totalLosses}✗ de ${totalValid} válidos`);
  console.log(`  Win rate del gate: ${(totalWins/totalValid*100).toFixed(0)}% de símbolos mejoran`);

  console.log(`\n${'═'.repeat(104)}`);
  console.log(` ESTADÍSTICAS — esta tanda`);
  console.log(`${'═'.repeat(104)}`);

  if (valid.length > 0) {
    const avgBase  = valid.reduce((s,r)=>s+r.baseWR,0)/valid.length;
    const avgGate  = valid.reduce((s,r)=>s+r.enterWR,0)/valid.length;
    const avgDelta = valid.reduce((s,r)=>s+r.delta,0)/valid.length;
    const avgCov   = valid.reduce((s,r)=>s+r.covPct,0)/valid.length;
    const avgWait  = valid.reduce((s,r)=>s+r.waitAvg,0)/valid.length;
    console.log(`  Base WR promedio:  ${avgBase.toFixed(1)}%`);
    console.log(`  Gate WR promedio:  ${avgGate.toFixed(1)}%`);
    console.log(`  Delta promedio:    ${avgDelta>=0?'+':''}${avgDelta.toFixed(1)}pp`);
    console.log(`  Cobertura prom:    ${avgCov.toFixed(1)}%`);
    console.log(`  Wait avg prom:     ${avgWait.toFixed(1)} min`);
  }
  console.log(`${'═'.repeat(104)}\n`);
}

main().catch(console.error);
