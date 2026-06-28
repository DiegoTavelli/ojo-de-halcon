/**
 * trigger-1m/tests/cima-buffer-sol.ts
 *
 * Mismo test que cima-buffer-pepe.ts pero con SOLUSDT.
 * Objetivo: comparar comportamiento del buffer gate en símbolo más estable.
 *
 * Agrega además el WR de las señales CANCELADAS en baseline,
 * para saber si el gate descarta señales malas o buenas.
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators';
import { simulateTrigger, slice1mWindow }       from '../framework/trigger-sim';
import type { Candle }                          from '../../framework/indicators';

const SYMBOL = 'SOLUSDT';
const TO     = Date.now();
const FROM   = TO - 90 * 86_400_000;
const CTX    = 60  * 86_400_000;

interface B {
  tp: number; sl: number; open: number;
  tpS: number; slS: number; tpL: number; slL: number;
  cancelled: number; miss: number;
  minutesSum: number; minutesCount: number;
  // WR de canceladas en baseline
  cancelledBaseTP: number; cancelledBaseSL: number; cancelledBaseOpen: number;
}
const mkB = (): B => ({
  tp:0,sl:0,open:0,tpS:0,slS:0,tpL:0,slL:0,
  cancelled:0,miss:0,minutesSum:0,minutesCount:0,
  cancelledBaseTP:0,cancelledBaseSL:0,cancelledBaseOpen:0,
});

function addTrade(b: B, result: string, dir: string) {
  if (result==='TP')      { b.tp++;  if(dir==='SHORT') b.tpS++; else b.tpL++; }
  else if(result==='SL')  { b.sl++;  if(dir==='SHORT') b.slS++; else b.slL++; }
  else                     { b.open++; }
}

const nT  = (b: B) => b.tp + b.sl + b.open;
const wrB = (b: B) => nT(b) ? (b.tp/nT(b)*100) : NaN;
const wrS = (b: B) => (b.tpS+b.slS) ? (b.tpS/(b.tpS+b.slS)*100) : NaN;
const wrL = (b: B) => (b.tpL+b.slL) ? (b.tpL/(b.tpL+b.slL)*100) : NaN;
const avgMin = (b: B) => b.minutesCount ? (b.minutesSum/b.minutesCount) : NaN;
const nCancelledBase = (b: B) => b.cancelledBaseTP + b.cancelledBaseSL + b.cancelledBaseOpen;
const wrCancelledBase = (b: B) => nCancelledBase(b) ? (b.cancelledBaseTP/nCancelledBase(b)*100) : NaN;

function fmt(b: B, total: number): string {
  const n   = nT(b);
  const cov = total ? (n/total*100).toFixed(1) : '─';
  if (n < 5) return `─ (n=${n} insuf)  canceladas:${b.cancelled}  miss:${b.miss}`;
  return (
    `n=${String(n).padStart(5)}  WR ${wrB(b).toFixed(1)}%  ` +
    `S:${wrS(b).toFixed(1)}%  L:${wrL(b).toFixed(1)}%  ` +
    `cob:${cov}%  canceladas:${b.cancelled}  miss:${b.miss}  ` +
    `espera_avg:${avgMin(b).toFixed(1)}min`
  );
}

async function main() {
  console.log(`\nCIMA Buffer Gate — ${SYMBOL} — ${new Date(FROM).toISOString().slice(0,10)} → hoy\n`);

  console.log('  Descargando datos...');
  const [b15m, b1h, b4h, b1m] = await Promise.all([
    fetchCandles(SYMBOL, '15m', FROM - CTX, TO),
    fetchCandles(SYMBOL, '1h',  FROM - CTX, TO),
    fetchCandles(SYMBOL, '4h',  FROM - CTX, TO),
    fetchCandles(SYMBOL, '1m',  FROM, TO),
  ]);
  console.log(`  15m: ${b15m.length} | 1h: ${b1h.length} | 4h: ${b4h.length} | 1m: ${b1m.length}`);

  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

  const closes15mAll = b15m.map((c: Candle) => c.c);
  const rsi15mAll    = calcWilderRsi(closes15mAll, 14);
  const b15mMs       = b15m.map((c: Candle) => ({ ...c, ts: c.ts < 1e12 ? c.ts * 1000 : c.ts }));

  const bBaseline = mkB();
  const bBuf0     = mkB();
  const bBuf3m    = mkB();
  const bBuf5m    = mkB();

  let totalCima = 0;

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
    addTrade(bBaseline, baseResult.result, dir);

    const dropTs         = b15mMs[dropIdx].ts;
    const nextTs         = dropTs + 15 * 60_000;
    const closes15mClosed = closes15mAll.slice(0, dropIdx + 1);
    const window1m       = slice1mWindow(b1m, dropTs, nextTs);

    function runVariant(b: B, minWait: number) {
      if (window1m.length === 0) { b.miss++; return; }

      const dec = simulateTrigger(closes15mClosed, pivotRsi, dir, window1m, {
        cancelTolerance: 0.5,
        entryBuffer:     0.0,
        minWaitMinutes:  minWait,
        timeoutMinutes:  15,
      });

      if (dec.type === 'CANCELLED') {
        b.cancelled++;
        b.minutesSum += dec.minutesWaited;
        b.minutesCount++;
        // Registrar WR de esta señal en baseline (para saber si era buena o mala)
        if (baseResult.result === 'TP')      b.cancelledBaseTP++;
        else if (baseResult.result === 'SL') b.cancelledBaseSL++;
        else                                  b.cancelledBaseOpen++;
        return;
      }
      if (dec.type === 'MISS') { b.miss++; return; }

      // ENTER — simular desde precio 1m con SL anclado al peak original
      const peakBar = b15m[sig.m1Idx];
      const entry   = dec.entryPrice;
      const m1Ext   = dir === 'SHORT' ? peakBar.h : peakBar.l;
      const atr     = sig.ctx4h?.atr ?? 0;
      const slDist  = Math.abs(m1Ext - entry) + atr * 0.20;
      if (slDist <= 0) { b.miss++; return; }

      const slPrice = dir === 'SHORT' ? entry + slDist : entry - slDist;
      const tpPrice = dir === 'SHORT' ? entry - slDist : entry + slDist;

      let result = 'OPEN';
      for (let k = dropIdx + 1; k < b15m.length && k - dropIdx <= 192; k++) {
        const bar = b15m[k];
        if (dir === 'SHORT') {
          if (bar.h >= slPrice) { result = 'SL'; break; }
          if (bar.l <= tpPrice) { result = 'TP'; break; }
        } else {
          if (bar.l <= slPrice) { result = 'SL'; break; }
          if (bar.h >= tpPrice) { result = 'TP'; break; }
        }
      }

      addTrade(b, result, dir);
      b.minutesSum += dec.minutesWaited;
      b.minutesCount++;
    }

    runVariant(bBuf0,  0);
    runVariant(bBuf3m, 3);
    runVariant(bBuf5m, 5);
  }

  // ─── Reporte ──────────────────────────────────────────────────────────────

  const bar = '═'.repeat(90);
  console.log(`\n${bar}`);
  console.log(` CIMA BUFFER GATE — ${SYMBOL} | 90 días | n CIMA total=${totalCima}`);
  console.log(bar);

  const n0 = nT(bBaseline);

  console.log(`\n── A) BASELINE — entrada al cierre del drop ──────────────────────────────`);
  console.log(`   ${fmt(bBaseline, n0)}`);

  function printVariant(label: string, b: B) {
    console.log(`\n${label}`);
    console.log(`   ${fmt(b, n0)}`);
    if (nT(b) >= 5 && nT(bBaseline) > 0) {
      console.log(`   Delta WR vs baseline: ${(wrB(b)-wrB(bBaseline)).toFixed(1)}pp`);
    }
    if (nCancelledBase(b) >= 5) {
      console.log(`   WR de canceladas en baseline: ${wrCancelledBase(b).toFixed(1)}%  (n=${nCancelledBase(b)}) — ¿eran buenas o malas?`);
    }
  }

  printVariant('── B) BUFFER 0min — cancela si RSI>pivot+0.5pp, entra si RSI≤pivot ──────', bBuf0);
  printVariant('── C) BUFFER 3min — igual B + espera mínima 3 min ──────────────────────', bBuf3m);
  printVariant('── D) BUFFER 5min — igual B + espera mínima 5 min ──────────────────────', bBuf5m);

  console.log(`\n── DIAGNÓSTICO CLAVE ────────────────────────────────────────────────────────`);
  console.log(`   Si WR canceladas en baseline ≈ baseline WR → gate cancela señales BUENAS → tolerancia muy chica`);
  console.log(`   Si WR canceladas en baseline < baseline WR → gate cancela señales MALAS → gate correcto`);

  console.log(`\n${bar}\n`);
}

main().catch(console.error);
