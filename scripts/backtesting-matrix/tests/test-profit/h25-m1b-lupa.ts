/**
 * tests/test-profit/h25-m1b-lupa.ts
 *
 * Lupa M1B — segunda capa de filtros sobre el set base validado en h24.
 *
 * BASE FIJA (h24 demostró que es el set con mejor balance N/WR):
 *   RSI pico 15m ∈ [55, 60)  +  S1=BEAR  +  rsi1h≤55  +  FreshGate ON
 *   → N=1519, OOS WR=73.2%
 *
 * PREGUNTA: ¿qué features adicionales suben el WR de 73% hacia 78-80%
 *           sin destruir el N?
 *
 * FEATURES A EXPLORAR (del feature extractor — no usadas en Lupa M1A para este rango):
 *   1. bearishDivergence:   precio hizo nuevo máximo pero RSI no
 *   2. barsSinceFlip4h:     régimen BEAR fresco (≤3 barras 4h) vs consolidado (>3)
 *   3. macdHistSlope4h:     MACD 4h acelerando bajista (slope < 0)
 *   4. rsiHeight en M1B:    [55,57) vs [57,60) — ¿más alto = peor trampa?
 *   5. atrRatio4h:          expansión de volatilidad (>1.0 = movimiento real)
 *   6. wickRatio:           mecha superior > 40% del rango total (rechazo de precio)
 *   7. rsi4h:               RSI 4h sobrecomprado (>55 = más probabilidad de techo)
 *
 * ENFOQUE:
 *   Primero: impacto individual de cada feature (tabla univariada)
 *   Luego:   top 3 features combinadas (tabla multivariada)
 *   Meta: encontrar Lupa M1B con WR ≥78%, N≥200, estable IS/OOS
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h25-m1b-lupa.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { lookup4h, lookup1h } from '../../framework/data/context-builder';
import {
  calcWilderRsi, calcBB, freshGateOk, hourIn4hWindow,
  detectFailureSwing,
} from '../../framework/indicators/index';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { buildBar15mIndicators, extractFeatures } from '../../framework/engine/feature-extractor';
import { calcAtrRatio } from '../../framework/indicators/index';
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

// ─── Trade record enriquecido ─────────────────────────────────────────────────

interface TradeRec {
  ts: number;
  isOos: boolean;
  win: boolean;
  slPct: number;
  // Features M1B
  m1Rsi: number;              // [55,60)
  rsi1h: number;
  bearishDiv: boolean;
  barsSinceFlip: number;      // barras 4h desde que S1 cambió a BEAR
  macdSlope4h: number;        // negativo = acelerando bajista
  atrRatio4h: number;         // >1 = expansión
  wickRatio: number;          // mecha superior / rango
  rsi4h: number;
  peakCount: number;
  hInWindow: number;
}

// ─── Detección M1B + extracción features ─────────────────────────────────────

async function collectTrades(
  sym: string,
  bars4h: Candle[],
  bars1h: Candle[],
  bars15m: Candle[],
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

    // M1B: pico local [55,60)
    if (!(rNow >= 55 && rNow < 60 && rNow > rPrev && rNow > rNext)) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    // Base: S1=BEAR + rsi1h≤55 + FreshGate
    if (ctx4h.s1 !== 'BEAR') continue;
    if (ctx1h.rsi > 55) continue;
    if (!freshGateOk(ts, map1h, 'SHORT')) continue;

    // Simular trade
    const rawSig = {
      ts, dir: 'SHORT' as const, m1Idx: i,
      m1Bar: bars15m[i], m1Rsi: rNow,
      ctx4h, ctx1h,
      c0Ok: true, h3Ok: true, rsiStrong: false, fgOk: true,
      hInWindow: hourIn4hWindow(ts), peakCount: 0, score: 0,
    };
    const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    // Extraer features
    const ft = extractFeatures(rawSig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;

    // peakCount manual (igual a h24)
    let peakCount = 0;
    const start = Math.max(0, i - 20);
    for (let j = start + 1; j < i - 1; j++) {
      const r = rsi15m[j];
      if (isNaN(r) || isNaN(rsi15m[j-1]) || isNaN(rsi15m[j+1])) continue;
      if (r >= 55 && r > rsi15m[j-1] && r > rsi15m[j+1]) peakCount++;
    }

    trades.push({
      ts,
      isOos: ts >= FROM_OOS,
      win: sim.result === 'TP',
      slPct: Math.max(sim.slDistPct, SL_FLOOR),
      m1Rsi: rNow,
      rsi1h: ctx1h.rsi,
      bearishDiv: ft.bearishDivergence,
      barsSinceFlip: ft.barsSinceFlip4h,
      macdSlope4h: ft.macdHistSlope4h,
      atrRatio4h: ft.atrRatio4h,
      wickRatio: ft.wickRatio,
      rsi4h: ft.rsi4h,
      peakCount,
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

const mkB = (): Bucket => ({ n: 0, wins: 0, isN: 0, isWins: 0, oosN: 0, oosWins: 0, sumPnl: 0 });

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

function row(label: string, b: Bucket): string {
  return (
    ` ${label.padEnd(38)} │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
    ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │ ${evPct(b).toFixed(2).padStart(5)}`
  );
}

// ─── Run ──────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(92));
  console.log(' H25 — Lupa M1B: segunda capa de filtros sobre base rsi1h≤55 + BEAR + FG');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log(' Base: RSI pico [55,60) + S1=BEAR + rsi1h≤55 + FreshGate  →  N≈1519, OOS 73.2%');
  console.log('═'.repeat(92) + '\n');

  const allTrades: TradeRec[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
    const trades  = await collectTrades(sym, bars4h, bars1h, bars15m);
    allTrades.push(...trades);
    console.log(`n=${trades.length}`);
  }

  const total = allTrades.length;
  console.log(`\n  Total trades base: ${total} (IS: ${allTrades.filter(t=>!t.isOos).length} | OOS: ${allTrades.filter(t=>t.isOos).length})\n`);

  const hdr = ' Filtro                                │   N   │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%';
  const sep  = '─'.repeat(92);

  // ── TABLA 1: Impacto univariado de cada feature ────────────────────────────

  console.log('═'.repeat(92));
  console.log(' TABLA 1 — Impacto univariado (sobre el set base completo)');
  console.log('═'.repeat(92));
  console.log(hdr); console.log(sep);

  // BASE completo
  { const b = mkB(); for (const t of allTrades) addB(b, t);
    console.log(row('BASE (sin filtro adicional)', b)); }
  console.log(sep);

  // rsi1h sub-rangos
  for (const thr of [40, 45, 50, 55] as const) {
    const b = mkB();
    for (const t of allTrades) if (t.rsi1h <= thr) addB(b, t);
    console.log(row(`rsi1h ≤ ${thr}`, b));
  }
  console.log(sep);

  // M1B RSI height sub-rangos
  { const b = mkB(); for (const t of allTrades) if (t.m1Rsi < 57) addB(b, t);
    console.log(row('m1Rsi [55,57)  — más bajo', b)); }
  { const b = mkB(); for (const t of allTrades) if (t.m1Rsi >= 57) addB(b, t);
    console.log(row('m1Rsi [57,60)  — más alto', b)); }
  console.log(sep);

  // bearishDivergence
  { const b = mkB(); for (const t of allTrades) if (t.bearishDiv) addB(b, t);
    console.log(row('bearishDivergence = true', b)); }
  { const b = mkB(); for (const t of allTrades) if (!t.bearishDiv) addB(b, t);
    console.log(row('bearishDivergence = false', b)); }
  console.log(sep);

  // barsSinceFlip — régimen BEAR fresco vs consolidado
  for (const thr of [2, 3, 5, 8]) {
    const b = mkB();
    for (const t of allTrades) if (t.barsSinceFlip <= thr) addB(b, t);
    console.log(row(`barsSinceFlip4h ≤ ${thr}  (BEAR fresco)`, b));
  }
  { const b = mkB(); for (const t of allTrades) if (t.barsSinceFlip > 8) addB(b, t);
    console.log(row('barsSinceFlip4h > 8  (BEAR consolidado)', b)); }
  console.log(sep);

  // macdHistSlope4h
  { const b = mkB(); for (const t of allTrades) if (t.macdSlope4h < 0) addB(b, t);
    console.log(row('macdHistSlope4h < 0  (acelerando bajista)', b)); }
  { const b = mkB(); for (const t of allTrades) if (t.macdSlope4h >= 0) addB(b, t);
    console.log(row('macdHistSlope4h ≥ 0  (frenando bajista)', b)); }
  console.log(sep);

  // atrRatio4h
  { const b = mkB(); for (const t of allTrades) if (t.atrRatio4h > 1.0) addB(b, t);
    console.log(row('atrRatio4h > 1.0  (volatilidad expandida)', b)); }
  { const b = mkB(); for (const t of allTrades) if (t.atrRatio4h <= 1.0) addB(b, t);
    console.log(row('atrRatio4h ≤ 1.0  (volatilidad comprimida)', b)); }
  console.log(sep);

  // wickRatio
  { const b = mkB(); for (const t of allTrades) if (t.wickRatio > 0.4) addB(b, t);
    console.log(row('wickRatio > 0.4  (mecha superior fuerte)', b)); }
  { const b = mkB(); for (const t of allTrades) if (t.wickRatio <= 0.4) addB(b, t);
    console.log(row('wickRatio ≤ 0.4  (vela cuerpo)', b)); }
  console.log(sep);

  // rsi4h
  for (const thr of [55, 60, 65]) {
    const b = mkB();
    for (const t of allTrades) if (t.rsi4h >= thr) addB(b, t);
    console.log(row(`rsi4h ≥ ${thr}  (4h sobrecomprado)`, b));
  }
  console.log(sep);

  // peakCount
  for (const p of [0, 1, 2]) {
    const b = mkB();
    for (const t of allTrades) if (t.peakCount >= p) addB(b, t);
    console.log(row(`peakCount ≥ ${p}`, b));
  }
  console.log(sep);

  // hInWindow
  { const b = mkB(); for (const t of allTrades) if (t.hInWindow <= 1) addB(b, t);
    console.log(row('hInWindow ≤ 1  (H_TIGHT)', b)); }
  { const b = mkB(); for (const t of allTrades) if (t.hInWindow <= 2) addB(b, t);
    console.log(row('hInWindow ≤ 2', b)); }

  // ── TABLA 2: Combinaciones de los mejores features ─────────────────────────

  console.log('\n' + '═'.repeat(92));
  console.log(' TABLA 2 — Combinaciones multivariadas (top candidatos)');
  console.log('═'.repeat(92));
  console.log(hdr); console.log(sep);

  type Filter = (t: TradeRec) => boolean;

  const combos: Array<[string, Filter]> = [
    ['rsi1h≤50 + macdSlope<0',
      t => t.rsi1h <= 50 && t.macdSlope4h < 0],
    ['rsi1h≤50 + rsi4h≥55',
      t => t.rsi1h <= 50 && t.rsi4h >= 55],
    ['rsi1h≤50 + bearishDiv',
      t => t.rsi1h <= 50 && t.bearishDiv],
    ['rsi1h≤50 + hTight',
      t => t.rsi1h <= 50 && t.hInWindow <= 1],
    ['rsi1h≤50 + atrRatio>1',
      t => t.rsi1h <= 50 && t.atrRatio4h > 1.0],
    ['rsi1h≤50 + wick>0.4',
      t => t.rsi1h <= 50 && t.wickRatio > 0.4],
    ['rsi1h≤50 + barsSinceFlip≤5',
      t => t.rsi1h <= 50 && t.barsSinceFlip <= 5],
    ['rsi1h≤50 + macdSlope<0 + rsi4h≥55',
      t => t.rsi1h <= 50 && t.macdSlope4h < 0 && t.rsi4h >= 55],
    ['rsi1h≤50 + macdSlope<0 + hTight',
      t => t.rsi1h <= 50 && t.macdSlope4h < 0 && t.hInWindow <= 1],
    ['rsi1h≤50 + macdSlope<0 + atrRatio>1',
      t => t.rsi1h <= 50 && t.macdSlope4h < 0 && t.atrRatio4h > 1.0],
    ['rsi1h≤50 + macdSlope<0 + bearishDiv',
      t => t.rsi1h <= 50 && t.macdSlope4h < 0 && t.bearishDiv],
    ['rsi1h≤45 + macdSlope<0',
      t => t.rsi1h <= 45 && t.macdSlope4h < 0],
    ['rsi1h≤45 + rsi4h≥55',
      t => t.rsi1h <= 45 && t.rsi4h >= 55],
    ['rsi1h≤45 + hTight',
      t => t.rsi1h <= 45 && t.hInWindow <= 1],
    ['rsi1h≤45 + macdSlope<0 + hTight',
      t => t.rsi1h <= 45 && t.macdSlope4h < 0 && t.hInWindow <= 1],
    ['rsi1h≤45 + macdSlope<0 + rsi4h≥55',
      t => t.rsi1h <= 45 && t.macdSlope4h < 0 && t.rsi4h >= 55],
    ['bearishDiv + macdSlope<0',
      t => t.bearishDiv && t.macdSlope4h < 0],
    ['bearishDiv + rsi4h≥55',
      t => t.bearishDiv && t.rsi4h >= 55],
    ['macdSlope<0 + rsi4h≥60',
      t => t.macdSlope4h < 0 && t.rsi4h >= 60],
    ['macdSlope<0 + hTight + rsi4h≥55',
      t => t.macdSlope4h < 0 && t.hInWindow <= 1 && t.rsi4h >= 55],
  ];

  for (const [label, fn] of combos) {
    const b = mkB();
    for (const t of allTrades) if (fn(t)) addB(b, t);
    if (b.n >= 30) console.log(row(label, b));
  }

  console.log(sep);
  console.log('\n REFERENCIA M1A productivo:  N=419  WR=82.6%  OOS=81.1%  EV=0.62%');
  console.log(' META Lupa M1B:              N≥200  OOS WR≥78%  Stab ✓  EV≥0.45%');
  console.log('═'.repeat(92) + '\n');
}

run().catch(console.error);
