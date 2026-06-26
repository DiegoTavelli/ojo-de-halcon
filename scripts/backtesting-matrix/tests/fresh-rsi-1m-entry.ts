/**
 * tests/fresh-rsi-1m-entry.ts
 *
 * ¿Entrar en vela fresca cuando RSI 15m fresco cae 5pp desde el pico mejora el precio y mantiene WR?
 *
 * Mecanismo propuesto (alternativo al Trigger 1m actual):
 *   1. Señal M1A detectada al cierre de vela 15m (pico RSI = X, drop ≥5pp)
 *   2. Lupa aprueba (score ≥5 si rsi1h<55, ≥7 si rsi1h≥55)
 *   3. Vela 15m fresca empieza → monitoreamos barra a barra en 1m
 *   4. En cada 1m: RSI_fresco = RSI(closes_15m_cerradas + close_1m_actual)
 *   5. Si RSI_fresco ≤ peak_RSI - 5 Y RSI_fresco ≤ RSI_fresco_minuto_anterior → ENTRAR
 *   6. Si no dispara dentro de la vela fresca → MISS (no entra)
 *
 * Comparación directa:
 *   Modelo base: entry = cierre de M1 (como backtesting actual)
 *   Modelo 1m:   entry = primer 1m donde RSI_fresco ≤ peak-5 y no subiendo
 *
 * Solo SOLUSDT OOS para evitar datos 1m excesivos.
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/fresh-rsi-1m-entry.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcWilderRsi }                        from '../framework/indicators/index';
import type { Candle }                          from '../framework/indicators/index';
import type { RawSignal }                       from '../framework/engine/signal-scanner';

const SYMBOL  = 'SOLUSDT';
const FROM    = new Date('2024-06-01T00:00:00Z').getTime();
const TO      = Date.now();
const CTX     = 60 * 86_400_000;
const MS_15M  = 15 * 60_000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

interface B { tp: number; sl: number; open: number; totalSlippage: number; missedCount: number }
const empty = (): B => ({ tp: 0, sl: 0, open: 0, totalSlippage: 0, missedCount: 0 });
const addResult = (b: B, r: string) => {
  if (r === 'TP') b.tp++; else if (r === 'SL') b.sl++; else b.open++;
};
const n   = (b: B) => b.tp + b.sl + b.open;
const wr  = (b: B) => n(b) ? (b.tp / n(b) * 100) : NaN;
const slr = (b: B) => n(b) ? (b.sl / n(b) * 100) : NaN;
const avgSlip = (b: B) => n(b) ? (b.totalSlippage / n(b)) : NaN;
const fmt = (b: B) => n(b) >= 5
  ? `WR ${wr(b).toFixed(1)}%  SL ${slr(b).toFixed(1)}%  n=${n(b)}`
  : `─ (n=${n(b)} insuf)`;

function isLow(rsi: number, dir: string) { return dir === 'SHORT' ? rsi < 55 : rsi > 45; }
function lupaOk(score: number, rsi1h: number, dir: string): boolean {
  return score >= (isLow(rsi1h, dir) ? 5 : 7);
}

/**
 * Calcula RSI 15m "fresco" usando closes 15m cerradas + un close parcial (proxy 1m).
 * Identical a lo que hace producción con el precio live.
 */
function freshRsi15m(closes15mClosed: number[], partialClose: number, period = 14): number {
  const arr = [...closes15mClosed, partialClose];
  const rsis = calcWilderRsi(arr, period);
  return rsis[rsis.length - 1];
}

/**
 * Busca el primer 1m bar dentro de la vela fresca post-M1 donde:
 *   RSI_fresco ≤ peakRsi - 5 Y RSI_fresco ≤ RSI_fresco[min-1] (no subiendo)
 *
 * Retorna { bar1mIdx, entryPrice, minuteOffset } o null si no disparó.
 * minuteOffset = cuántos minutos desde apertura de vela fresca tardó en disparar.
 */
