/**
 * tests/ic-matrix-m1-traceability.ts
 *
 * Trazabilidad completa del camino RSI hasta cada M1 detectado.
 *
 * Preguntas clave:
 *   1. ¿Cuántos sub-picos existían antes del M1 real?
 *   2. ¿Cuál era el RSI de cada sub-pico y su score Lupa?
 *   3. ¿Por qué el motor de producción NO los detectó? (declined bar < 60)
 *   4. ¿El M1 detectado fue el "primer intento" o el N-ésimo?
 *   5. ¿Cómo se distribuye el RSI máximo del "run-up" previo al M1?
 *
 * Ejemplo del trader: RSI sube a 55 → baja → sube a 60 → baja a 58 → sube a 72
 *   → 55 detectado como sub-pico (local max ≥55) pero producción lo ignora porque
 *     barra declinante (52) < 60. Luego 60: detectado como sub-pico pero barra
 *     declinante (58) < 60. Luego 72 → 70: producción detecta aquí (70 ≥ 60, declinando).
 *     Backtest detecta el pico en 72 (local máximo con lookahead). peakCount = 2.
 *
 * Correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/ic-matrix-m1-traceability.ts
 *
 *   RESEARCH_SYMBOLS=OPUSDT,SOLUSDT,LINKUSDT
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { calcWilderRsi } from '../framework/indicators/index';
import { sep } from '../framework/engine/stats';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS   = (process.env.RESEARCH_SYMBOLS ?? 'OPUSDT,SOLUSDT,LINKUSDT').split(',');
const FROM_IS   = new Date('2022-01-01T00:00:00Z').getTime();
const TO_IS     = new Date('2024-05-31T23:59:59Z').getTime();
const FROM_OOS  = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS    = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

/** Número de señales individuales a imprimir (las primeras N en OOS) */
const PRINT_EXAMPLES = 15;

/** Threshold sub-pico: RSI local máximo ≥ este valor se cuenta como "candidato" */
const SUB_PEAK_THRESHOLD = 55;

// ─── Tipos internos ───────────────────────────────────────────────────────────

interface SubPeak {
  barIdx:     number;
  rsiPeak:    number;           // RSI en el pico local
  rsiDecline: number;           // RSI en la barra siguiente (barra declinante)
  wouldTrigger: boolean;        // rsiDecline >= 60 → producción lo habría detectado
}

interface M1TraceRecord {
  ts:         number;
  dir:        'SHORT' | 'LONG';
  m1BarIdx:   number;
  m1Rsi:      number;           // RSI en el pico del scanner (backtest)
  m1ProdRsi:  number;           // RSI en la barra declinante (lo que producción ve)
  score:      number;
  peakCount:  number;
  subPeaks:   SubPeak[];        // sub-picos en los últimos 40 bars antes del M1
  rsiHistory: number[];         // RSI de los últimos 40 bars hasta M1 (para imprimir)
}

// ─── Análisis de sub-picos ────────────────────────────────────────────────────

function buildTraceRecord(
  barIdx: number,
  dir: 'SHORT' | 'LONG',
  rsi15m: number[],
  score: number,
  peakCount: number,
  ts: number,
): M1TraceRecord {
  const lookback = 40;
  const start    = Math.max(1, barIdx - lookback);
  const subPeaks: SubPeak[] = [];

  // Recorrer barras antes del M1 buscando sub-picos RSI ≥ threshold
  for (let j = start; j < barIdx - 1; j++) {
    const r     = rsi15m[j];
    const rPrev = rsi15m[j - 1];
    const rNext = rsi15m[j + 1];
    if (isNaN(r) || isNaN(rPrev) || isNaN(rNext)) continue;

    const isLocalMax = dir === 'SHORT'
      ? r >= SUB_PEAK_THRESHOLD && r > rPrev && r > rNext
      : r <= (100 - SUB_PEAK_THRESHOLD) && r < rPrev && r < rNext;

    if (!isLocalMax) continue;

    const rsiDecline = rsi15m[j + 1];
    const wouldTrigger = dir === 'SHORT'
      ? rsiDecline >= 60
      : rsiDecline <= 40;

    subPeaks.push({ barIdx: j, rsiPeak: r, rsiDecline, wouldTrigger });
  }

  // Historia RSI últimas 40 barras hasta M1 (inclusive)
  const rsiHistory: number[] = [];
  for (let j = Math.max(0, barIdx - lookback); j <= barIdx; j++) {
    rsiHistory.push(isNaN(rsi15m[j]) ? 0 : Math.round(rsi15m[j] * 10) / 10);
  }

  const m1ProdRsi = rsi15m[barIdx + 1]; // barra declinante = lo que ve producción

  return { ts, dir, m1BarIdx: barIdx, m1Rsi: rsi15m[barIdx], m1ProdRsi, score, peakCount, subPeaks, rsiHistory };
}

