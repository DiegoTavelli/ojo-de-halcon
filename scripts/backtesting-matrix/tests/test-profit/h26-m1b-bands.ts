/**
 * tests/test-profit/h26-m1b-bands.ts
 *
 * Bandas RSI de M1B — ¿dónde está el edge dentro del rango [52,60)?
 *
 * CONTEXTO (h25):
 *   Base rsi1h≤55 + BEAR + FG: N=1543, OOS=73.4%
 *   Con rsi1h≤50 + barsSinceFlip≤5: N=674, OOS=78.0% ← mejor combo
 *   Problema: N demasiado bajo para 26 símbolos en 2 años (~13/sym/2y)
 *
 * PREGUNTA:
 *   ¿Extender el scan a [52,60) agrega N útil o ruido?
 *   ¿Cada sub-banda tiene edge propio o son intercambiables?
 *
 * BANDAS TESTEADAS (con mejores condiciones de h25: rsi1h≤50 + barsSinceFlip≤5):
 *   A: [52, 55)  — zona baja, casi neutral, nuevo rango
 *   B: [55, 57)  — zona media-baja dentro de M1B actual
 *   C: [57, 60)  — zona media-alta dentro de M1B actual
 *   M1B_FULL: [52, 60) — todo junto con mejores filtros
 *   M1B_ORIG: [55, 60) — original sin extensión (referencia)
 *
 * Filtros base de cada banda: S1=BEAR + FreshGate + rsi1h≤50 + barsSinceFlip≤5
 * También: cada banda × rsi1h≤45 para ver el efecto del filtro más estricto
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h26-m1b-bands.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { lookup4h, lookup1h } from '../../framework/data/context-builder';
import {
  calcWilderRsi, freshGateOk, hourIn4hWindow, calcAtrRatio,
} from '../../framework/indicators/index';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { buildBar15mIndicators, extractFeatures } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { Candle, ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;

const SCANNER_WARMUP = 40;
const ATR_MULT       = 0.20;
const SL_FLOOR       = 0.5;

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Trade record ─────────────────────────────────────────────────────────────

interface TradeRec {
  ts: number;
  isOos: boolean;
  win: boolean;
  slPct: number;
  m1Rsi: number;
  rsi1h: number;
  barsSinceFlip: number;
  atrRatio4h: number;
  hInWindow: number;
}

// ─── Colector — escanea desde rsiMin a rsiMax ─────────────────────────────────

async function collectBand(
  bars4h: Candle[], bars1h: Candle[], bars15m: Candle[],
  rsiMin: number, rsiMax: number,
): Promise<TradeRec[]> {
  const map4h  = build4hContextMap(bars4h);
  const map1h  = build1hContextMap(bars1h);
  const rsi15m = calcWilderRsi(bars15m.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);
  const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatioArr = calcAtrRatio(atr4hArr);
  const bars4hTs    = bars4h.map(b => b.ts);
  const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

  const trades: TradeRec[] = [];
  const MAX_BARS = 192;
  const limit = bars15m.length - MAX_BARS - 2;

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const ts   = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    if (!(rNow >= rsiMin && rNow < rsiMax && rNow > rPrev && rNow > rNext)) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    // Filtros base fijos
    if (ctx4h.s1 !== 'BEAR') continue;
    if (!freshGateOk(ts, map1h, 'SHORT')) continue;

    const rawSig = {
      ts, dir: 'SHORT' as const, m1Idx: i,
      m1Bar: bars15m[i], m1Rsi: rNow,
      ctx4h, ctx1h,
      c0Ok: true, h3Ok: true, rsiStrong: false, fgOk: true,
      hInWindow: hourIn4hWindow(ts), peakCount: 0, score: 0,
    };

    const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const ft = extractFeatures(rawSig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;

    trades.push({
      ts, isOos: ts >= FROM_OOS,
      win: sim.result === 'TP',
      slPct: Math.max(sim.slDistPct, SL_FLOOR),
      m1Rsi: rNow,
      rsi1h: ctx1h.rsi,
      barsSinceFlip: ft.barsSinceFlip4h,
      atrRatio4h: ft.atrRatio4h,
      hInWindow: rawSig.hInWindow,
    });
  }

  return trades;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Bucket {
  n: number; wins: number;
  isN: number; isWins: number;
  oosN: number; oosWins: number;
  sumPnl: number;
}

const mkB = (): Bucket => ({ n:0, wins:0, isN:0, isWins:0, oosN:0, oosWins:0, sumPnl:0 });

function addB(b: Bucket, t: TradeRec) {
  b.n++; if (t.win) b.wins++;
  b.sumPnl += t.win ? t.slPct : -t.slPct;
  if (!t.isOos) { b.isN++;  if (t.win) b.isWins++;  }
  else          { b.oosN++; if (t.win) b.oosWins++; }
}

function wr(b: Bucket)    { return b.n    > 0 ? b.wins    / b.n    * 100 : 0; }
function isWr(b: Bucket)  { return b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0; }
function oosWr(b: Bucket) { return b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0; }
function evPct(b: Bucket) { return b.n    > 0 ? b.sumPnl  / b.n         : 0; }
function stab(b: Bucket)  {
  const d = Math.abs(isWr(b) - oosWr(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
}

function row(label: string, b: Bucket, extra = ''): string {
  return (
    ` ${label.padEnd(30)} │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
    ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │ ${evPct(b).toFixed(2).padStart(5)}` +
    (extra ? `  ${extra}` : '')
  );
}

// ─── Buckets por banda y filtro ───────────────────────────────────────────────

interface BandResult {
  label: string;
  all: Bucket;        // todos (sin filtro rsi1h)
  r55: Bucket;        // rsi1h≤55
  r50: Bucket;        // rsi1h≤50
  r45: Bucket;        // rsi1h≤45
  r50_flip5: Bucket;  // rsi1h≤50 + barsSinceFlip≤5  ← mejor combo h25
  r50_hTight: Bucket; // rsi1h≤50 + hInWindow≤1
}

function mkBandResult(label: string): BandResult {
  return { label, all: mkB(), r55: mkB(), r50: mkB(), r45: mkB(), r50_flip5: mkB(), r50_hTight: mkB() };
}

function fillBand(res: BandResult, trades: TradeRec[]) {
  for (const t of trades) {
    addB(res.all, t);
    if (t.rsi1h <= 55) addB(res.r55, t);
    if (t.rsi1h <= 50) addB(res.r50, t);
    if (t.rsi1h <= 45) addB(res.r45, t);
    if (t.rsi1h <= 50 && t.barsSinceFlip <= 5) addB(res.r50_flip5, t);
    if (t.rsi1h <= 50 && t.hInWindow <= 1)     addB(res.r50_hTight, t);
  }
}

// ─── Run ──────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(88));
  console.log(' H26 — Bandas RSI M1B: [52,55) vs [55,57) vs [57,60)');
  console.log(' Filtros base: S1=BEAR + FreshGate (siempre)');
  console.log(' Filtros adicionales comparados: rsi1h threshold + barsSinceFlip≤5 + hTight');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy  |  ATR mult: 0.20');
  console.log('═'.repeat(88) + '\n');

  // Una colección por banda (rsiMin, rsiMax), acumuladas por símbolo
  const bands: Array<{ rsiMin: number; rsiMax: number; res: BandResult; trades: TradeRec[] }> = [
    { rsiMin: 52, rsiMax: 55, res: mkBandResult('Banda A [52,55)'), trades: [] },
    { rsiMin: 55, rsiMax: 57, res: mkBandResult('Banda B [55,57)'), trades: [] },
    { rsiMin: 57, rsiMax: 60, res: mkBandResult('Banda C [57,60)'), trades: [] },
  ];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const counts: number[] = [];
    for (const band of bands) {
      const trades = await collectBand(bars4h, bars1h, bars15m, band.rsiMin, band.rsiMax);
      band.trades.push(...trades);
      counts.push(trades.length);
    }
    console.log(bands.map((b, i) => `${b.res.label.slice(7,14)}:${counts[i]}`).join('  '));
  }

  // Llenar buckets
  for (const band of bands) fillBand(band.res, band.trades);

  // Banda full [52,60) y original [55,60)
  const full: BandResult = mkBandResult('M1B FULL [52,60)');
  const orig: BandResult = mkBandResult('M1B ORIG [55,60)');
  for (const band of bands) {
    fillBand(full, band.trades);
    if (band.rsiMin >= 55) fillBand(orig, band.trades);
  }

  // ─── TABLA PRINCIPAL: cada banda × filtro rsi1h ───────────────────────────

  const hdr = ' Banda / Filtro                │   N   │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%';
  const sep  = '─'.repeat(88);

  console.log('\n' + '═'.repeat(88));
  console.log(' TABLA 1 — Por banda × rsi1h threshold (S1=BEAR + FreshGate siempre)');
  console.log('═'.repeat(88));
  console.log(hdr); console.log(sep);

  for (const band of [...bands, { res: full }, { res: orig }] as any[]) {
    const r = band.res as BandResult;
    console.log(row(`${r.label} — sin filtro rsi1h`, r.all));
    console.log(row(`${r.label} — rsi1h≤55`,         r.r55));
    console.log(row(`${r.label} — rsi1h≤50`,         r.r50));
    console.log(row(`${r.label} — rsi1h≤45`,         r.r45));
    console.log(sep);
  }

  // ─── TABLA 2: mejores combos por banda ───────────────────────────────────

  console.log('\n' + '═'.repeat(88));
  console.log(' TABLA 2 — Mejor combo h25 (rsi1h≤50 + barsSinceFlip≤5) por banda');
  console.log('═'.repeat(88));
  console.log(hdr); console.log(sep);

  for (const band of [...bands, { res: full }, { res: orig }] as any[]) {
    const r = band.res as BandResult;
    console.log(row(`${r.label} — rsi1h≤50 + flip≤5`, r.r50_flip5));
    console.log(row(`${r.label} — rsi1h≤50 + hTight`,  r.r50_hTight));
    console.log(sep);
  }

  // ─── TABLA 3: comparativa IS/OOS por año ─────────────────────────────────

  console.log('\n' + '═'.repeat(88));
  console.log(' TABLA 3 — Distribución temporal (rsi1h≤50 + flip≤5)');
  console.log('═'.repeat(88));

  // IS vs OOS side by side por banda
  console.log(' Banda                         │  IS N │ IS WR% │  OOS N │ OOS WR% │ Delta WR');
  console.log(sep);

  for (const band of [...bands, { res: full }, { res: orig }] as any[]) {
    const b = (band.res as BandResult).r50_flip5;
    const delta = oosWr(b) - isWr(b);
    const sign  = delta >= 0 ? '+' : '';
    console.log(
      ` ${(band.res as BandResult).label.padEnd(30)} │ ${String(b.isN).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${String(b.oosN).padStart(6)} │` +
      ` ${oosWr(b).toFixed(1).padStart(7)} │  ${sign}${delta.toFixed(1)}pp`
    );
  }
  console.log(sep);

  // ─── RESUMEN EJECUTIVO ───────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(88));
  console.log(' RESUMEN EJECUTIVO');
  console.log('─'.repeat(88));
  console.log(' Referencia M1A productivo:   N=419   OOS=81.1%  EV=0.62%  (RSI pico ≥60)');
  console.log(' META M1B productivo:         N≥200   OOS≥78%    EV≥0.45%  Stab ✓');
  console.log('─'.repeat(88));
  console.log(' Lecturas clave:');
  console.log('   Si Banda A [52,55) tiene OOS≥78% con N razonable → M1B se puede extender');
  console.log('   Si Banda A < 72% → extensión a 52 agrega ruido, M1C necesita distinto enfoque');
  console.log('   Delta WR negativo (IS>OOS) = posible overfitting en esa banda');
  console.log('═'.repeat(88) + '\n');
}

run().catch(console.error);
