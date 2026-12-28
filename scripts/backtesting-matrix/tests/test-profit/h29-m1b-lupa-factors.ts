/**
 * tests/test-profit/h29-m1b-lupa-factors.ts
 *
 * ¿Qué factores del Lupa M1A mejoran el Lupa M1B?
 *
 * CONTEXTO (h28):
 *   Lupa M1B score≥3 → N=882, OOS=80.0%, EV=0.47% Stab ~
 *   Símbolos problemáticos: 1000PEPEUSDT (OOS=58.8%), ATOMUSDT (OOS=60%)
 *   Base: RSI [52,60) + BEAR + FG + rsi1h≤50 + barsSinceFlip≤5
 *
 * FACTORES M1A DISPONIBLES (del extractor):
 *   rsiSlope3      — velocidad subida RSI (>4→fuerte, >2→moderada)
 *   wickRatio      — mecha superior / rango (chica = rechazo limpio)
 *   rsi4hDir       — RSI 4h normalizado para SHORT (crudo — >55 = favorable en M1B)
 *   macdComboA     — slope4h<0 AND slope1h<0 (momentum acelerando en ambos TF)
 *   macdComboC     — slope4h<0 AND hist1h<0   (usado en Lupa v3 M1A)
 *   bearishDiv     — precio nuevo máximo pero RSI no (HURT en h25 para M1B)
 *
 * METODOLOGÍA:
 *   1. Recoger el set completo con todas las features disponibles
 *   2. Partir de score≥3 (N≈882) como baseline
 *   3. Aplicar cada factor individualmente → ver impacto en OOS WR y N
 *   4. Combinaciones top → ver si se arreglan los símbolos problemáticos
 *   5. Diseñar Lupa M1B v2 con los mejores factores
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h29-m1b-lupa-factors.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { lookup4h, lookup1h } from '../../framework/data/context-builder';
import { calcWilderRsi, freshGateOk, hourIn4hWindow, calcAtrRatio } from '../../framework/indicators/index';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { buildBar15mIndicators, extractFeatures } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { Candle, ImpulseState } from '../../framework/indicators/index';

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

// ─── Score M1B base (h28) ─────────────────────────────────────────────────────

function lupaM1B(rsi1h: number, barsSinceFlip: number, m1Rsi: number, hInWindow: number): number {
  let s = 0;
  if (rsi1h <= 40)      s += 3;
  else if (rsi1h <= 45) s += 2;
  else                  s += 1;   // ≤50 garantizado
  if (barsSinceFlip <= 2)      s += 2;
  else if (barsSinceFlip <= 5) s += 1;  // ≤5 garantizado
  if (m1Rsi < 55) s += 1;
  if (hInWindow <= 1) s += 1;
  return s;
}

// ─── Trade record ─────────────────────────────────────────────────────────────

interface TradeRec {
  ts: number; isOos: boolean; win: boolean; slPct: number;
  // Score M1B (h28)
  scoreM1B: number;
  // Factores M1A disponibles (del extractor)
  rsiSlope3: number;
  wickRatio: number;
  rsi4hDir: number;       // SHORT = rsi4h crudo
  macdComboA: number;     // slope4h<0 AND slope1h<0
  macdComboC: number;     // slope4h<0 AND hist1h<0
  bearishDiv: boolean;
  // Para breakdown por símbolo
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
    if (ft.barsSinceFlip4h > 5) continue;

    const scoreM1B = lupaM1B(ctx1h.rsi, ft.barsSinceFlip4h, rNow, rawSig.hInWindow);

    trades.push({
      ts, isOos: ts >= FROM_OOS,
      win: sim.result === 'TP',
      slPct: Math.max(sim.slDistPct, SL_FLOOR),
      scoreM1B,
      rsiSlope3: ft.rsiSlope3,
      wickRatio: ft.wickRatio,
      rsi4hDir: ft.rsi4hDirectional,   // ya normalizado: SHORT = crudo
      macdComboA: ft.macdComboA,
      macdComboC: ft.macdComboC,
      bearishDiv: ft.bearishDivergence,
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

function printRow(label: string, b: Bucket) {
  if (b.n === 0) { console.log(` ${label.padEnd(42)} │    0 │   —  │    —   │     —   │  —  │   —`); return; }
  const delta = oosWr(b) - isWr(b);
  console.log(
    ` ${label.padEnd(42)} │ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
    ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │` +
    ` ${evPct(b).toFixed(2).padStart(5)} │ ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`
  );
}

// ─── Run ──────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(96));
  console.log(' H29 — ¿Qué factores del Lupa M1A mejoran el Lupa M1B?');
  console.log(' Baseline: score≥3 (N≈882), OOS=80.0%');
  console.log(' Candidatos: rsiSlope3, wickRatio, rsi4hDir, macdComboA/C, bearishDiv');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log('═'.repeat(96) + '\n');

  const allTrades: TradeRec[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} `);
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
    const trades  = await collectSym(sym, bars4h, bars1h, bars15m);
    allTrades.push(...trades);
    console.log(`n=${trades.length}`);
  }

  const HDR = ' Filtro / Combo                             │    N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%  │ ΔIS→OOS';
  const SEP = '─'.repeat(96);

  // set base = score≥3
  const base = allTrades.filter(t => t.scoreM1B >= 3);
  console.log(`\n  Total base (score≥3): N=${base.length}  IS:${base.filter(t=>!t.isOos).length}  OOS:${base.filter(t=>t.isOos).length}`);

  // ─── TABLA 1: factores M1A — impacto individual ────────────────────────────

  console.log('\n' + '═'.repeat(96));
  console.log(' TABLA 1 — Factores M1A aplicados al set M1B (base score≥3)');
  console.log(' ← cada fila es un filtro adicional sobre el baseline. Objetivo: mejorar OOS sin destruir N');
  console.log('═'.repeat(96));
  console.log(HDR); console.log(SEP);

  // baseline
  { const b = mkB(); for (const t of base) addB(b, t); printRow('BASELINE (score≥3)', b); }
  console.log(SEP);

  // --- rsiSlope3 (velocidad subida RSI) ---
  // rápido = pico nítido → más señal de agotamiento repentino
  { const b = mkB(); for (const t of base) { if (t.rsiSlope3 > 2) addB(b, t); } printRow('+ rsiSlope3 > 2 (subida moderada+)', b); }
  { const b = mkB(); for (const t of base) { if (t.rsiSlope3 > 4) addB(b, t); } printRow('+ rsiSlope3 > 4 (subida rápida)', b); }
  { const b = mkB(); for (const t of base) { if (t.rsiSlope3 <= 2) addB(b, t); } printRow('+ rsiSlope3 ≤ 2 (subida lenta)', b); }
  console.log(SEP);

  // --- wickRatio (mecha superior / rango) ---
  // mecha chica = precio cerró fuerte, la mecha misma es el rechazo
  { const b = mkB(); for (const t of base) { if (t.wickRatio < 0.20) addB(b, t); } printRow('+ wickRatio < 0.20 (mecha muy chica)', b); }
  { const b = mkB(); for (const t of base) { if (t.wickRatio < 0.35) addB(b, t); } printRow('+ wickRatio < 0.35', b); }
  { const b = mkB(); for (const t of base) { if (t.wickRatio >= 0.35) addB(b, t); } printRow('+ wickRatio ≥ 0.35 (mecha grande)', b); }
  console.log(SEP);

  // --- rsi4hDir (RSI 4h normalizado) ---
  // para SHORT directo = RSI 4h crudo (>55/65 = zona sobrecomprada 4h)
  { const b = mkB(); for (const t of base) { if (t.rsi4hDir >= 55) addB(b, t); } printRow('+ rsi4hDir ≥ 55 (4h algo OB)', b); }
  { const b = mkB(); for (const t of base) { if (t.rsi4hDir >= 65) addB(b, t); } printRow('+ rsi4hDir ≥ 65 (4h fuerte OB)', b); }
  { const b = mkB(); for (const t of base) { if (t.rsi4hDir < 55) addB(b, t); } printRow('+ rsi4hDir < 55 (4h normal)', b); }
  console.log(SEP);

  // --- macdComboA / C ---
  { const b = mkB(); for (const t of base) { if (t.macdComboA === 1) addB(b, t); } printRow('+ macdComboA (slope4h<0 AND slope1h<0)', b); }
  { const b = mkB(); for (const t of base) { if (t.macdComboC === 1) addB(b, t); } printRow('+ macdComboC (slope4h<0 AND hist1h<0)', b); }
  console.log(SEP);

  // --- bearishDiv ---
  // h25 mostró que bearishDiv HURT M1B — confirmamos aquí
  { const b = mkB(); for (const t of base) { if (!t.bearishDiv) addB(b, t); } printRow('+ NO bearishDiv (sin divergencia)', b); }
  { const b = mkB(); for (const t of base) { if (t.bearishDiv) addB(b, t); } printRow('+ bearishDiv (con divergencia — HURT?)', b); }
  console.log(SEP);

  // ─── TABLA 2: combinaciones top ────────────────────────────────────────────

  console.log('\n' + '═'.repeat(96));
  console.log(' TABLA 2 — Combinaciones de factores M1A sobre base score≥3');
  console.log(' ← objetivo: OOS≥82% Stab ✓ N≥200');
  console.log('═'.repeat(96));
  console.log(HDR); console.log(SEP);

  // baseline
  { const b = mkB(); for (const t of base) addB(b, t); printRow('BASELINE score≥3', b); }
  console.log(SEP);

  type Filter = (t: TradeRec) => boolean;
  const combos: Array<[string, Filter]> = [
    ['+ wickRatio<0.35 + macdComboA',
      t => t.wickRatio < 0.35 && t.macdComboA === 1],
    ['+ wickRatio<0.35 + macdComboC',
      t => t.wickRatio < 0.35 && t.macdComboC === 1],
    ['+ wickRatio<0.35 + rsi4hDir≥55',
      t => t.wickRatio < 0.35 && t.rsi4hDir >= 55],
    ['+ rsiSlope3>2 + macdComboA',
      t => t.rsiSlope3 > 2 && t.macdComboA === 1],
    ['+ rsiSlope3>2 + wickRatio<0.35',
      t => t.rsiSlope3 > 2 && t.wickRatio < 0.35],
    ['+ rsi4hDir≥55 + macdComboA',
      t => t.rsi4hDir >= 55 && t.macdComboA === 1],
    ['+ rsiSlope3>2 + rsi4hDir≥55',
      t => t.rsiSlope3 > 2 && t.rsi4hDir >= 55],
    ['+ wickRatio<0.35 + macdComboA + rsi4hDir≥55',
      t => t.wickRatio < 0.35 && t.macdComboA === 1 && t.rsi4hDir >= 55],
    ['+ rsiSlope3>2 + wickRatio<0.35 + macdComboA',
      t => t.rsiSlope3 > 2 && t.wickRatio < 0.35 && t.macdComboA === 1],
    ['+ rsiSlope3>2 + macdComboC + NO bearishDiv',
      t => t.rsiSlope3 > 2 && t.macdComboC === 1 && !t.bearishDiv],
    ['+ wickRatio<0.20 + macdComboA',
      t => t.wickRatio < 0.20 && t.macdComboA === 1],
    ['+ wickRatio<0.35 + rsiSlope3>2 + rsi4hDir≥55',
      t => t.wickRatio < 0.35 && t.rsiSlope3 > 2 && t.rsi4hDir >= 55],
  ];

  for (const [label, fn] of combos) {
    const b = mkB();
    for (const t of base) if (fn(t)) addB(b, t);
    printRow(label, b);
  }
  console.log(SEP);

  // ─── TABLA 3: score M1B v2 — incorporar factores en puntuación ────────────

  console.log('\n' + '═'.repeat(96));
  console.log(' TABLA 3 — Lupa M1B v2: incorporar factores M1A en el score');
  console.log(' Propuesta: score_v2 = score_v1 + wickBonus + slopeBonus + macdBonus + rsi4hBonus');
  console.log('═'.repeat(96));
  console.log(HDR); console.log(SEP);

  // Score v2 propuesto:
  //   wickBonus:   wickRatio<0.20 → +2,  <0.35 → +1
  //   slopeBonus:  rsiSlope3>4 → +2,  >2 → +1
  //   macdBonus:   macdComboA=1 → +1
  //   rsi4hBonus:  rsi4hDir≥55 → +1

  function scoreV2(t: TradeRec): number {
    let s = t.scoreM1B;
    // wick
    if (t.wickRatio < 0.20)      s += 2;
    else if (t.wickRatio < 0.35) s += 1;
    // slope
    if (t.rsiSlope3 > 4)      s += 2;
    else if (t.rsiSlope3 > 2) s += 1;
    // macd
    if (t.macdComboA === 1) s += 1;
    // rsi4h
    if (t.rsi4hDir >= 55) s += 1;
    return s;
  }

  for (const minS of [3,4,5,6,7,8,9]) {
    const b = mkB();
    for (const t of base) if (scoreV2(t) >= minS) addB(b, t);
    printRow(`score_v2 ≥ ${minS}`, b);
  }
  console.log(SEP);

  // ─── TABLA 4: breakdown por símbolo — mejor combo de Tabla 2 ──────────────
  // Se elige el combo con mejor balance OOS/N de Tabla 2 — ajustar si cambia

  // Usamos el score_v2 ≥ 5 como candidato para ver por símbolo
  const CAND_SCORES = [4, 5, 6] as const;

  for (const candScore of CAND_SCORES) {
    console.log(`\n` + '═'.repeat(96));
    console.log(` TABLA 4 — Breakdown por símbolo: score_v2 ≥ ${candScore}`);
    console.log('═'.repeat(96));
    console.log(' Símbolo          │   N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%');
    console.log('─'.repeat(96));

    const syms = [...new Set(allTrades.map(t => t.sym))].sort();
    const totalB = mkB();
    for (const sym of syms) {
      const b = mkB();
      for (const t of base) if (t.sym === sym && scoreV2(t) >= candScore) addB(b, t);
      if (b.n === 0) { console.log(` ${sym.padEnd(16)} │    0 │   —   │    —   │     —   │  —  │   —`); continue; }
      console.log(
        ` ${sym.padEnd(16)} │ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
        ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │ ${evPct(b).toFixed(2).padStart(5)}`
      );
      for (const t of base) if (t.sym === sym && scoreV2(t) >= candScore) addB(totalB, t);
    }
    console.log('─'.repeat(96));
    console.log(
      ` ${'TOTAL'.padEnd(16)} │ ${String(totalB.n).padStart(4)} │ ${wr(totalB).toFixed(1).padStart(5)} │` +
      ` ${isWr(totalB).toFixed(1).padStart(6)} │ ${oosWr(totalB).toFixed(1).padStart(7)} │  ${stab(totalB)}  │ ${evPct(totalB).toFixed(2).padStart(5)}`
    );
  }

  // ─── TABLA 5: distribución rsiSlope3 y wickRatio (histogramas) ───────────

  console.log('\n' + '═'.repeat(96));
  console.log(' TABLA 5 — Distribución de rsiSlope3 (base score≥3)');
  console.log('─'.repeat(96));
  const slopeBands = [[-99,0],[0,1],[1,2],[2,3],[3,4],[4,5],[5,99]];
  for (const [lo, hi] of slopeBands) {
    const b = mkB();
    for (const t of base) if (t.rsiSlope3 > lo && t.rsiSlope3 <= hi) addB(b, t);
    if (b.n === 0) continue;
    const label = hi === 99 ? `slope > ${lo}` : `slope (${lo},${hi}]`;
    console.log(
      ` ${label.padEnd(20)} │ ${String(b.n).padStart(4)} │ WR ${wr(b).toFixed(1).padStart(5)}%  OOS ${oosWr(b).toFixed(1).padStart(5)}%  ${stab(b)}`
    );
  }

  console.log('\n' + '─'.repeat(96));
  console.log(' Distribución de wickRatio (base score≥3)');
  console.log('─'.repeat(96));
  const wickBands = [[0,0.10],[0.10,0.20],[0.20,0.35],[0.35,0.50],[0.50,1.0]];
  for (const [lo, hi] of wickBands) {
    const b = mkB();
    for (const t of base) if (t.wickRatio >= lo && t.wickRatio < hi) addB(b, t);
    if (b.n === 0) continue;
    console.log(
      ` wick [${lo.toFixed(2)},${hi.toFixed(2)})  │ ${String(b.n).padStart(4)} │ WR ${wr(b).toFixed(1).padStart(5)}%  OOS ${oosWr(b).toFixed(1).padStart(5)}%  ${stab(b)}`
    );
  }

  // ─── RESUMEN EJECUTIVO ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(96));
  console.log(' CONCLUSIÓN:');
  console.log('   Baseline M1B score≥3: N=882, OOS=80.0%');
  console.log('   → Ver qué combos de la Tabla 2 superan OOS≥82% con N≥200');
  console.log('   → Ver Tabla 4: si 1000PEPEUSDT/ATOMUSDT mejoran con score_v2');
  console.log('   → Si score_v2 ≥ 5 da OOS≥82% N≥300: ese es el Lupa M1B v2');
  console.log('═'.repeat(96) + '\n');
}

run().catch(console.error);
