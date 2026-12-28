/**
 * h149 — Export de features crudas S1×S2 para análisis exploratorio
 *
 * PROPÓSITO:
 *   Exportar los valores 1h (y 4h) de todas las señales con anchorFired=true
 *   SIN outcomes (WR). El objetivo es entender las distribuciones de los inputs
 *   antes de formular hipótesis para h150.
 *
 *   Ver las distribuciones primero, testear WR después.
 *   Así los patrones que emerjan no contaminan el OOS.
 *
 * COLUMNAS EXPORTADAS:
 *   — Identificación —
 *   symbol, ts_iso, dir
 *
 *   — Features S1 (4h) — clasificador ya validado —
 *   regime_score      : 0-5 condiciones del régimen 4h
 *   consec_impulse    : barras consecutivas en mismo estado impulso 4h
 *   mrm_contra_vote   : voto MRM en dirección OPUESTA (0-4) — overextension
 *   ez_zscore         : EMA Z-score (unidades de volatilidad)
 *   s1_4h             : estado impulso 4h (BULL/NEUTRAL/BEAR)
 *   rsi_4h            : RSI 4h
 *   ema_dist_4h_pct   : distancia % close al EMA13 4h
 *
 *   — Features S2 (1h) — territorio sin explorar —
 *   s1_1h             : estado impulso 1h (BULL/NEUTRAL/BEAR)
 *   rsi_1h            : RSI 1h en el momento de la señal
 *   rpr_1h_p20        : percentil RSI 1h en últimas 20 barras 1h (0-100)
 *   rpr_1h_p50        : percentil RSI 1h en últimas 50 barras 1h
 *   ema_dist_1h_pct   : (close_1h - ema13_1h) / ema13_1h × 100
 *   consec_1h         : barras 1h consecutivas en mismo estado impulso
 *   rsi_1h_slope      : cambio RSI 1h respecto a barra anterior (dirección)
 *   rsi_1h_vs_4h      : RSI 1h - RSI 4h (divergencia entre timeframes)
 *
 * OUTPUT: scripts/backtesting-matrix/output/h149-features.csv
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fetchCandles }        from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap, BarContext4h, BarContext1h } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { calcEmaZscore }       from '../presets/s1/ema-zscore';
import { calcMrm }             from '../presets/s1/price-momentum-multi-scale';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;
const SLOT_1H  = 1 * 60 * 60 * 1000;

// ── Helpers S1 (reutilizados de h146/h148) ───────────────────────────────────

function calcRegimeScore(ctx: BarContext4h, dir: 'SHORT' | 'LONG'): number {
  const c1 = dir === 'SHORT' ? ctx.ema4hDistPct < 0 : ctx.ema4hDistPct > 0;
  const c2 = dir === 'SHORT' ? ctx.ema4hSlope   < 0 : ctx.ema4hSlope   > 0;
  const c3 = dir === 'SHORT' ? ctx.macdHist     < 0 : ctx.macdHist     > 0;
  const c4 = dir === 'SHORT' ? ctx.macdHistSlope < 0 : ctx.macdHistSlope > 0;
  const c5 = dir === 'SHORT' ? ctx.rsi > 35          : ctx.rsi < 65;
  return [c1,c2,c3,c4,c5].filter(Boolean).length;
}

function calcConsecImpulse4h(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  const state = ctx.s1;
  let count = 1;
  for (let back = 1; back <= 6; back++) {
    const prev = map4h.get(ctx.ts - back * SLOT_4H);
    if (!prev || prev.s1 !== state) break;
    count++;
  }
  return count;
}

// ── Helpers S2 (nuevos — 1h) ──────────────────────────────────────────────────

/**
 * Percentil del RSI 1h actual en las últimas N barras 1h.
 * 0 = RSI en su mínimo de los últimas N barras | 100 = en su máximo.
 */
function calcRpr1h(
  map1h: Map<number, BarContext1h>,
  ctx1h: BarContext1h,
  barsBack: number,
): number | null {
  const values: number[] = [];
  for (let i = 1; i <= barsBack; i++) {
    const prev = map1h.get(ctx1h.ts - i * SLOT_1H);
    if (!prev) break;
    values.push(prev.rsi);
  }
  if (values.length < Math.floor(barsBack * 0.7)) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max === min) return 50;
  return ((ctx1h.rsi - min) / (max - min)) * 100;
}

/**
 * Barras 1h consecutivas en el mismo estado impulso.
 */
function calcConsec1h(map1h: Map<number, BarContext1h>, ctx1h: BarContext1h): number {
  const state = ctx1h.s1;
  let count = 1;
  for (let back = 1; back <= 10; back++) {
    const prev = map1h.get(ctx1h.ts - back * SLOT_1H);
    if (!prev || prev.s1 !== state) break;
    count++;
  }
  return count;
}

