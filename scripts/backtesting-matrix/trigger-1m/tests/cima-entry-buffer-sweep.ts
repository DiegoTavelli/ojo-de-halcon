/**
 * trigger-1m/tests/cima-entry-buffer-sweep.ts
 *
 * Sweep del entryBuffer — la contraparte del cancelTolerance.
 *
 * Gate completo:
 *   CANCELLED si: RSI_fresco > pivot + 2.5pp   (invalidador — ya validado)
 *   ENTER     si: RSI_fresco ≤ pivot - buffer   (comprobador de entrada)
 *   MISS      si: vela 15m cierra sin entrar
 *
 * entryBuffer=0:   entra en el primer tick que toca o baja del pivot (actual)
 * entryBuffer=0.5: exige 0.5pp adicionales de caída bajo el pivot
 * entryBuffer=1.0: exige 1.0pp adicionales
 * ...hasta 2.5pp
 *
 * Símbolos: SOLUSDT, 1000PEPEUSDT, NEARUSDT (mismos del desarrollo)
 * cancelTolerance: fijo en 2.5pp
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/cima-entry-buffer-sweep.ts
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

const SYMBOLS       = ['SOLUSDT', '1000PEPEUSDT', 'NEARUSDT'];
const TO            = Date.now();
const FROM          = TO - 90 * 86_400_000;
const CTX           = 60  * 86_400_000;
const CANCEL_TOL    = 2.5;   // fijo — ya validado
const ENTRY_BUFFERS = [0, 0.5, 1.0, 1.5, 2.0, 2.5];

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc {
  tp: number; sl: number;
  sTP: number; sSL: number;
  lTP: number; lSL: number;
  cancelled: number;
  cancelBaseTP: number; cancelBaseSL: number;
  miss: number;
  minutesSum: number; minutesCount: number;
}
const mkAcc = (): Acc => ({
  tp:0,sl:0,sTP:0,sSL:0,lTP:0,lSL:0,
  cancelled:0,cancelBaseTP:0,cancelBaseSL:0,
  miss:0,minutesSum:0,minutesCount:0,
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

  const accs = ENTRY_BUFFERS.map(() => mkAcc());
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

    ENTRY_BUFFERS.forEach((buf, bi) => {
      const acc = accs[bi];
      if (window1m.length === 0) { acc.miss++; return; }

      const dec = simulateTrigger(closes15mClosed, pivotRsi, dir, window1m, {
        cancelTolerance: CANCEL_TOL,
        entryBuffer:     buf,
        minWaitMinutes:  0,
        timeoutMinutes:  15,
      });

      if (dec.type === 'CANCELLED') {
        acc.cancelled++;
        if (baseResult.result === 'TP') acc.cancelBaseTP++;
        else if (baseResult.result === 'SL') acc.cancelBaseSL++;
        return;
      }
      if (dec.type === 'MISS') { acc.miss++; return; }

      // ENTER
      acc.minutesSum += dec.minutesWaited;
      acc.minutesCount++;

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
    });
  }

  // ── Reporte ────────────────────────────────────────────────────────────────

  const baseWR = wr(baseTP, baseSL, baseOpen);
  const thresh = baseWR - 3;

  console.log(`\n  ── ${sym} | n CIMA=${totalCima} | Baseline WR ${baseWR.toFixed(1)}% | cancelTol=${CANCEL_TOL}pp fijo ──`);
  console.log(
    `  ${'buffer'.padEnd(8)} ` +
    `${'n ent'.padStart(6)} ${'WR%'.padStart(6)} ${'S WR'.padStart(6)} ${'L WR'.padStart(6)} ` +
    `${'Δbase'.padStart(7)} ${'cob%'.padStart(6)} ` +
    `${'cancel'.padStart(7)} ${'WR_can'.padStart(7)} ` +
    `${'miss'.padStart(5)} ${'wait_avg'.padStart(9)}`
  );
  console.log(`  ${'─'.repeat(88)}`);

  ENTRY_BUFFERS.forEach((buf, bi) => {
    const acc  = accs[bi];
    const n    = acc.tp + acc.sl;
    const eWR  = n ? acc.tp/n*100 : NaN;
    const canWR= wr(acc.cancelBaseTP, acc.cancelBaseSL);
    const delta= isNaN(eWR) ? '  ─' : (eWR-baseWR>=0?'+':'')+(eWR-baseWR).toFixed(1);
    const wrS  = wr(acc.sTP, acc.sSL);
    const wrL  = wr(acc.lTP, acc.lSL);
    const cob  = totalCima ? (n/totalCima*100).toFixed(1) : '─';
    const mark = !isNaN(canWR) && canWR < thresh ? ' ◄' : '';
    const wait = acc.minutesCount ? (acc.minutesSum/acc.minutesCount).toFixed(1)+'min' : '─';
    const isBest = !isNaN(eWR) && eWR === Math.max(...accs.map(a => { const nn=a.tp+a.sl; return nn ? a.tp/nn*100 : 0; }));

    console.log(
      `  ${(buf+'pp').padEnd(8)} ` +
      `${String(n).padStart(6)} ` +
      `${(isNaN(eWR)?'─':eWR.toFixed(1)+'%').padStart(6)} ` +
      `${(isNaN(wrS)?'─':wrS.toFixed(1)+'%').padStart(6)} ` +
      `${(isNaN(wrL)?'─':wrL.toFixed(1)+'%').padStart(6)} ` +
      `${delta.padStart(7)} ` +
      `${(cob+'%').padStart(6)} ` +
      `${String(acc.cancelled).padStart(7)} ` +
      `${(isNaN(canWR)?'─':canWR.toFixed(1)+'%').padStart(7)} ` +
      `${String(acc.miss).padStart(5)} ` +
      `${wait.padStart(9)}` +
      mark +
      (isBest ? ' ★' : '')
    );
  });

  console.log(`\n  Zona activa del gate:`);
  console.log(`  pivot: RSI al cierre del drop/rise`);
  console.log(`  cancelado si RSI_fresco > pivot + ${CANCEL_TOL}pp`);
  console.log(`  entra si RSI_fresco ≤ pivot - buffer (★ = mejor WR)`);

  return { sym, baseWR, totalCima, accs };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nCIMA Entry Buffer Sweep — cancelTol=${CANCEL_TOL}pp fijo | buffer 0→2.5pp`);
  console.log(`Pregunta: ¿cuántos pp bajo el pivot exigimos antes de entrar?\n`);

  const results: Awaited<ReturnType<typeof runSymbol>>[] = [];
  for (const sym of SYMBOLS) {
    results.push(await runSymbol(sym));
  }

  // ── Resumen cross-símbolo ─────────────────────────────────────────────────

  console.log(`\n${'═'.repeat(90)}`);
  console.log(` RESUMEN — WR y cobertura por buffer`);
  console.log(`${'═'.repeat(90)}`);
  console.log(
    `  ${'Símbolo'.padEnd(16)} ${'Base'.padStart(6)} | ` +
    ENTRY_BUFFERS.map(b => `${b}pp`.padStart(9)).join(' | ')
  );
  console.log(`  ${'─'.repeat(88)}`);

  for (const r of results) {
    const fmtWR  = (acc: Acc) => { const n=acc.tp+acc.sl; return n ? (acc.tp/n*100).toFixed(1)+'%' : '─'; };
    const fmtCov = (acc: Acc) => r.totalCima ? (((acc.tp+acc.sl)/r.totalCima)*100).toFixed(0)+'%' : '─';

    console.log(
      `  ${r.sym.padEnd(16)} ${(r.baseWR.toFixed(1)+'%').padStart(6)} | ` +
      r.accs.map(a => `${fmtWR(a).padStart(6)}/${fmtCov(a).padStart(3)}`).join(' | ')
    );
  }

  console.log(`\n  Formato: WR% / cobertura%`);
  console.log(`  Elegir el buffer que maximiza WR con cobertura aceptable (>10%)`);
  console.log(`${'═'.repeat(90)}\n`);
}

main().catch(console.error);
