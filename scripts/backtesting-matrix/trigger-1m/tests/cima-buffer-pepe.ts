/**
 * trigger-1m/tests/cima-buffer-pepe.ts
 *
 * Valida el buffer gate del trigger para señales CIMA en 1000PEPEUSDT.
 *
 * Hipótesis:
 *   El trigger actual entra en el primer tick válido después de la confirmación
 *   CIMA. Si el RSI fresco en los primeros minutos sube sobre el pivot (drop RSI),
 *   la entrada es un falso agotamiento (caso 2026-06-28).
 *
 *   Propuesta: el trigger espera y monitorea RSI fresco 15m:
 *     - Si RSI fresco > pivotRsi + tolerance → CANCELLED (volvió arriba del pivot)
 *     - Si RSI fresco ≤ pivotRsi              → ENTER (confirmó caída)
 *     - Si pasa la ventana (15m) sin entrar   → MISS
 *
 * Comparaciones:
 *   A) Baseline: entry al cierre del drop (como producción actual y backtesting 15m)
 *   B) Buffer 0: entra cuando RSI fresco ≤ pivot, cancela si sube > pivot+0.5
 *   C) Buffer 3m: igual pero espera mínimo 3 minutos antes de entrar
 *   D) Buffer 5m: igual pero espera mínimo 5 minutos
 *
 * Período: últimos 90 días (ajustar FROM según necesidad)
 * Símbolo: 1000PEPEUSDT (elegido por relevancia del caso reciente)
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only trigger-1m/tests/cima-buffer-pepe.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { calcWilderRsi }                        from '../../framework/indicators';
import { simulateTrigger, slice1mWindow }       from '../framework/trigger-sim';
import type { Candle }                          from '../../framework/indicators';

const SYMBOL = '1000PEPEUSDT';
const TO     = Date.now();
const FROM   = TO - 90 * 86_400_000;   // últimos 90 días
const CTX    = 60  * 86_400_000;       // contexto previo para RSI estabilizado

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface B {
  tp: number; sl: number; open: number;
  tpS: number; slS: number; tpL: number; slL: number;
  cancelled: number; miss: number;
  minutesSum: number; minutesCount: number;
}
const mkB = (): B => ({
  tp: 0, sl: 0, open: 0,
  tpS: 0, slS: 0, tpL: 0, slL: 0,
  cancelled: 0, miss: 0,
  minutesSum: 0, minutesCount: 0,
});

function addTrade(b: B, result: string, dir: string) {
  if (result === 'TP')      { b.tp++;   if (dir==='SHORT') b.tpS++; else b.tpL++; }
  else if (result === 'SL') { b.sl++;   if (dir==='SHORT') b.slS++; else b.slL++; }
  else                       { b.open++; }
}

const nTrades = (b: B) => b.tp + b.sl + b.open;
const wrB     = (b: B) => nTrades(b) ? (b.tp / nTrades(b) * 100) : NaN;
const wrS     = (b: B) => (b.tpS+b.slS) ? (b.tpS/(b.tpS+b.slS)*100) : NaN;
const wrL     = (b: B) => (b.tpL+b.slL) ? (b.tpL/(b.tpL+b.slL)*100) : NaN;
const avgMin  = (b: B) => b.minutesCount ? (b.minutesSum / b.minutesCount) : NaN;

function fmt(b: B, total: number): string {
  const n    = nTrades(b);
  const cov  = total ? (n / total * 100).toFixed(1) : '─';
  const canc = b.cancelled;
  const miss = b.miss;
  if (n < 5) return `─ (n=${n} insuf)`;
  return (
    `n=${String(n).padStart(5)}  WR ${wrB(b).toFixed(1)}%  ` +
    `S:${wrS(b).toFixed(1)}%  L:${wrL(b).toFixed(1)}%  ` +
    `cobertura:${cov}%  canceladas:${canc}  miss:${miss}  ` +
    `espera_avg:${avgMin(b).toFixed(1)}min`
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nCIMA Buffer Gate — ${SYMBOL} — ${new Date(FROM).toISOString().slice(0,10)} → hoy\n`);

  // Descargar todos los timeframes
  console.log('  Descargando datos...');
  const [b15m, b1h, b4h, b1m] = await Promise.all([
    fetchCandles(SYMBOL, '15m', FROM - CTX, TO),
    fetchCandles(SYMBOL, '1h',  FROM - CTX, TO),
    fetchCandles(SYMBOL, '4h',  FROM - CTX, TO),
    fetchCandles(SYMBOL, '1m',  FROM, TO),           // 1m solo en período OOS (pesado)
  ]);

  console.log(`  15m: ${b15m.length} velas | 1h: ${b1h.length} | 4h: ${b4h.length} | 1m: ${b1m.length}`);

  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

  // RSI 15m completo (incluyendo vela abierta — para pivot)
  const closes15mAll = b15m.map((c: Candle) => c.c);
  const rsi15mAll    = calcWilderRsi(closes15mAll, 14);

  // ts en segundos → ms para b15m
  const b15mMs = b15m.map((c: Candle) => ({ ...c, ts: c.ts < 1e12 ? c.ts * 1000 : c.ts }));

  // Buckets
  const bBaseline = mkB();
  const bBuf0     = mkB();   // buffer 0: cancelTol=0.5, entry inmediato si ≤ pivot
  const bBuf3m    = mkB();   // buffer 3m: igual pero mínimo 3 min de espera
  const bBuf5m    = mkB();   // buffer 5m: igual pero mínimo 5 min de espera

  let totalCima = 0;

  for (const sig of sigs) {
    if (sig.mechanism !== 'CIMA') continue;
    const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
    if (!ev.gate) continue;

    totalCima++;

    const dropIdx  = sig.m1Idx + 1;   // vela del drop (baseline entry)
    if (dropIdx >= b15m.length) continue;

    const pivotRsi = rsi15mAll[dropIdx];
    if (isNaN(pivotRsi)) continue;

    const dir = sig.dir;

    // ── A: Baseline — entry al cierre del drop (15m) ─────────────────────────
    const baseResult = simulateTrade(sig, b15m);
    addTrade(bBaseline, baseResult.result, dir);

    // Ventana 1m: desde cierre del drop hasta cierre de la vela 15m siguiente
    const dropTs  = b15mMs[dropIdx].ts;                    // cierre drop (ms)
    const nextTs  = dropTs + 15 * 60_000;                  // cierre vela siguiente (ms)

    // closes 15m cerradas HASTA el drop (inclusive) — base para RSI fresco
    const closes15mClosed = closes15mAll.slice(0, dropIdx + 1);

    const window1m = slice1mWindow(b1m, dropTs, nextTs);

    if (window1m.length === 0) {
      // Sin datos 1m para esta señal → contar como miss en variantes
      bBuf0.miss++;  bBuf3m.miss++;  bBuf5m.miss++;
      continue;
    }

    // Función auxiliar: simular y acumular resultado
    function runVariant(b: B, minWait: number) {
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
        return;
      }
      if (dec.type === 'MISS') {
        b.miss++;
        return;
      }

      // ENTER: simular resultado desde el precio de entrada 1m
      // Usamos el mismo SL/TP del baseline pero con precio de entrada diferente
      // SL = extremo del pico (peakBar high/low) + ATR offset (igual que producción)
      const peakBar  = b15m[sig.m1Idx];
      const entry    = dec.entryPrice;
      const m1Ext    = dir === 'SHORT' ? peakBar.h : peakBar.l;
      const atr      = sig.ctx4h?.atr ?? 0;
      const slDist   = Math.abs(m1Ext - entry) + atr * 0.20;
      if (slDist <= 0) { b.miss++; return; }

      const slPrice  = dir === 'SHORT' ? entry + slDist : entry - slDist;
      const tpPrice  = dir === 'SHORT' ? entry - slDist : entry + slDist;

      // Evaluar en velas 15m posteriores al drop (misma lógica que simulateTrade)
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
  console.log(` CIMA BUFFER GATE — ${SYMBOL} | últimos 90 días | n CIMA total=${totalCima}`);
  console.log(bar);

  const n0 = nTrades(bBaseline);

  console.log(`\n── A) BASELINE — entrada al cierre del drop (sin buffer, como hoy) ────────`);
  console.log(`   ${fmt(bBaseline, n0)}`);

  console.log(`\n── B) BUFFER 0min — entra cuando RSI≤pivot, cancela si RSI>pivot+0.5pp ───`);
  console.log(`   ${fmt(bBuf0, n0)}`);
  if (nTrades(bBuf0) > 0 && nTrades(bBaseline) > 0) {
    console.log(`   Delta WR vs baseline: ${(wrB(bBuf0)-wrB(bBaseline)).toFixed(1)}pp`);
  }

  console.log(`\n── C) BUFFER 3min — igual B + mínimo 3 min de espera antes de entrar ─────`);
  console.log(`   ${fmt(bBuf3m, n0)}`);
  if (nTrades(bBuf3m) > 0 && nTrades(bBaseline) > 0) {
    console.log(`   Delta WR vs baseline: ${(wrB(bBuf3m)-wrB(bBaseline)).toFixed(1)}pp`);
  }

  console.log(`\n── D) BUFFER 5min — igual B + mínimo 5 min de espera antes de entrar ─────`);
  console.log(`   ${fmt(bBuf5m, n0)}`);
  if (nTrades(bBuf5m) > 0 && nTrades(bBaseline) > 0) {
    console.log(`   Delta WR vs baseline: ${(wrB(bBuf5m)-wrB(bBaseline)).toFixed(1)}pp`);
  }

  console.log(`\n── RESUMEN ──────────────────────────────────────────────────────────────────`);
  console.log(`   Señales CIMA totales en período: ${totalCima}`);
  console.log(`   Con datos 1m disponibles:        ${totalCima - bBuf0.miss - bBuf0.cancelled} (~estimado)`);
  console.log(`\n   Interpretación:`);
  console.log(`   - "canceladas" = el RSI fresco subió sobre el pivot → entrada evitada`);
  console.log(`   - "miss"       = la ventana 15m terminó sin disparar`);
  console.log(`   - WR incluye solo las entradas reales (ni canceladas ni miss)`);
  console.log(`   - Si WR de variante > baseline Y cobertura razonable → gate vale`);

  console.log(`\n${bar}\n`);
}

main().catch(console.error);
