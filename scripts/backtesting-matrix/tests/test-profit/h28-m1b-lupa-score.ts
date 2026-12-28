/**
 * tests/test-profit/h28-m1b-lupa-score.ts
 *
 * Lupa M1B — diseño y calibración del score propio.
 *
 * BASE CONFIRMADA (h24-h27):
 *   RSI pico [52,60) + S1=BEAR + FreshGate + rsi1h≤50 + barsSinceFlip≤5
 *   → N=1058, OOS=78.7%, Stab ✓ (sin score mínimo)
 *
 * LUPA M1B — score 0-7:
 *   Factor A — rsi1h sub-rango (contexto 1h bajista):
 *     rsi1h ≤ 40  → 3 pts
 *     rsi1h ≤ 45  → 2 pts
 *     rsi1h ≤ 50  → 1 pt   (ya filtrado como requisito mínimo)
 *
 *   Factor B — barsSinceFlip4h (BEAR fresco = más potente):
 *     ≤ 2 barras  → 2 pts
 *     ≤ 5 barras  → 1 pt   (ya filtrado como requisito mínimo)
 *
 *   Factor C — RSI pico 15m en zona más baja (más agotado dentro del rango):
 *     pico < 55   → 1 pt
 *
 *   Factor D — timing en ventana 4h:
 *     hInWindow ≤ 1  → 1 pt
 *
 *   Max score = 7
 *
 * CALIBRACIÓN:
 *   Tabla por score mínimo (0..6): N, WR, IS/OOS, Stab, EV
 *   Objetivo: threshold con OOS≥80%, Stab ✓, N≥200
 *
 * COMPARATIVA FINAL:
 *   M1A productivo vs M1B con distintos thresholds
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h28-m1b-lupa-score.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { lookup4h, lookup1h } from '../../framework/data/context-builder';
import { calcWilderRsi, freshGateOk, hourIn4hWindow, calcAtrRatio } from '../../framework/indicators/index';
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
const ATR_MULT = 0.20;
const SL_FLOOR = 0.5;

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Lupa M1B ────────────────────────────────────────────────────────────────

function lupaM1B(rsi1h: number, barsSinceFlip: number, m1Rsi: number, hInWindow: number): number {
  let s = 0;
  // Factor A — rsi1h (ya sabemos que ≤50 es el mínimo)
  if (rsi1h <= 40)      s += 3;
  else if (rsi1h <= 45) s += 2;
  else                  s += 1;  // ≤50 garantizado por filtro base
  // Factor B — barsSinceFlip
  if (barsSinceFlip <= 2)      s += 2;
  else if (barsSinceFlip <= 5) s += 1;  // ≤5 garantizado por filtro base
  // Factor C — pico más bajo dentro del rango
  if (m1Rsi < 55) s += 1;
  // Factor D — timing
  if (hInWindow <= 1) s += 1;
  return s;
}

// ─── Trade record ─────────────────────────────────────────────────────────────

interface TradeRec {
  ts: number; isOos: boolean; win: boolean; slPct: number;
  score: number; rsi1h: number; m1Rsi: number;
  barsSinceFlip: number; hInWindow: number;
  sym: string;
}

// ─── Colector ────────────────────────────────────────────────────────────────

async function collectSym(
  sym: string,
  bars4h: Candle[], bars1h: Candle[], bars15m: Candle[],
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

    // M1B: pico local [52,60)
    if (!(rNow >= 52 && rNow < 60 && rNow > rPrev && rNow > rNext)) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    // Filtros base M1B
    if (ctx4h.s1 !== 'BEAR') continue;
    if (!freshGateOk(ts, map1h, 'SHORT')) continue;
    if (ctx1h.rsi > 50) continue;

    const rawSig = {
      ts, dir: 'SHORT' as const, m1Idx: i,
      m1Bar: bars15m[i], m1Rsi: rNow, ctx4h, ctx1h,
      c0Ok: true, h3Ok: true, rsiStrong: false, fgOk: true,
      hInWindow: hourIn4hWindow(ts), peakCount: 0, score: 0,
    };

    const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const ft = extractFeatures(rawSig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;

    if (ft.barsSinceFlip4h > 5) continue;  // filtro base flip≤5

    const score = lupaM1B(ctx1h.rsi, ft.barsSinceFlip4h, rNow, rawSig.hInWindow);

    trades.push({
      ts, isOos: ts >= FROM_OOS,
      win: sim.result === 'TP',
      slPct: Math.max(sim.slDistPct, SL_FLOOR),
      score, rsi1h: ctx1h.rsi, m1Rsi: rNow,
      barsSinceFlip: ft.barsSinceFlip4h,
      hInWindow: rawSig.hInWindow,
      sym,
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
const mkB = (): Bucket => ({ n:0,wins:0,isN:0,isWins:0,oosN:0,oosWins:0,sumPnl:0 });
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
function stab(b: Bucket)  { return Math.abs(isWr(b)-oosWr(b)) < 5 ? '✓' : Math.abs(isWr(b)-oosWr(b)) < 10 ? '~' : '✗'; }

// ─── Run ──────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(88));
  console.log(' H28 — Lupa M1B: calibración de score propio');
  console.log(' Base: RSI pico [52,60) + BEAR + FG + rsi1h≤50 + flip≤5  →  N≈1058, OOS=78.7%');
  console.log(' Lupa M1B: rsi1h(3/2/1) + flip(2/1) + pico<55(1) + hTight(1)  Max=7');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log('═'.repeat(88) + '\n');

  const allTrades: TradeRec[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
    const trades  = await collectSym(sym, bars4h, bars1h, bars15m);
    allTrades.push(...trades);
    // Mostrar distribución de scores por símbolo
    const dist = [0,1,2,3,4,5,6,7].map(s => trades.filter(t => t.score === s).length);
    console.log(`n=${trades.length}  scores:[${dist.join(',')}]`);
  }

  const total = allTrades.length;
  console.log(`\n  Total: ${total}  IS:${allTrades.filter(t=>!t.isOos).length}  OOS:${allTrades.filter(t=>t.isOos).length}\n`);

  // ─── TABLA 1: distribución de scores ──────────────────────────────────────

  console.log('═'.repeat(88));
  console.log(' DISTRIBUCIÓN DE SCORES (todos los trades base)');
  console.log('─'.repeat(88));
  const maxN = Math.max(...[0,1,2,3,4,5,6,7].map(s => allTrades.filter(t=>t.score===s).length));
  for (const s of [0,1,2,3,4,5,6,7]) {
    const n   = allTrades.filter(t => t.score === s).length;
    const b   = mkB();
    for (const t of allTrades) if (t.score === s) addB(b, t);
    const bar = '█'.repeat(Math.round(n / maxN * 30));
    console.log(
      `  Score ${s}  │ ${String(n).padStart(4)} │ WR ${wr(b).toFixed(1).padStart(5)}%` +
      `  OOS ${oosWr(b).toFixed(1).padStart(5)}%  ${stab(b)}  │ ${bar}`
    );
  }

  // ─── TABLA 2: por score mínimo (calibración) ──────────────────────────────

  console.log('\n' + '═'.repeat(88));
  console.log(' TABLA 2 — Calibración: WR y N por score mínimo');
  console.log(' ← aquí se elige el threshold para producción');
  console.log('═'.repeat(88));
  console.log(' Score≥ │    N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%  │ trades/sym/año');
  console.log('─'.repeat(88));

  for (const minScore of [0,1,2,3,4,5,6]) {
    const b = mkB();
    for (const t of allTrades) if (t.score >= minScore) addB(b, t);
    const tpsy = (b.n / SYMBOLS.length / 2).toFixed(1);  // trades por símbolo por año
    console.log(
      `    ≥${minScore}  │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │` +
      ` ${evPct(b).toFixed(2).padStart(5)} │ ~${tpsy}`
    );
  }
  console.log('─'.repeat(88));

  // ─── TABLA 3: breakdown por símbolo (score≥3 — candidato productivo) ──────

  const PROD_SCORE = 3;
  console.log(`\n` + '═'.repeat(88));
  console.log(` TABLA 3 — Breakdown por símbolo (score≥${PROD_SCORE})`);
  console.log('═'.repeat(88));
  console.log(' Símbolo         │   N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%');
  console.log('─'.repeat(88));

  const syms = [...new Set(allTrades.map(t => t.sym))].sort();
  let totalB = mkB();
  for (const sym of syms) {
    const b = mkB();
    for (const t of allTrades) if (t.sym === sym && t.score >= PROD_SCORE) addB(b, t);
    addB; // just reference
    if (b.n === 0) { console.log(` ${sym.padEnd(16)} │    0 │   —   │    —   │     —   │  —  │   —`); continue; }
    console.log(
      ` ${sym.padEnd(16)} │ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │ ${evPct(b).toFixed(2).padStart(5)}`
    );
    // acumular total
    for (const t of allTrades) if (t.sym === sym && t.score >= PROD_SCORE) addB(totalB, t);
  }
  console.log('─'.repeat(88));
  console.log(
    ` ${'TOTAL'.padEnd(16)} │ ${String(totalB.n).padStart(4)} │ ${wr(totalB).toFixed(1).padStart(5)} │` +
    ` ${isWr(totalB).toFixed(1).padStart(6)} │ ${oosWr(totalB).toFixed(1).padStart(7)} │  ${stab(totalB)}  │ ${evPct(totalB).toFixed(2).padStart(5)}`
  );

  // ─── TABLA 4: comparativa M1A vs M1B ─────────────────────────────────────

  console.log('\n' + '═'.repeat(88));
  console.log(' TABLA 4 — Comparativa M1A (productivo) vs M1B (nuevo) por threshold');
  console.log('═'.repeat(88));
  console.log(' Mecanismo              │    N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%');
  console.log('─'.repeat(88));
  console.log(' M1A productivo (≥60)   │   419 │  82.6 │   84.2 │    81.1 │  ✓  │  0.62');
  console.log('─'.repeat(88));
  for (const s of [2,3,4,5]) {
    const b = mkB();
    for (const t of allTrades) if (t.score >= s) addB(b, t);
    console.log(
      ` M1B score≥${s} ([52,60))  │ ${String(b.n).padStart(5)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │ ${evPct(b).toFixed(2).padStart(5)}`
    );
  }
  console.log('─'.repeat(88));

  // ─── RESUMEN EJECUTIVO ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(88));
  console.log(' LUPA M1B — DEFINICIÓN PARA PRODUCCIÓN');
  console.log('─'.repeat(88));
  console.log(' Score M1B (0-7):');
  console.log('   rsi1h ≤ 40  → +3    rsi1h ≤ 45  → +2    rsi1h ≤ 50  → +1');
  console.log('   barsSinceFlip4h ≤ 2  → +2    ≤ 5  → +1');
  console.log('   m1Rsi < 55            → +1   (pico en zona baja del rango)');
  console.log('   hInWindow ≤ 1         → +1   (timing en ventana 4h)');
  console.log('─'.repeat(88));
  console.log(' Condiciones base (SIEMPRE):');
  console.log('   RSI pico [52,60) + S1=BEAR + FreshGate + rsi1h≤50 + barsSinceFlip≤5');
  console.log(' Threshold recomendado: ver Tabla 2 — elegir según balance N/WR');
  console.log('═'.repeat(88) + '\n');
}

run().catch(console.error);
