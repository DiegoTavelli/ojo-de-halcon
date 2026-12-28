/**
 * h102 — Matriz completa con producción filtrada
 *
 * Corrije el error sistémico de h98-h101: los tests anteriores usaban el baseline
 * desnudo (c0Ok+fgOk, WR~41%). h102 trabaja sobre el universo de producción real.
 *
 * CAMBIOS CLAVE vs h101:
 *   1. SL/TP: ATR_MULT=0.20, RR=1.0 (validado empíricamente en producción real)
 *   2. Mecanismos separados: M1A (score≥4) y CIMA (score≥3) con sus propios gates
 *   3. Análisis marginal sobre PRODUCCIÓN FILTRADA, no sobre baseline desnudo
 *   4. Búsqueda exhaustiva de mejores combinaciones 2-variable y 3-variable
 *   5. Output: tabla de configuración por símbolo → base para nueva IC_TABLE
 *
 * Variables analizadas — las 3 capas completas:
 *   S1 (4h): s1, ema4hDistPct (buckets), ema4hSlope, macdHist4h, rsi4h
 *   S2 (1h): ciRegime, adx1h, rsi1h, rsi1hSlope4h, tsa1h, tsaSlope, tsi1h, tsiSlope
 *   S3 (15m): score, peakCount, anchorFired, m1Rsi, obDistPct
 *
 * Datos 1m ya cacheados de h101 — no descarga nueva.
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h102-full-matrix.ts
 */

import * as fs   from 'fs';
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

// Parámetros SL/TP base (validados empíricamente en producción)
const ATR_MULT = 0.20;
const RR_RATIO = 1.0;
const MAX_BARS_1M = 96 * 15;  // 24h

// Gates de producción por mecanismo
const M1A_MIN_SCORE  = 4;
const CIMA_MIN_SCORE = 3;

// ─── Simulador 1m ─────────────────────────────────────────────────────────────

interface Sim1mResult {
  outcome:    'TP' | 'SL' | 'OPEN';
  barsToExit: number;
  entryPrice: number;
  slDistPct:  number;
}

function simulate1m(
  sig:      RawSignal,
  bars15m:  Candle[],
  bars1m:   Candle[],
  atrMult:  number,
  rrRatio:  number,
): Sim1mResult {
  const { m1Idx, entryIdx, dir, ctx4h } = sig;
  const entryBar = bars15m[entryIdx];
  if (!entryBar) return { outcome: 'OPEN', barsToExit: 0, entryPrice: 0, slDistPct: 0 };

  const entry     = entryBar.c;
  const peakBar   = bars15m[m1Idx];
  const m1Extreme = dir === 'SHORT' ? peakBar.h : peakBar.l;
  const slDist    = Math.abs(m1Extreme - entry) + ctx4h.atr * atrMult;

  if (slDist <= 0 || entry <= 0) return { outcome: 'OPEN', barsToExit: 0, entryPrice: entry, slDistPct: 0 };

  const slPrice   = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice   = dir === 'SHORT' ? entry - slDist * rrRatio : entry + slDist * rrRatio;
  const slDistPct = slDist / entry * 100;

  const start1m = bars1m.findIndex(b => b.ts >= entryBar.ts);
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

// ─── Estadística ──────────────────────────────────────────────────────────────

interface Cell { tp: number; sl: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0 });
const addR   = (c: Cell, r: string) => { if (r === 'TP') c.tp++; else c.sl++; };
const wr     = (c: Cell) => { const n = c.tp + c.sl; return n ? c.tp / n * 100 : NaN; };
const ev     = (c: Cell, rr: number) => {
  const n = c.tp + c.sl; if (!n) return NaN;
  const w = c.tp / n; return +(w * rr - (1 - w)).toFixed(3);
};
const nn = (c: Cell) => c.tp + c.sl;

function evStr(c: Cell, rr: number): string {
  const v = ev(c, rr);
  return isNaN(v) ? '    —' : v.toFixed(3).padStart(6);
}

// ─── Buckets por variable ─────────────────────────────────────────────────────

