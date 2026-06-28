/**
 * trigger-1m/tests/cima-chop-upper-tf-sweep.ts
 *
 * Segunda iteración del chop ratio — usando temporalidades superiores (1h o 4h)
 * en vez de 1m, que convergía por la ley de raíz cuadrada del tiempo.
 *
 * Hipótesis:
 *   chop_ratio = ATR_upperTf / ATR_15m
 *
 *   Si el 1h (o 4h) mueve mucho relativo al 15m actual → el drop de 15m es pequeño
 *   dentro del contexto mayor → probable recuperación → trigger necesita más tolerancia.
 *
 *   Si el 1h ≈ 15m en escala → el drop es proporcional al movimiento estructural → señal limpia.
 *
 * Configuración: upperTf = '1h' | '4h' (sweepear ambos, comparar cuál discrimina mejor)
 *
 * A diferencia de 1m, estos ATR ya los tenemos en el motor en el momento de la señal:
 *   - ATR_15m: calcular sobre las últimas 14 velas 15m cerradas
 *   - ATR_1h:  disponible vía map1h (ya construido en signal-scanner)
 *   - ATR_4h:  sig.ctx4h.atr (ya disponible)
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/cima-chop-upper-tf-sweep.ts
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

const SYMBOLS    = ['SOLUSDT', '1000PEPEUSDT', 'NEARUSDT'];
const TO         = Date.now();
const FROM       = TO - 90 * 86_400_000;
const CTX        = 60  * 86_400_000;
const FACTORS    = [0.5, 1.0, 1.5, 2.0, 3.0];
const FIXED_REF  = 2.5;
const ATR_PERIOD = 14;

// Configuración: qué par de temporalidades usar para el ratio
const UPPER_TFS: Array<'1h' | '4h'> = ['1h', '4h'];

// ─── ATR Wilder sobre velas ───────────────────────────────────────────────────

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
  cancelled: number; cancelBaseTP: number; cancelBaseSL: number;
  miss: number;
  ratioSum: number; ratioCount: number;
  tolSum: number; tolCount: number;
}
const mkAcc = (): Acc => ({
  tp:0,sl:0,sTP:0,sSL:0,lTP:0,lSL:0,
  cancelled:0,cancelBaseTP:0,cancelBaseSL:0,
  miss:0,ratioSum:0,ratioCount:0,tolSum:0,tolCount:0,
});

// ─── Simulación de una entrada ────────────────────────────────────────────────

function simulateEntry(
  acc: Acc,
  cancelTol: number,
  closes15mClosed: number[],
  pivotRsi: number,
  dir: 'SHORT' | 'LONG',
  window1m: Candle[],
  b15m: Candle[],
  dropIdx: number,
  sig: any,
  baseResult: any,
  chopRatio: number,
) {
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
    acc.tolSum += cancelTol; acc.tolCount++;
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
  acc.tolSum += cancelTol; acc.tolCount++;
}

// ─── Runner por símbolo ───────────────────────────────────────────────────────

async function runSymbol(sym: string) {
  console.log(`\n  ${sym} — descargando...`);
  const [b15m, b1h, b4h, b1m] = await Promise.all([
    fetchCandles(sym, '15m', FROM - CTX, TO),
    fetchCandles(sym, '1h',  FROM - CTX, TO),
    fetchCandles(sym, '4h',  FROM - CTX, TO),
    fetchCandles(sym, '1m',  FROM, TO),
  ]);
  console.log(`  15m:${b15m.length} 1h:${b1h.length} 4h:${b4h.length} 1m:${b1m.length}`);

  const map4h        = build4hContextMap(b4h);
  const map1h        = build1hContextMap(b1h);
  const sigs         = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });
  const closes15mAll = b15m.map((c: Candle) => c.c);
  const rsi15mAll    = calcWilderRsi(closes15mAll, 14);
  const b15mMs       = b15m.map((c: Candle) => ({ ...c, ts: c.ts < 1e12 ? c.ts*1000 : c.ts }));
  const b1hMs        = b1h.map((c: Candle)  => ({ ...c, ts: c.ts < 1e12 ? c.ts*1000 : c.ts }));

  // Para cada upperTf: accFixed + accFactor[factor]
  const sets: Record<string, { accFixed: Acc; accFactor: Acc[]; ratios: number[] }> = {};
  for (const tf of UPPER_TFS) {
    sets[tf] = {
      accFixed:  mkAcc(),
      accFactor: FACTORS.map(() => mkAcc()),
      ratios:    [],
    };
  }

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

    // ATR_15m: últimas 14+1 velas 15m cerradas antes del drop
    const b15mSlice = b15m.slice(Math.max(0, dropIdx - ATR_PERIOD - 1), dropIdx);
    const atr15m    = calcAtr(b15mSlice, ATR_PERIOD);

    for (const tf of UPPER_TFS) {
      const set = sets[tf];

      // ATR del timeframe superior en el momento del drop
      let atrUpper: number;
      if (tf === '4h') {
        atrUpper = sig.ctx4h?.atr ?? NaN;
      } else {
        // 1h: encontrar las últimas 14+1 velas 1h antes del dropTs
        const b1hBefore = b1hMs.filter((c: Candle & {ts:number}) => c.ts <= dropTs).slice(-(ATR_PERIOD + 1));
        atrUpper = calcAtr(b1hBefore as Candle[], ATR_PERIOD);
      }

      const chopRatio = (!isNaN(atrUpper) && !isNaN(atr15m) && atr15m > 0)
        ? atrUpper / atr15m
        : NaN;

      if (!isNaN(chopRatio)) set.ratios.push(chopRatio);

      simulateEntry(set.accFixed, FIXED_REF, closes15mClosed, pivotRsi, dir, window1m, b15m, dropIdx, sig, baseResult, chopRatio);
      FACTORS.forEach((f, i) =>
        simulateEntry(set.accFactor[i], isNaN(chopRatio) ? NaN : chopRatio * f,
          closes15mClosed, pivotRsi, dir, window1m, b15m, dropIdx, sig, baseResult, chopRatio)
      );
    }
  }

  // ── Reporte por símbolo ──────────────────────────────────────────────────────

  const baseWR = wr(baseTP, baseSL, baseOpen);
  const thresh = baseWR - 3;

  console.log(`\n  ── ${sym} | n CIMA=${totalCima} | Baseline WR ${baseWR.toFixed(1)}% ──`);

  for (const tf of UPPER_TFS) {
    const set    = sets[tf];
    const sorted = [...set.ratios].sort((a, b) => a - b);
    const rMean  = sorted.length ? sorted.reduce((s,v)=>s+v,0)/sorted.length : NaN;
    const rP25   = sorted[Math.floor(sorted.length*0.25)] ?? NaN;
    const rP75   = sorted[Math.floor(sorted.length*0.75)] ?? NaN;

    console.log(`\n  [ upper_tf = ${tf} ]`);
    console.log(`  ATR_${tf}/ATR_15m: media=${rMean.toFixed(3)} | p25=${rP25.toFixed(3)} | p75=${rP75.toFixed(3)}`);
    console.log(`  → tol con ×1.0 ≈ ${(rMean*1.0).toFixed(2)}pp | ×1.5 ≈ ${(rMean*1.5).toFixed(2)}pp | ×2.0 ≈ ${(rMean*2.0).toFixed(2)}pp`);

    console.log(
      `\n  ${'Variante'.padEnd(18)} ` +
      `${'n ent'.padStart(6)} ${'WR%'.padStart(6)} ${'S WR'.padStart(6)} ${'L WR'.padStart(6)} ` +
      `${'Δbase'.padStart(7)} ${'cob%'.padStart(6)} ${'cancel'.padStart(7)} ${'WR_cancel'.padStart(10)} ${'tol_avg'.padStart(8)}`
    );
    console.log(`  ${'─'.repeat(95)}`);

    function printRow(label: string, acc: Acc) {
      const n     = acc.tp + acc.sl;
      const eWR   = n ? acc.tp/n*100 : NaN;
      const canWR = wr(acc.cancelBaseTP, acc.cancelBaseSL);
      const delta = isNaN(eWR) ? '  ─' : (eWR-baseWR>=0?'+':'')+(eWR-baseWR).toFixed(1);
      const wrS   = wr(acc.sTP, acc.sSL);
      const wrL   = wr(acc.lTP, acc.lSL);
      const cob   = totalCima ? (n/totalCima*100).toFixed(1) : '─';
      const mark  = !isNaN(canWR) && canWR < thresh ? ' ◄' : '';
      const tAvg  = acc.tolCount ? (acc.tolSum/acc.tolCount).toFixed(2)+'pp' : '─';
      console.log(
        `  ${label.padEnd(18)} ` +
        `${String(n).padStart(6)} ` +
        `${(isNaN(eWR)?'─':eWR.toFixed(1)+'%').padStart(6)} ` +
        `${(isNaN(wrS)?'─':wrS.toFixed(1)+'%').padStart(6)} ` +
        `${(isNaN(wrL)?'─':wrL.toFixed(1)+'%').padStart(6)} ` +
        `${delta.padStart(7)} ` +
        `${(cob+'%').padStart(6)} ` +
        `${String(acc.cancelled).padStart(7)} ` +
        `${(isNaN(canWR)?'─':canWR.toFixed(1)+'%').padStart(10)} ` +
        `${tAvg.padStart(8)}` + mark
      );
    }

    printRow(`Fijo ${FIXED_REF}pp`, set.accFixed);
    FACTORS.forEach((f, i) => printRow(`ATR_${tf}/15m × ${f}`, set.accFactor[i]));
  }

  return { sym, baseWR, sets };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nCIMA Chop Ratio — upper TF sweep (1h y 4h vs 15m) | 90 días`);
  console.log(`cancelTolerance = (ATR_upperTf / ATR_15m) × factor\n`);

  const results: Awaited<ReturnType<typeof runSymbol>>[] = [];
  for (const sym of SYMBOLS) {
    results.push(await runSymbol(sym));
  }

  // Resumen cross-símbolo para cada TF
  for (const tf of UPPER_TFS) {
    console.log(`\n${'═'.repeat(95)}`);
    console.log(` RESUMEN cross-símbolo | upper_tf = ${tf}`);
    console.log(`${'═'.repeat(95)}`);
    console.log(`  ${'Símbolo'.padEnd(16)} ${'Base WR'.padStart(8)} ${'ratio med'.padStart(10)} | ${'Fijo'.padStart(7)} | ${FACTORS.map(f=>`×${f}`.padStart(7)).join(' | ')}`);
    console.log(`  ${'─'.repeat(90)}`);

    for (const r of results) {
      const set     = r.sets[tf];
      const sorted  = [...set.ratios].sort((a,b)=>a-b);
      const rMean   = sorted.length ? sorted.reduce((s,v)=>s+v,0)/sorted.length : NaN;
      const fixedWR = wr(set.accFixed.tp, set.accFixed.sl);
      const fWRs    = set.accFactor.map(a => wr(a.tp, a.sl));
      const fmt     = (w: number) => (isNaN(w)?'─':w.toFixed(1)+'%').padStart(8);
      const fmtD    = (w: number) => (isNaN(w)?'─':(w-r.baseWR>=0?'+':'')+(w-r.baseWR).toFixed(1)).padStart(6);

      console.log(`  ${r.sym.padEnd(16)} ${(r.baseWR.toFixed(1)+'%').padStart(8)} ${rMean.toFixed(3).padStart(10)} | ${fmt(fixedWR)} | ${fWRs.map(fmt).join(' | ')}`);
      console.log(`  ${' '.repeat(36)}Δ | ${fmtD(fixedWR)} | ${fWRs.map(fmtD).join(' | ')}`);
    }

    console.log(`\n  Señal de éxito: columna Δ máximo en el mismo factor para los tres símbolos`);
    console.log(`  + ratio medio significativamente distinto entre SOL y NEAR`);
  }

  console.log('\n');
}

main().catch(console.error);