/**
 * Cambio del RSI 1h respecto a la barra anterior.
 * Positivo = RSI subiendo, negativo = cayendo.
 */
function calcRsiSlope1h(map1h: Map<number, BarContext1h>, ctx1h: BarContext1h): number | null {
  const prev = map1h.get(ctx1h.ts - SLOT_1H);
  if (!prev) return null;
  return ctx1h.rsi - prev.rsi;
}

// ── Escape CSV ────────────────────────────────────────────────────────────────

function csv(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') return isNaN(val) ? '' : val.toFixed(4);
  return String(val);
}

// ── Rows acumuladas ───────────────────────────────────────────────────────────

const rows: string[] = [];

const HEADER = [
  'symbol','ts_iso','dir',
  // S1 (4h)
  'regime_score','consec_impulse','mrm_contra_vote','ez_zscore',
  's1_4h','rsi_4h','ema_dist_4h_pct',
  // S2 (1h)
  's1_1h','rsi_1h',
  'rpr_1h_p20','rpr_1h_p50',
  'ema_dist_1h_pct',
  'consec_1h',
  'rsi_1h_slope',
  'rsi_1h_vs_4h',
].join(',');

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<number> {
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return 0;

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  let exported = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (!sig.anchorFired)  continue;

    const dir  = sig.dir as 'SHORT' | 'LONG';
    const ctx4 = (sig as any).ctx4h as BarContext4h | undefined;
    const ctx1 = (sig as any).ctx1h as BarContext1h | undefined;

    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi)) continue;

    // ── S1 features ────────────────────────────────────────────────────
    const regime    = calcRegimeScore(ctx4, dir);
    const consec4h  = calcConsecImpulse4h(map4h, ctx4);
    const mrmOpp    = calcMrm(map4h, ctx4, dir === 'SHORT' ? 'LONG' : 'SHORT');
    const mrmContra = mrmOpp.valid ? mrmOpp.vote : null;
    const ez        = calcEmaZscore(ctx4);
    const ezVal     = ez.valid ? ez.zscore : null;

    // ── S2 features (1h) ───────────────────────────────────────────────
    const rpr20   = calcRpr1h(map1h, ctx1, 20);
    const rpr50   = calcRpr1h(map1h, ctx1, 50);
    const consec1 = calcConsec1h(map1h, ctx1);
    const slope1h = calcRsiSlope1h(map1h, ctx1);
    const emaDist1h = ctx1.ema13 !== 0
      ? ((ctx1.c - ctx1.ema13) / ctx1.ema13) * 100
      : null;
    const rsiVs4h = ctx1.rsi - ctx4.rsi;

    const row = [
      symbol,
      new Date(sig.ts).toISOString(),
      dir,
      // S1
      regime,
      consec4h,
      csv(mrmContra),
      csv(ezVal),
      ctx4.s1,
      csv(ctx4.rsi),
      csv(ctx4.ema4hDistPct),
      // S2
      ctx1.s1,
      csv(ctx1.rsi),
      csv(rpr20),
      csv(rpr50),
      csv(emaDist1h),
      consec1,
      csv(slope1h),
      csv(rsiVs4h),
    ].join(',');

    rows.push(row);
    exported++;
  }

  return exported;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h149 — Export features crudas S1×S2 (sin outcomes)');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  let total = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    const n = await runSymbol(sym);
    total += n;
    console.log(`${n} señales`);
  }

  // Escribir CSV
  const outDir = path.join(__dirname, '..', 'output');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const outPath = path.join(outDir, 'h149-features.csv');
  fs.writeFileSync(outPath, [HEADER, ...rows].join('\n'), 'utf8');

  console.log(`\nTotal exportado: ${total} señales`);
  console.log(`Archivo: ${outPath}`);
  console.log('\nColumnas exportadas:');
  console.log('  S1 (4h): regime_score, consec_impulse, mrm_contra_vote, ez_zscore, s1_4h, rsi_4h, ema_dist_4h_pct');
  console.log('  S2 (1h): s1_1h, rsi_1h, rpr_1h_p20, rpr_1h_p50, ema_dist_1h_pct, consec_1h, rsi_1h_slope, rsi_1h_vs_4h');
  console.log('\nPRÓXIMO PASO:');
  console.log('  1. Abrir CSV en Excel / Python pandas');
  console.log('  2. Filtrar por dir=SHORT, regime_score>=3, consec_impulse=2');
  console.log('  3. Observar distribuciones de las columnas 1h — sin mirar outcomes todavía');
  console.log('  4. Las hipótesis que emerjan → testar en h150 con WR');
}

main().catch(console.error);
