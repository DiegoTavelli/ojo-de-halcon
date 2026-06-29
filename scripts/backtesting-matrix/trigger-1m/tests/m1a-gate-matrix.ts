/**
 * trigger-1m/tests/m1a-gate-matrix.ts
 *
 * Matriz 2D de gate para señales M1A (pico RSI ≥60 SHORT / ≤40 LONG).
 *
 * ── Variables ──────────────────────────────────────────────────────────────
 *
 * pivotRsi = RSI en la vela del pico M1A (m1Idx) — es el PICO, no el drop.
 *
 * cancelTolerance (eje X): pp sobre el pivot que cancela la operación.
 *   0pp = producción actual (cualquier tick sobre el pico → CANCELLED)
 *   1pp = permite que RSI recupere 1pp sobre el pico antes de cancelar
 *   ...hasta 4pp
 *
 * entryBuffer (eje Y): pp bajo el pivot requeridos para confirmar entrada.
 *   0pp = producción actual (entra inmediatamente cuando RSI_fresco ≤ pico)
 *   0.5pp = exige RSI_fresco ≤ pico - 0.5 antes de entrar
 *   ...hasta 3pp
 *
 * ── Lectura de la celda ────────────────────────────────────────────────────
 *
 *   cancelTol=0, entryBuf=0 → PRODUCCIÓN ACTUAL (baseline trigger)
 *
 *   CANCELLED si: RSI_fresco > pivot + cancelTol
 *   WAIT      si: pivot - entryBuf < RSI_fresco ≤ pivot + cancelTol
 *   ENTER     si: RSI_fresco ≤ pivot - entryBuf
 *
 * ── Símbolos ────────────────────────────────────────────────────────────────
 *   SOLUSDT, ETHUSDT, XRPUSDT — 90 días
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/m1a-gate-matrix.ts
 */

import { fetchCandles }                   from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                    from '../../framework/engine/signal-scanner';
import { simulateTrade }                  from '../../framework/engine/trade-simulator';
import { calcWilderRsi }                  from '../../framework/indicators';
import { simulateTrigger, slice1mWindow } from '../framework/trigger-sim';
import type { Candle }                    from '../../framework/indicators';

const SYMBOLS       = ['SOLUSDT', 'ETHUSDT', 'XRPUSDT'];
const TO            = Date.now();
const FROM          = TO - 90 * 86_400_000;
const CTX           = 60  * 86_400_000;

// ── Matriz de parámetros ────────────────────────────────────────────────────

const CANCEL_TOLS  = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0];  // pp sobre pivot
const ENTRY_BUFS   = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0];        // pp bajo pivot

const wr = (tp: number, sl: number) => (tp + sl) ? tp / (tp + sl) * 100 : NaN;

