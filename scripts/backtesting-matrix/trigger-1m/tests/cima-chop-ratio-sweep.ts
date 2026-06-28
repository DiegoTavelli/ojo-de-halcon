/**
 * trigger-1m/tests/cima-chop-ratio-sweep.ts
 *
 * Hipótesis: cancelTolerance = (ATR_1m / ATR_15m) × factorBase
 *
 * El ratio ATR_1m/ATR_15m mide cuánto se fragmenta el movimiento dentro de la vela:
 *   - ratio alto → precio rebota mucho en 1m dentro de la vela 15m → RSI fresco oscila más
 *                  → trigger necesita más tolerancia antes de cancelar
 *   - ratio bajo → movimiento sostenido dentro de la vela
 *                  → poca oscilación del RSI fresco → tolerancia chica discrimina bien
 *
 * Si el factorBase óptimo converge entre SOL / PEPE / NEAR → abstracción válida.
 *
 * ATR_1m: calculado con las 14 velas 1m previas al inicio del trigger
 * ATR_15m: calculado con las 14 velas 15m cerradas previas al drop
 *
 * Comparación:
 *   A) Fijo 2.5pp (referencia del sweep original)
 *   B) chop_ratio × 0.5
 *   C) chop_ratio × 1.0
 *   D) chop_ratio × 1.5
 *   E) chop_ratio × 2.0
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/cima-chop-ratio-sweep.ts
 */

import { fetchCandles }                  from '../../framework/data/fetcher';
import { build4hContextMap,
         build1hContextMap }             from '../../framework/data/context-builder';
import { scanSignals }                   from '../../framework/engine/signal-scanner';
import { simulateTrade }                 from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                  from '../../framework/engine/gates';
import { calcWilderRsi }                 from '../../framework/indicators';
import { simulateTrigger, slice1mWindow }from '../framework/trigger-sim';
import { wr }                            from '../framework/sweep-engine';
import type { Candle }                   from '../../framework/indicators';

const SYMBOLS = ['SOLUSDT', '1000PEPEUSDT', 'NEARUSDT'];
const TO      = Date.now();
const FROM    = TO - 90 * 86_400_000;
const CTX     = 60  * 86_400_000;

const FACTORS   = [0.5, 1.0, 1.5, 2.0];
const FIXED_REF = 2.5;
const ATR_PERIOD = 14;

// ─── ATR (Wilder smooth) sobre cualquier serie de velas ───────────────────────