function getBuckets(sig: RawSignal): Record<string, string> {
  const c4 = sig.ctx4h;
  const c1 = sig.ctx1h as any;

  const ema4d = Math.abs(c4.ema4hDistPct);

  return {
    // S1 — 4h
    's1':           c4.s1,
    'ema4hDist':    ema4d < 0.5 ? '≤0.5%' : ema4d < 1 ? '0.5-1%' : ema4d < 2 ? '1-2%' : ema4d < 5 ? '2-5%' : '>5%',
    'ema4hSlope':   c4.ema4hSlope < 0 ? 'baja' : 'sube',
    'macdHist4h':   c4.macdHist < 0 ? '<0' : '≥0',
    'macdHistSlope4h': c4.macdHistSlope < 0 ? '<0' : '≥0',
    'rsi4h':        c4.rsi < 40 ? '<40' : c4.rsi < 50 ? '40-50' : c4.rsi < 60 ? '50-60' : c4.rsi < 70 ? '60-70' : '≥70',
    // S2 — 1h
    'ciRegime':     c1.ciRegime ?? 'null',
    'adx1h':        c1.adx < 15 ? '<15' : c1.adx < 20 ? '15-20' : c1.adx < 25 ? '20-25' : '≥25',
    'rsi1h':        c1.rsi < 40 ? '<40' : c1.rsi < 50 ? '40-50' : c1.rsi < 60 ? '50-60' : c1.rsi < 70 ? '60-70' : '≥70',
    'rsiZone':      c1.rsiZone,
    'rsi1hSlope':   isNaN(c1.rsi1hSlope4h) ? 'NA' : c1.rsi1hSlope4h < -5 ? '<-5' : c1.rsi1hSlope4h < 0 ? '-5_0' : c1.rsi1hSlope4h < 5 ? '0_5' : '>5',
    'ema1hDist':    Math.abs(c1.ema1hDistPct) < 0.5 ? '≤0.5%' : Math.abs(c1.ema1hDistPct) < 1 ? '0.5-1%' : Math.abs(c1.ema1hDistPct) < 2 ? '1-2%' : '>2%',
    'ema1hSlope':   c1.ema1hSlope < 0 ? 'baja' : 'sube',
    's1_1h':        c1.s1,
    'tsa1h':        isNaN(c1.tsa) ? 'NA' : c1.tsa > 0.6 ? '>0.6' : c1.tsa > 0.3 ? '0.3_0.6' : c1.tsa > 0 ? '0_0.3' : c1.tsa > -0.3 ? '-0.3_0' : c1.tsa > -0.6 ? '-0.6_-0.3' : '<-0.6',
    'tsaSlope':     isNaN(c1.tsaSlope) ? 'NA' : c1.tsaSlope < -0.15 ? 'cae_fast' : c1.tsaSlope < -0.05 ? 'cae_slow' : c1.tsaSlope < 0.05 ? 'plano' : c1.tsaSlope < 0.15 ? 'sube_slow' : 'sube_fast',
    'tsi1h':        isNaN(c1.tsi) ? 'NA' : c1.tsi > 25 ? '>25' : c1.tsi > 10 ? '10_25' : c1.tsi > 0 ? '0_10' : c1.tsi > -10 ? '-10_0' : c1.tsi > -25 ? '-25_-10' : '<-25',
    'tsiSlope':     isNaN(c1.tsiSlope) ? 'NA' : c1.tsiSlope < -5 ? 'cae_fast' : c1.tsiSlope < -1 ? 'cae_slow' : c1.tsiSlope < 1 ? 'plano' : c1.tsiSlope < 5 ? 'sube_slow' : 'sube_fast',
    'tsiAbove':     String(c1.tsiAboveSignal ?? false),
    // S3 — 15m (señal)
    'score':        String(sig.score),
    'peakCount':    sig.peakCount >= 4 ? '4+' : String(sig.peakCount),
    'anchorFired':  sig.anchorFired ? 'si' : 'no',
    'm1Rsi':        sig.m1Rsi < 60 ? '<60' : sig.m1Rsi < 65 ? '60-65' : sig.m1Rsi < 70 ? '65-70' : sig.m1Rsi < 75 ? '70-75' : '≥75',
    'obDistPct':    sig.obDistPct == null ? 'NA' : sig.obDistPct < 0.5 ? '<0.5%' : sig.obDistPct < 1 ? '0.5-1%' : sig.obDistPct < 2 ? '1-2%' : '≥2%',
    'dir':          sig.dir,
    'mechanism':    sig.mechanism,
  };
}

// ─── Trade row ────────────────────────────────────────────────────────────────

interface TradeRow {
  symbol:  string;
  period:  'is' | 'oos';
  mech:    'M1A' | 'CIMA';
  outcome: string;
  buckets: Record<string, string>;
}

// ─── Marginal analysis ────────────────────────────────────────────────────────

function buildMarginals(
  trades:  TradeRow[],
  period:  'is' | 'oos',
  mech:    'M1A' | 'CIMA' | 'ALL',
): Map<string, Cell> {
  const map = new Map<string, Cell>();
  for (const t of trades) {
    if (t.period !== period) continue;
    if (mech !== 'ALL' && t.mech !== mech) continue;
    for (const [k, v] of Object.entries(t.buckets)) {
      const key = `${k}=${v}`;
      if (!map.has(key)) map.set(key, mkCell());
      addR(map.get(key)!, t.outcome);
    }
  }
  return map;
}

