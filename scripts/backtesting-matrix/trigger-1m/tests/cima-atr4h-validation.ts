/**
 * trigger-1m/tests/cima-atr4h-validation.ts
 *
 * Validación cruzada de la hipótesis:
 *   cancelTolerance = (ATR_4h / ATR_15m) × 0.5
 *
 * Basado en el hallazgo del upper-tf-sweep:
 *   - ATR_4h/ATR_15m × 0.5 ≈ 2.44pp para SOL → idéntico al fijo óptimo (2.5pp)
 *   - ATR_4h/ATR_15m × 0.5 ≈ 2.47pp para PEPE → idéntico al fijo óptimo
 *   - El auto-ajuste es la ventaja: si la volatilidad cambia, la tolerancia cambia con ella
 *
 * Testeo con símbolos nuevos (no vistos en el desarrollo):
 *   LINKUSDT, ADAUSDT, AVAXUSDT, XRPUSDT, DOTUSDT
 *
 * Comparación por símbolo:
 *   A) Baseline (sin gate)
 *   B) Fijo 2.5pp (referencia)
 *   C) ATR_4h/ATR_15m × 0.5 (hipótesis)
 *   D) ATR_4h/ATR_15m × 1.0 (un escalón arriba)
 *
 * Señal de éxito: la variante C supera o iguala al fijo 2.5pp en la mayoría de símbolos.
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/cima-atr4h-validation.ts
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

const SYMBOLS = ['LINKUSDT', 'ADAUSDT', 'AVAXUSDT', 'XRPUSDT', 'DOTUSDT'];
const TO      = Date.now();
const FROM    = TO - 90 * 86_400_000;
const CTX     = 60  * 86_400_000;
const ATR_PER = 14;
const FIXED   = 2.5;

// Variantes a comparar: [label, factor sobre ratio] | factor=0 → fijo 2.5pp
const VARIANTS: Array<{ label: string; factor: number | 'fixed' }> = [
  { label: 'Fijo 2.5pp',       factor: 'fixed' },
  { label: 'ATR_4h/15m × 0.5', factor: 0.5     },
  { label: 'ATR_4h/15m × 1.0', factor: 1.0     },
];

// ─── ATR Wilder ───────────────────────────────────────────────────────────────

function calcAtr(candles: Candle[], period = ATR_PER): number {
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
  tolSum: number; tolCount: number;
}
const mkAcc = (): Acc => ({
  tp:0,sl:0,sTP:0,sSL:0,lTP:0,lSL:0,
  cancelled:0,cancelBaseTP:0,cancelBaseSL:0,
  miss:0,tolSum:0,tolCount:0,
});

// ─── Runner por símbolo ───────────────────────────────────────────────────────

interface SymResult {
  sym: string;
  baseWR: number; baseN: number;
  totalCima: number;
  ratioMean: number;
  accs: Acc[];
}

async function runSymbol(sym: string): Promise<SymResult> {
  console.log(`  ${sym}...`);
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
  const b15mMs       = b15m.map((c: Candle) => ({ ...c, ts: c.ts < 1e12 ? c.ts*1000 : c.ts }));

  const accs = VARIANTS.map(() => mkAcc());
  let totalCima = 0, baseTP = 0, baseSL = 0, baseOpen = 0;
  const ratios: number[] = [];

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

    // ATR_15m: últimas 14+1 velas cerradas antes del drop
    const atr15m = calcAtr(b15m.slice(Math.max(0, dropIdx - ATR_PER - 1), dropIdx), ATR_PER);

    // ATR_4h: ya calculado en el contexto de la señal
    const atr4h  = sig.ctx4h?.atr ?? NaN;

    const ratio = (!isNaN(atr4h) && !isNaN(atr15m) && atr15m > 0)
      ? atr4h / atr15m : NaN;
    if (!isNaN(ratio)) ratios.push(ratio);

    VARIANTS.forEach(({ factor }, vi) => {
      const acc = accs[vi];
      const tol = factor === 'fixed' ? FIXED : (!isNaN(ratio) ? ratio * (factor as number) : NaN);

      if (window1m.length === 0 || isNaN(tol) || tol <= 0) { acc.miss++; return; }

      const dec = simulateTrigger(closes15mClosed, pivotRsi, dir, window1m, {
        cancelTolerance: tol, entryBuffer: 0.0, minWaitMinutes: 0, timeoutMinutes: 15,
      });

      if (dec.type === 'CANCELLED') {
        acc.cancelled++;
        if (baseResult.result === 'TP') acc.cancelBaseTP++;
        else if (baseResult.result === 'SL') acc.cancelBaseSL++;
        acc.tolSum += tol; acc.tolCount++;
        return;
      }
      if (dec.type === 'MISS') { acc.miss++; return; }

      const peakBar = b15m[sig.m1Idx];
      const entry   = dec.entryPrice;
      const m1Ext   = dir === 'SHORT' ? peakBar.h : peakBar.l;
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
      acc.tolSum += tol; acc.tolCount++;
    });
  }

  const baseWR   = wr(baseTP, baseSL, baseOpen);
  const sorted   = [...ratios].sort((a,b) => a-b);
  const ratioMean = sorted.length ? sorted.reduce((s,v)=>s+v,0)/sorted.length : NaN;

  return { sym, baseWR, baseN: baseTP+baseSL+baseOpen, totalCima, ratioMean, accs };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nCIMA ATR_4h/ATR_15m Validation — ${SYMBOLS.length} símbolos nuevos | 90 días`);
  console.log(`Hipótesis: cancelTolerance = ATR_4h/ATR_15m × 0.5 ≈ 2.4-2.5pp auto-adaptivo\n`);

  const results: SymResult[] = [];
  for (const sym of SYMBOLS) {
    results.push(await runSymbol(sym));
  }

  // ── Tabla por símbolo ────────────────────────────────────────────────────────
  const bar = '═'.repeat(100);
  console.log(`\n${bar}`);
  console.log(` DETALLE POR SÍMBOLO`);
  console.log(bar);

  for (const r of results) {
    const thresh = r.baseWR - 3;
    console.log(`\n  ── ${r.sym} | CIMA=${r.totalCima} | Baseline ${r.baseWR.toFixed(1)}% (n=${r.baseN}) | ratio_med=${r.ratioMean.toFixed(3)} ──`);
    console.log(
      `  ${'Variante'.padEnd(20)} ` +
      `${'n ent'.padStart(6)} ${'WR%'.padStart(6)} ${'S WR'.padStart(6)} ${'L WR'.padStart(6)} ` +
      `${'Δbase'.padStart(7)} ${'cob%'.padStart(6)} ${'cancel'.padStart(7)} ${'WR_can'.padStart(7)} ${'tol_avg'.padStart(8)}`
    );
    console.log(`  ${'─'.repeat(90)}`);

    VARIANTS.forEach(({ label }, vi) => {
      const acc  = r.accs[vi];
      const n    = acc.tp + acc.sl;
      const eWR  = n ? acc.tp/n*100 : NaN;
      const canWR= wr(acc.cancelBaseTP, acc.cancelBaseSL);
      const delta= isNaN(eWR) ? '  ─' : (eWR-r.baseWR>=0?'+':'')+(eWR-r.baseWR).toFixed(1);
      const wrS  = wr(acc.sTP, acc.sSL);
      const wrL  = wr(acc.lTP, acc.lSL);
      const cob  = r.totalCima ? (n/r.totalCima*100).toFixed(1) : '─';
      const mark = !isNaN(canWR) && canWR < thresh ? ' ◄' : '';
      const tAvg = acc.tolCount ? (acc.tolSum/acc.tolCount).toFixed(2)+'pp' : '─';

      console.log(
        `  ${label.padEnd(20)} ` +
        `${String(n).padStart(6)} ` +
        `${(isNaN(eWR)?'─':eWR.toFixed(1)+'%').padStart(6)} ` +
        `${(isNaN(wrS)?'─':wrS.toFixed(1)+'%').padStart(6)} ` +
        `${(isNaN(wrL)?'─':wrL.toFixed(1)+'%').padStart(6)} ` +
        `${delta.padStart(7)} ` +
        `${(cob+'%').padStart(6)} ` +
        `${String(acc.cancelled).padStart(7)} ` +
        `${(isNaN(canWR)?'─':canWR.toFixed(1)+'%').padStart(7)} ` +
        `${tAvg.padStart(8)}` + mark
      );
    });
  }

  // ── Resumen cruzado ──────────────────────────────────────────────────────────
  console.log(`\n${bar}`);
  console.log(` RESUMEN CROSS-SÍMBOLO — ATR_4h/15m × 0.5 vs Fijo 2.5pp`);
  console.log(bar);
  console.log(
    `  ${'Símbolo'.padEnd(16)} ` +
    `${'Base WR'.padStart(8)} ${'ratio'.padStart(7)} | ` +
    `${'Fijo WR'.padStart(8)} ${'ΔFijo'.padStart(7)} | ` +
    `${'×0.5 WR'.padStart(8)} ${'Δ×0.5'.padStart(7)} ${'tol_avg'.padStart(8)} | ` +
    `${'×1.0 WR'.padStart(8)} ${'Δ×1.0'.padStart(7)} ` +
    `${'Ganador'.padStart(9)}`
  );
  console.log(`  ${'─'.repeat(110)}`);

  let formula_wins = 0, fixed_wins = 0, ties = 0;

  for (const r of results) {
    const [accFixed, accHalf, accOne] = r.accs;
    const wrFixed = wr(accFixed.tp, accFixed.sl);
    const wrHalf  = wr(accHalf.tp,  accHalf.sl);
    const wrOne   = wr(accOne.tp,   accOne.sl);
    const dFixed  = isNaN(wrFixed) ? NaN : wrFixed - r.baseWR;
    const dHalf   = isNaN(wrHalf)  ? NaN : wrHalf  - r.baseWR;
    const tAvgH   = accHalf.tolCount ? (accHalf.tolSum/accHalf.tolCount).toFixed(2)+'pp' : '─';

    const winner = isNaN(wrHalf) ? '─' :
      (wrHalf > wrFixed + 0.5) ? '×0.5 ✓' :
      (wrFixed > wrHalf + 0.5) ? 'Fijo ✓' : 'empate';

    if (winner === '×0.5 ✓') formula_wins++;
    else if (winner === 'Fijo ✓') fixed_wins++;
    else ties++;

    const fmtW = (w: number) => (isNaN(w)?'─':w.toFixed(1)+'%').padStart(8);
    const fmtD = (d: number) => (isNaN(d)?'─':(d>=0?'+':'')+d.toFixed(1)).padStart(7);

    console.log(
      `  ${r.sym.padEnd(16)} ` +
      `${(r.baseWR.toFixed(1)+'%').padStart(8)} ${r.ratioMean.toFixed(3).padStart(7)} | ` +
      `${fmtW(wrFixed)} ${fmtD(dFixed)} | ` +
      `${fmtW(wrHalf)} ${fmtD(dHalf)} ${tAvgH.padStart(8)} | ` +
      `${fmtW(wrOne)} ${fmtD(wrOne-r.baseWR)} ` +
      `${winner.padStart(9)}`
    );
  }

  console.log(`\n  Resultado: ×0.5 gana en ${formula_wins}/${SYMBOLS.length} | Fijo gana en ${fixed_wins}/${SYMBOLS.length} | Empate: ${ties}`);
  console.log(`  Hipótesis validada si ×0.5 gana o empata en ≥ 3/5 símbolos`);
  console.log(bar + '\n');
}

main().catch(console.error);
