/**
 * trigger-1m/tests/cima-atr-rsi-sweep.ts
 *
 * Valida si usar ATR_RSI como cancelTolerance dinámica supera al umbral fijo.
 *
 * ATR_RSI = Wilder_smooth( |RSI[i] - RSI[i-1]|, 14 )
 *   → mide cuánto "respira" el RSI de vela a vela en este símbolo.
 *   → si NEAR mueve 3pp/vela en promedio y SOL 1.5pp, el umbral se adapta solo.
 *
 * cancelTolerance = ATR_RSI × factor
 *   → factor < 1: estricto (cancela si el RSI recupera menos de la mitad del movimiento promedio)
 *   → factor = 1: cancela si el RSI recupera un movimiento completo típico
 *   → factor > 1: tolerante
 *
 * Comparación:
 *   A) Fijo 2.5pp (mejor del sweep anterior para SOL/PEPE)
 *   B) ATR_RSI × 0.5
 *   C) ATR_RSI × 1.0
 *   D) ATR_RSI × 1.5
 *   E) ATR_RSI × 2.0
 *
 * Símbolos: SOLUSDT, 1000PEPEUSDT, NEARUSDT — mismo período 90 días.
 *
 * Señal de éxito: el factor óptimo converge en los tres símbolos.
 * Si es así, ATR_RSI × factor es una abstracción robusta → implementar en producción.
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/cima-atr-rsi-sweep.ts
 */

import { fetchCandles }                                               from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }                      from '../../framework/data/context-builder';
import { scanSignals }                                                from '../../framework/engine/signal-scanner';
import { simulateTrade }                                              from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                                               from '../../framework/engine/gates';
import { calcWilderRsi }                                              from '../../framework/indicators';
import { simulateTrigger, slice1mWindow }                            from '../framework/trigger-sim';
import { wr, printComparativeSummary }                               from '../framework/sweep-engine';
import type { Candle }                                                from '../../framework/indicators';

const SYMBOLS = ['SOLUSDT', '1000PEPEUSDT', 'NEARUSDT'];
const TO      = Date.now();
const FROM    = TO - 90 * 86_400_000;
const CTX     = 60  * 86_400_000;

const FACTORS  = [0.5, 1.0, 1.5, 2.0];
const FIXED_REF = 2.5;   // referencia del sweep anterior

// ─── Calcular ATR del RSI (variación vela a vela, Wilder smooth) ──────────────

function calcRsiAtr(rsiValues: number[], period = 14): number {
  if (rsiValues.length < period + 1) return NaN;
  const changes: number[] = [];
  for (let i = 1; i < rsiValues.length; i++) {
    changes.push(Math.abs(rsiValues[i] - rsiValues[i - 1]));
  }
  // Wilder smooth: primer valor = SMA, luego EMA con alpha = 1/period
  let atr = changes.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < changes.length; i++) {
    atr = (atr * (period - 1) + changes[i]) / period;
  }
  return atr;
}

// ─── Acumuladores por variante ────────────────────────────────────────────────

interface Acc {
  tp: number; sl: number;
  sTP: number; sSL: number;
  lTP: number; lSL: number;
  cancelled: number;
  cancelBaseTP: number; cancelBaseSL: number;
  miss: number;
  rsiAtrSum: number; rsiAtrCount: number;
}
const mkAcc = (): Acc => ({
  tp:0, sl:0, sTP:0, sSL:0, lTP:0, lSL:0,
  cancelled:0, cancelBaseTP:0, cancelBaseSL:0,
  miss:0, rsiAtrSum:0, rsiAtrCount:0,
});