// ─── Impresión de un ejemplo individual ──────────────────────────────────────

function printExample(rec: M1TraceRecord, label: string): void {
  const d = new Date(rec.ts);
  const dateStr = d.toISOString().slice(0, 16).replace('T', ' ');

  console.log(`\n  ┌─ ${label}  ${dateStr}  ${rec.dir}  M1_RSI=${rec.m1Rsi.toFixed(1)}  ProdRSI(decline)=${rec.m1ProdRsi.toFixed(1)}  score=${rec.score}  peakCount=${rec.peakCount}`);

  // Sub-picos previos
  if (rec.subPeaks.length === 0) {
    console.log('  │  sub-picos: ninguno (pico limpio)');
  } else {
    for (const sp of rec.subPeaks) {
      const trigger = sp.wouldTrigger ? '✓ PROD-DETECT' : '✗ ignorado';
      console.log(`  │  sub-pico RSI=${sp.rsiPeak.toFixed(1)} → decline=${sp.rsiDecline.toFixed(1)}  ${trigger}`);
    }
  }

  // Miniatura RSI como sparkline numérico (últimas 20 barras)
  const tail = rec.rsiHistory.slice(-20);
  const spark = tail.map((v) => {
    if (v >= 75) return '█';
    if (v >= 65) return '▇';
    if (v >= 60) return '▆';
    if (v >= 55) return '▄';
    if (v >= 45) return '▂';
    if (v >= 35) return '▁';
    return '░';
  }).join('');
  console.log(`  │  RSI spark (últimas 20): ${spark}  (max=${Math.max(...tail).toFixed(1)})`);
  console.log('  └' + '─'.repeat(72));
}

// ─── Estadísticas del bloque ──────────────────────────────────────────────────