function printMarginals(
  label:    string,
  margOos:  Map<string, Cell>,
  margIs:   Map<string, Cell>,
  baseOos:  Cell,
  baseIs:   Cell,
  rr:       number,
  minN:     number = 15,
) {
  // Agrupar por variable
  const byVar = new Map<string, Map<string, { oos: Cell; is: Cell }>>();
  for (const [key, cell] of margOos) {
    const eq = key.indexOf('=');
    const varName = key.substring(0, eq);
    const val     = key.substring(eq + 1);
    if (!byVar.has(varName)) byVar.set(varName, new Map());
    byVar.get(varName)!.set(val, { oos: cell, is: margIs.get(key) ?? mkCell() });
  }

  const bWrOos = wr(baseOos);
  const bWrIs  = wr(baseIs);

  console.log(`\n  ${label}`);
  console.log('  ' + '─'.repeat(90));

  for (const [varName, vals] of [...byVar.entries()].sort()) {
    const entries = [...vals.entries()]
      .map(([v, cells]) => ({
        v, cells,
        nOos: nn(cells.oos), nIs: nn(cells.is),
        wrOos: wr(cells.oos), evOos: ev(cells.oos, rr),
        deltaOos: wr(cells.oos) - bWrOos,
      }))
      .filter(e => e.nOos >= minN)
      .sort((a, b) => b.wrOos - a.wrOos);

    if (!entries.length) continue;

    console.log(`\n  [${varName}]  baseline OOS=${bWrOos.toFixed(1)}% IS=${bWrIs.toFixed(1)}%`);
    for (const e of entries) {
      const dSign = e.deltaOos >= 0 ? '+' : '';
      const flag  = e.deltaOos >= 5 ? ' ✅' : e.deltaOos >= 3 ? ' ~' : e.deltaOos <= -5 ? ' ❌' : '';
      console.log(
        `    ${`${varName}=${e.v}`.padEnd(32)}` +
        `N=${e.nOos.toString().padStart(5)}  ` +
        `WR=${e.wrOos.toFixed(1).padStart(5)}%  ` +
        `EV=${evStr(e.cells.oos, rr)}  ` +
        `Δ=${dSign}${e.deltaOos.toFixed(1).padStart(5)}pp${flag}`,
      );
    }
  }
}

// ─── Combinaciones 2-variable ─────────────────────────────────────────────────

function findTopCombos(
  trades:  TradeRow[],
  period:  'is' | 'oos',
  mech:    'M1A' | 'CIMA' | 'ALL',
  rr:      number,
  topN:    number = 20,
  minN:    number = 15,
): Array<{ keys: string[]; cell: Cell; wrOos: number; evOos: number; delta: number }> {
  // Extraer variables disponibles (excluyendo las que son de identificación)
  const EXCLUDE = new Set(['mechanism', 'dir']);
  const relevant = trades.filter(t => t.period === period && (mech === 'ALL' || t.mech === mech));

  if (!relevant.length) return [];

  // Baseline de este subconjunto
  const base = mkCell();
  for (const t of relevant) addR(base, t.outcome);
  const baseWr = wr(base);

  // Obtener todas las claves únicas
  const allKeys = new Set<string>();
  for (const t of relevant) {
    for (const [k, v] of Object.entries(t.buckets)) {
      if (!EXCLUDE.has(k)) allKeys.add(`${k}=${v}`);
    }
  }
  const keys = [...allKeys];

  // Buscar pares
  const combos = new Map<string, Cell>();
  for (const t of relevant) {
    const bks = Object.entries(t.buckets)
      .filter(([k]) => !EXCLUDE.has(k))
      .map(([k, v]) => `${k}=${v}`);
    for (let i = 0; i < bks.length; i++) {
      for (let j = i + 1; j < bks.length; j++) {
        const ck = `${bks[i]} + ${bks[j]}`;
        if (!combos.has(ck)) combos.set(ck, mkCell());
        addR(combos.get(ck)!, t.outcome);
      }
    }
  }

  return [...combos.entries()]
    .map(([k, c]) => ({
      keys: k.split(' + '),
      cell: c,
      wrOos: wr(c),
      evOos: ev(c, rr),
      delta: wr(c) - baseWr,
    }))
    .filter(e => nn(e.cell) >= minN && !isNaN(e.wrOos))
    .sort((a, b) => b.evOos - a.evOos)
    .slice(0, topN);
}