function calcAtr(candles: Candle[], period = ATR_PERIOD): number {
  if (candles.length < period + 1) return NaN;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    trs.push(Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - candles[i-1].c),
      Math.abs(candles[i].l - candles[i-1].c),
    ));
  }
  let atr = trs.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc {
  tp: number; sl: number;
  sTP: number; sSL: number;
  lTP: number; lSL: number;
  cancelled: number;
  cancelBaseTP: number; cancelBaseSL: number;
  miss: number;
  ratioSum: number; ratioCount: number;
  tolSum: number;
}
const mkAcc = (): Acc => ({
  tp:0, sl:0, sTP:0, sSL:0, lTP:0, lSL:0,
  cancelled:0, cancelBaseTP:0, cancelBaseSL:0,
  miss:0, ratioSum:0, ratioCount:0, tolSum:0,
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

  const accFixed  = mkAcc();
  const accFactor = FACTORS.map(() => mkAcc());

  let totalCima = 0, baseTP = 0, baseSL = 0, baseOpen = 0;
  const allRatios: number[] = [];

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

    // ATR_15m: últimas 14 velas 15m cerradas antes del drop
    const b15mSlice = b15m.slice(Math.max(0, dropIdx - ATR_PERIOD - 1), dropIdx);
    const atr15m    = calcAtr(b15mSlice, ATR_PERIOD);

    // ATR_1m: 14 velas 1m inmediatamente antes del trigger (antes del dropTs)
    const b1mMs = b1m.map((c: Candle) => ({ ...c, ts: c.ts < 1e12 ? c.ts*1000 : c.ts }));
    const b1mBefore = b1mMs.filter((c: Candle & {ts: number}) => c.ts <= dropTs).slice(-(ATR_PERIOD + 1));
    const atr1m     = calcAtr(b1mBefore, ATR_PERIOD);

    const chopRatio = (!isNaN(atr1m) && !isNaN(atr15m) && atr15m > 0)
      ? atr1m / atr15m
      : NaN;

    if (!isNaN(chopRatio)) allRatios.push(chopRatio);

    function simulate(acc: Acc, cancelTol: number) {
      if (window1m.length === 0 || isNaN(cancelTol) || cancelTol <= 0) { acc.miss++; return; }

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
        if (!isNaN(chopRatio)) { acc.ratioSum += chopRatio; acc.ratioCount++; }
        acc.tolSum += cancelTol;
        return;
      }
      if (dec.type === 'MISS') { acc.miss++; return; }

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

      if (result === 'TP') { acc.tp++; if (dir==='SHORT') acc.sTP++; else acc.lTP++; }
      else if (result === 'SL') { acc.sl++; if (dir==='SHORT') acc.sSL++; else acc.lSL++; }
      if (!isNaN(chopRatio)) { acc.ratioSum += chopRatio; acc.ratioCount++; }
      acc.tolSum += cancelTol;
    }

    simulate(accFixed, FIXED_REF);
    FACTORS.forEach((f, i) => simulate(accFactor[i], isNaN(chopRatio) ? NaN : chopRatio * f));
  }

  // ── Reporte símbolo ──────────────────────────────────────────────────────────

  const baseWR = wr(baseTP, baseSL, baseOpen);
  const baseN  = baseTP + baseSL + baseOpen;
  const thresh = baseWR - 3;

  // Estadísticas del chop_ratio
  const sortedR = [...allRatios].sort((a, b) => a - b);
  const rMean   = sortedR.length ? sortedR.reduce((s,v) => s+v, 0) / sortedR.length : NaN;
  const rP25    = sortedR[Math.floor(sortedR.length * 0.25)] ?? NaN;
  const rP75    = sortedR[Math.floor(sortedR.length * 0.75)] ?? NaN;

  console.log(`\n  ── ${sym} | n CIMA=${totalCima} | Baseline WR ${baseWR.toFixed(1)}% ──`);
  console.log(`  chop_ratio (ATR_1m/ATR_15m): media=${rMean.toFixed(3)} | p25=${rP25.toFixed(3)} | p75=${rP75.toFixed(3)}`);
  console.log(`  → chop×1.0 produce tolerancias ≈ ${(rMean*1.0).toFixed(2)}pp | ×1.5 ≈ ${(rMean*1.5).toFixed(2)}pp | ×2.0 ≈ ${(rMean*2.0).toFixed(2)}pp`);
  console.log(
    `\n  ${'Variante'.padEnd(18)} ` +
    `${'n ent'.padStart(6)} ` +
    `${'WR%'.padStart(6)} ` +
    `${'S WR%'.padStart(7)} ` +
    `${'L WR%'.padStart(7)} ` +
    `${'Δbase'.padStart(7)} ` +
    `${'cob%'.padStart(6)} ` +
    `${'cancel'.padStart(7)} ` +
    `${'WR_cancel'.padStart(10)} ` +
    `${'tol_avg'.padStart(8)}`
  );
  console.log(`  ${'─'.repeat(100)}`);

  function printRow(label: string, acc: Acc) {
    const n      = acc.tp + acc.sl;
    const entWR  = n ? (acc.tp / n * 100) : NaN;
    const canWR  = wr(acc.cancelBaseTP, acc.cancelBaseSL);
    const delta  = isNaN(entWR) ? '  ─' : (entWR-baseWR >= 0 ? '+' : '') + (entWR-baseWR).toFixed(1);
    const wrS    = wr(acc.sTP, acc.sSL);
    const wrL    = wr(acc.lTP, acc.lSL);
    const cob    = totalCima ? (n/totalCima*100).toFixed(1) : '─';
    const mark   = !isNaN(canWR) && canWR < thresh ? ' ◄' : '';
    const tolAvg = acc.tp + acc.sl + acc.cancelled > 0
      ? (acc.tolSum / (acc.tp + acc.sl + acc.cancelled)).toFixed(2) + 'pp'
      : '─';

    console.log(
      `  ${label.padEnd(18)} ` +
      `${String(n).padStart(6)} ` +
      `${isNaN(entWR) ? '  ─   ' : (entWR.toFixed(1)+'%').padStart(6)} ` +
      `${isNaN(wrS)   ? '   ─   ' : (wrS.toFixed(1)+'%').padStart(7)} ` +
      `${isNaN(wrL)   ? '   ─   ' : (wrL.toFixed(1)+'%').padStart(7)} ` +
      `${delta.padStart(7)} ` +
      `${(cob+'%').padStart(6)} ` +
      `${String(acc.cancelled).padStart(7)} ` +
      `${isNaN(canWR) ? '─'.padStart(10) : (canWR.toFixed(1)+'%').padStart(10)} ` +
      `${tolAvg.padStart(8)}` +
      mark
    );
  }

  printRow(`Fijo ${FIXED_REF}pp`, accFixed);
  FACTORS.forEach((f, i) => printRow(`chop × ${f}`, accFactor[i]));
  console.log(`  (◄ = canceladas WR baseline >3pp peor → gate filtra señales malas)`);

  return { sym, baseWR, baseN, totalCima, rMean, accFixed, accFactor };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nCIMA Chop Ratio Sweep — SOL + PEPE + NEAR | 90 días`);
  console.log(`cancelTolerance = (ATR_1m / ATR_15m) × factor`);
  console.log(`Señal de éxito: factor óptimo converge entre símbolos\n`);

  const results: Awaited<ReturnType<typeof runSymbol>>[] = [];
  for (const sym of SYMBOLS) {
    results.push(await runSymbol(sym));
  }

  // ─── Resumen cross-símbolo ───────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(90)}`);
  console.log(` RESUMEN — chop_ratio medio por símbolo y WR en cada factor`);
  console.log(`${'═'.repeat(90)}`);
  console.log(`  ${'Símbolo'.padEnd(16)} ${'Base WR'.padStart(8)} ${'chopRatio'.padStart(10)} | ${'Fijo 2.5'.padStart(9)} | ${FACTORS.map(f => `×${f}`.padStart(7)).join(' | ')}`);
  console.log(`  ${'─'.repeat(90)}`);

  for (const r of results) {
    const fixedWR = wr(r.accFixed.tp, r.accFixed.sl);
    const fWRs    = r.accFactor.map(a => wr(a.tp, a.sl));
    const fmt     = (w: number) => isNaN(w) ? '  ─   ' : (w.toFixed(1)+'%').padStart(8);
    const fmtD    = (w: number) => isNaN(w) ? '  ─' : ((w-r.baseWR>=0?'+':'')+(w-r.baseWR).toFixed(1)).padStart(6);

    console.log(`  ${r.sym.padEnd(16)} ${(r.baseWR.toFixed(1)+'%').padStart(8)} ${r.rMean.toFixed(3).padStart(10)} | ${fmt(fixedWR)} | ${fWRs.map(fmt).join(' | ')}`);
    console.log(`  ${' '.repeat(36)}Δ | ${fmtD(fixedWR)} | ${fWRs.map(fmtD).join(' | ')}`);
  }

  console.log(`\n  ¿Converge el factor óptimo? → ver en qué columna está el Δ máximo de cada símbolo`);
  console.log(`  ¿El chop_ratio diferencia a los símbolos? → ver columna "chopRatio"`);
  console.log(`${'═'.repeat(90)}\n`);
}

main().catch(console.error);
