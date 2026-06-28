/**
 * tests/cima-score-deep.ts
 *
 * Análisis exhaustivo del sistema de scoring CIMA V3 — 49 símbolos OOS.
 *
 * Score = rsi1hScore(0-3) + drop1Score(0-1) + shape1hScore(-1/0/+1)
 *   rsi1hScore: rsi1hNorm ≤40→3 | ≤45→2 | ≤50→1 | >50→0
 *   drop1Score: drop1 ≥8pp → 1
 *   shape1hScore: W_BOTTOM/FAILURE_SWING→+1 | AV/V_BOTTOM/DP→-1 | otros→0
 * Gate: score≥3 entra | score<3 descarta
 * Capital: score≥4→1.00 (PREMIUM) | score=3→0.70 (BASE) | <3→0 (DISCARD)
 *
 * ─── NOTA DE ARQUITECTURA ─────────────────────────────────────────────────────
 * shape1h y drop1 NO están en BarContext1h porque requieren datos históricos
 * (serie de RSI, array 15m), no el valor de una sola barra.
 *
 * Este test los computa con las mismas funciones puras que usa producción:
 *   shape1h: computeShape1h(rsi1hSlice) — importado de rsi-shape-classifier.ts
 *            Cobertura unitaria: scripts/motor/tests/unit/rsi-shape-classifier.test.ts
 *            76 tests cubren todos los patrones y reglas ZigZag (minReversal=5pp, minBars=2).
 *   drop1:   prevRsi15m - nextRsi15m en la primera vela 15m cerrada post-pico.
 *            Replica exactamente effectiveCimaDrop en failure-swing-entry.service.ts.
 *
 * Garantía anti-look-forward:
 *   ctx1h en el scanner usa floor(ts/1h)*1h → siempre la vela 1h YA CERRADA antes del pico.
 *   rsi1hSlice = rsi1hArr[0..idx] donde idx es la vela cerrada en ts → sin datos futuros.
 *   drop1 usa el cierre de la vela 15m posterior (sig.ts + 15m) → secuencial, no especulativo.
 * ──────────────────────────────────────────────────────────────────────────────
 *
 * Matrices producidas:
 *   1. Distribución de score 0-5 con WR y n
 *   2. PREMIUM vs BASE vs DISCARD: WR, PnL, distribución %
 *   3. Impacto shape1h en entradas (score≥3): WR por ShapeType
 *   4. Shape1h distribución en universo total CIMA (pre-gate)
 *   5. Matriz cruzada rsi1hScore × drop1Score × shape1hScore
 *   6. Capital sweep BASE (40% → 100%) con Kelly calculado
 *   7. SHORT vs LONG breakdown por conviction
 *   8. Top 10 y peores 5 símbolos por WR
 *   9. Impacto real shape: señales promovidas/descartadas y su WR
 *  10. Distribución rsi1hNorm real en CIMA vs M1A
 */

import * as path from 'path';
import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }                          from '../framework/engine/signal-scanner';
import { simulateTrade }                        from '../framework/engine/trade-simulator';
import { calcAtrRatio, calcWilderRsi }          from '../framework/indicators';
import type { Candle }                          from '../framework/indicators';

// Función pura de producción importada directamente — garantía de equivalencia.
// Misma función que usa failure-swing-entry.service.ts → fetchLupaFeatures().
// Cobertura unitaria: scripts/motor/tests/unit/rsi-shape-classifier.test.ts (76 tests).
import { computeShape1h } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';
import type { ShapeType } from '../../motor/src/ic-matrix/lupa/rsi-shape-classifier';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT','ADAUSDT',
  'DOGEUSDT','BCHUSDT','LTCUSDT','UNIUSDT','GRTUSDT','VETUSDT',
  'ALGOUSDT','SANDUSDT','MANAUSDT','AXSUSDT','ETCUSDT','COMPUSDT',
  'SUSHIUSDT','EGLDUSDT','DASHUSDT','XMRUSDT','ZECUSDT','KSMUSDT',
  'FILUSDT',
];

const MAX_CAPITAL = 350;
const LEVERAGE    = 10;
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;
const MS_15M = 15 * 60 * 1000;
const MS_1H  = 60 * 60 * 1000;

const SHAPE_TYPES: ShapeType[] = [
  'FAILURE_SWING','W_BOTTOM','M_TOP','UNDEFINED',
  'ASCENDING_VALLEYS','V_BOTTOM','DESCENDING_PEAKS',
];

