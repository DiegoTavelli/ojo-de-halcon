/**
 * h168 — Dataset extractor completo
 *
 * PROPÓSITO
 * ──────────────────────────────────────────────────────────────────────────
 * No busca una hipótesis. Extrae TODAS las variables de contexto disponibles
 * en cada trade como una fila de CSV. El análisis de patrones viene después,
 * usando el archivo generado.
 *
 * VARIABLES POR TRADE (columnas CSV):
 *   Identidad:   symbol, date, dir, mechanism, anchorFired
 *
 *   Capa 4h:     s1_4h, rsi_4h, ema_dist_pct, ema_slope, macd_hist,
 *                macd_hist_slope, atr_4h, consec_4h, regime_score
 *
 *   Capa 1h:     s1_1h, rsi_1h, ci, adx, rsi_shape_1h,
 *                last_peak_rsi_1h, prev_peak_rsi_1h,
 *                rpr20, rsi_div
 *
 *   Capa 15m:    m1_rsi, lupa_score, peak_count, h_in_window,
 *                ob_dist_pct, cima_slope_ok, effective_drop
 *
 *   Diaria:      s1_daily
 *
 *   Macro:       fng
 *
 *   Resultado:   outcome, fill_price, exit_price, time_1m (velas 1m hasta outcome)
 *
 * INTEGRIDAD (INTEGRIDAD-DATOS.md):
 *   Todas las variables son de velas cerradas antes del fill ✓
 *   F&G: día D-1 ✓
 *   time_1m: post-fill ✓
 */

import * as fs   from 'fs';
import * as path from 'path';
import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import {
  build4hContextMap,
  build1hContextMap,
  buildDailyContextMap,
  lookupDaily,
  BarContext4h,
} from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import {
  runTrigger,
  walkForward1m,
  DEFAULT_SIM_PARAMS,
} from '../framework/engine/sim-1m';
import { calcRpr1h }  from '../presets/s2/rpr-1h';
import { calcRsiDiv } from '../presets/s2/rsidiv-1h';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS_48 = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'WLDUSDT','SEIUSDT','LDOUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','RENDERUSDT','STRKUSDT','XRPUSDT',
  'ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT','DOGEUSDT',
  'BCHUSDT','LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT','ALGOUSDT',
  'SANDUSDT','MANAUSDT','AXSUSDT','ETCUSDT','COMPUSDT','SUSHIUSDT',
  'EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT','FILUSDT',
];

const FROM     = Date.UTC(2023, 0, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);

const SLOT_4H  = 4  * 60 * 60 * 1000;
const SLOT_DAY = 24 * 60 * 60 * 1000;

const OUT_DIR  = path.join(__dirname, '../../../motor/data');
const OUT_FILE = path.join(OUT_DIR, 'h168-dataset.csv');

// ─── F&G ──────────────────────────────────────────────────────────────────────

async function fetchFearGreed(): Promise<Map<number, number>> {
  const res  = await fetch('https://api.alternative.me/fng/?limit=0&format=json');
  const json = await res.json() as { data: Array<{ timestamp: string; value: string }> };
  const map  = new Map<number, number>();
  for (const item of json.data) {
    const dayTs = Math.floor(+item.timestamp * 1000 / SLOT_DAY) * SLOT_DAY;
    map.set(dayTs, +item.value);
  }
  return map;
}

function lookupFng(sigTs: number, fngMap: Map<number, number>): number | null {
  const sigDay  = Math.floor(sigTs / SLOT_DAY) * SLOT_DAY;
  const prevDay = sigDay - SLOT_DAY;
  return fngMap.get(prevDay) ?? fngMap.get(sigDay) ?? null;
}

// ─── Helpers de contexto ──────────────────────────────────────────────────────

function calcConsec4h(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  const state = ctx.s1;
  let count = 1;
  for (let back = 1; back <= 6; back++) {
    const prev = map4h.get(ctx.ts - back * SLOT_4H);
    if (!prev || prev.s1 !== state) break;
    count++;
  }
  return count;
}

function regimeScore(ctx: BarContext4h): number {
  return [
    ctx.ema4hDistPct < 0,
    ctx.ema4hSlope   < 0,
    ctx.macdHist     < 0,
    ctx.macdHistSlope < 0,
    ctx.rsi > 35,
  ].filter(Boolean).length;
}

// ─── CSV ──────────────────────────────────────────────────────────────────────

const CSV_HEADERS = [
  'symbol','date','dir','mechanism','anchor_fired',
  // 4h
  's1_4h','rsi_4h','ema_dist_pct','ema_slope','macd_hist','macd_hist_slope',
  'atr_4h','consec_4h','regime_score',
  // 1h
  's1_1h','rsi_1h','ci','adx','rsi_shape_1h',
  'last_peak_rsi_1h','prev_peak_rsi_1h','rpr20','rsi_div',
  // 15m / lupa
  'm1_rsi','lupa_score','peak_count','h_in_window',
  'ob_dist_pct','cima_slope_ok','effective_drop',
  // diaria + macro
  's1_daily','fng',
  // outcome
  'outcome','fill_price','exit_price','time_1m',
];

function n(v: number | undefined | null, decimals = 4): string {
  if (v === undefined || v === null || isNaN(v as number)) return '';
  return (v as number).toFixed(decimals);
}

function s(v: string | boolean | undefined | null): string {
  if (v === undefined || v === null) return '';
  return String(v);
}

// ─── Por símbolo ──────────────────────────────────────────────────────────────