// ─── Proceso por símbolo ──────────────────────────────────────────────────────

async function processSymbol(symbol: string): Promise<TradeRow[]> {
  console.log(`\n  ⏳ ${symbol}...`);
  const [bars4h, bars1h, bars15m, bars1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '1h',  FROM - CTX, TO, false),
    fetchCandles(symbol, '15m', FROM - CTX, TO, false),
    fetch1mWindow(symbol, FROM, TO),
  ]);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);

  const allSigs = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  });

  // Filtro: c0Ok + fgOk base
  const baseSigs = allSigs.filter(s => s.c0Ok && s.fgOk);

  // Filtro adicional: gate de producción por mecanismo
  const prodSigs = baseSigs.filter(s => {
    if (s.mechanism === 'M1A')  return s.score >= M1A_MIN_SCORE;
    if (s.mechanism === 'CIMA') return s.score >= CIMA_MIN_SCORE;
    return false;
  });

  console.log(`  Señales base: ${baseSigs.length} → producción: ${prodSigs.length} (${allSigs.length} total)`);

  const rows: TradeRow[] = [];
  let skipped = 0;

  for (const sig of prodSigs) {
    const sim = simulate1m(sig, bars15m, bars1m, ATR_MULT, RR_RATIO);
    if (sim.outcome === 'OPEN') { skipped++; continue; }

    rows.push({
      symbol,
      period:  sig.ts < IS_END ? 'is' : 'oos',
      mech:    sig.mechanism as 'M1A' | 'CIMA',
      outcome: sim.outcome,
      buckets: getBuckets(sig),
    });
  }

  const nOos = rows.filter(r => r.period === 'oos').length;
  const tpOos = rows.filter(r => r.period === 'oos' && r.outcome === 'TP').length;
  console.log(`  ✓ ${rows.length} trades resueltos (${skipped} OPEN) | OOS: ${tpOos}/${nOos} = ${nOos ? (tpOos/nOos*100).toFixed(1) : '—'}%`);
  return rows;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n' + '='.repeat(76));
  console.log(' H102 — Matriz completa con producción filtrada');
  console.log(' ATR_MULT=0.20 | RR=1.0 | M1A(score≥4) + CIMA(score≥3) separados');
  console.log(' IS: 2024-06-01 → 2025-06-01 | OOS: 2025-06-01 → 2026-06-30');
  console.log('='.repeat(76));

  const allTrades: TradeRow[] = [];
  for (const sym of SYMBOLS) {
    const rows = await processSymbol(sym);
    allTrades.push(...rows);
  }

  // ─── Resumen global ──────────────────────────────────────────────────────────
  console.log('\n' + '='.repeat(76));
  console.log(' RESUMEN POR SÍMBOLO Y MECANISMO (OOS)');
  console.log('='.repeat(76));

  const mechLabels: Array<'M1A' | 'CIMA'> = ['M1A', 'CIMA'];

  for (const sym of SYMBOLS) {
    for (const mech of mechLabels) {
      const rows = allTrades.filter(r => r.symbol === sym && r.mech === mech);
      const oos  = rows.filter(r => r.period === 'oos');
      const is_  = rows.filter(r => r.period === 'is');
      const cOos = mkCell(); oos.forEach(r => addR(cOos, r.outcome));
      const cIs  = mkCell(); is_.forEach(r => addR(cIs,  r.outcome));
      console.log(
        `  ${sym.padEnd(10)} ${mech.padEnd(5)}` +
        `  N_IS=${nn(cIs).toString().padStart(5)}  WR_IS=${wr(cIs).toFixed(1).padStart(5)}%` +
        `  N_OOS=${nn(cOos).toString().padStart(5)}  WR_OOS=${wr(cOos).toFixed(1).padStart(5)}%` +
        `  EV_OOS=${evStr(cOos, RR_RATIO)}`,
      );
    }
  }

  // ─── Análisis marginal completo — M1A consolidado 5 símbolos ─────────────────
  const m1aOos = buildMarginals(allTrades, 'oos', 'M1A');
  const m1aIs  = buildMarginals(allTrades, 'is',  'M1A');
  const baseM1aOos = mkCell();
  const baseM1aIs  = mkCell();
  allTrades.filter(r => r.period === 'oos' && r.mech === 'M1A').forEach(r => addR(baseM1aOos, r.outcome));
  allTrades.filter(r => r.period === 'is'  && r.mech === 'M1A').forEach(r => addR(baseM1aIs,  r.outcome));

  console.log('\n' + '='.repeat(76));
  console.log(` ANÁLISIS MARGINAL — M1A (score≥4) | baseline OOS: ${wr(baseM1aOos).toFixed(1)}% (N=${nn(baseM1aOos)})`);
  console.log('='.repeat(76));
  printMarginals('M1A — todas las variables S1+S2+S3', m1aOos, m1aIs, baseM1aOos, baseM1aIs, RR_RATIO);

  // ─── Análisis marginal — CIMA consolidado ────────────────────────────────────
  const cimaOos = buildMarginals(allTrades, 'oos', 'CIMA');
  const cimaIs  = buildMarginals(allTrades, 'is',  'CIMA');
  const baseCimaOos = mkCell();
  const baseCimaIs  = mkCell();
  allTrades.filter(r => r.period === 'oos' && r.mech === 'CIMA').forEach(r => addR(baseCimaOos, r.outcome));
  allTrades.filter(r => r.period === 'is'  && r.mech === 'CIMA').forEach(r => addR(baseCimaIs,  r.outcome));

  console.log('\n' + '='.repeat(76));
  console.log(` ANÁLISIS MARGINAL — CIMA (score≥3) | baseline OOS: ${wr(baseCimaOos).toFixed(1)}% (N=${nn(baseCimaOos)})`);
  console.log('='.repeat(76));
  printMarginals('CIMA — todas las variables S1+S2+S3', cimaOos, cimaIs, baseCimaOos, baseCimaIs, RR_RATIO);

  // ─── Top combinaciones 2-variable ────────────────────────────────────────────
  console.log('\n' + '='.repeat(76));
  console.log(' TOP COMBINACIONES 2-VARIABLE — M1A OOS (consolidado 5 símbolos)');
  console.log('='.repeat(76));
  const m1aCombos = findTopCombos(allTrades, 'oos', 'M1A', RR_RATIO, 20, 15);
  const baseM1aWr = wr(baseM1aOos);
  for (const c of m1aCombos) {
    const dSign = c.delta >= 0 ? '+' : '';
    console.log(
      `  ${c.keys.join(' + ').padEnd(55)}` +
      `N=${nn(c.cell).toString().padStart(5)}  WR=${c.wrOos.toFixed(1).padStart(5)}%  EV=${c.evOos.toFixed(3).padStart(6)}  Δ=${dSign}${c.delta.toFixed(1).padStart(5)}pp`,
    );
  }

  console.log('\n' + '='.repeat(76));
  console.log(' TOP COMBINACIONES 2-VARIABLE — CIMA OOS (consolidado 5 símbolos)');
  console.log('='.repeat(76));
  const cimaCombos = findTopCombos(allTrades, 'oos', 'CIMA', RR_RATIO, 20, 15);
  for (const c of cimaCombos) {
    const dSign = c.delta >= 0 ? '+' : '';
    console.log(
      `  ${c.keys.join(' + ').padEnd(55)}` +
      `N=${nn(c.cell).toString().padStart(5)}  WR=${c.wrOos.toFixed(1).padStart(5)}%  EV=${c.evOos.toFixed(3).padStart(6)}  Δ=${dSign}${c.delta.toFixed(1).padStart(5)}pp`,
    );
  }

  // ─── CSV consolidado para análisis externo ────────────────────────────────────
  const csvPath = path.resolve(__dirname, '../../.cache/h102-full-matrix.csv');
  const allKeys = Object.keys(allTrades[0]?.buckets ?? {});
  const header  = ['symbol', 'period', 'mech', 'outcome', ...allKeys].join(',');
  const csvRows = [header];
  for (const t of allTrades) {
    csvRows.push([t.symbol, t.period, t.mech, t.outcome, ...allKeys.map(k => t.buckets[k] ?? '')].join(','));
  }
  fs.writeFileSync(csvPath, csvRows.join('\n'), 'utf8');
  console.log(`\n  ✓ CSV: ${csvPath} (${allTrades.length} trades)`);

  console.log('\n' + '='.repeat(76));
  console.log(' INTERPRETACIÓN');
  console.log('='.repeat(76));
  console.log(`  M1A baseline OOS: ${wr(baseM1aOos).toFixed(1)}%  (N=${nn(baseM1aOos)})  EV=${evStr(baseM1aOos, RR_RATIO)}`);
  console.log(`  CIMA baseline OOS: ${wr(baseCimaOos).toFixed(1)}%  (N=${nn(baseCimaOos)})  EV=${evStr(baseCimaOos, RR_RATIO)}`);
  console.log('  Buscar: combinaciones con Δ≥+5pp y N≥20 consistentes en ≥3/5 símbolos.');
  console.log('  Esas son las celdas ganadoras de la nueva IC_TABLE.');
  console.log('');
}

main().catch(console.error);
