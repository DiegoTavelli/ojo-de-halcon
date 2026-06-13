/**
 * h32-modelo-final-breakdown.ts
 *
 * Breakdown por símbolo del modelo M1B definitivo (post h31).
 * Modelo exacto a producción:
 *   - drop≥5pp obligatorio
 *   - score≥6 → capitalRatio=0.75
 *   - score=5 + macdComboA=1 → capitalRatio=0.50 (recovery rule)
 *   - Excluidos: 1000PEPEUSDT, AAVEUSDT, FETUSDT
 *
 * Tablas:
 *   1. SHORT — breakdown por símbolo (con N recovery vs N principal)
 *   2. LONG  — breakdown por símbolo
 *   3. Combinado SHORT+LONG por símbolo
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap, lookup4h, lookup1h } from '../../framework/data/context-builder';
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
const DROP_MIN = 5;

const M1B_EXCLUDED = new Set(['1000PEPEUSDT', 'AAVEUSDT', 'FETUSDT']);

const SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT','FETUSDT','AAVEUSDT','CRVUSDT',
];

// ─── Lupa M1B — fórmula exacta de producción ─────────────────────────────────

function lupaEval(
  rsi1h: number, dir: 'SHORT' | 'LONG',
  barsSinceFlip: number, m1Rsi: number,
  hInWindow: number, wickRatio: number,
  macdSlope4h: number, macdSlope1h: number,
): { score: number; enterOnM1: boolean; capitalRatio: number; macdScore: number } {
  const rsi1hNorm = dir === 'SHORT' ? rsi1h : 100 - rsi1h;
  const rsi1hScore = rsi1hNorm <= 40 ? 3 : rsi1hNorm <= 45 ? 2 : 1;
  const flipScore = barsSinceFlip <= 2 ? 2 : 1;
  const peakZone = dir === 'SHORT' ? m1Rsi < 55 : m1Rsi < 45;
  const peakZoneScore = peakZone ? 1 : 0;
  const timingScore = hInWindow <= 1 ? 1 : 0;
  const wickScore = wickRatio < 0.20 ? 2 : wickRatio < 0.35 ? 1 : 0;
  const macdScore = (macdSlope4h < 0 && macdSlope1h < 0) ? 1 : 0;
  const score = rsi1hScore + flipScore + peakZoneScore + timingScore + wickScore + macdScore;
  const isRecovery = score === 5 && macdScore === 1;
  const enterOnM1 = score >= 6 || isRecovery;
  const capitalRatio = score >= 6 ? 0.75 : 0.50;
  return { score, enterOnM1, capitalRatio, macdScore };
}

// ─── Trade record ─────────────────────────────────────────────────────────────

interface TradeRec {
  ts: number; isOos: boolean; win: boolean;
  score: number; capitalRatio: number;
  sym: string; dir: 'SHORT' | 'LONG';
}

// ─── Stats helpers ────────────────────────────────────────────────────────────

interface Bucket { n:number; wins:number; isN:number; isWins:number; oosN:number; oosWins:number; }
const mkB = (): Bucket => ({ n:0, wins:0, isN:0, isWins:0, oosN:0, oosWins:0 });
function addB(b: Bucket, t: TradeRec) {
  b.n++; if (t.win) b.wins++;
  if (!t.isOos) { b.isN++; if (t.win) b.isWins++; }
  else          { b.oosN++; if (t.win) b.oosWins++; }
}
const pWr   = (b: Bucket) => b.n    > 0 ? b.wins    / b.n    * 100 : 0;
const pIsWr = (b: Bucket) => b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0;
const pOosWr= (b: Bucket) => b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0;
const pStab = (b: Bucket) => {
  if (b.oosN < 3) return '—';
  const d = Math.abs(pIsWr(b) - pOosWr(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
};

// ─── Colector por símbolo ─────────────────────────────────────────────────────

async function collectSym(
  sym: string,
  bars4h: Candle[], bars1h: Candle[], bars15m: Candle[],
  dir: 'SHORT' | 'LONG',
): Promise<TradeRec[]> {
  const map4h  = build4hContextMap(bars4h);
  const map1h  = build1hContextMap(bars1h);
  const rsi15m = calcWilderRsi(bars15m.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);
  const atr4hArr  = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatioArr = calcAtrRatio(atr4hArr);
  const bars4hTs  = bars4h.map(b => b.ts);
  const s1Arr4h   = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

  const trades: TradeRec[] = [];
  const limit = bars15m.length - 192 - 2;

  for (let i = SCANNER_WARMUP + 1; i < limit; i++) {
    const ts = bars15m[i].ts;
    if (ts < FROM || ts > TO) continue;

    const rNow  = rsi15m[i];
    const rPrev = rsi15m[i - 1];
    const rNext = rsi15m[i + 1];
    if (isNaN(rNow) || isNaN(rPrev) || isNaN(rNext)) continue;

    const isLocalPeak = dir === 'SHORT'
      ? rNow >= 52 && rNow < 60 && rNow > rPrev && rNow > rNext
      : rNow > 40 && rNow <= 48 && rNow < rPrev && rNow < rNext;
    if (!isLocalPeak) continue;

    const drop = dir === 'SHORT' ? rNow - rNext : rNext - rNow;
    if (drop < DROP_MIN) continue;

    const ctx4h = lookup4h(ts, map4h);
    const ctx1h = lookup1h(ts, map1h);
    if (!ctx4h || !ctx1h) continue;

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

    const lupa = lupaEval(
      ctx1h.rsi, dir,
      ft.barsSinceFlip4h, rNow,
      hourIn4hWindow(ts), ft.wickRatio,
      ft.macdHistSlope4h, ft.macdHistSlope1h,
    );

    if (!lupa.enterOnM1) continue;

    trades.push({
      ts, isOos: ts >= FROM_OOS,
      win: sim.result === 'TP',
      score: lupa.score,
      capitalRatio: lupa.capitalRatio,
      sym, dir,
    });
  }
  return trades;
}

// ─── Print helpers ────────────────────────────────────────────────────────────

const W = 116;

function printSymRow(sym: string, b: Bucket, nRec: number, nMain: number) {
  if (b.n === 0) {
    console.log(` ${sym.padEnd(16)} │    0  │   —   │   —    │   —     │  —  │    —   │    —`);
    return;
  }
  const delta = pOosWr(b) - pIsWr(b);
  console.log(
    ` ${sym.padEnd(16)} │ ${String(b.n).padStart(4)}  │ ${pWr(b).toFixed(1).padStart(5)} │ ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │  ${pStab(b)}  │ ${String(nRec).padStart(5)} │ ${String(nMain).padStart(5)}` +
    `  Δ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`
  );
}

function printTotals(b: Bucket, nRec: number, nMain: number) {
  const delta = pOosWr(b) - pIsWr(b);
  console.log(
    ` ${'TOTAL'.padEnd(16)} │ ${String(b.n).padStart(4)}  │ ${pWr(b).toFixed(1).padStart(5)} │ ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │  ${pStab(b)}  │ ${String(nRec).padStart(5)} │ ${String(nMain).padStart(5)}` +
    `  Δ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  const shortBySymbol: Record<string, TradeRec[]> = {};
  const longBySymbol:  Record<string, TradeRec[]> = {};

  for (const sym of SYMBOLS) {
    if (M1B_EXCLUDED.has(sym)) {
      process.stdout.write(`  ${sym.padEnd(16)}  excluido\n`);
      continue;
    }
    process.stdout.write(`  ${sym.padEnd(16)}  cargando...\r`);
    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const [sT, lT] = await Promise.all([
      collectSym(sym, bars4h, bars1h, bars15m, 'SHORT'),
      collectSym(sym, bars4h, bars1h, bars15m, 'LONG'),
    ]);
    shortBySymbol[sym] = sT;
    longBySymbol[sym]  = lT;
    process.stdout.write(`  ${sym.padEnd(16)}  S=${sT.length}  L=${lT.length}\n`);
  }

  // ─── Tabla 1: SHORT ───────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' H32 — Modelo M1B DEFINITIVO: SHORT por símbolo');
  console.log(' drop≥5pp + score≥6(0.75) | score=5+macd(0.50) | excl: PEPE/AAVE/FET');
  console.log('═'.repeat(W));
  console.log(` Símbolo          │   N   │  WR%  │ IS WR% │ OOS WR% │ Stab │  Nrec │  Nprin`);
  console.log('─'.repeat(W));

  const totS = mkB(); let totSRec = 0, totSMain = 0;
  for (const sym of SYMBOLS) {
    if (M1B_EXCLUDED.has(sym)) { console.log(` ${sym.padEnd(16)} │  excluido`); continue; }
    const trades = shortBySymbol[sym] ?? [];
    const b = mkB(); trades.forEach(t => addB(b, t));
    const nRec  = trades.filter(t => t.capitalRatio === 0.50).length;
    const nMain = trades.filter(t => t.capitalRatio === 0.75).length;
    printSymRow(sym, b, nRec, nMain);
    trades.forEach(t => addB(totS, t));
    totSRec += nRec; totSMain += nMain;
  }
  console.log('─'.repeat(W));
  printTotals(totS, totSRec, totSMain);

  // ─── Tabla 2: LONG ────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' H32 — Modelo M1B DEFINITIVO: LONG por símbolo');
  console.log('═'.repeat(W));
  console.log(` Símbolo          │   N   │  WR%  │ IS WR% │ OOS WR% │ Stab │  Nrec │  Nprin`);
  console.log('─'.repeat(W));

  const totL = mkB(); let totLRec = 0, totLMain = 0;
  for (const sym of SYMBOLS) {
    if (M1B_EXCLUDED.has(sym)) { console.log(` ${sym.padEnd(16)} │  excluido`); continue; }
    const trades = longBySymbol[sym] ?? [];
    const b = mkB(); trades.forEach(t => addB(b, t));
    const nRec  = trades.filter(t => t.capitalRatio === 0.50).length;
    const nMain = trades.filter(t => t.capitalRatio === 0.75).length;
    printSymRow(sym, b, nRec, nMain);
    trades.forEach(t => addB(totL, t));
    totLRec += nRec; totLMain += nMain;
  }
  console.log('─'.repeat(W));
  printTotals(totL, totLRec, totLMain);

  // ─── Tabla 3: Combinado por símbolo ──────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' H32 — Combinado SHORT+LONG por símbolo (modelo definitivo)');
  console.log('═'.repeat(W));
  console.log(` Símbolo          │ S.N │ S.OOS │ L.N │ L.OOS │ Total N │ Total OOS │ Stab`);
  console.log('─'.repeat(W));

  const totC = mkB();
  for (const sym of SYMBOLS) {
    if (M1B_EXCLUDED.has(sym)) { console.log(` ${sym.padEnd(16)} │  excluido`); continue; }
    const sT = shortBySymbol[sym] ?? [];
    const lT = longBySymbol[sym]  ?? [];
    const bS = mkB(); sT.forEach(t => addB(bS, t));
    const bL = mkB(); lT.forEach(t => addB(bL, t));
    const bC = mkB(); [...sT,...lT].forEach(t => addB(bC, t));
    [...sT,...lT].forEach(t => addB(totC, t));
    console.log(
      ` ${sym.padEnd(16)} │ ${String(bS.n).padStart(3)} │ ${pOosWr(bS).toFixed(0).padStart(5)} │` +
      ` ${String(bL.n).padStart(3)} │ ${pOosWr(bL).toFixed(0).padStart(5)} │` +
      ` ${String(bC.n).padStart(7)} │ ${pOosWr(bC).toFixed(1).padStart(9)} │  ${pStab(bC)}`
    );
  }
  console.log('─'.repeat(W));
  const allShort = Object.values(shortBySymbol).flat();
  const allLong  = Object.values(longBySymbol).flat();
  const bTS = mkB(); allShort.forEach(t => addB(bTS, t));
  const bTL = mkB(); allLong.forEach(t => addB(bTL, t));
  console.log(
    ` ${'TOTAL'.padEnd(16)} │ ${String(bTS.n).padStart(3)} │ ${pOosWr(bTS).toFixed(0).padStart(5)} │` +
    ` ${String(bTL.n).padStart(3)} │ ${pOosWr(bTL).toFixed(0).padStart(5)} │` +
    ` ${String(totC.n).padStart(7)} │ ${pOosWr(totC).toFixed(1).padStart(9)} │  ${pStab(totC)}`
  );
}

run().catch(console.error);
