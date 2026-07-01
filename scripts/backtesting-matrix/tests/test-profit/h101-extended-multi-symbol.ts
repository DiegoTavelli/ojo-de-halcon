/**
 * h101 — Extended Multi-Symbol with TSA + TSI
 *
 * Extiende h98 a 5 símbolos representativos del universo IC Matrix:
 *   - SOLUSDT  (large-cap L1, alta liquidez)
 *   - ETHUSDT  (large-cap L1, referencia)
 *   - LINKUSDT (oracle mid-cap)
 *   - AVAXUSDT (L1 alternativo)
 *   - NEARUSDT (L1 alternativo)
 *
 * Variables nuevas vs h98:
 *   tsa1h      — Trend Strength Analysis = corr(close, index, 14), -1 a +1
 *   tsaSlope   — tsaArr[i] - tsaArr[i-3] — ¿el pullback está cediendo?
 *   tsi1h      — True Strength Index Blau (13,7,7)
 *   tsiSignal  — señal EMA(TSI, 7)
 *   tsiAbove   — TSI > signal (momentum alcista)
 *   tsiSlope   — tsiArr[i] - tsiArr[i-3] — ¿momentum cediendo?
 *
 * Output:
 *   CSV por símbolo en .cache/h101-<SYMBOL>-trades.csv
 *   Reporte marginal TSA/TSI al final
 *
 * Período: IS 2024-06-01 → 2025-06-01 | OOS 2025-06-01 → 2026-06-30
 * Gates: c0Ok + fgOk (mismo que h98)
 * SL/TP: ATR_MULT=0.05, RR=1.2 (parámetros baseline h99)
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h101-extended-multi-symbol.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import { fetchCandles }                         from '../../framework/data/fetcher';
import { fetch1mWindow }                        from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import type { Candle }                          from '../../framework/indicators/index';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'LINKUSDT', 'AVAXUSDT', 'NEARUSDT'];

const FROM     = new Date('2024-06-01').getTime();
const IS_END   = new Date('2025-06-01').getTime();
const TO       = new Date('2026-06-30').getTime();
const CTX      = 90 * 86_400_000;
const ATR_MULT = 0.05;
const RR_RATIO = 1.2;
const MAX_BARS_1M = 96 * 15;  // 24h en minutos

// ─── Simulador 1m ─────────────────────────────────────────────────────────────

interface Sim1mResult {
  outcome:    'TP' | 'SL' | 'OPEN';
  barsToExit: number;
  entryPrice: number;
  slDistPct:  number;
}

function simulate1m(
  sig:     RawSignal,
  bars15m: Candle[],
  bars1m:  Candle[],
): Sim1mResult {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = bars15m[entryIdx];
  if (!entryBar) return { outcome: 'OPEN', barsToExit: 0, entryPrice: 0, slDistPct: 0 };

  const entry     = entryBar.c;
  const peakBar   = bars15m[m1Idx];
  const m1Extreme = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist    = Math.abs(m1Extreme - entry) + ctx4h.atr * ATR_MULT;

  if (slDist <= 0 || entry <= 0) return { outcome: 'OPEN', barsToExit: 0, entryPrice: entry, slDistPct: 0 };

  const slPrice   = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - slDist * RR_RATIO : entry + slDist * RR_RATIO;
  const slDistPct = slDist / entry * 100;

  const entryTs = entryBar.ts;
  let start1m = bars1m.findIndex(b => b.ts >= entryTs);
  if (start1m < 0) return { outcome: 'OPEN', barsToExit: 0, entryPrice: entry, slDistPct };

  const limit = Math.min(start1m + MAX_BARS_1M, bars1m.length);

  for (let i = start1m; i < limit; i++) {
    const b = bars1m[i];
    if (dir === 'SHORT') {
      if (b.h >= slPrice) return { outcome: 'SL', barsToExit: i - start1m, entryPrice: entry, slDistPct };
      if (b.l <= tpPrice) return { outcome: 'TP', barsToExit: i - start1m, entryPrice: entry, slDistPct };
    } else {
      if (b.l <= slPrice) return { outcome: 'SL', barsToExit: i - start1m, entryPrice: entry, slDistPct };
      if (b.h >= tpPrice) return { outcome: 'TP', barsToExit: i - start1m, entryPrice: entry, slDistPct };
    }
  }

  return { outcome: 'OPEN', barsToExit: MAX_BARS_1M, entryPrice: entry, slDistPct };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; }
const mkCell  = (): Cell => ({ tp: 0, sl: 0 });
const addR    = (c: Cell, r: string) => { if (r === 'TP') c.tp++; else c.sl++; };
const wr      = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; };
const ev      = (c: Cell, rr: number) => {
  const n = c.tp + c.sl;
  if (!n) return NaN;
  const w = c.tp / n;
  return +(w * rr - (1 - w)).toFixed(3);
};

function tsaBucket(v: number): string {
  if (isNaN(v)) return 'NA';
  if (v < -0.6) return '<-0.6';
  if (v < -0.3) return '-0.6_-0.3';
  if (v < 0)    return '-0.3_0';
  if (v < 0.3)  return '0_0.3';
  if (v < 0.6)  return '0.3_0.6';
  return '>0.6';
}

function tsaSlopeBucket(v: number): string {
  if (isNaN(v)) return 'NA';
  if (v < -0.15) return 'cayendo<-0.15';
  if (v < -0.05) return 'cayendo-0.15_-0.05';
  if (v < 0.05)  return 'plano';
  if (v < 0.15)  return 'subiendo0.05_0.15';
  return 'subiendo>0.15';
}

function tsiBucket(v: number): string {
  if (isNaN(v)) return 'NA';
  if (v < -25) return '<-25';
  if (v < -10) return '-25_-10';
  if (v < 0)   return '-10_0';
  if (v < 10)  return '0_10';
  if (v < 25)  return '10_25';
  return '>25';
}

function tsiSlopeBucket(v: number): string {
  if (isNaN(v)) return 'NA';
  if (v < -5) return 'cayendo<-5';
  if (v < -1) return 'cayendo-5_-1';
  if (v < 1)  return 'plano';
  if (v < 5)  return 'subiendo1_5';
  return 'subiendo>5';
}

// ─── CSV header ───────────────────────────────────────────────────────────────

const CSV_HEADER = [
  'symbol', 'ts', 'period', 'dir', 'mechanism', 'outcome', 'barsToExit',
  // S1
  's1', 'rsi4h', 'ema4hDistPct', 'ema4hSlope', 'macdHist4h', 'macdHistSlope4h',
  // S2 — existing
  'ciRegime', 'ci1h', 'adx1h', 'rsiZone', 'rsi1h', 'rsi1hSlope4h', 's1_1h',
  'ema1hDistPct', 'ema1hSlope',
  // S2 — TSA (Trend Strength Analysis = Pearson correlation)
  'tsa1h', 'tsaSlope',
  // S2 — TSI (True Strength Index Blau)
  'tsi1h', 'tsiSignal', 'tsiAbove', 'tsiSlope',
  // S3
  'm1Rsi', 'score', 'peakCount', 'anchorFired',
  // Trade
  'entryPrice', 'slDistPct',
].join(',');

// ─── Process one symbol ───────────────────────────────────────────────────────

interface SymbolResult {
  symbol: string;
  n: number;
  nIs: number;
  nOos: number;
  wrIs: number;
  wrOos: number;
  evOos: number;
  // Marginals TSA/TSI para OOS
  margTsaOos:      Map<string, Cell>;
  margTsaSlopeOos: Map<string, Cell>;
  margTsiOos:      Map<string, Cell>;
  margTsiSlopeOos: Map<string, Cell>;
  margTsiAboveOos: Map<string, Cell>;
}

async function processSymbol(symbol: string): Promise<SymbolResult> {
  console.log(`\n  ⏳ ${symbol} — descargando velas...`);

  const [bars4h, bars1h, bars15m, bars1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '1h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '15m', FROM - CTX, TO, false),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  console.log(`  ✓ 4h=${bars4h.length} | 1h=${bars1h.length} | 15m=${bars15m.length} | 1m=${bars1m.length}`);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  const allSigs = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  });
  const signals = allSigs.filter(s => s.c0Ok && s.fgOk);
  console.log(`  Señales c0Ok+fgOk: ${signals.length} (de ${allSigs.length})`);

  const baseIs  = mkCell();
  const baseOos = mkCell();
  const margTsaOos      = new Map<string, Cell>();
  const margTsaSlopeOos = new Map<string, Cell>();
  const margTsiOos      = new Map<string, Cell>();
  const margTsiSlopeOos = new Map<string, Cell>();
  const margTsiAboveOos = new Map<string, Cell>();

  const csvRows: string[] = [CSV_HEADER];
  let skipped = 0;

  for (const sig of signals) {
    const sim = simulate1m(sig, bars15m, bars1m);
    if (sim.outcome === 'OPEN') { skipped++; continue; }

    const period = sig.ts < IS_END ? 'is' : 'oos';
    addR(period === 'is' ? baseIs : baseOos, sim.outcome);

    const ctx1h = sig.ctx1h;
    const tsa   = (ctx1h as any).tsa      ?? NaN;
    const tsaS  = (ctx1h as any).tsaSlope ?? NaN;
    const tsi   = (ctx1h as any).tsi      ?? NaN;
    const tsiSg = (ctx1h as any).tsiSignal ?? NaN;
    const tsiAb = (ctx1h as any).tsiAboveSignal ?? false;
    const tsiSl = (ctx1h as any).tsiSlope ?? NaN;

    if (period === 'oos') {
      const addMarg = (map: Map<string, Cell>, key: string) => {
        if (!map.has(key)) map.set(key, mkCell());
        addR(map.get(key)!, sim.outcome);
      };
      addMarg(margTsaOos,      `tsa:${tsaBucket(tsa)}`);
      addMarg(margTsaSlopeOos, `tsaSlope:${tsaSlopeBucket(tsaS)}`);
      addMarg(margTsiOos,      `tsi:${tsiBucket(tsi)}`);
      addMarg(margTsiSlopeOos, `tsiSlope:${tsiSlopeBucket(tsiSl)}`);
      addMarg(margTsiAboveOos, `tsiAbove:${tsiAb}`);
    }

    csvRows.push([
      symbol, sig.ts, period, sig.dir, sig.mechanism, sim.outcome, sim.barsToExit,
      // S1
      sig.ctx4h.s1,
      sig.ctx4h.rsi.toFixed(2),
      sig.ctx4h.ema4hDistPct.toFixed(3),
      sig.ctx4h.ema4hSlope.toFixed(5),
      sig.ctx4h.macdHist.toFixed(5),
      sig.ctx4h.macdHistSlope.toFixed(5),
      // S2 existing
      sig.ctx1h.ciRegime ?? '',
      sig.ctx1h.ci.toFixed(2),
      sig.ctx1h.adx.toFixed(2),
      sig.ctx1h.rsiZone,
      sig.ctx1h.rsi.toFixed(2),
      sig.ctx1h.rsi1hSlope4h.toFixed(2),
      sig.ctx1h.s1,
      sig.ctx1h.ema1hDistPct.toFixed(3),
      sig.ctx1h.ema1hSlope.toFixed(5),
      // TSA
      isNaN(tsa)  ? '' : tsa.toFixed(3),
      isNaN(tsaS) ? '' : tsaS.toFixed(3),
      // TSI
      isNaN(tsi)  ? '' : tsi.toFixed(2),
      isNaN(tsiSg) ? '' : tsiSg.toFixed(2),
      tsiAb ? 1 : 0,
      isNaN(tsiSl) ? '' : tsiSl.toFixed(2),
      // S3
      sig.m1Rsi.toFixed(2),
      sig.score,
      sig.peakCount,
      sig.anchorFired ? 1 : 0,
      // Trade
      sim.entryPrice.toFixed(4),
      sim.slDistPct.toFixed(3),
    ].join(','));
  }

  // Guardar CSV
  const csvPath = path.resolve(__dirname, `../../.cache/h101-${symbol.toLowerCase()}-trades.csv`);
  fs.writeFileSync(csvPath, csvRows.join('\n'), 'utf8');
  console.log(`  ✓ CSV: ${csvPath} (${csvRows.length - 1} trades, ${skipped} OPEN skip)`);

  return {
    symbol,
    n:     baseIs.tp + baseIs.sl + baseOos.tp + baseOos.sl,
    nIs:   baseIs.tp + baseIs.sl,
    nOos:  baseOos.tp + baseOos.sl,
    wrIs:  wr(baseIs),
    wrOos: wr(baseOos),
    evOos: ev(baseOos, RR_RATIO),
    margTsaOos,
    margTsaSlopeOos,
    margTsiOos,
    margTsiSlopeOos,
    margTsiAboveOos,
  };
}

// ─── Report ───────────────────────────────────────────────────────────────────

function printMarginals(
  label:   string,
  map:     Map<string, Cell>,
  rr:      number,
  minN:    number = 10,
) {
  const entries = [...map.entries()]
    .map(([k, c]) => ({ k, c, n: c.tp + c.sl, wr: wr(c), ev: ev(c, rr) }))
    .filter(e => e.n >= minN)
    .sort((a, b) => b.wr - a.wr);

  if (!entries.length) { console.log(`  (sin datos N≥${minN})`); return; }
  for (const e of entries) {
    const evStr = isNaN(e.ev) ? '   —' : e.ev.toFixed(3).padStart(6);
    console.log(`    ${e.k.padEnd(30)} N=${e.n.toString().padStart(4)}  WR=${e.wr.toFixed(1).padStart(5)}%  EV=${evStr}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n' + '='.repeat(72));
  console.log(' H101 — Extended Multi-Symbol: TSA + TSI S2 Variables');
  console.log(' IS: 2024-06-01 → 2025-06-01 | OOS: 2025-06-01 → 2026-06-30');
  console.log('='.repeat(72));
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(` ATR_MULT=${ATR_MULT} | RR=${RR_RATIO} | MAX_BARS_1M=${MAX_BARS_1M}\n`);

  const results: SymbolResult[] = [];
  for (const sym of SYMBOLS) {
    const r = await processSymbol(sym);
    results.push(r);
  }

  // ─── Resumen por símbolo ─────────────────────────────────────────────────────
  console.log('\n' + '='.repeat(72));
  console.log(' RESUMEN POR SÍMBOLO');
  console.log('='.repeat(72));
  console.log('Symbol    '.padEnd(12) + 'N'.padStart(6) + 'N_IS'.padStart(7) + 'N_OOS'.padStart(7) +
              '  WR_IS'.padStart(8) + '  WR_OOS'.padStart(9) + '  EV_OOS'.padStart(9));
  console.log('-'.repeat(60));

  for (const r of results) {
    const wrIsStr  = isNaN(r.wrIs)  ? '  —' : r.wrIs.toFixed(1) + '%';
    const wrOosStr = isNaN(r.wrOos) ? '  —' : r.wrOos.toFixed(1) + '%';
    const evOosStr = isNaN(r.evOos) ? '  —' : r.evOos.toFixed(3);
    console.log(
      r.symbol.padEnd(12) +
      r.n.toString().padStart(6) +
      r.nIs.toString().padStart(7) +
      r.nOos.toString().padStart(7) +
      wrIsStr.padStart(8) +
      wrOosStr.padStart(9) +
      evOosStr.padStart(9),
    );
  }

  // ─── Marginales TSA/TSI (OOS consolidado) ────────────────────────────────────
  // Agregar todos los símbolos
  const globalTsa      = new Map<string, Cell>();
  const globalTsaSlope = new Map<string, Cell>();
  const globalTsi      = new Map<string, Cell>();
  const globalTsiSlope = new Map<string, Cell>();
  const globalTsiAbove = new Map<string, Cell>();

  const mergeMap = (src: Map<string, Cell>, dst: Map<string, Cell>) => {
    for (const [k, c] of src) {
      if (!dst.has(k)) dst.set(k, mkCell());
      const d = dst.get(k)!;
      d.tp += c.tp;
      d.sl += c.sl;
    }
  };

  for (const r of results) {
    mergeMap(r.margTsaOos,      globalTsa);
    mergeMap(r.margTsaSlopeOos, globalTsaSlope);
    mergeMap(r.margTsiOos,      globalTsi);
    mergeMap(r.margTsiSlopeOos, globalTsiSlope);
    mergeMap(r.margTsiAboveOos, globalTsiAbove);
  }

  console.log('\n' + '='.repeat(72));
  console.log(' ANÁLISIS MARGINAL OOS — 5 SÍMBOLOS CONSOLIDADOS');
  console.log('='.repeat(72));

  console.log('\n TSA 1h (Trend Strength = Pearson correlation, -1 a +1):');
  printMarginals('tsa1h', globalTsa, RR_RATIO);

  console.log('\n TSA Slope (cambio tsa últimas 3 barras 1h):');
  printMarginals('tsaSlope', globalTsaSlope, RR_RATIO);

  console.log('\n TSI 1h Blau (13/7/7 — True Strength Index):');
  printMarginals('tsi1h', globalTsi, RR_RATIO);

  console.log('\n TSI Slope (cambio tsi últimas 3 barras 1h):');
  printMarginals('tsiSlope', globalTsiSlope, RR_RATIO);

  console.log('\n TSI Above Signal:');
  printMarginals('tsiAbove', globalTsiAbove, RR_RATIO);

  console.log('\n' + '='.repeat(72));
  console.log(' INTERPRETACIÓN');
  console.log('='.repeat(72));
  const allOosCell: Cell = { tp: 0, sl: 0 };
  for (const r of results) { allOosCell.tp += r.wrOos > 0 ? Math.round(r.wrOos / 100 * r.nOos) : 0; allOosCell.sl += r.nOos - Math.round(r.wrOos / 100 * r.nOos); }
  const consolidatedWr = results.reduce((sum, r) => sum + (r.nOos * r.wrOos), 0) / results.reduce((sum, r) => sum + r.nOos, 0);
  console.log(` WR OOS consolidado (media ponderada N): ${consolidatedWr.toFixed(1)}%`);
  console.log(' Buscar:');
  console.log('   - Buckets TSA con WR ≥ baseline+5pp → posible gate S2');
  console.log('   - tsaSlope negativo (pullback cediendo) → señal timing óptimo');
  console.log('   - TSI/tsiAbove: ¿el momentum 1h discrimina?');
  console.log('   - Consistencia: ¿el mismo patrón aparece en ≥3/5 símbolos?');
  console.log('');
}

main().catch(console.error);
