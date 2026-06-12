/**
 * tests/ic-matrix-m1m2-analysis.ts
 *
 * Emula el flujo real M1→M2 del motor productivo (FailureSwingEntryService).
 * Responde las preguntas clave:
 *
 *   1. ¿Cuántas señales tomaron M1 agresivo vs M2 confirmado vs expiraron?
 *   2. ¿El WR difiere entre M1 y M2? ¿Vale la pena esperar M2?
 *   3. ¿Cuántas veces M2 superó M1 antes de confirmar (resets)?
 *   4. ¿Cuántas barras 15m tardó la secuencia M1→entrada M2?
 *   5. ¿Cómo se distribuye esto por Lupa score?
 *   6. ¿Qué precio de entrada real tuvo cada ruta?
 *
 * Correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/ic-matrix-m1m2-analysis.ts
 *
 *   RESEARCH_SYMBOLS=OPUSDT,SOLUSDT,LINKUSDT
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateM1M2, type M1M2Record } from '../framework/engine/m1m2-simulator';
import { calcWilderRsi, calcBB } from '../framework/indicators/index';
import { sep } from '../framework/engine/stats';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS  = (process.env.RESEARCH_SYMBOLS ?? 'OPUSDT,SOLUSDT,LINKUSDT').split(',');
const LEVERAGE = 5;

const FROM_IS  = new Date('2022-01-01T00:00:00Z').getTime();
const TO_IS    = new Date('2024-05-31T23:59:59Z').getTime();
const FROM_OOS = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS   = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

// Capas que pasan: C0 + H3 + RSI≥65 + FG (igual que feature-research)
const LAYER_FILTER = { c0: true, h3: true, rsiStrong: true, fg: true };

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pct(a: number, b: number): string {
  return b > 0 ? (a / b * 100).toFixed(1) + '%' : '—';
}

function wr(records: M1M2Record[]): string {
  const resolved = records.filter((r) => r.sim.result !== 'OPEN');
  if (resolved.length === 0) return '—';
  const wins = resolved.filter((r) => r.sim.result === 'TP').length;
  return (wins / resolved.length * 100).toFixed(1) + '%';
}

function wrN(records: M1M2Record[]): { wr: number; n: number } {
  const resolved = records.filter((r) => r.sim.result !== 'OPEN');
  if (resolved.length === 0) return { wr: 0, n: 0 };
  const wins = resolved.filter((r) => r.sim.result === 'TP').length;
  return { wr: wins / resolved.length * 100, n: resolved.length };
}

function pnl(records: M1M2Record[]): number {
  const resolved = records.filter((r) => r.sim.result !== 'OPEN');
  const wins = resolved.filter((r) => r.sim.result === 'TP').length;
  return (wins * 1.5 - (resolved.length - wins)) * LEVERAGE;
}

function avg(arr: number[]): string {
  if (arr.length === 0) return '—';
  return (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1);
}

function bar(pct: number, scale = 5): string {
  return '█'.repeat(Math.round(pct / scale));
}

// ─── Análisis de un bloque de señales ─────────────────────────────────────────

function analyzeBlock(records: M1M2Record[], label: string): void {
  const total    = records.length;
  const m1       = records.filter((r) => r.route === 'M1_AGGRESSIVE');
  const m2       = records.filter((r) => r.route === 'M2_CONFIRMED');
  const expired  = records.filter((r) => r.route === 'EXPIRED');
  const entered  = [...m1, ...m2];

  console.log(`\n${sep('═')}`);
  console.log(` ${label}`);
  console.log(`${sep('═')}`);
  console.log(
    `  Total señales: ${total}  |  Entradas: ${entered.length} (${pct(entered.length, total)})` +
    `  |  Expiradas: ${expired.length} (${pct(expired.length, total)})`,
  );

  // ── Rutas ──
  console.log(`\n  ${'─'.repeat(74)}`);
  console.log('  DISTRIBUCIÓN DE RUTAS');
  console.log(`  ${'─'.repeat(74)}`);
  console.log(`  ${'ruta'.padEnd(18)} ${'N'.padStart(5)} ${'%total'.padStart(8)} ${'WR'.padStart(7)} ${'PnL5x'.padStart(8)}`);
  console.log(`  ${'─'.repeat(50)}`);

  for (const [label, group] of [
    ['M1 agresivo', m1],
    ['M2 confirmado', m2],
    ['Expirado', expired],
  ] as [string, M1M2Record[]][]) {
    const { wr: wrVal, n } = wrN(group);
    const pnlVal = pnl(group);
    const wrStr  = n > 0 ? wrVal.toFixed(1) + '%' : '—';
    const pnlStr = n > 0 ? pnlVal.toFixed(0) + '%' : '—';
    console.log(
      `  ${label.padEnd(18)} ${String(group.length).padStart(5)} ` +
      `${pct(group.length, total).padStart(8)} ${wrStr.padStart(7)} ${pnlStr.padStart(8)}  ${bar(wrVal)}`,
    );
  }

  // ── WR por score en M1 vs M2 ──
  console.log(`\n  ${'─'.repeat(74)}`);
  console.log('  WR por LUPA SCORE — M1 agresivo vs M2 confirmado');
  console.log(`  ${'─'.repeat(74)}`);
  console.log(`  ${'score'.padEnd(6)} ${'M1 N'.padStart(6)} ${'M1 WR'.padStart(7)} ${'M2 N'.padStart(6)} ${'M2 WR'.padStart(7)}`);
  console.log(`  ${'─'.repeat(38)}`);

  // score < 4 siempre va a M2, score ≥ 4 siempre va a M1 — pero mostramos el split
  for (let s = 0; s <= 6; s++) {
    const m1s = m1.filter((r) => r.lupaScore === s);
    const m2s = m2.filter((r) => r.lupaScore === s);
    if (m1s.length === 0 && m2s.length === 0) continue;
    const { wr: wr1, n: n1 } = wrN(m1s);
    const { wr: wr2, n: n2 } = wrN(m2s);
    console.log(
      `  ${String(s).padEnd(6)} ${String(n1).padStart(6)} ${n1 > 0 ? (wr1.toFixed(1) + '%').padStart(7) : '—'.padStart(7)} ` +
      `${String(n2).padStart(6)} ${n2 > 0 ? (wr2.toFixed(1) + '%').padStart(7) : '—'.padStart(7)}`,
    );
  }

  // ── Estadísticas de la secuencia M2 ──
  if (m2.length > 0) {
    console.log(`\n  ${'─'.repeat(74)}`);
    console.log('  SECUENCIA M2 — duración y resets');
    console.log(`  ${'─'.repeat(74)}`);

    const barsToEntry = m2.map((r) => r.m2BarsToEntry);
    const resets      = m2.map((r) => r.m2ResetCount);

    // Distribución barras a entrada
    const barBuckets = [1, 2, 3, 4, 6, 10, 20, Infinity];
    const barLabels  = ['1', '2', '3', '4', '5-6', '7-10', '11-20', '≥21'];
    console.log(`\n  Barras 15m M1→entrada M2  (avg: ${avg(barsToEntry)} barras = ${(parseFloat(avg(barsToEntry)) * 0.25).toFixed(1)}h)`);
    let prev = 0;
    for (let b = 0; b < barBuckets.length; b++) {
      const count = barsToEntry.filter((v) => v > prev && v <= barBuckets[b]).length;
      if (count === 0) { prev = barBuckets[b]; continue; }
      const { wr: wrVal } = wrN(m2.filter((r) => r.m2BarsToEntry > prev && r.m2BarsToEntry <= barBuckets[b]));
      console.log(
        `  ${barLabels[b].padEnd(8)} N=${String(count).padStart(4)} (${pct(count, m2.length).padStart(6)})  WR=${wrVal.toFixed(1)}%  ${bar(wrVal)}`,
      );
      prev = barBuckets[b];
    }

    // Distribución resets
    console.log(`\n  Resets (M2 superó M1)  (avg: ${avg(resets)})`);
    for (let r = 0; r <= 4; r++) {
      const count = resets.filter((v) => r === 4 ? v >= 4 : v === r).length;
      if (count === 0) continue;
      const label = r === 4 ? '≥4' : String(r);
      const group = m2.filter((x) => r === 4 ? x.m2ResetCount >= 4 : x.m2ResetCount === r);
      const { wr: wrVal } = wrN(group);
      console.log(
        `  resets=${label.padEnd(4)} N=${String(count).padStart(4)} (${pct(count, m2.length).padStart(6)})  WR=${wrVal.toFixed(1)}%  ${bar(wrVal)}`,
      );
    }
  }

  // ── Señales expiradas — ¿hasta dónde llegaron? ──
  if (expired.length > 0) {
    const withPb    = expired.filter((r) => !isNaN(r.pullbackRsi));
    const withM2    = expired.filter((r) => !isNaN(r.m2Rsi));
    const noProgress = expired.filter((r) => isNaN(r.pullbackRsi));
    console.log(`\n  ${'─'.repeat(74)}`);
    console.log('  SEÑALES EXPIRADAS — fase alcanzada');
    console.log(`  ${'─'.repeat(74)}`);
    console.log(`  Sin pullback (RSI nunca bajó ≥5pp):  N=${noProgress.length} (${pct(noProgress.length, expired.length)})`);
    console.log(`  Con pullback, sin M2:                N=${withPb.length - withM2.length} (${pct(withPb.length - withM2.length, expired.length)})`);
    console.log(`  Con M2, sin break de precio:          N=${withM2.length} (${pct(withM2.length, expired.length)})`);
    console.log(`  Resets promedio en expiradas:         ${avg(expired.map((r) => r.m2ResetCount))}`);
  }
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

  // Scanner con todas las capas activas (igual que feature-research)
  const isSignals = scanSignals(bars15m, map4h, map1h, { from: FROM_IS, to: TO_IS })
    .filter((s) => s.c0Ok && s.h3Ok && s.rsiStrong && s.fgOk);

  const oosSignals = scanSignals(bars15m, map4h, map1h, { from: FROM_OOS, to: TO_OOS })
    .filter((s) => s.c0Ok && s.h3Ok && s.rsiStrong && s.fgOk);

  // Simular M1/M2 para cada señal
  const isRecords  = isSignals.map((s)  => simulateM1M2(s, bars15m, rsi15m));
  const oosRecords = oosSignals.map((s) => simulateM1M2(s, bars15m, rsi15m));

  analyzeBlock(isRecords,  'IN-SAMPLE  (2022-01 → 2024-05)');
  analyzeBlock(oosRecords, 'OUT-OF-SAMPLE  (2024-06 → hoy)');

  // ── Comparativa directa IS vs OOS por ruta ──
  console.log(`\n  ${'─'.repeat(74)}`);
  console.log('  RESUMEN IS vs OOS por ruta');
  console.log(`  ${'─'.repeat(74)}`);
  console.log(`  ${'ruta'.padEnd(18)} ${'IS N'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS N'.padStart(6)} ${'OOS WR'.padStart(7)}`);
  console.log(`  ${'─'.repeat(46)}`);

  for (const routeLabel of ['M1_AGGRESSIVE', 'M2_CONFIRMED', 'EXPIRED'] as const) {
    const isG   = isRecords.filter((r) => r.route === routeLabel);
    const oosG  = oosRecords.filter((r) => r.route === routeLabel);
    const { wr: isWr,  n: isN  } = wrN(isG);
    const { wr: oosWr, n: oosN } = wrN(oosG);
    const name = routeLabel === 'M1_AGGRESSIVE' ? 'M1 agresivo'
               : routeLabel === 'M2_CONFIRMED'  ? 'M2 confirmado'
               : 'Expirado';
    console.log(
      `  ${name.padEnd(18)} ${String(isG.length).padStart(6)} ` +
      `${(isN > 0 ? isWr.toFixed(1) + '%' : '—').padStart(7)} ` +
      `${String(oosG.length).padStart(6)} ` +
      `${(oosN > 0 ? oosWr.toFixed(1) + '%' : '—').padStart(7)}`,
    );
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`\n${sep('═')}`);
  console.log(' IC MATRIX — ANÁLISIS M1/M2 (flujo productivo real)');
  console.log(` Símbolos: ${SYMBOLS.join(', ')}  |  C0+H3+RSI≥65+FG`);
  console.log(` Regla: score≥4 → M1 agresivo | score<4 → M2 confirmado`);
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