function analyzeBlock(records: M1TraceRecord[], label: string): void {
  const total = records.length;
  if (total === 0) {
    console.log(`  ${label}: sin señales`);
    return;
  }

  const cleanPeaks = records.filter((r) => r.subPeaks.length === 0);
  const with1      = records.filter((r) => r.subPeaks.length === 1);
  const with2      = records.filter((r) => r.subPeaks.length === 2);
  const with3plus  = records.filter((r) => r.subPeaks.length >= 3);

  // Sub-picos que producción sí habría detectado (rsiDecline >= 60)
  const prodDetectable = records.filter((r) => r.subPeaks.some((sp) => sp.wouldTrigger));

  // Distribución RSI del pico M1
  const byRsi = (min: number, max: number) => records.filter((r) => r.m1Rsi >= min && r.m1Rsi < max).length;
  const rsiDeclines = records.map((r) => r.m1ProdRsi).filter((v) => !isNaN(v));
  const avgDecline = rsiDeclines.length > 0
    ? (rsiDeclines.reduce((a, b) => a + b, 0) / rsiDeclines.length).toFixed(1)
    : '—';

  console.log(`\n${sep('─')}`);
  console.log(` ${label}   N=${total}`);
  console.log(`${sep('─')}`);

  console.log('\n  Sub-picos RSI ≥55 antes del M1 detectado:');
  console.log(`    Sin sub-picos (pico limpio):  N=${cleanPeaks.length.toString().padStart(4)}  (${pct(cleanPeaks.length, total)})`);
  console.log(`    Con 1 sub-pico previo:        N=${with1.length.toString().padStart(4)}  (${pct(with1.length, total)})`);
  console.log(`    Con 2 sub-picos previos:      N=${with2.length.toString().padStart(4)}  (${pct(with2.length, total)})`);
  console.log(`    Con ≥3 sub-picos previos:     N=${with3plus.length.toString().padStart(4)}  (${pct(with3plus.length, total)})`);
  console.log(`    Tenían sub-pico ≥60 decl. (producción habría entrado antes):  N=${prodDetectable.length} (${pct(prodDetectable.length, total)})`);

  console.log('\n  Distribución RSI del pico M1 (backtest = máximo local):');
  for (const [lo, hi] of [[60,65],[65,70],[70,75],[75,80],[80,100]] as [number,number][]) {
    const n = byRsi(lo, hi);
    if (n === 0) continue;
    const bar = '█'.repeat(Math.round(n / total * 40));
    console.log(`    RSI ${lo}-${hi < 100 ? hi : '100'}: N=${n.toString().padStart(4)} (${pct(n, total).padStart(6)})  ${bar}`);
  }

  console.log(`\n  RSI barra declinante (lo que ve producción):  avg=${avgDecline}`);
  const decBuckets = [[55,60],[60,65],[65,70],[70,75],[75,100]] as [number,number][];
  for (const [lo, hi] of decBuckets) {
    const n = rsiDeclines.filter((v) => v >= lo && v < hi).length;
    if (n === 0) continue;
    console.log(`    decline RSI ${lo}-${hi < 100 ? hi : '100'}: N=${n.toString().padStart(4)} (${pct(n, rsiDeclines.length).padStart(6)})`);
  }

  // Score distribution
  console.log('\n  Distribución de score Lupa v1 en M1 detectados:');
  for (let s = 0; s <= 6; s++) {
    const n = records.filter((r) => r.score === s).length;
    if (n === 0) continue;
    const bar = '█'.repeat(Math.round(n / total * 30));
    console.log(`    score=${s}: N=${n.toString().padStart(4)} (${pct(n, total).padStart(6)})  ${bar}`);
  }
}

function pct(a: number, b: number): string {
  return b > 0 ? (a / b * 100).toFixed(1) + '%' : '—';
}

