/**
 * tests/test-profit/h31-m1b-long-and-score5.ts
 *
 * Tres objetivos:
 *
 * [A] Drop ≥5pp en backtesting
 *   Todos los tests previos (h24-h30) detectaban picos sin requerir caída mínima.
 *   Producción sí la requiere (prevRsi - currentRsi ≥ 5pp).
 *   Este test añade ese filtro para ver cuánto baja el N y si el OOS mejora
 *   (más selectivo = menos ruido = potencialmente mejor edge).
 *
 * [B] M1B LONG — validación simétrica
 *   M1B LONG se implementó por simetría conceptual: pico (40,48], rsi1h≥50,
 *   S1=BULL, barsSinceFlip≤5, Lupa v2 simétrica (rsi1h normalizado como 100-rsi1h).
 *   Nunca tuvo backtest propio. Esta tabla da los números reales.
 *   Hipótesis: si el failure swing es simétrico, esperamos OOS similar al SHORT.
 *   Excluidos: mismos candidatos que SHORT (PEPE, AAVE, FET) — a confirmar.
 *
 * [C] Score=5 recovery — M1B SHORT
 *   Con threshold=6 perdemos N≈328 trades de score=5 (OOS≈84% global).
 *   ¿Hay un sub-filtro dentro de score=5 que recupere los buenos?
 *   Candidatos: macdComboA=1, wickScore≥1, combinación ambos.
 *   Meta: OOS≥84% Stab ✓ con N≥100 → candidato para threshold condicional.
 *
 * DROP FILTER (igual a producción): prevRsi - rNext ≥ 5pp (SHORT) / rNext - prevRsi ≥ 5pp (LONG)
 *   En términos de indices: rsi15m[i] - rsi15m[i+1] ≥ 5 (SHORT)
 *
 * IS: 2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h31-m1b-long-and-score5.ts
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
const DROP_MIN = 5; // pp de confirmación — igual a producción

const M1B_EXCLUDED = new Set(['1000PEPEUSDT', 'AAVEUSDT', 'FETUSDT']);

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT',
];

// ─── Lupa M1B v2 — fórmula exacta de producción ───────────────────────────────

function lupaScore(
  rsi1h: number, dir: 'SHORT' | 'LONG',
  barsSinceFlip: number, m1Rsi: number,
  hInWindow: number, wickRatio: number,
  macdSlope4h: number, macdSlope1h: number,
): { score: number; rsi1hScore: number; flipScore: number; zoneScore: number; timingScore: number; wickScore: number; macdScore: number } {
  const rsi1hNorm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : 1;
  const flipScore = barsSinceFlip <= 2 ? 2 : 1;
  const zoneScore = dir === 'SHORT' ? (m1Rsi < 55 ? 1 : 0) : (m1Rsi > 45 ? 1 : 0); // LONG: pico en sub-banda más baja = >45? No: más extremo = <45 espejo de <55 SHORT → pico <45 (mirror: SHORT pico <55, LONG pico >45 ya que el rango es (40,48])
  // Corrección: LONG peakZone = rsiPeak < 45 (zona más baja/extrema del rango (40,48]) — mirror de SHORT < 55
  const peakZoneCorrect = dir === 'SHORT' ? m1Rsi < 55 : m1Rsi < 45;
  const timingScore = hInWindow <= 1 ? 1 : 0;
  const wickScore = wickRatio < 0.20 ? 2 : wickRatio < 0.35 ? 1 : 0;
  const macdScore = (macdSlope4h < 0 && macdSlope1h < 0) ? 1 : 0;
  const score = rsi1hScore + flipScore + (peakZoneCorrect ? 1 : 0) + timingScore + wickScore + macdScore;
  return { score, rsi1hScore, flipScore, zoneScore: peakZoneCorrect ? 1 : 0, timingScore, wickScore, macdScore };
}

// ─── Trade record ─────────────────────────────────────────────────────────────

interface TradeRec {
  ts: number; isOos: boolean; win: boolean; slPct: number;
  score: number;
  rsi1hScore: number; flipScore: number; zoneScore: number;
  timingScore: number; wickScore: number; macdScore: number;
  sym: string; dir: 'SHORT' | 'LONG';
  hadDrop5pp: boolean; // si tenía drop≥5pp desde el primer tick (para comparar)
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Bucket { n:number; wins:number; isN:number; isWins:number; oosN:number; oosWins:number; sumPnl:number; }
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

const HDR = ' Filtro                                              │    N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%  │ ΔIS→OOS';
const SEP = '─'.repeat(104);

function printRow(label: string, b: Bucket) {
  if (b.n === 0) { console.log(` ${label.padEnd(52)} │    0 │   —  │    —   │     —   │  —  │   —   │   —`); return; }
  const delta = oosWr(b) - isWr(b);
  console.log(
    ` ${label.padEnd(52)} │ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
    ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │` +
    ` ${evPct(b).toFixed(2).padStart(5)} │ ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`
  );
}

function printSymRow(sym: string, b: Bucket) {
  if (b.n === 0) { console.log(` ${sym.padEnd(16)} │    0 │   —   │    —   │     —   │  —  │   —`); return; }
  const delta = oosWr(b) - isWr(b);
  console.log(
    ` ${sym.padEnd(16)} │ ${String(b.n).padStart(4)} │ ${wr(b).toFixed(1).padStart(5)} │` +
    ` ${isWr(b).toFixed(1).padStart(6)} │ ${oosWr(b).toFixed(1).padStart(7)} │  ${stab(b)}  │ ${evPct(b).toFixed(2).padStart(5)}` +
    `  Δ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`
  );
}

// ─── Colector ─────────────────────────────────────────────────────────────────

async function collectSym(
  sym: string,
  bars4h: Candle[], bars1h: Candle[], bars15m: Candle[],
  dir: 'SHORT' | 'LONG',
  withDrop5: boolean,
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

    // Pico local en rango M1B según dirección
    const isLocalPeak = dir === 'SHORT'
      ? rNow >= 52 && rNow < 60 && rNow > rPrev && rNow > rNext
      : rNow > 40 && rNow <= 48 && rNow < rPrev && rNow < rNext;
    if (!isLocalPeak) continue;

    // Drop ≥5pp (igual a producción) — condicional
    const drop = dir === 'SHORT' ? rNow - rNext : rNext - rNow;
    const hasDrop5 = drop >= DROP_MIN;
    if (withDrop5 && !hasDrop5) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

    // Gates base según dirección
    const s1Ok = dir === 'SHORT' ? ctx4h.s1 === 'BEAR' : ctx4h.s1 === 'BULL';
    if (!s1Ok) continue;
    if (!freshGateOk(ts, map1h, dir)) continue;
    const rsi1hOk = dir === 'SHORT' ? ctx1h.rsi <= 50 : ctx1h.rsi >= 50;
    if (!rsi1hOk) continue;

    const rawSig = {
      ts, dir, m1Idx: i,
      m1Bar: bars15m[i], m1Rsi: rNow, ctx4h, ctx1h,
      c0Ok: true, h3Ok: true, rsiStrong: false, fgOk: true,
      hInWindow: hourIn4hWindow(ts), peakCount: 0, score: 0,
    };

    const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const ft = extractFeatures(rawSig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
    if (!ft) continue;
    if (ft.barsSinceFlip4h > 5) continue;

    const lupa = lupaScore(
      ctx1h.rsi, dir,
      ft.barsSinceFlip4h, rNow,
      hourIn4hWindow(ts), ft.wickRatio,
      ft.macdHistSlope4h, ft.macdHistSlope1h,
    );

    trades.push({
      ts, isOos: ts >= FROM_OOS,
      win: sim.result === 'TP',
      slPct: Math.max(sim.slDistPct, SL_FLOOR),
      score: lupa.score,
      rsi1hScore: lupa.rsi1hScore, flipScore: lupa.flipScore,
      zoneScore: lupa.zoneScore, timingScore: lupa.timingScore,
      wickScore: lupa.wickScore, macdScore: lupa.macdScore,
      sym, dir,
      hadDrop5pp: hasDrop5,
    });
  }
  return trades;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(104));
  console.log(' H31 — M1B LONG validation + Drop5pp impact + Score=5 recovery');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log('═'.repeat(104) + '\n');

  // Recolectamos SHORT (con drop5) y LONG (con drop5) por separado
  const shortTrades: TradeRec[] = [];
  const longTrades:  TradeRec[] = [];
  // También SHORT sin drop5 para comparar impacto
  const shortNoDrop: TradeRec[] = [];

  for (const sym of SYMBOLS) {
    const excluded = M1B_EXCLUDED.has(sym);
    process.stdout.write(`  ${sym.padEnd(16)} `);
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
    if (excluded) { console.log('excluido M1B'); continue; }

    const [sD, sND, lD] = await Promise.all([
      collectSym(sym, bars4h, bars1h, bars15m, 'SHORT', true),
      collectSym(sym, bars4h, bars1h, bars15m, 'SHORT', false),
      collectSym(sym, bars4h, bars1h, bars15m, 'LONG', true),
    ]);
    shortTrades.push(...sD);
    shortNoDrop.push(...sND);
    longTrades.push(...lD);
    const sOos = sD.filter(t => t.isOos);
    const lOos = lD.filter(t => t.isOos);
    console.log(
      `SHORT n=${sD.length}(oos=${sOos.length} WR=${sOos.length ? (sOos.filter(t=>t.win).length/sOos.length*100).toFixed(0) : '—'}%)` +
      `  LONG n=${lD.length}(oos=${lOos.length} WR=${lOos.length ? (lOos.filter(t=>t.win).length/lOos.length*100).toFixed(0) : '—'}%)`
    );
  }

  // ═══ PARTE A: Impacto del drop≥5pp en SHORT ════════════════════════════════

  console.log('\n' + '═'.repeat(104));
  console.log(' PARTE A — Impacto del drop≥5pp sobre M1B SHORT (fidelidad con producción)');
  console.log('═'.repeat(104));
  console.log(HDR); console.log(SEP);

  // Sin drop vs con drop, por threshold
  for (const [label, trades] of [
    ['SIN drop≥5pp (h30 referencia)', shortNoDrop],
    ['CON drop≥5pp (fiel a producción)', shortTrades],
  ] as const) {
    for (const th of [5, 6]) {
      const b = mkB();
      for (const t of trades) if (t.score >= th) addB(b, t);
      printRow(`${label} | score≥${th}`, b);
    }
    console.log(SEP);
  }

  // ═══ PARTE B: M1B LONG — validación ════════════════════════════════════════

  console.log('\n' + '═'.repeat(104));
  console.log(' PARTE B — M1B LONG — validación simétrica con drop≥5pp');
  console.log(' Hipótesis: si el failure swing es simétrico, OOS≈87% como SHORT');
  console.log('═'.repeat(104));
  console.log(HDR); console.log(SEP);

  for (let th = 3; th <= 8; th++) {
    const b = mkB();
    for (const t of longTrades) if (t.score >= th) addB(b, t);
    const label = `M1B LONG score≥${th}${th === 6 ? ' ← threshold SHORT' : ''}`;
    printRow(label, b);
  }
  console.log(SEP);

  // Breakdown por símbolo para threshold 6
  console.log('\n LONG — breakdown por símbolo (score≥6)');
  console.log('─'.repeat(104));
  console.log(' Símbolo          │   N  │  WR%  │ IS WR% │ OOS WR% │ Stab │  EV%');
  console.log('─'.repeat(104));
  const syms = [...new Set(longTrades.map(t => t.sym))].sort();
  const totalL = mkB();
  for (const sym of syms) {
    const b = mkB();
    for (const t of longTrades) if (t.sym === sym && t.score >= 6) addB(b, t);
    printSymRow(sym, b);
    for (const t of longTrades) if (t.sym === sym && t.score >= 6) addB(totalL, t);
  }
  console.log('─'.repeat(104));
  printSymRow('TOTAL', totalL);

  // Comparativa directa SHORT vs LONG al mismo threshold
  console.log('\n' + '═'.repeat(104));
  console.log(' PARTE B.2 — Comparativa SHORT vs LONG (score≥6, con drop≥5pp)');
  console.log('═'.repeat(104));
  console.log(HDR); console.log(SEP);
  { const b = mkB(); for (const t of shortTrades) if (t.score >= 6) addB(b, t); printRow('M1B SHORT score≥6 (validado h30)', b); }
  { const b = mkB(); for (const t of longTrades)  if (t.score >= 6) addB(b, t); printRow('M1B LONG  score≥6 (este test)', b); }
  console.log(SEP);

  // ═══ PARTE C: Score=5 recovery — M1B SHORT ═════════════════════════════════

  console.log('\n' + '═'.repeat(104));
  console.log(' PARTE C — Score=5 recovery en M1B SHORT (con drop≥5pp)');
  console.log(' Trades con score=5 exactamente (excluidos de score≥6): ¿hay sub-filtro que los recupere?');
  console.log('═'.repeat(104));
  console.log(HDR); console.log(SEP);

  const score5 = shortTrades.filter(t => t.score === 5);
  { const b = mkB(); for (const t of score5) addB(b, t); printRow('score=5 SIN sub-filtro (baseline)', b); }
  console.log(SEP);

  // Candidatos: macdComboA, wickScore, combinaciones
  { const b = mkB(); for (const t of score5) { if (t.macdScore === 1) addB(b, t); } printRow('score=5 + macdComboA=1', b); }
  { const b = mkB(); for (const t of score5) { if (t.macdScore === 0) addB(b, t); } printRow('score=5 + macdComboA=0 (sin macd)', b); }
  console.log(SEP);
  { const b = mkB(); for (const t of score5) { if (t.wickScore >= 1) addB(b, t); } printRow('score=5 + wick<0.35 (algún wick)', b); }
  { const b = mkB(); for (const t of score5) { if (t.wickScore === 2) addB(b, t); } printRow('score=5 + wick<0.20 (mecha muy chica)', b); }
  { const b = mkB(); for (const t of score5) { if (t.wickScore === 0) addB(b, t); } printRow('score=5 + wick≥0.35 (sin wick)', b); }
  console.log(SEP);
  { const b = mkB(); for (const t of score5) { if (t.macdScore === 1 && t.wickScore >= 1) addB(b, t); } printRow('score=5 + macd=1 + wick<0.35', b); }
  { const b = mkB(); for (const t of score5) { if (t.macdScore === 1 && t.wickScore === 2) addB(b, t); } printRow('score=5 + macd=1 + wick<0.20', b); }
  { const b = mkB(); for (const t of score5) { if (t.macdScore === 1 || t.wickScore >= 1) addB(b, t); } printRow('score=5 + (macd=1 OR wick<0.35)', b); }
  console.log(SEP);
  // Si macd ni wick: solo base (rsi1h + flip + zone + timing) llegó a 5
  { const b = mkB(); for (const t of score5) { if (t.macdScore === 0 && t.wickScore === 0) addB(b, t); } printRow('score=5 + macd=0 + wick=0 (puro base)', b); }
  console.log(SEP);

  // Breakdown por símbolo para score=5 + macdComboA=1 (candidato más potente)
  console.log('\n score=5 + macdComboA=1 — breakdown por símbolo');
  console.log('─'.repeat(104));
  const symsS = [...new Set(score5.map(t => t.sym))].sort();
  const totalS = mkB();
  for (const sym of symsS) {
    const b = mkB();
    for (const t of score5) if (t.sym === sym && t.macdScore === 1) addB(b, t);
    if (b.n === 0) continue;
    printSymRow(sym, b);
    for (const t of score5) if (t.sym === sym && t.macdScore === 1) addB(totalS, t);
  }
  console.log('─'.repeat(104));
  printSymRow('TOTAL score=5+macd=1', totalS);

  // ═══ RESUMEN EJECUTIVO ═════════════════════════════════════════════════════

  console.log('\n' + '═'.repeat(104));
  console.log(' RESUMEN EJECUTIVO:');
  console.log('');
  console.log(' [A] Drop≥5pp: ver cuánto baja el N y si el OOS mejora');
  console.log('     → Si OOS sube con drop: el filtro es real, producción es más selectiva (bueno)');
  console.log('     → Si OOS no cambia: el filtro es inocuo, solo baja N');
  console.log('');
  console.log(' [B] M1B LONG: comparar OOS vs SHORT al mismo threshold');
  console.log('     → Si OOS≥82% Stab ✓: simétrico, mantener threshold=6');
  console.log('     → Si OOS<78%: asimetría real — suspender M1B LONG hasta más datos');
  console.log('     → Ver breakdown símbolos: ¿hay excluidos adicionales para LONG?');
  console.log('');
  console.log(' [C] Score=5 recovery:');
  console.log('     → Si score=5+macd=1 → OOS≥84% Stab ✓ N≥80: candidato a threshold condicional');
  console.log('     → Si score=5+macd=1+wick≥1 → aún mejor con N razonable: regla de entrada');
  console.log('     → Si todo score=5 converge en OOS<82%: mantener threshold=6 sin excepción');
  console.log('═'.repeat(104) + '\n');
}

run().catch(console.error);