function findFreshEntry(
  signal:       RawSignal,
  bars15m:      Candle[],
  bars1m:       Candle[],
  bar1mByTs:    Map<number, number>,  // ts → índice en bars1m
): { entryPrice: number; minuteOffset: number; freshRsiAtEntry: number } | null {
  const { m1Idx, dir } = signal;
  const peakRsi = signal.m1Rsi;
  const target  = dir === 'SHORT' ? peakRsi - 5 : peakRsi + 5;

  // Closes 15m ya cerradas hasta e incluyendo M1
  const closes15mClosed = bars15m.slice(0, m1Idx + 1).map(b => b.c);

  // Timestamp de inicio de la vela 15m fresca (la que sigue a M1)
  const freshVelaStart = (bars15m[m1Idx].ts + 900) * 1000;  // ts en seg → ms + 15min
  const freshVelaEnd   = freshVelaStart + MS_15M;

  // Buscar 1m bars dentro de esa vela fresca
  let prevFreshRsi: number | null = null;
  let minuteOffset = 0;

  for (let ts = freshVelaStart; ts < freshVelaEnd; ts += 60_000) {
    const idx = bar1mByTs.get(ts);
    if (idx === undefined) { minuteOffset++; continue; }

    const bar1m     = bars1m[idx];
    const fresh     = freshRsi15m(closes15mClosed, bar1m.c);
    const notRising = prevFreshRsi === null || fresh <= prevFreshRsi;

    const triggered = dir === 'SHORT'
      ? fresh <= target && notRising
      : fresh >= target && notRising;

    if (triggered) {
      return { entryPrice: bar1m.c, minuteOffset, freshRsiAtEntry: fresh };
    }

    prevFreshRsi = fresh;
    minuteOffset++;
  }

  return null;  // no disparó en esta vela fresca
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n Descargando datos para ${SYMBOL}...`);

  const [bars15m, bars1h, bars4h, bars1m] = await Promise.all([
    fetchCandles(SYMBOL, '15m', FROM - CTX, TO),
    fetchCandles(SYMBOL, '1h',  FROM - CTX, TO),
    fetchCandles(SYMBOL, '4h',  FROM - CTX, TO),
    fetchCandles(SYMBOL, '1m',  FROM, TO),        // solo OOS, sin contexto extra para no explotar
  ]);

  console.log(` 15m: ${bars15m.length} | 1h: ${bars1h.length} | 4h: ${bars4h.length} | 1m: ${bars1m.length}`);

  // Índice 1m por timestamp ms para búsqueda O(1)
  const bar1mByTs = new Map<number, number>();
  for (let i = 0; i < bars1m.length; i++) {
    bar1mByTs.set(bars1m[i].ts * 1000, i);
  }

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h, map4h);

  const signals = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

  // Filtrar por Lupa y solo M1A (señales directas, no anchor — para tener baseline limpio)
  const validSignals = signals.filter(sig => {
    const rsi1h = sig.ctx1h?.rsi1h ?? 50;
    return lupaOk(sig.score, rsi1h, sig.dir);
  });

  console.log(` Señales válidas (Lupa ok): ${validSignals.length}`);

  // Buckets de resultados
  const base  = empty();  // modelo actual: entry al cierre de M1
  const fresh = empty();  // modelo propuesto: entry al 1m con RSI_fresco - 5pp

  // Distribución de minuteOffset (en qué minuto disparó)
  const minuteDist: Record<number, number> = {};
  let missedCount = 0;

  // Distribución de slippage (precio 1m vs precio M1 close)
  let slippageSum = 0;
  let slippageN   = 0;

  for (const sig of validSignals) {
    // ── Modelo base: entry al cierre de M1 ────────────────────────────────────
    const baseSim = simulateTrade(sig, bars15m);
    addResult(base, baseSim.result);

    // ── Modelo fresco: buscar entry en 1m ─────────────────────────────────────
    const found = findFreshEntry(sig, bars15m, bars1m, bar1mByTs);

    if (!found) {
      missedCount++;
      continue;
    }

    minuteDist[found.minuteOffset] = (minuteDist[found.minuteOffset] ?? 0) + 1;

    // Slippage: precio 1m vs cierre M1 (negativo = mejor precio para la dirección)
    const m1Close  = bars15m[sig.m1Idx].c;
    const slippage = sig.dir === 'SHORT'
      ? (found.entryPrice - m1Close) / m1Close * 100   // positivo = peor para SHORT
      : (m1Close - found.entryPrice) / m1Close * 100;  // positivo = peor para LONG
    slippageSum += slippage;
    slippageN++;

    // Simular trade desde el nuevo entry price usando bars15m
    // Modificamos temporalmente el signal con el nuevo precio de entrada
    const m1Bar = bars15m[sig.m1Idx];
    const origClose = m1Bar.c;
    (m1Bar as any).c = found.entryPrice;

    const freshSim = simulateTrade(sig, bars15m);
    addResult(fresh, freshSim.result);

    (m1Bar as any).c = origClose;  // restaurar
  }

  // ─── Reporte ────────────────────────────────────────────────────────────────
  console.log('\n════════════════════════════════════════════════════════════════');
  console.log(` FRESH RSI 1m ENTRY — ${SYMBOL} | OOS 2024-06-01 → hoy`);
  console.log('════════════════════════════════════════════════════════════════');
  console.log(` Total señales con Lupa ok: ${validSignals.length}`);
  console.log(` Dispararon en vela fresca: ${slippageN}  (${(slippageN/validSignals.length*100).toFixed(1)}%)`);
  console.log(` No dispararon (MISS):      ${missedCount}  (${(missedCount/validSignals.length*100).toFixed(1)}%)`);
  console.log('');
  console.log(` MODELO BASE   (entry=cierre M1):       ${fmt(base)}`);
  console.log(` MODELO FRESCO (entry=1m RSI_fresco-5): ${fmt(fresh)}`);
  console.log('');
  console.log(` Slippage promedio (+ = peor precio para la dirección):`);
  console.log(`   ${slippageN > 0 ? (slippageSum/slippageN).toFixed(3) + '%' : 'n/a'}`);
  console.log('');
  console.log(' Distribución minuteOffset (en qué minuto de la vela fresca disparó):');

  const sortedMinutes = Object.keys(minuteDist).map(Number).sort((a, b) => a - b);
  for (const m of sortedMinutes) {
    const pct = (minuteDist[m] / slippageN * 100).toFixed(1);
    const bar = '█'.repeat(Math.round(minuteDist[m] / slippageN * 20));
    console.log(`   min ${String(m).padStart(2)}: ${String(minuteDist[m]).padStart(4)} (${pct.padStart(5)}%)  ${bar}`);
  }
  console.log('════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
