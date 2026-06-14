/**
 * h49-market-mood-multi.ts
 *
 * Valida el Market Mood Gate sobre los símbolos productivos del IC Matrix.
 * Extiende h48 (SOLUSDT solo) a múltiples símbolos para confirmar
 * que el patrón CI delta 15m es consistente y no específico de SOL.
 *
 * MUESTRA POR SÍMBOLO:
 *   - WR% IS/OOS total (base sin gate)
 *   - WR% IS/OOS por mood: NOISY / NEUTRAL / CLEAN
 *   - SHORT y LONG por separado
 *   - Impacto del veto NOISY: trades vetados, WR% resultante
 *
 * RESULTADO ESPERADO:
 *   NOISY OOS WR% < NEUTRAL OOS WR% en la mayoría de símbolos → gate válido
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h49-market-mood-multi.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';
import { buildMarketMood15m, type MarketMoodLabel } from '../../framework/model/market-mood';

const SYMBOLS   = ['SOLUSDT', 'LDOUSDT', 'INJUSDT', 'RUNEUSDT', 'LINKUSDT'];
const FROM      = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS  = new Date('2025-06-01T00:00:00Z').getTime();
const TO        = Date.now();
const CTX       = 60 * 86_400_000;
const ATR_MULT  = 0.20;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface TradeResult {
  ts:    number;
  dir:   'SHORT' | 'LONG';
  isOos: boolean;
  win:   boolean;
  mood:  MarketMoodLabel;
}

interface SymbolStats {
  sym:     string;
  trades:  TradeResult[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function findPeak(peaks: Rsi1hExtreme[], signalTs: number, lookbackMs = 16 * 3_600_000): Rsi1hExtreme | null {
  const cutoff = signalTs - lookbackMs;
  let best: Rsi1hExtreme | null = null;
  for (const e of peaks) {
    if (e.ts < signalTs && e.ts >= cutoff) {
      if (!best || e.ts > best.ts) best = e;
    }
  }
  return best;
}

function wr(arr: TradeResult[]): string {
  if (!arr.length) return '   —  ';
  const w = arr.filter(t => t.win).length / arr.length * 100;
  const ic = w >= 88 ? '✅' : w >= 80 ? '⚠️ ' : '❌';
  return `${ic} ${w.toFixed(1).padStart(5)}%`;
}

function n(arr: TradeResult[]): string {
  return String(arr.length).padStart(4);
}

function wrNum(arr: TradeResult[]): number {
  return arr.length ? arr.filter(t => t.win).length / arr.length * 100 : 0;
}

// ─── Procesar un símbolo ──────────────────────────────────────────────────────

async function processSym(sym: string): Promise<TradeResult[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);
  const mood15m  = buildMarketMood15m(bars15m);

  const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
  const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48,
    thresholdLong:  52,
    from: FROM,
    to:   TO,
  });

  const trades: TradeResult[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (m1Rsi < 48 || m1Rsi >= 62) continue;
    if (i + 1 >= bars15m.length) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

    const prev1h = dir === 'SHORT'
      ? findPeak(peaks1h,   signal.ts)
      : findPeak(troughs1h, signal.ts);

    const wickRatio = bb15m[i]?.wickRatio;
    const result = detectCima(
      signal, drop, prev1h, wickRatio,
      signal.ctx4h.macdHistSlope,
      signal.ctx1h.macdHistSlope,
    );
    if (!result?.fires) continue;

    // Gate B: slope RSI 1h últimas 4h
    const slotMs = 4 * 3_600_000;
    let idxNow = -1, idxPrev = -1;
    for (let j = bars1h.length - 1; j >= 0; j--) {
      if (idxNow  === -1 && bars1h[j].ts <= signal.ts)           idxNow  = j;
      if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
    }
    const slope   = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
    const slopeOk = dir === 'SHORT' ? slope < 0 : slope > 0;
    if (!slopeOk) continue;

    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    trades.push({
      ts:    signal.ts,
      dir:   dir as 'SHORT' | 'LONG',
      isOos: signal.ts >= FROM_OOS,
      win:   sim.result === 'TP',
      mood:  mood15m[i].mood,
    });
  }

  return trades;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(80));
  console.log(' H49 — Market Mood Gate — validación multi-símbolo');
  console.log(' Símbolos: ' + SYMBOLS.join(', '));
  console.log(' IS: 2024-06→2025-06 | OOS: 2025-06→hoy');
  console.log('═'.repeat(80) + '\n');

  const allStats: SymbolStats[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  Procesando ${sym}... `);
    const trades = await processSym(sym);
    allStats.push({ sym, trades });
    const oos = trades.filter(t => t.isOos);
    console.log(`${trades.length} trades (OOS=${oos.length})`);
  }

  // ── Tabla por símbolo: mood breakdown ──────────────────────────────────────

  console.log('\n' + '═'.repeat(80));
  console.log(' RESULTADO OOS — WR% por símbolo y Market Mood');
  console.log('─'.repeat(80));
  console.log(` ${'Símbolo'.padEnd(12)}  ${'Sin gate'.padStart(14)}  ${'NOISY'.padStart(14)}  ${'NEUTRAL'.padStart(14)}  ${'CLEAN'.padStart(14)}`);
  console.log(' ' + ' '.repeat(12) + '  ' + 'WR%    N'.padStart(14) + '  ' + 'WR%    N'.padStart(14) + '  ' + 'WR%    N'.padStart(14) + '  ' + 'WR%    N'.padStart(14));
  console.log('─'.repeat(80));

  for (const { sym, trades } of allStats) {
    const oos     = trades.filter(t => t.isOos);
    const noisy   = oos.filter(t => t.mood === 'NOISY');
    const neutral = oos.filter(t => t.mood === 'NEUTRAL');
    const clean   = oos.filter(t => t.mood === 'CLEAN');
    const fmt = (arr: TradeResult[]) => {
      if (!arr.length) return '      —'.padStart(14);
      const w = wrNum(arr);
      const ic = w >= 88 ? '✅' : w >= 80 ? '⚠️' : '❌';
      return `${ic} ${w.toFixed(1)}% N=${arr.length}`.padStart(14);
    };
    console.log(` ${sym.padEnd(12)}  ${fmt(oos)}  ${fmt(noisy)}  ${fmt(neutral)}  ${fmt(clean)}`);
  }

  // ── Tabla SHORT vs LONG por mood ───────────────────────────────────────────

  console.log('\n' + '═'.repeat(80));
  console.log(' RESULTADO OOS — SHORT vs LONG por mood (acumulado todos los símbolos)');
  console.log('─'.repeat(80));

  const allOos = allStats.flatMap(s => s.trades.filter(t => t.isOos));

  for (const dir of ['SHORT', 'LONG'] as const) {
    const byDir = allOos.filter(t => t.dir === dir);
    if (!byDir.length) continue;
    console.log(`\n ${dir} — total OOS: N=${byDir.length} WR%=${wrNum(byDir).toFixed(1)}%`);
    console.log(' ' + '─'.repeat(50));
    for (const mood of ['NOISY', 'NEUTRAL', 'CLEAN'] as MarketMoodLabel[]) {
      const sub = byDir.filter(t => t.mood === mood);
      if (!sub.length) continue;
      const w = wrNum(sub);
      const ic = w >= 88 ? '✅' : w >= 80 ? '⚠️ ' : '❌';
      console.log(`   ${mood.padEnd(10)}  ${ic} ${w.toFixed(1)}%  N=${sub.length}`);
    }
  }

  // ── Simulación veto NOISY — por símbolo ───────────────────────────────────

  console.log('\n' + '═'.repeat(80));
  console.log(' SIMULACIÓN VETO NOISY — impacto por símbolo (OOS)');
  console.log('─'.repeat(80));
  console.log(` ${'Símbolo'.padEnd(12)}  ${'Sin gate'.padStart(10)}  ${'Con gate'.padStart(10)}  ${'Mejora'.padStart(8)}  ${'Vetados'.padStart(10)}`);
  console.log('─'.repeat(80));

  let totalSin = 0, totalConN = 0, totalConW = 0, totalVetados = 0;

  for (const { sym, trades } of allStats) {
    const oos      = trades.filter(t => t.isOos);
    const filtered = oos.filter(t => t.mood !== 'NOISY');
    const vetados  = oos.filter(t => t.mood === 'NOISY').length;
    const wrSin    = wrNum(oos);
    const wrCon    = wrNum(filtered);
    const mejora   = wrCon - wrSin;
    const pctVet   = oos.length ? (vetados / oos.length * 100).toFixed(1) : '0';
    const ic       = mejora > 0 ? '✅' : mejora === 0 ? '—' : '⚠️';
    console.log(` ${sym.padEnd(12)}  ${wrSin.toFixed(1).padStart(8)}%  ${wrCon.toFixed(1).padStart(8)}%  ${ic} ${mejora >= 0 ? '+' : ''}${mejora.toFixed(1).padStart(5)}pp  ${vetados.toString().padStart(4)} (${pctVet}%)`);
    totalSin   += oos.length;
    totalConN  += filtered.length;
    totalConW  += filtered.filter(t => t.win).length;
    totalVetados += vetados;
  }

  const wrTotalSin = allOos.length ? wrNum(allOos) : 0;
  const wrTotalCon = totalConN ? totalConW / totalConN * 100 : 0;
  console.log('─'.repeat(80));
  console.log(` ${'TOTAL'.padEnd(12)}  ${wrTotalSin.toFixed(1).padStart(8)}%  ${wrTotalCon.toFixed(1).padStart(8)}%  ${(wrTotalCon - wrTotalSin) >= 0 ? '+' : ''}${(wrTotalCon - wrTotalSin).toFixed(1).padStart(6)}pp  ${totalVetados.toString().padStart(4)} (${(totalVetados/allOos.length*100).toFixed(1)}%)`);

  // ── Veredicto ──────────────────────────────────────────────────────────────

  const noisyAll   = allOos.filter(t => t.mood === 'NOISY');
  const neutralAll = allOos.filter(t => t.mood === 'NEUTRAL');
  const cleanAll   = allOos.filter(t => t.mood === 'CLEAN');
  const diffGlobal = wrNum(cleanAll) - wrNum(noisyAll);
  const symsConMejora = allStats.filter(({ trades }) => {
    const oos = trades.filter(t => t.isOos);
    return wrNum(oos.filter(t => t.mood !== 'NOISY')) > wrNum(oos);
  }).length;

  console.log('\n' + '═'.repeat(80));
  console.log(' VEREDICTO GLOBAL');
  console.log('═'.repeat(80));
  console.log(` Acumulado OOS: N=${allOos.length} | NOISY=${noisyAll.length} (${(noisyAll.length/allOos.length*100).toFixed(1)}%) | NEUTRAL=${neutralAll.length} | CLEAN=${cleanAll.length}`);
  console.log(` WR% global:  NOISY=${wrNum(noisyAll).toFixed(1)}%  NEUTRAL=${wrNum(neutralAll).toFixed(1)}%  CLEAN=${wrNum(cleanAll).toFixed(1)}%`);
  console.log(` CLEAN vs NOISY: ${diffGlobal >= 0 ? '+' : ''}${diffGlobal.toFixed(1)}pp`);
  console.log(` Símbolos con mejora al vetar NOISY: ${symsConMejora}/${SYMBOLS.length}`);

  if (diffGlobal >= 5 && symsConMejora >= 3) {
    console.log('\n ✅ Market Mood Gate es consistente entre símbolos.');
    console.log('    CI delta 15m discrimina en producción.');
    console.log('    → Listo para implementación en motor (LOG_ONLY primero, luego veto activo).');
  } else if (diffGlobal >= 3) {
    console.log('\n ⚠️  Gate discrimina pero con consistencia parcial entre símbolos.');
    console.log('    Revisar símbolos donde no mejora antes de implementar.');
  } else {
    console.log('\n ❌ Gate no es consistente entre símbolos. No implementar.');
  }

  console.log('\n' + '═'.repeat(80));
  console.log(' FIN H49');
  console.log('═'.repeat(80));
}

main().catch(console.error);