interface Cell {
  tp: number; sl: number;
  cancelled: number; cancelBaseTP: number; cancelBaseSL: number;
  miss: number;
  waitSum: number; waitN: number;
  sTP: number; sSL: number; lTP: number; lSL: number;
}
const mkCell = (): Cell => ({
  tp:0, sl:0, cancelled:0, cancelBaseTP:0, cancelBaseSL:0,
  miss:0, waitSum:0, waitN:0, sTP:0, sSL:0, lTP:0, lSL:0,
});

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
  const b15mMs       = b15m.map((c: Candle) => ({ ...c, ts: c.ts < 1e12 ? c.ts * 1000 : c.ts }));

  // Matriz [cancelIdx][entryIdx]
  const matrix: Cell[][] = CANCEL_TOLS.map(() => ENTRY_BUFS.map(() => mkCell()));

  let nM1a = 0, baseTP = 0, baseSL = 0;

  for (const sig of sigs) {
    if (sig.mechanism !== 'M1A') continue;
    nM1a++;

    // pivotRsi = RSI en la vela del PICO M1A (m1Idx) con velas cerradas
    // La vela m1Idx es la última vela cerrada donde se detectó el pico
    const pivotRsi = rsi15mAll[sig.m1Idx];
    if (isNaN(pivotRsi)) continue;

    const baseResult = simulateTrade(sig, b15m);
    if      (baseResult.result === 'TP') baseTP++;
    else if (baseResult.result === 'SL') baseSL++;

    // Ventana 1m: desde el cierre de la vela DROP (m1Idx+1) hasta el próximo 15m
    const dropIdx = sig.m1Idx + 1;
    if (dropIdx >= b15m.length) continue;
    const dropTs          = b15mMs[dropIdx].ts;
    const closes15mClosed = closes15mAll.slice(0, dropIdx + 1);
    const window1m        = slice1mWindow(b1m, dropTs, dropTs + 15 * 60_000);

    // SL/TP para las entradas del gate
    const peakBar = b15m[sig.m1Idx];
    const m1Ext   = sig.dir === 'SHORT' ? peakBar.h : peakBar.l;
    const atr4h   = sig.ctx4h?.atr ?? 0;

    // Evaluar cada celda de la matriz
    for (let ci = 0; ci < CANCEL_TOLS.length; ci++) {
      for (let ei = 0; ei < ENTRY_BUFS.length; ei++) {
        const cell = matrix[ci][ei];

        if (window1m.length === 0) { cell.miss++; continue; }

        const dec = simulateTrigger(closes15mClosed, pivotRsi, sig.dir, window1m, {
          cancelTolerance: CANCEL_TOLS[ci],
          entryBuffer:     ENTRY_BUFS[ei],
          minWaitMinutes:  0,
          timeoutMinutes:  15,
        });

        if (dec.type === 'CANCELLED') {
          cell.cancelled++;
          if (baseResult.result === 'TP') cell.cancelBaseTP++;
          else if (baseResult.result === 'SL') cell.cancelBaseSL++;
          continue;
        }
        if (dec.type === 'MISS') { cell.miss++; continue; }

        cell.waitSum += dec.minutesWaited; cell.waitN++;

        const slDist = Math.abs(m1Ext - dec.entryPrice) + atr4h * 0.20;
        if (slDist <= 0) { cell.miss++; continue; }

        const slPrice = sig.dir === 'SHORT' ? dec.entryPrice + slDist : dec.entryPrice - slDist;
        const tpPrice = sig.dir === 'SHORT' ? dec.entryPrice - slDist : dec.entryPrice + slDist;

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
        if (result === 'TP') {
          cell.tp++; if (sig.dir==='SHORT') cell.sTP++; else cell.lTP++;
        } else if (result === 'SL') {
          cell.sl++; if (sig.dir==='SHORT') cell.sSL++; else cell.lSL++;
        }
      }
    }
  }

  // ── Reporte ────────────────────────────────────────────────────────────────

  const baseWR = wr(baseTP, baseSL);
  console.log(`\n  ── ${sym} | n M1A=${nM1a} | Baseline sin trigger WR ${baseWR.toFixed(1)}% ──`);
  console.log(`  pivotRsi = RSI en el pico M1A | PROD = cancelTol=0pp, entryBuf=0pp\n`);

  // Tabla: una fila por entryBuf, una columna por cancelTol
  // Header
  const colW = 10;
  process.stdout.write(`  ${'entryBuf\\cancelTol'.padEnd(20)}`);
  for (const ct of CANCEL_TOLS) {
    const label = ct === 0 ? '0pp(PROD)' : `${ct}pp`;
    process.stdout.write(label.padStart(colW));
  }
  console.log();
  console.log(`  ${'─'.repeat(20 + CANCEL_TOLS.length * colW)}`);

  for (let ei = 0; ei < ENTRY_BUFS.length; ei++) {
    const ebLabel = ENTRY_BUFS[ei] === 0 ? '0pp(PROD)' : `${ENTRY_BUFS[ei]}pp`;
    process.stdout.write(`  ${ebLabel.padEnd(20)}`);
    for (let ci = 0; ci < CANCEL_TOLS.length; ci++) {
      const c   = matrix[ci][ei];
      const n   = c.tp + c.sl;
      const eWR = wr(c.tp, c.sl);
      const isProd = ci === 0 && ei === 0;
      const cell = isNaN(eWR) ? ' ─/─' : `${eWR.toFixed(0)}%/${n}`;
      const mark = isProd ? '*' : '';
      process.stdout.write((cell + mark).padStart(colW));
    }
    console.log();
  }

  // Tabla de delta sobre producción
  const prodCell = matrix[0][0];
  const prodWR   = wr(prodCell.tp, prodCell.sl);
  console.log(`\n  Δ sobre PRODUCCIÓN (cancelTol=0 entryBuf=0 → WR=${isNaN(prodWR)?'─':prodWR.toFixed(1)+'%'}):`);
  process.stdout.write(`  ${'entryBuf\\cancelTol'.padEnd(20)}`);
  for (const ct of CANCEL_TOLS) {
    process.stdout.write((ct === 0 ? 'PROD' : `${ct}pp`).padStart(colW));
  }
  console.log();
  console.log(`  ${'─'.repeat(20 + CANCEL_TOLS.length * colW)}`);

  let bestDelta = -Infinity, bestLabel = '';
  for (let ei = 0; ei < ENTRY_BUFS.length; ei++) {
    const ebLabel = ENTRY_BUFS[ei] === 0 ? 'PROD' : `${ENTRY_BUFS[ei]}pp`;
    process.stdout.write(`  ${ebLabel.padEnd(20)}`);
    for (let ci = 0; ci < CANCEL_TOLS.length; ci++) {
      const c   = matrix[ci][ei];
      const n   = c.tp + c.sl;
      const eWR = wr(c.tp, c.sl);
      const delta = isNaN(eWR) || isNaN(prodWR) ? NaN : eWR - prodWR;
      const cell = isNaN(delta) || n < 5 ? '   ─' : (delta >= 0 ? '+' : '') + delta.toFixed(1);
      if (!isNaN(delta) && n >= 5 && delta > bestDelta) {
        bestDelta = delta;
        bestLabel = `cancelTol=${CANCEL_TOLS[ci]}pp, entryBuf=${ENTRY_BUFS[ei]}pp (n=${n} WR=${eWR.toFixed(1)}%)`;
      }
      process.stdout.write(cell.padStart(colW));
    }
    console.log();
  }

  // Detalle de la celda de producción
  console.log(`\n  Detalle PROD (cancelTol=0 entryBuf=0):`);
  console.log(`    Entran: ${prodCell.tp+prodCell.sl} | WR: ${isNaN(prodWR)?'─':prodWR.toFixed(1)+'%'} | S: ${wr(prodCell.sTP,prodCell.sSL).toFixed(1)}% | L: ${wr(prodCell.lTP,prodCell.lSL).toFixed(1)}%`);
  console.log(`    Canceladas: ${prodCell.cancelled} | WR_canceladas (si hubieran entrado): ${wr(prodCell.cancelBaseTP,prodCell.cancelBaseSL).toFixed(1)}%`);
  console.log(`    Cobertura: ${nM1a ? ((prodCell.tp+prodCell.sl)/nM1a*100).toFixed(1) : '─'}% del universo M1A`);
  console.log(`    Espera promedio: ${prodCell.waitN ? (prodCell.waitSum/prodCell.waitN).toFixed(1) : '─'} min`);

  if (bestDelta > 0) {
    console.log(`\n  ★ Mejor configuración vs PROD: ${bestLabel} (+${bestDelta.toFixed(1)}pp)`);
  }

  return { sym, nM1a, baseWR, prodWR, matrix };
}

async function main() {
  console.log(`\nM1A Gate Matrix — cancelTol × entryBuf | 90 días`);
  console.log(`pivotRsi = RSI en el pico M1A (vela cerrada)`);
  console.log(`Producción actual = cancelTol:0pp / entryBuf:0pp\n`);
  console.log(`cancelTol: ${CANCEL_TOLS.join(', ')}pp`);
  console.log(`entryBuf:  ${ENTRY_BUFS.join(', ')}pp`);

  for (const sym of SYMBOLS) {
    await runSymbol(sym);
  }

  console.log(`\n${'═'.repeat(70)}`);
  console.log(` LEER LA TABLA:`);
  console.log(`${'═'.repeat(70)}`);
  console.log(` Formato celda:  WR%/n  (n = señales que entraron)`);
  console.log(` PROD* = cancelTol=0pp, entryBuf=0pp (producción actual)`);
  console.log(` Δ tabla: diferencia vs PROD en pp de WR`);
  console.log(` WR_canceladas: lo que hubieran dado las señales filtradas`);
  console.log(` Si WR_canceladas > WR gate → el gate cancela señales buenas`);
  console.log(` Si WR_canceladas < WR gate → el gate filtra señales malas (edge real)\n`);
}

main().catch(console.error);