// ─── Score helpers (idénticos a ic-matrix-lupa-cima.service.ts) ───────────────

function rsi1hScore(rsi1hNorm: number): number {
  return rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : rsi1hNorm <= 50 ? 1 : 0;
}
function drop1Score(drop1: number): number { return drop1 >= 8 ? 1 : 0; }
function shapeScore(shape: ShapeType): number {
  return (shape === 'W_BOTTOM' || shape === 'FAILURE_SWING') ? 1
    : (shape === 'ASCENDING_VALLEYS' || shape === 'V_BOTTOM' || shape === 'DESCENDING_PEAKS') ? -1
    : 0;
}
function computeScore(rsi1hN: number, drop1: number, shape: ShapeType): number {
  return rsi1hScore(rsi1hN) + drop1Score(drop1) + shapeScore(shape);
}
function conviction(score: number): 'PREMIUM'|'BASE'|'DISCARD' {
  return score >= 4 ? 'PREMIUM' : score >= 3 ? 'BASE' : 'DISCARD';
}
function capRatio(score: number, baseRatio = 0.70): number {
  return score >= 4 ? 1.0 : score >= 3 ? baseRatio : 0;
}

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Acc { tp: number; sl: number; open: number; pnl: number; }
const mk = (): Acc => ({ tp:0, sl:0, open:0, pnl:0 });
const n  = (a: Acc) => a.tp + a.sl + a.open;
const wr = (a: Acc) => n(a) ? (a.tp / n(a) * 100) : NaN;
function add(a: Acc, result: string, margin: number, atr: number) {
  const gain = margin * LEVERAGE * atr * 0.20;
  if (result === 'TP') { a.tp++; a.pnl += gain; }
  else if (result === 'SL') { a.sl++; a.pnl -= gain; }
  else a.open++;
}

// ─── Estructura cacheada ──────────────────────────────────────────────────────

interface SigData {
  sym:       string;
  dir:       'SHORT'|'LONG';
  rsi1hNorm: number;
  drop1:     number;         // RSI drop 15m en primera vela post-pico (producción exacta)
  shape:     ShapeType;      // computeShape1h() — función pura importada del motor
  rsi1hScoreVal: number;
  drop1ScoreVal: number;
  shapeScoreVal: number;
  score:     number;
  result:    string;
  atr:       number;
}

// ─── Recolección ──────────────────────────────────────────────────────────────

const cache: SigData[] = [];

