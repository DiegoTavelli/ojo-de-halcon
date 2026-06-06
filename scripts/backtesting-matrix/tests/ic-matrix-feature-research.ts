/**
 * tests/ic-matrix-feature-research.ts
 *
 * Matriz correlacional — features leading, split por dirección (SHORT / LONG),
 * y comparación Lupa Score v1 (productivo) vs v2 vs v3 (propuesto).
 *
 * Correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/ic-matrix-feature-research.ts
 *
 *   VERBOSE=1   → muestra buckets individuales por feature
 *   RESEARCH_SYMBOLS=OPUSDT,SOLUSDT,LINKUSDT
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { runBacktest, quickStats, LAYERS_ALL, type LayerConfig } from '../framework/template/backtest-runner';
import {
  analyzeBuckets, correlation, printBucketTable, sep,
  type BucketMap, type ResolvedTrade,
} from '../framework/engine/stats';
import type { SignalFeatures } from '../framework/engine/feature-extractor';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS  = (process.env.RESEARCH_SYMBOLS ?? 'OPUSDT,SOLUSDT,LINKUSDT').split(',');
const LEVERAGE = 5;

const FROM_IS  = new Date('2022-01-01T00:00:00Z').getTime();
const TO_IS    = new Date('2024-05-31T23:59:59Z').getTime();
const FROM_OOS = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS   = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

const LAYER_CONFIG: LayerConfig = {
  ...LAYERS_ALL,
  scoreMin: 0,
  captureFeatures: true,
};

// ─── Buckets leading + nuevos ─────────────────────────────────────────────────

const BUCKETS: BucketMap = {
  rsiPeak:           { edges: [63, 67, 71, 75, Infinity],        labels: ['60-62','63-66','67-70','71-74','≥75'] },
  rsiSlope3:         { edges: [0, 2, 4, 7, Infinity],            labels: ['≤0','0-2','2-4','4-7','≥7'] },
  rsiSlope5:         { edges: [0, 1.5, 3, 5, Infinity],          labels: ['≤0','0-1.5','1.5-3','3-5','≥5'] },
  rsiDwellBars:      { edges: [2, 3, 5, Infinity],               labels: ['1','2','3-4','≥5'] },
  failureSwingPhase: { edges: [1, 2, 3, 4, Infinity],            labels: ['NONE','PEAK1','PB_FOUND','PEAK2','CONFIRMED'] },
  rsiDivGap:         { edges: [0, 3, 7, 12, Infinity],           labels: ['sin div','div<3','div 3-6','div 7-11','div≥12'] },
  distanceToBBPct:   { edges: [-1, 0, 0.5, 1.5, Infinity],       labels: ['<BB','−1 a 0%','0-0.5%','0.5-1.5%','≥1.5%'] },
  priceVsMax20:      { edges: [-0.5, 0, 0.5, Infinity],          labels: ['<max20','≈max20','0-0.5%','≥0.5% nuevo max'] },
  rsi4hDirectional:  { edges: [50, 58, 65, 72, Infinity],        labels: ['<50','50-57','58-64','65-71','≥72'] },
  macdHist4h:        { edges: [0, Infinity],                     labels: ['hist4h<0 (bear)','hist4h≥0 (bull)'] },
  macdHistSlope4h:   { edges: [0, Infinity],                     labels: ['slope4h<0','slope4h≥0'] },
  macdHistSlope1h:   { edges: [0, Infinity],                     labels: ['slope1h<0','slope1h≥0'] },
  macdComboA:        { edges: [1, Infinity],                     labels: ['slope4h+1h off','slope4h+1h ON'] },
  macdComboB:        { edges: [1, Infinity],                     labels: ['value4h+1h off','value4h+1h ON'] },
  macdComboC:        { edges: [1, Infinity],                     labels: ['slope4h+val1h off','slope4h+val1h ON'] },
  atrRatio4h:        { edges: [0.8, 1.0, 1.3, 1.6, Infinity],   labels: ['<0.8','0.8-1.0','1.0-1.3','1.3-1.6','≥1.6'] },
  barsSinceFlip4h:   { edges: [2, 5, 10, 20, Infinity],          labels: ['1','2-4','5-9','10-19','≥20'] },
  wickRatio:         { edges: [0.2, 0.35, 0.5, 0.65, Infinity],  labels: ['<0.2','0.2-0.35','0.35-0.5','0.5-0.65','≥0.65'] },
  wickRsi4hCombo:    { edges: [1, 2, Infinity],                   labels: ['ninguno(0)','uno bueno(1)','ambos buenos(2)'] },
  rsi1h:             { edges: [50, 58, 65, 72, Infinity],         labels: ['<50','50-57','58-64','65-71','≥72'] },
  volRatioM1:        { edges: [0.6, 0.9, 1.3, 1.8, Infinity],   labels: ['<0.6','0.6-0.9','0.9-1.3','1.3-1.8','≥1.8'] },
  volTrend:          { edges: [0.7, 0.9, 1.1, Infinity],         labels: ['<0.7','0.7-0.9','0.9-1.1','≥1.1'] },
  sessionUTC:        { edges: [1, 2, Infinity],                  labels: ['Asia(0-8h)','Europa(8-16h)','EEUU(16-24h)'] },
  peakCount:         { edges: [1, 2, 3, Infinity],               labels: ['0','1','2','≥3'] },
};

// Buckets exclusivos Lupa (separados para no contaminar el ranking general)
const LUPA_BUCKETS: BucketMap = {
  lupaScoreV1: { edges: [1,2,3,4,5,6,7,Infinity],           labels: ['0','1','2','3','4','5','6','≥7'] },
  lupaScoreV2: { edges: [1,2,3,4,5,6,7,8,9,Infinity],       labels: ['0','1','2','3','4','5','6','7','8','≥9'] },
  lupaScoreV3: { edges: [1,2,3,4,5,6,7,8,9,10,Infinity],    labels: ['0','1','2','3','4','5','6','7','8','9','≥10'] },
};

// ─── Helpers de output ────────────────────────────────────────────────────────

function wr(trades: ResolvedTrade[]): string {
  if (!trades.length) return '—';
  const wins = trades.filter((t) => t.result === 'TP').length;
  return (wins / trades.length * 100).toFixed(1) + '%';
}

function pnl(trades: ResolvedTrade[]): string {
  if (!trades.length) return '—';
  const wins = trades.filter((t) => t.result === 'TP').length;
  return ((wins * 1.5 - (trades.length - wins)) * LEVERAGE).toFixed(0);
}

// ─── Ranking de correlación por bloque ───────────────────────────────────────

function rankCorrelations(trades: ResolvedTrade[], label: string): Map<string, number> {
  const result = new Map<string, number>();
  if (trades.length < 15) return result;

  const rows: { key: string; corr: number }[] = [];
  for (const [key] of Object.entries(BUCKETS)) {
    const c = correlation(trades, key as keyof SignalFeatures);
    if (c !== null) { rows.push({ key, corr: c }); result.set(key, c); }
  }
  rows.sort((a, b) => Math.abs(b.corr) - Math.abs(a.corr));

  console.log(`\n  ${sep('─')}`);
  console.log(`  CORRELACIÓN — ${label}  (N=${trades.length}  WR=${wr(trades)}  PnL=${pnl(trades)}%)`);
  console.log(`  ${sep('─')}`);
  for (const { key, corr } of rows) {
    const bar  = '█'.repeat(Math.round(Math.abs(corr) * 25));
    const sign = corr > 0 ? '+' : '';
    console.log(`  ${key.padEnd(22)} ${sign}${corr.toFixed(3)}  ${bar}`);
  }
  return result;
}

// ─── Análisis Lupa v1 vs v2 ───────────────────────────────────────────────────

function lupaComparison(isResolved: ResolvedTrade[], oosResolved: ResolvedTrade[]): void {
  console.log(`\n  ${'▲'.repeat(76)}`);
  console.log('  LUPA SCORE v1 vs v2 vs v3  — IS + OOS');
  console.log(`  ${'▲'.repeat(76)}`);

  for (const [scoreKey, def] of Object.entries(LUPA_BUCKETS)) {
    const fKey = scoreKey as keyof SignalFeatures;
    console.log(`\n  ── ${scoreKey} ──`);
    console.log(`  ${'bucket'.padEnd(6)} ${'IS N'.padStart(5)} ${'IS WR'.padStart(7)} ${'OOS N'.padStart(6)} ${'OOS WR'.padStart(7)}`);
    console.log(`  ${sep('─', 40)}`);

    const isRows  = analyzeBuckets(isResolved,  fKey, def);
    const oosRows = analyzeBuckets(oosResolved, fKey, def);

    for (let b = 0; b < def.labels.length; b++) {
      const ir = isRows[b];
      const or = oosRows[b];
      const total = (ir?.n ?? 0) + (or?.n ?? 0);
      if (total === 0) continue;
      const isBar  = ir.n >= 5 ? '█'.repeat(Math.round((parseFloat(ir.wr) || 0) / 5)) : '(n<5)';
      const oosBar = or.n >= 5 ? '█'.repeat(Math.round((parseFloat(or.wr) || 0) / 5)) : '(n<5)';
      console.log(
        `  ${def.labels[b].padEnd(6)} ${String(ir.n).padStart(5)} ${String(ir.wr).padStart(6)}%  ` +
        `${String(or.n).padStart(5)} ${String(or.wr).padStart(6)}%  ${isBar} / ${oosBar}`,
      );
    }
  }

  // ── Búsqueda de umbral óptimo OOS por versión ──
  function printThresholdSearch(label: string, scoreKey: 'lupaScoreV1' | 'lupaScoreV2' | 'lupaScoreV3', maxScore: number): void {
    console.log(`\n  ${sep('─')}`);
    console.log(`  ${label} — umbral óptimo OOS (N≥30)`);
    console.log(`  ${sep('─')}`);
    for (let minScore = 0; minScore <= maxScore; minScore++) {
      const subset = oosResolved.filter((t) => (t.features?.[scoreKey] ?? 0) >= minScore);
      if (subset.length < 10) break;
      const wins = subset.filter((t) => t.result === 'TP').length;
      const wrVal = (wins / subset.length * 100).toFixed(1);
      const bar   = '█'.repeat(Math.round(parseFloat(wrVal) / 5));
      const flag  = subset.length >= 30 ? '' : ' (n<30)';
      console.log(`  score≥${minScore}  N=${String(subset.length).padStart(5)}  WR=${wrVal}%  ${bar}${flag}`);
    }
  }

  printThresholdSearch('LUPA v3', 'lupaScoreV3', 12);
  printThresholdSearch('LUPA v2 (ref)', 'lupaScoreV2', 9);
  printThresholdSearch('LUPA v1 (ref)', 'lupaScoreV1', 7);

  // ── Comparativa directa v1 vs v2 vs v3 al mismo N objetivo ──
  console.log(`\n  ${sep('─')}`);
  console.log('  COMPARATIVA DIRECTA — mismo rango de N (OOS)');
  console.log(`  ${sep('─')}`);
  console.log(`  ${'umbral'.padEnd(16)} ${'N'.padStart(5)} ${'WR'.padStart(7)} ${'PnL5x'.padStart(8)}`);
  const comparePoints = [
    { label: 'v1 ≥4', key: 'lupaScoreV1' as const, min: 4 },
    { label: 'v2 ≥7', key: 'lupaScoreV2' as const, min: 7 },
    { label: 'v2 ≥8', key: 'lupaScoreV2' as const, min: 8 },
    { label: 'v3 ≥7', key: 'lupaScoreV3' as const, min: 7 },
    { label: 'v3 ≥8', key: 'lupaScoreV3' as const, min: 8 },
    { label: 'v3 ≥9', key: 'lupaScoreV3' as const, min: 9 },
  ];
  for (const { label, key, min } of comparePoints) {
    const subset = oosResolved.filter((t) => (t.features?.[key] ?? 0) >= min);
    if (subset.length < 5) continue;
    const wins = subset.filter((t) => t.result === 'TP').length;
    const wrPct = wins / subset.length * 100;
    const pnlVal = ((wins * 1.5 - (subset.length - wins)) * LEVERAGE).toFixed(0);
    const bar   = '█'.repeat(Math.round(wrPct / 5));
    console.log(`  ${label.padEnd(16)} ${String(subset.length).padStart(5)} ${wrPct.toFixed(1).padStart(6)}%  ${pnlVal.padStart(7)}%  ${bar}`);
  }
}

// ─── Análisis de un símbolo ───────────────────────────────────────────────────

interface SymbolResult {
  symbol: string;
  isN: number; isWr: number;
  oosN: number; oosWr: number;
  corrsByKey: { key: string; is: number; oos: number }[];
}

async function runSymbol(symbol: string, verbose: boolean): Promise<SymbolResult> {
  const ctxFrom = FROM_IS - CTX_EXTRA;

  console.log(`\n${'▓'.repeat(76)}`);
  console.log(` SÍMBOLO: ${symbol}`);
  console.log(`${'▓'.repeat(76)}`);

  process.stdout.write('  Fetching 4h... ');
  const bars4h  = await fetchCandles(symbol, '4h',  ctxFrom, TO_OOS, false);
  console.log(bars4h.length);
  process.stdout.write('  Fetching 1h... ');
  const bars1h  = await fetchCandles(symbol, '1h',  ctxFrom, TO_OOS, false);
  console.log(bars1h.length);
  process.stdout.write('  Fetching 15m... ');
  const bars15m = await fetchCandles(symbol, '15m', FROM_IS - 8 * 3600_000, TO_OOS, true);
  console.log(bars15m.length);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  // ── IS ──
  console.log(`\n${sep('═')}`);
  console.log(' IN-SAMPLE  (2022-01 → 2024-05)');
  console.log(`${sep('═')}`);
  const isRes   = runBacktest(bars15m, bars4h, map4h, map1h, FROM_IS, TO_IS, LAYER_CONFIG);
  const isStats = quickStats(isRes, LEVERAGE);
  const isAll   = isRes.resolved as ResolvedTrade[];
  const isShort = isAll.filter((t) => t.dir === 'SHORT');
  const isLong  = isAll.filter((t) => t.dir === 'LONG');
  console.log(`  Total: N=${isStats.n}  WR=${isStats.wr.toFixed(1)}%  PnL=${isStats.pnl.toFixed(0)}%`);
  console.log(`  SHORT: N=${isShort.length} WR=${wr(isShort)}  |  LONG: N=${isLong.length} WR=${wr(isLong)}`);
  console.log(`  noC0:${isRes.skipped.noC0}  noH3:${isRes.skipped.noH3}  noRsi:${isRes.skipped.noRsi}  noFG:${isRes.skipped.noFg}  noFeat:${isRes.skipped.noFeature}`);

  if (verbose) {
    for (const [key, def] of Object.entries(BUCKETS)) {
      const rows = analyzeBuckets(isAll, key as keyof SignalFeatures, def);
      const c = correlation(isAll, key as keyof SignalFeatures);
      console.log(`\n  IS ── ${key}  (corr: ${c !== null ? c.toFixed(3) : 'n/a'}) ──`);
      printBucketTable(rows);
    }
  }

  const isCorrs  = rankCorrelations(isShort, 'IS SHORT');
  const isLCorrs = rankCorrelations(isLong,  'IS LONG');

  // ── OOS ──
  console.log(`\n${sep('═')}`);
  console.log(' OUT-OF-SAMPLE  (2024-06 → hoy)');
  console.log(`${sep('═')}`);
  const oosRes   = runBacktest(bars15m, bars4h, map4h, map1h, FROM_OOS, TO_OOS, LAYER_CONFIG);
  const oosStats = quickStats(oosRes, LEVERAGE);
  const oosAll   = oosRes.resolved as ResolvedTrade[];
  const oosShort = oosAll.filter((t) => t.dir === 'SHORT');
  const oosLong  = oosAll.filter((t) => t.dir === 'LONG');
  console.log(`  Total: N=${oosStats.n}  WR=${oosStats.wr.toFixed(1)}%  PnL=${oosStats.pnl.toFixed(0)}%`);
  console.log(`  SHORT: N=${oosShort.length} WR=${wr(oosShort)}  |  LONG: N=${oosLong.length} WR=${wr(oosLong)}`);
  console.log(`  noC0:${oosRes.skipped.noC0}  noH3:${oosRes.skipped.noH3}  noRsi:${oosRes.skipped.noRsi}  noFG:${oosRes.skipped.noFg}  noFeat:${oosRes.skipped.noFeature}`);

  const oosCorrs  = rankCorrelations(oosShort, 'OOS SHORT');
  const oosLCorrs = rankCorrelations(oosLong,  'OOS LONG');

  // ── Tabla simetría SHORT vs LONG ──
  const shortKeys = [...isCorrs.keys()];
  if (shortKeys.length > 0) {
    console.log(`\n  ${sep('─')}`);
    console.log(`  SIMETRÍA IS  — SHORT vs LONG (correlación)  [+= bueno para esa dir]`);
    console.log(`  ${sep('─')}`);
    console.log(`  ${'feature'.padEnd(22)} ${'SHORT'.padStart(7)} ${'LONG'.padStart(7)}  simétrico?`);
    for (const key of shortKeys.slice(0, 10)) {
      const cs = isCorrs.get(key) ?? 0;
      const cl = isLCorrs.get(key) ?? 0;
      // Simétrico = mismo signo (ambos apuntan en la misma dirección para sus respectivas posiciones)
      const symmetric = (cs >= 0) === (cl >= 0) ? '✓' : '✗ ASIMÉTRICO';
      const ss = cs > 0 ? '+' : '';
      const ls = cl > 0 ? '+' : '';
      console.log(`  ${key.padEnd(22)} ${ss}${cs.toFixed(3).padStart(6)}  ${ls}${cl.toFixed(3).padStart(6)}  ${symmetric}`);
    }

    console.log(`\n  SIMETRÍA OOS — SHORT vs LONG:`);
    console.log(`  ${'feature'.padEnd(22)} ${'SHORT'.padStart(7)} ${'LONG'.padStart(7)}  simétrico?`);
    for (const key of shortKeys.slice(0, 10)) {
      const cs = oosCorrs.get(key) ?? 0;
      const cl = oosLCorrs.get(key) ?? 0;
      const symmetric = (cs >= 0) === (cl >= 0) ? '✓' : '✗ ASIMÉTRICO';
      const ss = cs > 0 ? '+' : '';
      const ls = cl > 0 ? '+' : '';
      console.log(`  ${key.padEnd(22)} ${ss}${cs.toFixed(3).padStart(6)}  ${ls}${cl.toFixed(3).padStart(6)}  ${symmetric}`);
    }
  }

  // ── Lupa v1 vs v2 ──
  lupaComparison(isAll, oosAll);

  // Preparar correlaciones para tabla cross-symbol
  const corrsByKey: { key: string; is: number; oos: number }[] = [];
  for (const key of Object.keys(BUCKETS)) {
    corrsByKey.push({
      key,
      is:  isCorrs.get(key) ?? 0,
      oos: oosCorrs.get(key) ?? 0,
    });
  }

  return {
    symbol,
    isN: isStats.n,   isWr: isStats.wr,
    oosN: oosStats.n, oosWr: oosStats.wr,
    corrsByKey,
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const verbose = process.env.VERBOSE === '1';

  console.log(`\n${sep('═')}`);
  console.log(' IC MATRIX — FEATURE RESEARCH  (SHORT/LONG split + Lupa v1/v2/v3)');
  console.log(` Símbolos: ${SYMBOLS.join(', ')}  |  ATR×0.20  |  C0+H3+RSI≥65+FG`);
  console.log(`${sep('═')}`);

  const results: SymbolResult[] = [];
  for (const symbol of SYMBOLS) {
    results.push(await runSymbol(symbol, verbose));
  }

  // ── Tabla resumen cross-symbol ──
  console.log(`\n\n${'═'.repeat(76)}`);
  console.log(' RESUMEN CROSS-SYMBOL');
  console.log(`${'═'.repeat(76)}`);
  console.log(`  ${'Símbolo'.padEnd(12)} ${'IS N'.padStart(6)} ${'IS WR'.padStart(7)} ${'OOS N'.padStart(6)} ${'OOS WR'.padStart(7)}`);
  console.log(`  ${sep('─', 44)}`);
  for (const r of results) {
    console.log(
      `  ${r.symbol.padEnd(12)} ${String(r.isN).padStart(6)} ${r.isWr.toFixed(1).padStart(6)}%` +
      ` ${String(r.oosN).padStart(6)} ${r.oosWr.toFixed(1).padStart(6)}%`,
    );
  }

  // ── Ranking cross-symbol (promedio |corr| OOS SHORT, 3 símbolos) ──
  const featureKeys = Object.keys(BUCKETS);
  const crossRank = featureKeys.map((key) => {
    const vals = results.map((r) => Math.abs(r.corrsByKey.find((c) => c.key === key)?.oos ?? 0));
    const avg  = vals.reduce((s, v) => s + v, 0) / vals.length;
    // Consistente = todos en el mismo signo
    const signs = results.map((r) => Math.sign(r.corrsByKey.find((c) => c.key === key)?.oos ?? 0));
    const consistent = signs.every((s) => s === signs[0]);
    return { key, avg, consistent };
  }).sort((a, b) => b.avg - a.avg);

  console.log(`\n  ${sep('─')}`);
  console.log('  FEATURES MÁS ROBUSTOS  (avg |corr| OOS SHORT, cross-symbol)');
  console.log(`  ${sep('─')}`);
  for (const { key, avg, consistent } of crossRank.slice(0, 12)) {
    const bar  = '█'.repeat(Math.round(avg * 30));
    const flag = consistent ? '✓' : '~';
    console.log(`  ${flag} ${key.padEnd(22)} ${avg.toFixed(3)}  ${bar}`);
  }

  console.log(`\n${sep('═')}\n`);
}

main().catch((err) => {
  console.error('\n[ERROR FATAL]', err.message, '\n', err.stack);
  process.exit(1);
});
