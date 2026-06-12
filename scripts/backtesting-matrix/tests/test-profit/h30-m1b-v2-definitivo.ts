/**
 * tests/test-profit/h30-m1b-v2-definitivo.ts
 *
 * Validación definitiva del Lupa M1B v2 tal como está en producción.
 *
 * PROBLEMA DETECTADO (auditoría post-h29):
 *   h29 calibró threshold=5 sobre scoreV2 con escala máxima 13
 *   (base 0-7 + wick 0-2 + slope 0-2 + macd 0-1 + rsi4h 0-1).
 *   Producción implementó una fórmula distinta (escala 0-10, sin slope, sin rsi4h).
 *   El threshold=5 sobre escala 10 NO es equivalente al threshold=5 sobre escala 13.
 *
 * FÓRMULA EXACTA DE PRODUCCIÓN (IcMatrixLupaMBService):
 *   rsi1h sub-rango    (≤50 garantizado por gate):
 *     ≤40 → +3  |  ≤45 → +2  |  ≤50 → +1
 *   barsSinceFlip4h   (≤5 garantizado por gate):
 *     ≤2 → +2   |  ≤5 → +1
 *   peakZone:  m1Rsi < 55 → +1
 *   timing:    hInWindow ≤ 1 → +1
 *   wick:      < 0.20 → +2  |  < 0.35 → +1
 *   macd:      slope4h<0 AND slope1h<0 → +1
 *   ──────────────────────────────────────
 *   Máximo: 3+2+1+1+2+1 = 10
 *
 * OBJETIVOS:
 *   1. Tabla completa por threshold (≥2..≥9): N, IS WR, OOS WR, Stab, EV
 *   2. Breakdown por símbolo para el threshold candidato
 *   3. Comparativa: con/sin wick, con/sin macd → saber cuánto aporta cada uno
 *   4. Sizing: ¿score 5-6 → 0.5 / 7-8 → 0.75 / ≥9 → 1.0 tiene sentido en datos?
 *
 * BASE FIJA (validada h24-h26):
 *   M1B SHORT: pico [52,60) + S1=BEAR + FreshGate + rsi1h≤50 + barsSinceFlip≤5
 *   Excluido: 1000PEPEUSDT (OOS=60% en todos los thresholds, validado h28-h29)
 *
 * NOTA: Solo SHORT. LONG no tiene backtesting propio todavía.
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h30-m1b-v2-definitivo.ts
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

// Excluido por OOS=60% en todos los thresholds M1B (validado h28-h29)
const M1B_EXCLUDED = new Set(['1000PEPEUSDT']);

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
  // Expansión Jun 2026
  'FETUSDT','AAVEUSDT','CRVUSDT',
];

// ─── Fórmula exacta de producción ─────────────────────────────────────────────

function lupaM1Bv2(
  rsi1h: number,
  barsSinceFlip: number,
  m1Rsi: number,
  hInWindow: number,
  wickRatio: number,
  macdHistSlope4h: number,
  macdHistSlope1h: number,
): number {
  // rsi1h sub-rango (≤50 garantizado)
  let s = rsi1h <= 40 ? 3 : rsi1h <= 45 ? 2 : 1;
  // flip (≤5 garantizado)
  s += barsSinceFlip <= 2 ? 2 : 1;
  // zona del pico
  if (m1Rsi < 55) s += 1;
  // timing
  if (hInWindow <= 1) s += 1;
  // wick
  if (wickRatio < 0.20)      s += 2;
  else if (wickRatio < 0.35) s += 1;
  // macd combo A
  if (macdHistSlope4h < 0 && macdHistSlope1h < 0) s += 1;
  return s;
}

// ─── Trade record ─────────────────────────────────────────────────────────────

interface TradeRec {
  ts: number;
  isOos: boolean;
  win: boolean;
  slPct: number;
  score: number;
  // componentes individuales para análisis de contribución
  rsi1hScore: number;
  flipScore: number;
  zoneScore: number;
  timingScore: number;
  wickScore: number;
  macdScore: number;
  // para breakdown por símbolo
  sym: string;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Bucket { n: number; wins: number; isN: number; isWins: number; oosN: number; oosWins: number; sumPnl: number; }
const mkB = (): Bucket => ({ n:0,wins:0,isN:0,isWins:0,oosN:0,oosWins:0,sumPnl:0 });
function addB(b: Bucket, t: TradeRec) {
  b.n++; if (t.win) b.wins++;
  b.sumPnl += t.win ? t.slPct : -t.slPct;
  if (!t.isOos) { b.isN++; if (t.win) b.isWins++; }
  else          { b.oosN++; if (t.win) b.oosWins++; }
}
const wr    = (b: Bucket) => b.n    > 0 ? b.wins    / b.n    * 100 : 0;
const isWr  = (b: Bucket) => b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0;
const oosWr = (b: Bucket) => b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0;
const evPct = (b: Bucket) => b.n    > 0 ? b.sumPnl  / b.n         : 0;
const stab  = (b: Bucket) => Math.abs(isWr(b)-oosWr(b)) < 5 ? '✓' : Math.abs(isWr(b)-oosWr(b)) < 10 ? '~' : '✗';

function printRow(label: string, b: Bucket) {
  if (b.n === 0) { console.log(` ${label.padEnd(45)} │    0 │   —  │    —   │     —   │  —  │   —`); return; }
  const delta = oosWr(b) - isWr(b);
  console.log(
    ` ${label.padEnd(45)} │ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
    ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │` +
    ` ${evPct(b).toFixed(2).padStart(5)} │ ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`
  );
}

const HDR = ' Filtro                                        │    N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%  │ ΔIS→OOS';
const SEP = '─'.repeat(98);

// ─── Colector por símbolo ─────────────────────────────────────────────────────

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
  const limit = bars15m.length - 192 - 2;

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const ts = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    // M1B SHORT: pico local [52,60)
    if (!(rNow >= 52 && rNow < 60 && rNow > rPrev && rNow > rNext)) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    // Gates base M1B (mismos que producción)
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

    // Gate barsSinceFlip≤5 (igual que producción)
    if (ft.barsSinceFlip4h > 5) continue;

    const hInWin = hourIn4hWindow(ts);

    // Componentes individuales para análisis
    const rsi1h = ctx1h.rsi;
    const rsi1hScore = rsi1h <= 40 ? 3 : rsi1h <= 45 ? 2 : 1;
    const flipScore = ft.barsSinceFlip4h <= 2 ? 2 : 1;
    const zoneScore = rNow < 55 ? 1 : 0;
    const timingScore = hInWin <= 1 ? 1 : 0;
    const wickScore = ft.wickRatio < 0.20 ? 2 : ft.wickRatio < 0.35 ? 1 : 0;
    const macdScore = (ft.macdHistSlope4h < 0 && ft.macdHistSlope1h < 0) ? 1 : 0;

    const score = rsi1hScore + flipScore + zoneScore + timingScore + wickScore + macdScore;

    trades.push({
      ts, isOos: ts >= FROM_OOS,
      win: sim.result === 'TP',
      slPct: Math.max(sim.slDistPct, SL_FLOOR),
      score,
      rsi1hScore, flipScore, zoneScore, timingScore, wickScore, macdScore,
      sym,
    });
  }

  return trades;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(98));
  console.log(' H30 — Lupa M1B v2 DEFINITIVO — Fórmula exacta de producción');
  console.log(' Escala 0-10: rsi1h(1-3) + flip(1-2) + zone(0-1) + timing(0-1) + wick(0-2) + macd(0-1)');
  console.log(' BASE: [52,60) SHORT + BEAR + FG + rsi1h≤50 + flip≤5. Excluido: 1000PEPEUSDT');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log('═'.repeat(98) + '\n');

  const allTrades: TradeRec[] = [];

  for (const sym of SYMBOLS) {
    const excluded = M1B_EXCLUDED.has(sym);
    process.stdout.write(`  ${sym.padEnd(16)} `);
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
    if (excluded) { console.log('EXCLUIDO (1000PEPEUSDT)'); continue; }
    const trades  = await collectSym(sym, bars4h, bars1h, bars15m);
    allTrades.push(...trades);
    const oos = trades.filter(t => t.isOos);
    const oosW = oos.filter(t => t.win).length;
    console.log(`n=${trades.length}  OOS=${oos.length} WR=${oos.length > 0 ? (oosW/oos.length*100).toFixed(1) : '—'}%`);
  }

  console.log(`\n  Total recolectado: N=${allTrades.length}  IS=${allTrades.filter(t=>!t.isOos).length}  OOS=${allTrades.filter(t=>t.isOos).length}\n`);

  // ─── TABLA 1: Por threshold — calibración definitiva ──────────────────────

  console.log('═'.repeat(98));
  console.log(' TABLA 1 — Calibración por threshold (escala 0-10)');
  console.log(' ← Esta es la tabla definitiva para elegir el threshold de producción');
  console.log('═'.repeat(98));
  console.log(HDR); console.log(SEP);

  for (let minS = 2; minS <= 9; minS++) {
    const b = mkB();
    for (const t of allTrades) if (t.score >= minS) addB(b, t);
    const label = `score ≥ ${minS}${minS === 5 ? ' ← PRODUCCIÓN ACTUAL' : ''}`;
    printRow(label, b);
  }
  console.log(SEP);

  // ─── TABLA 2: Contribución de cada componente ─────────────────────────────

  console.log('\n' + '═'.repeat(98));
  console.log(' TABLA 2 — Contribución individual de wick y macd (base sin ellos)');
  console.log(' ← Valida si wick/macd realmente aportan OOS o son ruido en la fórmula');
  console.log('═'.repeat(98));
  console.log(HDR); console.log(SEP);

  // base sin wick ni macd = rsi1h + flip + zone + timing (h28 base)
  { const b = mkB(); for (const t of allTrades) { const s = t.rsi1hScore + t.flipScore + t.zoneScore + t.timingScore; if (s >= 3) addB(b, t); } printRow('Base sin wick/macd: score_base≥3 (h28 ref)', b); }
  { const b = mkB(); for (const t of allTrades) { const s = t.rsi1hScore + t.flipScore + t.zoneScore + t.timingScore; if (s >= 4) addB(b, t); } printRow('Base sin wick/macd: score_base≥4', b); }
  console.log(SEP);
  // con wick solamente
  { const b = mkB(); for (const t of allTrades) { const s = t.rsi1hScore + t.flipScore + t.zoneScore + t.timingScore + t.wickScore; if (s >= 4) addB(b, t); } printRow('Base + wick: score≥4', b); }
  { const b = mkB(); for (const t of allTrades) { const s = t.rsi1hScore + t.flipScore + t.zoneScore + t.timingScore + t.wickScore; if (s >= 5) addB(b, t); } printRow('Base + wick: score≥5', b); }
  console.log(SEP);
  // con macd solamente
  { const b = mkB(); for (const t of allTrades) { const s = t.rsi1hScore + t.flipScore + t.zoneScore + t.timingScore + t.macdScore; if (s >= 4) addB(b, t); } printRow('Base + macd: score≥4', b); }
  { const b = mkB(); for (const t of allTrades) { const s = t.rsi1hScore + t.flipScore + t.zoneScore + t.timingScore + t.macdScore; if (s >= 5) addB(b, t); } printRow('Base + macd: score≥5', b); }
  console.log(SEP);
  // fórmula completa v2
  { const b = mkB(); for (const t of allTrades) if (t.score >= 5) addB(b, t); printRow('v2 completo (prod): score≥5 ← ACTUAL', b); }
  { const b = mkB(); for (const t of allTrades) if (t.score >= 6) addB(b, t); printRow('v2 completo (prod): score≥6', b); }
  console.log(SEP);

  // ─── TABLA 3: Sizing — ¿los tiers tienen edge diferenciado? ──────────────

  console.log('\n' + '═'.repeat(98));
  console.log(' TABLA 3 — Sizing tiers (score ≥5): ¿5-6 vs 7-8 vs ≥9 tienen WR distinto?');
  console.log(' ← Valida si el sizing proporcional tiene base empírica');
  console.log('═'.repeat(98));
  console.log(HDR); console.log(SEP);

  { const b = mkB(); for (const t of allTrades) if (t.score >= 5 && t.score <= 6) addB(b, t); printRow('score 5-6 → capitalRatio 0.50 (conservador)', b); }
  { const b = mkB(); for (const t of allTrades) if (t.score >= 7 && t.score <= 8) addB(b, t); printRow('score 7-8 → capitalRatio 0.75 (moderado)', b); }
  { const b = mkB(); for (const t of allTrades) if (t.score >= 9) addB(b, t); printRow('score ≥9  → capitalRatio 1.00 (máximo)', b); }
  console.log(SEP);

  // ─── TABLA 4: Breakdown por símbolo — threshold candidato ────────────────

  const bestThreshold = 5; // candidato — ajustar según Tabla 1

  console.log('\n' + '═'.repeat(98));
  console.log(` TABLA 4 — Breakdown por símbolo (score≥${bestThreshold})`);
  console.log(' ← Ver qué símbolos tienen OOS débil → candidatos a exclusión adicional');
  console.log('═'.repeat(98));
  console.log(' Símbolo          │   N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%');
  console.log('─'.repeat(98));

  const syms = [...new Set(allTrades.map(t => t.sym))].sort();
  const totalB = mkB();
  for (const sym of syms) {
    const b = mkB();
    for (const t of allTrades) if (t.sym === sym && t.score >= bestThreshold) addB(b, t);
    if (b.n === 0) {
      console.log(` ${sym.padEnd(16)} │    0 │   —   │    —   │     —   │  —  │   —`);
      continue;
    }
    const delta = oosWr(b) - isWr(b);
    console.log(
      ` ${sym.padEnd(16)} │ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │ ${evPct(b).toFixed(2).padStart(5)}`
    );
    for (const t of allTrades) if (t.sym === sym && t.score >= bestThreshold) addB(totalB, t);
  }
  console.log('─'.repeat(98));
  const deltaTotal = oosWr(totalB) - isWr(totalB);
  console.log(
    ` ${'TOTAL (sin PEPE)'.padEnd(16)} │ ${String(totalB.n).padStart(4)} │ ${wr(totalB).toFixed(1).padStart(5)} │` +
    ` ${isWr(totalB).toFixed(1).padStart(6)} │ ${oosWr(totalB).toFixed(1).padStart(7)} │  ${stab(totalB)}  │ ${evPct(totalB).toFixed(2).padStart(5)}` +
    `  Δ=${deltaTotal >= 0 ? '+' : ''}${deltaTotal.toFixed(1)}pp`
  );

  // ─── TABLA 5: también con threshold 6 para ver si hay símbolo problemático ─

  const b6 = mkB();
  console.log('\n' + '─'.repeat(98));
  console.log(' Misma tabla con score≥6 para comparar');
  console.log('─'.repeat(98));
  console.log(' Símbolo          │   N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%');
  console.log('─'.repeat(98));
  for (const sym of syms) {
    const b = mkB();
    for (const t of allTrades) if (t.sym === sym && t.score >= 6) addB(b, t);
    if (b.n === 0) {
      console.log(` ${sym.padEnd(16)} │    0 │   —   │    —   │     —   │  —  │   —`);
      continue;
    }
    const delta = oosWr(b) - isWr(b);
    console.log(
      ` ${sym.padEnd(16)} │ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
      ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │ ${evPct(b).toFixed(2).padStart(5)}`
    );
    for (const t of allTrades) if (t.sym === sym && t.score >= 6) addB(b6, t);
  }
  console.log('─'.repeat(98));
  const delta6 = oosWr(b6) - isWr(b6);
  console.log(
    ` ${'TOTAL (sin PEPE)'.padEnd(16)} │ ${String(b6.n).padStart(4)} │ ${wr(b6).toFixed(1).padStart(5)} │` +
    ` ${isWr(b6).toFixed(1).padStart(6)} │ ${oosWr(b6).toFixed(1).padStart(7)} │  ${stab(b6)}  │ ${evPct(b6).toFixed(2).padStart(5)}` +
    `  Δ=${delta6 >= 0 ? '+' : ''}${delta6.toFixed(1)}pp`
  );

  // ─── RESUMEN EJECUTIVO ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(98));
  console.log(' RESUMEN EJECUTIVO:');
  console.log('   Ver Tabla 1 → elegir threshold con OOS≥83%, Stab ✓, N≥200');
  console.log('   Ver Tabla 2 → confirmar que wick y macd aportan (OOS sube respecto a base)');
  console.log('   Ver Tabla 3 → confirmar que score 7-8 y ≥9 tienen OOS > score 5-6');
  console.log('   Ver Tabla 4 → identificar símbolos con OOS<70% para exclusión adicional');
  console.log('   Decisión: si threshold correcto ≠ 5, actualizar producción + documentar');
  console.log('═'.repeat(98) + '\n');
}

run().catch(console.error);