// ─── Run por símbolo ──────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  console.log(`\n${'▓'.repeat(76)}`);
  console.log(` SÍMBOLO: ${symbol}`);
  console.log(`${'▓'.repeat(76)}`);

  const ctxFrom = FROM_IS - CTX_EXTRA;

  process.stdout.write('  Fetching 4h... ');
  const bars4h  = await fetchCandles(symbol, '4h',  ctxFrom, TO_OOS, false);
  console.log(bars4h.length);
  process.stdout.write('  Fetching 1h... ');
  const bars1h  = await fetchCandles(symbol, '1h',  ctxFrom, TO_OOS, false);
  console.log(bars1h.length);
  process.stdout.write('  Fetching 15m... ');
  const bars15m = await fetchCandles(symbol, '15m', FROM_IS - 8 * 3600_000, TO_OOS, true);
  console.log(bars15m.length);

  const map4h   = build4hContextMap(bars4h);
  const map1h   = build1hContextMap(bars1h);
  const closes  = bars15m.map((b) => b.c);
  const rsi15m  = calcWilderRsi(closes);

  // Todas las señales (sin filtro de capas) para ver el universo completo de M1
  const allSignals = scanSignals(bars15m, map4h, map1h, { from: FROM_IS, to: TO_OOS });

  // Filtradas (las que el motor realmente consideraría)
  const filteredSignals = allSignals.filter((s) => s.c0Ok && s.h3Ok && s.rsiStrong && s.fgOk);

  // Construir trazas
  const allTraces = allSignals.map((s) =>
    buildTraceRecord(s.m1Idx, s.dir, rsi15m, s.score, s.peakCount, s.ts),
  );

  const filteredTraces = filteredSignals.map((s) =>
    buildTraceRecord(s.m1Idx, s.dir, rsi15m, s.score, s.peakCount, s.ts),
  );

  // IS vs OOS
  const isTraces  = filteredTraces.filter((r) => r.ts >= FROM_IS  && r.ts <= TO_IS);
  const oosTraces = filteredTraces.filter((r) => r.ts >= FROM_OOS);

  analyzeBlock(isTraces,  'IN-SAMPLE  (2022-01 → 2024-05)  — filtradas C0+H3+RSI≥65+FG');
  analyzeBlock(oosTraces, 'OUT-OF-SAMPLE  (2024-06 → hoy)  — filtradas C0+H3+RSI≥65+FG');

  // ── Ejemplos individuales (OOS) ──
  console.log(`\n${sep('─')}`);
  console.log(` EJEMPLOS OOS — primeros ${PRINT_EXAMPLES} señales filtradas`);
  console.log(`${sep('─')}`);

  const examples = oosTraces.slice(0, PRINT_EXAMPLES);
  for (let i = 0; i < examples.length; i++) {
    printExample(examples[i], `OOS #${i + 1}`);
  }

  // ── Alineación producción vs backtest ──
  // ¿Cuántos M1 backtest tienen exactamente la misma barra que produciría producción?
  // Producción detecta en [m1Idx+1] (barra declinante), backtest en [m1Idx] (peak).
  // Si rsi15m[m1Idx+1] >= 60 para SHORT, producción entraría en la barra siguiente.
  const prodAligned = filteredTraces.filter((r) => r.dir === 'SHORT'
    ? r.m1ProdRsi >= 60
    : r.m1ProdRsi <= 40,
  );

  console.log(`\n${sep('─')}`);
  console.log(' ALINEACIÓN: backtest (peak) vs producción (barra declinante)');
  console.log(`${sep('─')}`);
  console.log(`  Total señales filtradas:         ${filteredTraces.length}`);
  console.log(`  Barra declinante ≥60 (SHORT) / ≤40 (LONG):`);
  console.log(`    → producción y backtest coinciden:  N=${prodAligned.length} (${pct(prodAligned.length, filteredTraces.length)})`);
  console.log(`    → solo backtest detecta (production la ignora): N=${filteredTraces.length - prodAligned.length} (${pct(filteredTraces.length - prodAligned.length, filteredTraces.length)})`);
  const avgM1    = filteredTraces.reduce((a, b) => a + b.m1Rsi, 0) / (filteredTraces.length || 1);
  const avgDecl  = filteredTraces.filter((r) => !isNaN(r.m1ProdRsi))
                    .reduce((a, b) => a + b.m1ProdRsi, 0) / (filteredTraces.filter((r) => !isNaN(r.m1ProdRsi)).length || 1);
  console.log(`  RSI promedio pico M1:            ${avgM1.toFixed(1)}`);
  console.log(`  RSI promedio barra declinante:   ${avgDecl.toFixed(1)}`);
  console.log(`  Diferencia promedio (gap):       ${(avgM1 - avgDecl).toFixed(1)} puntos RSI`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`\n${sep('═')}`);
  console.log(' IC MATRIX — TRAZABILIDAD M1 (camino RSI hasta detección)');
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(` Sub-pico threshold: RSI ≥${SUB_PEAK_THRESHOLD} (SHORT) / ≤${100-SUB_PEAK_THRESHOLD} (LONG)`);
  console.log(`${sep('═')}`);

  for (const symbol of SYMBOLS) {
    await runSymbol(symbol);
  }

  console.log(`\n${sep('═')}\n`);
}

main().catch((err) => {
  console.error('\n[ERROR FATAL]', err.message, '\n', err.stack);
  process.exit(1);
});