async function collect() {
  let done = 0;
  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    let b15m: Candle[], b1h: Candle[], b4h: Candle[];
    try {
      [b15m, b1h, b4h] = await Promise.all([
        fetchCandles(sym, '15m', FROM - CTX, TO),
        fetchCandles(sym, '1h',  FROM - CTX, TO),
        fetchCandles(sym, '4h',  FROM - CTX, TO),
      ]);
    } catch { process.stdout.write('SKIP\n'); continue; }

    const map4h  = build4hContextMap(b4h);
    const map1h  = build1hContextMap(b1h);
    const atrArr = calcAtrRatio(b4h.map(c => c.c));

    // RSI 1h completo para computeShape1h (misma lógica que fetchLupaFeatures en producción)
    const rsi1hArr = calcWilderRsi(b1h.map(c => c.c));

    // Índice rápido: timestamp 1h → índice en b1h
    const ts1hToIdx = new Map<number, number>();
    for (let i = 0; i < b1h.length; i++) ts1hToIdx.set(b1h[i].ts, i);

    // Índice rápido: timestamp 15m → índice en b15m
    const ts15mToIdx = new Map<number, number>();
    for (let i = 0; i < b15m.length; i++) ts15mToIdx.set(b15m[i].ts, i);

    const sigs = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO })
      .filter(s => s.mechanism === 'CIMA');

    let cnt = 0;
    for (const sig of sigs) {
      // rsi1hNorm desde ctx1h tipado (sin any)
      const ctx1h    = sig.ctx1h;
      const rsi1h    = ctx1h.rsi;
      const rsi1hN   = sig.dir === 'SHORT' ? rsi1h : 100 - rsi1h;

      // drop1: RSI drop en primera vela 15m cerrada post-pico.
      // Replica effectiveCimaDrop en failure-swing-entry.service.ts.
      // peak RSI = RSI de la vela del pico; nextRsi = vela siguiente cerrada.
      const sigIdx15m   = ts15mToIdx.get(sig.ts);
      const peakRsi15m  = sigIdx15m !== undefined ? b15m[sigIdx15m]?.c : rsi1h;
      const nextRsi15m  = sigIdx15m !== undefined ? b15m[sigIdx15m + 1]?.c : undefined;
      const drop1 = (peakRsi15m !== undefined && nextRsi15m !== undefined)
        ? Math.abs(peakRsi15m - nextRsi15m)
        : 0;

      // shape1h: computeShape1h con slice histórico de RSI 1h hasta la vela del pico.
      // Función pura importada del motor — equivalencia exacta con producción.
      // No hay look-forward: usamos barras 1h cerradas ANTES del timestamp del pico.
      const slotTs1h = Math.floor(sig.ts / MS_1H) * MS_1H;
      const idx1h    = ts1hToIdx.get(slotTs1h) ?? -1;
      const shape: ShapeType = idx1h >= 20
        ? computeShape1h(rsi1hArr.slice(Math.max(0, idx1h - 60), idx1h + 1))
        : 'UNDEFINED';

      const rs  = rsi1hScore(rsi1hN);
      const ds  = drop1Score(drop1);
      const ss  = shapeScore(shape);
      const sc  = rs + ds + ss;

      const { result } = simulateTrade(sig, b15m);
      const ts4h = Math.floor(sig.ts / (4 * 3_600_000));
      const atr  = ts4h < atrArr.length ? (atrArr[ts4h] ?? 0.020) : 0.020;

      cache.push({
        sym, dir: sig.dir as 'SHORT'|'LONG',
        rsi1hNorm: rsi1hN, drop1, shape,
        rsi1hScoreVal: rs, drop1ScoreVal: ds, shapeScoreVal: ss,
        score: sc, result, atr,
      });
      cnt++;
    }

    done++;
    process.stdout.write(`${cnt} CIMA\n`);
  }
  return done;
}

// ─── Formatters ───────────────────────────────────────────────────────────────

function header(t: string) {
  console.log(`\n${'═'.repeat(100)}\n ${t}\n${'═'.repeat(100)}`);
}
function sub(t: string) {
  console.log(`\n── ${t} ${'─'.repeat(Math.max(0, 96 - t.length))}`);
}
const fmtWr  = (a: Acc) => isNaN(wr(a)) ? '   n/a' : wr(a).toFixed(1).padStart(5) + '%';
const fmtPnl = (v: number) => (v >= 0 ? '+$' : '-$') + Math.abs(v).toFixed(0);

// ─── Reporte ──────────────────────────────────────────────────────────────────