// ─── Runner por símbolo ───────────────────────────────────────────────────────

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

  // acumuladores: fijo + un acc por factor
  const accFixed  = mkAcc();
  const accFactor = FACTORS.map(() => mkAcc());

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
    const nextTs          = dropTs + 15*60_000;
    const closes15mClosed = closes15mAll.slice(0, dropIdx + 1);
    const window1m        = slice1mWindow(b1m, dropTs, nextTs);

    // ATR_RSI calculado con los valores de RSI disponibles hasta el drop (cerrados)
    const rsiSlice = rsi15mAll.slice(0, dropIdx + 1).filter(v => !isNaN(v));
    const rsiAtr   = calcRsiAtr(rsiSlice, 14);

    function simulate(acc: Acc, cancelTol: number) {
      if (window1m.length === 0) { acc.miss++; return; }
      if (isNaN(cancelTol) || cancelTol <= 0) { acc.miss++; return; }

      const dec = simulateTrigger(closes15mClosed, pivotRsi, dir, window1m, {
        cancelTolerance: cancelTol,
        entryBuffer:     0.0,
        minWaitMinutes:  0,
        timeoutMinutes:  15,
      });

      if (dec.type === 'CANCELLED') {
        acc.cancelled++;
        if (baseResult.result === 'TP') acc.cancelBaseTP++;
        else if (baseResult.result === 'SL') acc.cancelBaseSL++;
        acc.rsiAtrSum += rsiAtr; acc.rsiAtrCount++;
        return;
      }
      if (dec.type === 'MISS') { acc.miss++; return; }

      // ENTER
      const peakBar = b15m[sig.m1Idx];
      const entry   = dec.entryPrice;
      const m1Ext   = dir === 'SHORT' ? peakBar.h : peakBar.l;
      const atr4h   = sig.ctx4h?.atr ?? 0;
      const slDist  = Math.abs(m1Ext - entry) + atr4h * 0.20;
      if (slDist <= 0) { acc.miss++; return; }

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

      if (result === 'TP') {
        acc.tp++; if (dir==='SHORT') acc.sTP++; else acc.lTP++;
      } else if (result === 'SL') {
        acc.sl++; if (dir==='SHORT') acc.sSL++; else acc.lSL++;
      }
      acc.rsiAtrSum += rsiAtr; acc.rsiAtrCount++;
    }

    simulate(accFixed, FIXED_REF);
    FACTORS.forEach((factor, i) => simulate(accFactor[i], rsiAtr * factor));
  }

  // ── Reporte ────────────────────────────────────────────────────────────────

  const baseWR = wr(baseTP, baseSL, baseOpen);
  const baseN  = baseTP + baseSL + baseOpen;
  const thresh = baseWR - 3;

  console.log(`\n  ── ${sym} | n CIMA=${totalCima} | Baseline WR ${baseWR.toFixed(1)}% (n=${baseN}) ──`);
  console.log(
    `  ${'Variante'.padEnd(18)} ` +
    `${'n ent'.padStart(6)} ` +
    `${'WR%'.padStart(6)} ` +
    `${'S WR%'.padStart(7)} ` +
    `${'L WR%'.padStart(7)} ` +
    `${'Δbase'.padStart(7)} ` +
    `${'cob%'.padStart(6)} ` +
    `${'cancel'.padStart(7)} ` +
    `${'WR_cancel'.padStart(10)} ` +
    `${'ATR_RSI avg'.padStart(12)}`
  );
  console.log(`  ${'─'.repeat(100)}`);

  function printRow(label: string, acc: Acc) {
    const n      = acc.tp + acc.sl;
    const entWR  = n ? (acc.tp / n * 100) : NaN;
    const canWR  = wr(acc.cancelBaseTP, acc.cancelBaseSL);
    const delta  = isNaN(entWR) ? '  ─' : (entWR - baseWR >= 0 ? '+' : '') + (entWR - baseWR).toFixed(1);
    const wrS    = wr(acc.sTP, acc.sSL);
    const wrL    = wr(acc.lTP, acc.lSL);
    const cob    = totalCima ? ((acc.tp + acc.sl) / totalCima * 100).toFixed(1) : '─';
    const mark   = !isNaN(canWR) && canWR < thresh ? ' ◄' : '';
    const avgAtr = acc.rsiAtrCount ? (acc.rsiAtrSum / acc.rsiAtrCount).toFixed(2) : '─';

    console.log(
      `  ${label.padEnd(18)} ` +
      `${String(n).padStart(6)} ` +
      `${isNaN(entWR) ? '   ─  ' : (entWR.toFixed(1)+'%').padStart(6)} ` +
      `${isNaN(wrS)   ? '    ─  ' : (wrS.toFixed(1)+'%').padStart(7)} ` +
      `${isNaN(wrL)   ? '    ─  ' : (wrL.toFixed(1)+'%').padStart(7)} ` +
      `${delta.padStart(7)} ` +
      `${(cob+'%').padStart(6)} ` +
      `${String(acc.cancelled).padStart(7)} ` +
      `${isNaN(canWR) ? '─'.padStart(10) : (canWR.toFixed(1)+'%').padStart(10)} ` +
      `${avgAtr.padStart(12)}` +
      mark
    );
  }

  printRow(`Fijo ${FIXED_REF}pp`, accFixed);
  FACTORS.forEach((f, i) => printRow(`ATR_RSI × ${f}`, accFactor[i]));
  console.log(`  (◄ = canceladas WR baseline >3pp peor que baseline → gate discrimina)`);

  // Estadística del ATR_RSI para entender los valores típicos
  const allRsiAtrs = sigs
    .filter(s => s.mechanism === 'CIMA')
    .map(s => {
      const dropIdx = s.m1Idx + 1;
      if (dropIdx >= rsi15mAll.length) return NaN;
      const rsiSlice = rsi15mAll.slice(0, dropIdx + 1).filter((v: number) => !isNaN(v));
      return calcRsiAtr(rsiSlice, 14);
    })
    .filter(v => !isNaN(v));

  if (allRsiAtrs.length > 0) {
    const sorted = [...allRsiAtrs].sort((a, b) => a - b);
    const mean   = sorted.reduce((s, v) => s + v, 0) / sorted.length;
    const p25    = sorted[Math.floor(sorted.length * 0.25)];
    const p75    = sorted[Math.floor(sorted.length * 0.75)];
    console.log(`\n  ATR_RSI en señales CIMA: media=${mean.toFixed(2)}pp | p25=${p25.toFixed(2)} | p75=${p75.toFixed(2)}`);
    console.log(`  → ATR_RSI×1.0 produce tolerancias entre ~${p25.toFixed(1)} y ~${p75.toFixed(1)}pp`);
  }

  return { sym, baseWR, baseN, totalCima, accFixed, accFactor };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nCIMA ATR_RSI Adaptive Sweep — SOL + PEPE + NEAR | 90 días`);
  console.log(`Hipótesis: cancelTolerance = ATR_RSI × factor converge a un factor universal\n`);

  const results: Awaited<ReturnType<typeof runSymbol>>[] = [];
  for (const sym of SYMBOLS) {
    results.push(await runSymbol(sym));
  }

  // ─── Resumen cross-símbolo ───────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(90)}`);
  console.log(` RESUMEN CROSS-SÍMBOLO — ¿converge el factor óptimo?`);
  console.log(`${'═'.repeat(90)}`);
  console.log(`  ${'Símbolo'.padEnd(16)} ${'Base WR'.padStart(8)} | ${'Fijo 2.5'.padStart(9)} | ${FACTORS.map(f => `×${f}`.padStart(7)).join(' | ')}`);
  console.log(`  ${'─'.repeat(85)}`);

  for (const r of results) {
    const baseWR  = r.baseWR;
    const fixedWR = wr(r.accFixed.tp, r.accFixed.sl);
    const fWRs    = r.accFactor.map(a => wr(a.tp, a.sl));
    const fmtWR   = (w: number) => isNaN(w) ? '   ─  ' : (w.toFixed(1)+'%').padStart(8);
    const fmtDelta= (w: number) => isNaN(w) ? '  ─' : ((w-baseWR>=0?'+':'')+(w-baseWR).toFixed(1)).padStart(6);

    console.log(
      `  ${r.sym.padEnd(16)} ${(baseWR.toFixed(1)+'%').padStart(8)} | ` +
      `${fmtWR(fixedWR)} | ` +
      fWRs.map(w => fmtWR(w)).join(' | ')
    );
    console.log(
      `  ${' '.repeat(16)} ${'Δ'.padStart(8)} | ` +
      `${fmtDelta(fixedWR)} | ` +
      fWRs.map(w => fmtDelta(w)).join(' | ')
    );
  }

  console.log(`\n  Si los deltas máximos de cada símbolo ocurren en el mismo factor → abstracción robusta`);
  console.log(`  Si divergen → ATR_RSI no es el normalizador correcto para todos los símbolos`);
  console.log(`${'═'.repeat(90)}\n`);
}

main().catch(console.error);