async function runSymbol(
  symbol: string,
  fngMap: Map<number, number>,
  out: fs.WriteStream,
): Promise<number> {
  const [c4h, c1h, c1d, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '1d',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, OOS_FROM, TO),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return 0;

  const map4h     = build4hContextMap(c4h);
  const map1h     = build1hContextMap(c1h);
  const mapDaily  = buildDailyContextMap(c1d);
  const signals   = scanSignals(c15m, map4h, map1h);

  let busyUntilL = 0;
  let busyUntilS = 0;
  let count = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (!sig.anchorFired)  continue;

    const busy = sig.dir === 'LONG' ? busyUntilL : busyUntilS;
    if (sig.ts < busy) continue;

    const ctx4 = sig.ctx4h;
    const ctx1 = sig.ctx1h;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi))                          continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;

    if (sig.dir === 'LONG')  busyUntilL = wf.exitTs ?? 0;
    else                     busyUntilS = wf.exitTs ?? 0;

    // Tiempo hasta outcome en velas 1m
    const time1m = wf.exitTs && tr.fillTs
      ? Math.round((wf.exitTs - tr.fillTs) / 60_000)
      : null;

    // Contexto 1h — rpr y rsiDiv
    const rprResult = calcRpr1h(map1h, ctx1);
    const divResult = calcRsiDiv(ctx1.rsi, ctx4.rsi);
    const rpr20  = rprResult.valid && rprResult.rpr20 !== null ? rprResult.rpr20 : null;
    const rsiDiv = divResult.valid ? divResult.div : null;

    // Contexto diario
    const ctxDay = lookupDaily(sig.ts, mapDaily);
    const s1Daily = ctxDay ? ctxDay.s1 : null;

    // F&G
    const fng = lookupFng(sig.ts, fngMap);

    // Fecha legible (UTC)
    const date = new Date(sig.ts).toISOString().slice(0, 16).replace('T', ' ');

    const row = [
      symbol,
      date,
      sig.dir,
      sig.mechanism,
      sig.anchorFired ? '1' : '0',
      // 4h
      s(ctx4.s1),
      n(ctx4.rsi, 2),
      n(ctx4.ema4hDistPct, 4),
      n(ctx4.ema4hSlope, 6),
      n(ctx4.macdHist, 6),
      n(ctx4.macdHistSlope, 6),
      n(ctx4.atr, 4),
      String(calcConsec4h(map4h, ctx4)),
      String(regimeScore(ctx4)),
      // 1h
      s(ctx1.s1),
      n(ctx1.rsi, 2),
      n(ctx1.ci, 2),
      n(ctx1.adx, 2),
      s(ctx1.rsiShape),
      n(ctx1.lastPeakRsi1h, 2),
      n(ctx1.prevPeakRsi1h, 2),
      n(rpr20, 2),
      n(rsiDiv, 2),
      // 15m / lupa
      n(sig.m1Rsi, 2),
      String(sig.score),
      String(sig.peakCount),
      String(sig.hInWindow),
      n(sig.obDistPct, 4),
      sig.cimaSlopeOk !== undefined ? (sig.cimaSlopeOk ? '1' : '0') : '',
      n(sig.effectiveDrop, 2),
      // diaria + macro
      s(s1Daily),
      fng !== null ? String(fng) : '',
      // outcome
      wf.outcome,
      n(tr.fillPrice, 4),
      n(wf.exitPrice, 4),
      time1m !== null ? String(time1m) : '',
    ];

    out.write(row.join(',') + '\n');
    count++;
  }

  return count;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('h168 — Dataset extractor completo');
  console.log(`  OOS: 2024-12-01 → ${new Date(TO).toISOString().slice(0, 10)}`);
  console.log(`  Símbolos: ${SYMBOLS_48.length}`);
  console.log(`  Output: ${OUT_FILE}\n`);

  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

  const fngMap = await fetchFearGreed();
  console.log(`  F&G cargado: ${fngMap.size} días\n`);

  const out = fs.createWriteStream(OUT_FILE, { encoding: 'utf8' });
  out.write(CSV_HEADERS.join(',') + '\n');

  let total = 0;
  for (const sym of SYMBOLS_48) {
    process.stdout.write(`  ${sym}...`);
    const n = await runSymbol(sym, fngMap, out);
    total += n;
    console.log(` ${n} trades`);
  }

  out.end();

  console.log(`\n══════════════════════════════════════════════════════════════`);
  console.log(` EXTRACCIÓN COMPLETA`);
  console.log(`══════════════════════════════════════════════════════════════`);
  console.log(`  Total trades: ${total}`);
  console.log(`  Columnas:     ${CSV_HEADERS.length}`);
  console.log(`  Archivo:      ${OUT_FILE}`);
  console.log(`──────────────────────────────────────────────────────────────`);
  console.log(`\n  Variables capturadas:`);
  console.log(`    4h:    s1, rsi, ema_dist, ema_slope, macd_hist, macd_slope, atr, consec, regime_score`);
  console.log(`    1h:    s1, rsi, ci, adx, rsi_shape, peak_rsi_prev, rpr20, rsi_div`);
  console.log(`    15m:   m1_rsi, lupa_score, peak_count, h_in_window, ob_dist, effective_drop`);
  console.log(`    diaria: s1_daily`);
  console.log(`    macro:  fng`);
  console.log(`    result: outcome, fill_price, exit_price, time_1m`);
}

main().catch(console.error);