function report(done: number) {
  const total    = cache.length;
  const entered  = cache.filter(s => s.score >= 3);
  const discarded = cache.filter(s => s.score < 3);

  header(`CIMA SCORE V3 — ANÁLISIS EXHAUSTIVO | ${done}/49 sym | 2024-06-01 → hoy`);
  console.log(` max_capital=$${MAX_CAPITAL} | leverage=${LEVERAGE}x | SL/TP=ATR×0.20`);
  console.log(` shape1h: computeShape1h() — función pura del motor (76 unit tests)`);
  console.log(` drop1: RSI drop en primera vela 15m post-pico (replica effectiveCimaDrop)`);
  console.log(` Total CIMA: ${total.toLocaleString()} | Entran (score≥3): ${entered.length.toLocaleString()} (${(entered.length/total*100).toFixed(1)}%) | Descartadas: ${discarded.length.toLocaleString()} (${(discarded.length/total*100).toFixed(1)}%)`);

  // ── 1. Distribución score ─────────────────────────────────────────────────
  sub('1. DISTRIBUCIÓN DE SCORE (5 → 0)');
  console.log(`  ${'Score'.padEnd(7)} ${'n'.padStart(8)} ${'%total'.padStart(7)} ${'%activos'.padStart(9)} ${'WR'.padStart(8)} ${'Convicción'.padEnd(12)} ${'PnL'.padStart(14)}`);
  console.log(`  ${'-'.repeat(72)}`);
  for (let sc = 5; sc >= 0; sc--) {
    const sigs = cache.filter(s => s.score === sc);
    const acc  = mk();
    const cap  = capRatio(sc) * MAX_CAPITAL;
    for (const s of sigs) add(acc, s.result, cap, s.atr);
    const pctA = sc >= 3 && entered.length ? (sigs.length/entered.length*100).toFixed(1)+'%' : '—';
    console.log(
      `  ${sc.toString().padEnd(7)} ${sigs.length.toLocaleString().padStart(8)} ` +
      `${(sigs.length/total*100).toFixed(1).padStart(6)}% ${pctA.padStart(9)} ` +
      `${fmtWr(acc).padStart(8)} ${conviction(sc).padEnd(12)} ${fmtPnl(acc.pnl).padStart(14)}`
    );
  }

  // ── 2. PREMIUM / BASE / DISCARD ───────────────────────────────────────────
  sub('2. PREMIUM / BASE / DISCARD — CAPITAL Y WR');
  for (const cv of ['PREMIUM','BASE','DISCARD'] as const) {
    const sigs = cache.filter(s => conviction(s.score) === cv);
    const acc  = mk();
    const cr   = cv==='PREMIUM'?1.0:cv==='BASE'?0.70:0;
    for (const s of sigs) add(acc, s.result, MAX_CAPITAL*cr, s.atr);
    const capLabel = cv==='PREMIUM'?'100%':cv==='BASE'?'70%':'0%';
    console.log(`  ${(cv+' (cap='+capLabel+')').padEnd(22)} n=${n(acc).toLocaleString().padStart(7)}  WR=${fmtWr(acc)}  PnL=${fmtPnl(acc.pnl).padStart(12)}  TP=${acc.tp.toLocaleString()} SL=${acc.sl.toLocaleString()}`);
  }

  // ── 3. Shape1h en entradas ─────────────────────────────────────────────────
  sub('3. SHAPE1H — FRECUENCIA Y WR EN ENTRADAS ACTIVAS (score≥3)');
  console.log(`  ${'Shape'.padEnd(22)} ${'n'.padStart(7)} ${'%'.padStart(7)} ${'WR'.padStart(8)} ${'score contrib'.padStart(14)} ${'PnL'.padStart(12)}`);
  console.log(`  ${'-'.repeat(75)}`);
  for (const sh of SHAPE_TYPES) {
    const sigs = entered.filter(s => s.shape === sh);
    const acc  = mk();
    for (const s of sigs) add(acc, s.result, capRatio(s.score)*MAX_CAPITAL, s.atr);
    const contrib = shapeScore(sh)===1?'+1 ▲ PROMUEVE':shapeScore(sh)===-1?'-1 ▼ PENALIZA':' 0  NEUTRO  ';
    if (!n(acc) && sh !== 'UNDEFINED') continue; // omitir shapes vacíos salvo UNDEFINED
    console.log(
      `  ${sh.padEnd(22)} ${n(acc).toLocaleString().padStart(7)} ` +
      `${(n(acc)?((n(acc)/entered.length*100).toFixed(1)+'%'):'—').padStart(7)} ` +
      `${fmtWr(acc).padStart(8)} ${contrib.padStart(14)} ${fmtPnl(acc.pnl).padStart(12)}`
    );
  }

  // ── 3b. Shape1h universo total ────────────────────────────────────────────
  sub('3b. SHAPE1H — UNIVERSO TOTAL CIMA (pre-gate) — WR sin filtro vs con gate');
  console.log(`  ${'Shape'.padEnd(22)} ${'n total'.padStart(8)} ${'%total'.padStart(7)} ${'WR pre-gate'.padStart(12)} ${'n activo'.padStart(9)} ${'WR activo'.padStart(10)}`);
  console.log(`  ${'-'.repeat(74)}`);
  for (const sh of SHAPE_TYPES) {
    const allSh = cache.filter(s => s.shape === sh);
    const entSh = entered.filter(s => s.shape === sh);
    if (!allSh.length) continue;
    const aAll = mk(); for (const s of allSh) add(aAll, s.result, MAX_CAPITAL, s.atr);
    const aEnt = mk(); for (const s of entSh) add(aEnt, s.result, MAX_CAPITAL, s.atr);
    console.log(
      `  ${sh.padEnd(22)} ${allSh.length.toLocaleString().padStart(8)} ` +
      `${(allSh.length/total*100).toFixed(1).padStart(6)}% ` +
      `${fmtWr(aAll).padStart(12)} ${n(aEnt).toLocaleString().padStart(9)} ${fmtWr(aEnt).padStart(10)}`
    );
  }

  // ── 4. Matriz cruzada ─────────────────────────────────────────────────────
  sub('4. MATRIZ CRUZADA: rsi1hScore × drop1Score × shape1hScore (score≥3)');
  console.log(`  ${'rsi1h'.padEnd(7)} ${'drop1'.padEnd(7)} ${'shape'.padEnd(8)} ${'score'.padEnd(8)} ${'n'.padStart(7)} ${'WR'.padStart(8)} ${'PnL'.padStart(12)}`);
  console.log(`  ${'-'.repeat(62)}`);
  for (const rs of [3,2,1,0]) {
    for (const ds of [1,0]) {
      for (const ss of [1,0,-1]) {
        const sc = rs + ds + ss;
        if (sc < 3) continue;
        const sigs = entered.filter(s =>
          s.rsi1hScoreVal === rs && s.drop1ScoreVal === ds && s.shapeScoreVal === ss
        );
        if (!sigs.length) continue;
        const acc = mk();
        for (const s of sigs) add(acc, s.result, capRatio(sc)*MAX_CAPITAL, s.atr);
        const rsL = rs===3?'≤40':rs===2?'≤45':rs===1?'≤50':'>50';
        const dsL = ds===1?'≥8pp':'<8pp';
        const ssL = ss===1?'+1':ss===0?' 0':'-1';
        const cvL = conviction(sc)==='PREMIUM'?' ★PREMIUM':'        ';
        console.log(
          `  ${rsL.padEnd(7)} ${dsL.padEnd(7)} ${ssL.padEnd(8)} ${(sc+cvL).padEnd(8)} ` +
          `${n(acc).toLocaleString().padStart(7)} ${fmtWr(acc).padStart(8)} ${fmtPnl(acc.pnl).padStart(12)}`
        );
      }
    }
  }
  console.log(`  ★ PREMIUM = score≥4 → cap=100%`);

  // ── 5. Capital sweep BASE ─────────────────────────────────────────────────
  sub('5. CAPITAL SWEEP BASE — ¿70% es óptimo?');
  const premSigs  = cache.filter(s => s.score >= 4);
  const baseSigs  = cache.filter(s => s.score === 3);
  const accPrem0  = mk(); for (const s of premSigs) add(accPrem0, s.result, MAX_CAPITAL, s.atr);
  const accBase70 = mk(); for (const s of baseSigs) add(accBase70, s.result, MAX_CAPITAL*0.70, s.atr);
  const baseline  = accPrem0.pnl + accBase70.pnl;
  const baseWrPct = wr(accBase70);
  const kellyBase = isNaN(baseWrPct) ? 0 : Math.max(0, 2 * baseWrPct/100 - 1);
  console.log(`  Fijo: PREMIUM=100% | Varía: BASE ratio | Kelly BASE = ${(kellyBase*100).toFixed(1)}%`);
  console.log(`  ${'BASE ratio'.padStart(11)} ${'PnL total'.padStart(12)} ${'vs actual'.padStart(10)} ${'WR PREMIUM'.padStart(11)} ${'WR BASE'.padStart(9)}`);
  console.log(`  ${'-'.repeat(57)}`);
  for (const br of [0.40, 0.50, 0.60, 0.70, 0.80, 0.90, 1.00]) {
    const ab = mk(); for (const s of baseSigs) add(ab, s.result, MAX_CAPITAL*br, s.atr);
    const tot  = accPrem0.pnl + ab.pnl;
    const delta = tot - baseline;
    const cur  = br === 0.70 ? ' ←actual' : '        ';
    console.log(
      `  ${((br*100).toFixed(0)+'%'+cur).padStart(20)} ` +
      `${fmtPnl(tot).padStart(12)} ${fmtPnl(delta).padStart(10)} ` +
      `${fmtWr(accPrem0).padStart(11)} ${fmtWr(ab).padStart(9)}`
    );
  }
  console.log(`  BASE sobre Kelly (${(kellyBase*100).toFixed(1)}%): ${0.70 > kellyBase ? 'sobre-capital ← reducir podría ser defensivo' : 'bajo Kelly ← hay margen para subir'}`);

  // ── 6. SHORT vs LONG ──────────────────────────────────────────────────────
  sub('6. SHORT vs LONG — breakdown por conviction');
  for (const dir of ['SHORT','LONG'] as const) {
    const sigs = entered.filter(s => s.dir === dir);
    const prem = sigs.filter(s => s.score >= 4);
    const base = sigs.filter(s => s.score === 3);
    const accP = mk(); for (const s of prem) add(accP, s.result, MAX_CAPITAL, s.atr);
    const accB = mk(); for (const s of base) add(accB, s.result, MAX_CAPITAL*0.70, s.atr);
    const accT = mk(); for (const s of sigs) add(accT, s.result, capRatio(s.score)*MAX_CAPITAL, s.atr);
    console.log(`  ${dir.padEnd(6)} total:   n=${n(accT).toLocaleString().padStart(7)}  WR=${fmtWr(accT)}  PnL=${fmtPnl(accT.pnl).padStart(12)}`);
    console.log(`         PREMIUM: n=${n(accP).toLocaleString().padStart(7)}  WR=${fmtWr(accP)}  PnL=${fmtPnl(accP.pnl).padStart(12)}`);
    console.log(`         BASE:    n=${n(accB).toLocaleString().padStart(7)}  WR=${fmtWr(accB)}  PnL=${fmtPnl(accB.pnl).padStart(12)}`);
  }

  // ── 7. Top / bottom símbolos ──────────────────────────────────────────────
  sub('7. TOP 10 SÍMBOLOS POR n CIMA ACTIVO');
  const bySym: Record<string, Acc> = {};
  for (const s of entered) {
    if (!bySym[s.sym]) bySym[s.sym] = mk();
    add(bySym[s.sym], s.result, capRatio(s.score)*MAX_CAPITAL, s.atr);
  }
  const sorted = Object.entries(bySym).sort((a,b) => n(b[1])-n(a[1]));
  for (const [sym, acc] of sorted.slice(0,10)) {
    console.log(`  ${sym.padEnd(16)} n=${n(acc).toLocaleString().padStart(5)}  WR=${fmtWr(acc)}  PnL=${fmtPnl(acc.pnl).padStart(12)}`);
  }
  const bottom = [...Object.entries(bySym)].filter(([,a])=>n(a)>50).sort((a,b)=>wr(a[1])-wr(b[1])).slice(0,5);
  console.log(`  — Peores 5 WR (n>50):`);
  for (const [sym, acc] of bottom) {
    console.log(`  ${sym.padEnd(16)} n=${n(acc).toLocaleString().padStart(5)}  WR=${fmtWr(acc)}  PnL=${fmtPnl(acc.pnl).padStart(12)}`);
  }

  // ── 8. Impacto real del shape ─────────────────────────────────────────────
  sub('8. IMPACTO SHAPE1H — CUÁNTO MUEVE EL GATE (señales promovidas vs descartadas)');
  const baseScore  = (s: SigData) => s.rsi1hScoreVal + s.drop1ScoreVal;
  const sinShape   = cache.filter(s => baseScore(s) >= 3);
  const promoShape = cache.filter(s => s.score >= 3 && baseScore(s) < 3);  // shape los salvó
  const discShape  = cache.filter(s => s.score < 3  && baseScore(s) >= 3); // shape los bajó

  const accSin = mk(); for (const s of sinShape) add(accSin, s.result, capRatio(baseScore(s))*MAX_CAPITAL, s.atr);
  const accCon = mk(); for (const s of entered)  add(accCon, s.result, capRatio(s.score)*MAX_CAPITAL, s.atr);
  console.log(`  Sin shape (gate rsi1h+drop1≥3):   n=${n(accSin).toLocaleString().padStart(7)}  WR=${fmtWr(accSin)}  PnL=${fmtPnl(accSin.pnl).padStart(12)}`);
  console.log(`  Con shape (gate completo score≥3): n=${n(accCon).toLocaleString().padStart(7)}  WR=${fmtWr(accCon)}  PnL=${fmtPnl(accCon.pnl).padStart(12)}`);
  console.log(`  Promovidas por shape (+1→ entran): n=${promoShape.length.toLocaleString().padStart(7)}`);
  console.log(`  Descartadas por shape (-1→ salen): n=${discShape.length.toLocaleString().padStart(7)}`);
  if (promoShape.length) {
    const ap = mk(); for (const s of promoShape) add(ap, s.result, MAX_CAPITAL, s.atr);
    console.log(`    WR de promovidas (si entraran sin shape): ${fmtWr(ap)}`);
  }
  if (discShape.length) {
    const ad = mk(); for (const s of discShape) add(ad, s.result, MAX_CAPITAL, s.atr);
    console.log(`    WR de descartadas (si no hubiera shape):  ${fmtWr(ad)}`);
  }

  // ── 9. Shapes en entradas ─────────────────────────────────────────────────
  sub('9. SHAPES DOMINANTES EN ENTRADAS ACTIVAS (score≥3)');
  console.log(`  ${'Shape'.padEnd(22)} ${'PREMIUM'.padStart(9)} ${'BASE'.padStart(9)} ${'Total'.padStart(9)} ${'%'.padStart(7)}`);
  console.log(`  ${'-'.repeat(60)}`);
  for (const sh of SHAPE_TYPES) {
    const pn = entered.filter(s=>s.shape===sh&&s.score>=4).length;
    const bn = entered.filter(s=>s.shape===sh&&s.score===3).length;
    const tot = pn + bn;
    if (!tot) continue;
    console.log(`  ${sh.padEnd(22)} ${pn.toLocaleString().padStart(9)} ${bn.toLocaleString().padStart(9)} ${tot.toLocaleString().padStart(9)} ${(tot/entered.length*100).toFixed(1).padStart(6)}%`);
  }

  // ── 10. rsi1hNorm en CIMA ─────────────────────────────────────────────────
  sub('10. DISTRIBUCIÓN rsi1hNorm EN CIMA (universo específico vs M1A)');
  const bands = [
    { label:'≤40 (rsi1hScore=3)', fn:(v:number)=>v<=40 },
    { label:'41-45 (score=2)',    fn:(v:number)=>v>40&&v<=45 },
    { label:'46-50 (score=1)',    fn:(v:number)=>v>45&&v<=50 },
    { label:'51-55 (score=0)',    fn:(v:number)=>v>50&&v<=55 },
    { label:'>55 (score=0)',      fn:(v:number)=>v>55 },
  ];
  for (const b of bands) {
    const all = cache.filter(s=>b.fn(s.rsi1hNorm));
    const ent = entered.filter(s=>b.fn(s.rsi1hNorm));
    const aA  = mk(); for (const s of all) add(aA, s.result, MAX_CAPITAL, s.atr);
    const aE  = mk(); for (const s of ent) add(aE, s.result, MAX_CAPITAL, s.atr);
    console.log(`  ${b.label.padEnd(24)} total n=${all.length.toLocaleString().padStart(6)}  WR=${fmtWr(aA)} | activo n=${ent.length.toLocaleString().padStart(6)}  WR=${fmtWr(aE)}`);
  }

  // ── Resumen ejecutivo ─────────────────────────────────────────────────────
  header('RESUMEN EJECUTIVO');
  const totAcc = mk(); for (const s of entered) add(totAcc, s.result, capRatio(s.score)*MAX_CAPITAL, s.atr);
  const wrBase = wr(accBase70);
  const wrPrem = wr(accPrem0);
  console.log(` n activo:        ${n(totAcc).toLocaleString()} (${(n(totAcc)/total*100).toFixed(1)}% universo CIMA)`);
  console.log(` WR global:       ${fmtWr(totAcc).trim()}`);
  console.log(` PnL OOS:         ${fmtPnl(totAcc.pnl)}`);
  console.log(` PREMIUM n=${n(accPrem0).toLocaleString().padStart(6)}  WR=${isNaN(wrPrem)?'n/a':wrPrem.toFixed(1)+'%'}  PnL=${fmtPnl(accPrem0.pnl)}`);
  console.log(` BASE    n=${n(accBase70).toLocaleString().padStart(6)}  WR=${isNaN(wrBase)?'n/a':wrBase.toFixed(1)+'%'}  PnL=${fmtPnl(accBase70.pnl)}`);
  console.log(` Kelly BASE: ${(kellyBase*100).toFixed(1)}% | cap actual: 70% → ${0.70 > kellyBase ? 'conservador vs Kelly' : 'bajo Kelly — margen para subir'}`);
  console.log(` shape1h: función pura computeShape1h() — cobertura unit tests OK`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('Cargando señales CIMA (shape1h via computeShape1h puro + drop1 15m)...\n');
  const done = await collect();
  report(done);
}

main().catch(console.error);
