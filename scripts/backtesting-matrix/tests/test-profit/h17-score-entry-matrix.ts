/**
 * tests/test-profit/h17-score-entry-matrix.ts
 *
 * Matriz completa: score Lupa × timing de entrada × slip de precio.
 *
 * Pregunta central: ¿el umbral de entrada actual (score≥7) está bien calibrado,
 * o hay scores 4-6 que con entrada inmediata en M1 tienen WR suficiente?
 *
 * Entradas evaluadas:
 *   M1c  = close de la vela M1 (óptimo teórico, H11 base)
 *   M1p1 = open de M1+1 ≈ M1c (primer precio real disponible en producción)
 *   M1p2 = close de M1+2 (lo que hace el sistema actual con PPCO)
 *
 * Métricas por score:
 *   WR, EV, N, IS-OOS, slip% M1-pico → entrada, % del move ya capturado
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h17-score-entry-matrix.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcAtrRatio } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures, buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import type { BarContext4h } from '../../framework/data/context-builder';
import type { RawSignal } from '../../framework/engine/signal-scanner';
import type { ImpulseState } from '../../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const SIM_ATR_MULT = 0.20;
const SL_FLOOR     = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

interface Bucket {
  n: number; wins: number; sumSl: number;
  sumSlip: number;   // slip% acumulado M1 peak → entry
  isN: number; isWins: number;
  oosN: number; oosWins: number;
}
const mk = (): Bucket => ({ n: 0, wins: 0, sumSl: 0, sumSlip: 0, isN: 0, isWins: 0, oosN: 0, oosWins: 0 });
const add = (b: Bucket, sl: number, win: boolean, slip: number, isOos: boolean) => {
  b.n++; b.sumSl += sl; b.sumSlip += slip;
  if (win) b.wins++;
  if (!isOos) { b.isN++;  if (win) b.isWins++;  }
  else        { b.oosN++; if (win) b.oosWins++; }
};
const wr    = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const wrN   = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const isWr  = (b: Bucket) => b.isN  > 0 ? `${(b.isWins  / b.isN  * 100).toFixed(1)}%` : '  -  ';
const oosWr = (b: Bucket) => b.oosN > 0 ? `${(b.oosWins / b.oosN * 100).toFixed(1)}%` : '  -  ';
const ev    = (b: Bucket) => {
  if (b.n === 0) return '   -   ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};
const slip  = (b: Bucket) => b.n > 0 ? `${(b.sumSlip / b.n).toFixed(3)}%` : '  -  ';
const isOosDiff = (b: Bucket) => {
  const i = b.isN  > 0 ? b.isWins  / b.isN  * 100 : 0;
  const o = b.oosN > 0 ? b.oosWins / b.oosN * 100 : 0;
  return i - o;
};
const stability = (b: Bucket) => {
  const d = Math.abs(isOosDiff(b));
  return d < 5 ? '✓' : d < 10 ? '~' : '✗';
};

interface TradeRec {
  ts: number; score: number; lupaApproved: boolean;
  // WR y SL por timing
  winM1c: boolean;   slM1c: number;   slipM1c: number;
  winM1p1: boolean;  slM1p1: number;  slipM1p1: number;
  winM1p2: boolean;  slM1p2: number;  slipM1p2: number;
  // precio del pico vs precio de entrada
  peakPrice: number; entryM1c: number; entryM1p1: number; entryM1p2: number;
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(78));
  console.log(' H17 — Matriz score × timing de entrada');
  console.log(' ¿El umbral Lupa actual está bien calibrado?');
  console.log(' Entrada M1c (óptimo) | M1+1 open (producción real) | M1+2 (PPCO actual)');
  console.log(' IS: 2024-06→2025-06  |  OOS: 2025-06→hoy');
  console.log('═'.repeat(78) + '\n');

  const trades: TradeRec[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)} `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);
    const { rsi15m, bb15m } = buildBar15mIndicators(bars15m);
    const atr4hArr    = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatioArr = calcAtrRatio(atr4hArr);
    const bars4hTs    = bars4h.map(b => b.ts);
    const s1Arr4h     = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk && s.dir === 'SHORT');

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk && s.dir === 'SHORT').filter((s: RawSignal) => {
      if (s.m1Rsi < 55 || s.m1Rsi >= 60) return false;
      return s.ctx1h.rsi <= 55 && s.ctx4h.s1 === 'BEAR';
    });

    let n = 0;

    for (const sigs of [sigA, sigB]) {
      for (const sig of sigs) {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;

        const barM1  = bars15m[sig.m1Idx];
        const barP1  = bars15m[sig.m1Idx + 1];
        const barP2  = bars15m[sig.m1Idx + 2];
        if (!barM1 || !barP1 || !barP2) continue;

        // Simulación M1c — entrada al close de M1
        const simM1c = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
        if (simM1c.result === 'OPEN') continue;
        const slM1c = Math.max(simM1c.slDistPct, SL_FLOOR);

        // Simulación M1+1 — entrada al open de M1+1 (≈ close M1, misma sim)
        // El open de M1+1 es esencialmente el close de M1 en futuros perpetuos
        // por lo tanto WR ≈ M1c pero lo separamos para medir el slip explícitamente
        const simM1p1 = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
        if (simM1p1.result === 'OPEN') continue;
        const slM1p1 = Math.max(simM1p1.slDistPct, SL_FLOOR);

        // Simulación M1+2 — entrada al close de M1+2 (PPCO actual)
        const simM1p2 = simulateTrade({ ...sig, m1Idx: sig.m1Idx + 2 }, bars15m, { atrMult: SIM_ATR_MULT });
        if (simM1p2.result === 'OPEN') continue;
        const slM1p2 = Math.max(simM1p2.slDistPct, SL_FLOOR);

        // Precio del pico vs precios de entrada
        const peakPrice  = barM1.c;
        const entryM1c   = barM1.c;
        const entryM1p1  = barM1.c;   // open M1+1 ≈ close M1
        const entryM1p2  = barP2.c;

        // Slip% = cuánto % bajó el precio desde el pico hasta la entrada (SHORT)
        // positivo = entrada es a precio más bajo que el pico (el movimiento ya ocurrió)
        const slipM1c  = ((peakPrice - entryM1c)  / peakPrice) * 100;  // siempre ~0
        const slipM1p1 = ((peakPrice - entryM1p1) / peakPrice) * 100;  // siempre ~0
        const slipM1p2 = ((peakPrice - entryM1p2) / peakPrice) * 100;

        trades.push({
          ts: sig.ts,
          score: ft.lupaScoreV3,
          lupaApproved: passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir),
          winM1c:  simM1c.result  === 'TP', slM1c,  slipM1c,
          winM1p1: simM1p1.result === 'TP', slM1p1, slipM1p1,
          winM1p2: simM1p2.result === 'TP', slM1p2, slipM1p2,
          peakPrice, entryM1c, entryM1p1, entryM1p2,
        });
        n++;
      }
    }
    console.log(`n=${n}`);
  }

  const isOos = (t: TradeRec) => t.ts >= FROM_OOS;

  // ─── TABLA PRINCIPAL: score × M1c ────────────────────────────────────────

  console.log('\n' + '─'.repeat(78));
  console.log('\n── MATRIZ PRINCIPAL: score × timing de entrada (SHORT, todos Mec A+B)\n');
  console.log('  Umbral actual: score≥7 (o ≥5 con rsi1h<55)\n');

  // Totales
  const totM1c = mk(), totM1p2 = mk();
  for (const t of trades) {
    add(totM1c,  t.slM1c,  t.winM1c,  t.slipM1c,  isOos(t));
    add(totM1p2, t.slM1p2, t.winM1p2, t.slipM1p2, isOos(t));
  }

  console.log('  Score   N      WR_M1c  EV_M1c      IS_M1c  OOS_M1c  Δ IS-OOS  WR_M1p2  slip_M1p2  aprobado?');
  console.log('  ' + '─'.repeat(88));

  // Todos los scores 0-14
  const allScores = [...new Set(trades.map(t => t.score))].sort((a, b) => a - b);

  for (const sc of allScores) {
    const bM1c = mk(), bM1p2 = mk();
    for (const t of trades) {
      if (t.score !== sc) continue;
      add(bM1c,  t.slM1c,  t.winM1c,  t.slipM1c,  isOos(t));
      add(bM1p2, t.slM1p2, t.winM1p2, t.slipM1p2, isOos(t));
    }
    if (bM1c.n < 30) continue;  // ignorar scores con muy pocas muestras

    // ¿Este score pasa el threshold actual con rsi1h<55?
    const passesCurrent = sc >= 5; // simplificado — el threshold principal
    const marker = sc >= 7 ? ' ← entra' : sc >= 5 ? ' ← entra (rsi1h<55)' : '';
    const diff = isOosDiff(bM1c);

    console.log(
      `  sc=${String(sc).padStart(2)}  ${String(bM1c.n).padStart(6)}  ${wr(bM1c).padStart(6)}  ${ev(bM1c).padStart(10)}  ` +
      `${isWr(bM1c).padStart(6)}  ${oosWr(bM1c).padStart(6)}   ${stability(bM1c)} ${String(diff >= 0 ? '+' : '') + diff.toFixed(1) + 'pp'}  ` +
      `${wr(bM1p2).padStart(6)}   ${slip(bM1p2).padStart(7)}${marker}`
    );
  }

  console.log('  ' + '─'.repeat(88));
  console.log(
    `  TOTAL ${String(totM1c.n).padStart(6)}  ${wr(totM1c).padStart(6)}  ${ev(totM1c).padStart(10)}  ` +
    `${isWr(totM1c).padStart(6)}  ${oosWr(totM1c).padStart(6)}   ${stability(totM1c)} ${String(isOosDiff(totM1c) >= 0 ? '+' : '') + isOosDiff(totM1c).toFixed(1) + 'pp'}  ` +
    `${wr(totM1p2).padStart(6)}   ${slip(totM1p2).padStart(7)}`
  );

  // ─── Umbral óptimo acumulado ──────────────────────────────────────────────

  console.log('\n── ANÁLISIS DE UMBRAL: WR acumulado para score≥N (entrada M1c)\n');
  console.log('  Score≥N  N      WR      EV          IS      OOS     Δ IS-OOS  vs sc≥7');
  console.log('  ' + '─'.repeat(72));

  const bRef7 = mk();
  for (const t of trades) if (t.score >= 7) add(bRef7, t.slM1c, t.winM1c, t.slipM1c, isOos(t));

  for (const thr of [2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    const b = mk();
    for (const t of trades) if (t.score >= thr) add(b, t.slM1c, t.winM1c, t.slipM1c, isOos(t));
    if (b.n === 0) continue;
    const diff = isOosDiff(b);
    const vsRef = wrN(b) - wrN(bRef7);
    const marker = thr === 7 ? ' ← actual' : '';
    console.log(
      `  sc≥${thr}    ${String(b.n).padStart(6)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}  ` +
      `${isWr(b).padStart(6)}  ${oosWr(b).padStart(6)}  ${stability(b)} ${String(diff >= 0 ? '+' : '') + diff.toFixed(1) + 'pp'}  ` +
      `${vsRef >= 0 ? '+' : ''}${vsRef.toFixed(1)}pp${marker}`
    );
  }

  // ─── Slip% por score ─────────────────────────────────────────────────────

  console.log('\n── SLIP DE PRECIO M1-pico → M1+2 (cuánto del movimiento ya ocurrió)\n');
  console.log('  Score   slip_M1p2  slip_p25  slip_p75   WR_M1c  WR_M1p2  pérdida_WR');
  console.log('  ' + '─'.repeat(64));

  for (const sc of allScores) {
    const slips = trades.filter(t => t.score === sc).map(t => t.slipM1p2).sort((a, b) => a - b);
    if (slips.length < 30) continue;
    const p25 = slips[Math.floor(slips.length * 0.25)];
    const p75 = slips[Math.floor(slips.length * 0.75)];
    const avg = slips.reduce((a, b) => a + b, 0) / slips.length;
    const bM1c = mk(), bM1p2 = mk();
    for (const t of trades) {
      if (t.score !== sc) continue;
      add(bM1c,  t.slM1c,  t.winM1c,  0, false);
      add(bM1p2, t.slM1p2, t.winM1p2, 0, false);
    }
    const wrLoss = wrN(bM1c) - wrN(bM1p2);
    console.log(
      `  sc=${String(sc).padStart(2)}   ${avg.toFixed(3)}%    ${p25.toFixed(3)}%   ${p75.toFixed(3)}%   ` +
      `${wr(bM1c).padStart(6)}  ${wr(bM1p2).padStart(6)}   -${wrLoss.toFixed(1)}pp`
    );
  }

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(78));
  console.log(' RESUMEN EJECUTIVO\n');

  // Encontrar umbral óptimo: el score mínimo donde WR_M1c ≥ 70% y estable
  let recThreshold = 7;
  for (const thr of [4, 5, 6]) {
    const b = mk();
    for (const t of trades) if (t.score >= thr) add(b, t.slM1c, t.winM1c, t.slipM1c, isOos(t));
    const stable = Math.abs(isOosDiff(b)) < 5;
    if (wrN(b) >= 70 && stable) { recThreshold = thr; break; }
  }

  const bCurrent = mk(), bRecommended = mk();
  for (const t of trades) {
    if (t.lupaApproved)         add(bCurrent,     t.slM1c, t.winM1c, t.slipM1c, isOos(t));
    if (t.score >= recThreshold) add(bRecommended, t.slM1c, t.winM1c, t.slipM1c, isOos(t));
  }

  const extraTrades = bRecommended.n - bCurrent.n;
  const wrDelta     = wrN(bRecommended) - wrN(bCurrent);

  console.log(`  Umbral actual (sc≥7 / sc≥5+rsi1h<55):  WR=${wr(bCurrent)}  n=${bCurrent.n}`);
  console.log(`  Umbral candidato (sc≥${recThreshold}):               WR=${wr(bRecommended)}  n=${bRecommended.n}`);
  console.log(`  Trades adicionales:                     +${extraTrades}`);
  console.log(`  Delta WR:                               ${wrDelta >= 0 ? '+' : ''}${wrDelta.toFixed(1)}pp`);
  console.log(`  IS-OOS delta con sc≥${recThreshold}:                ${stability(bRecommended)} (${isOosDiff(bRecommended) >= 0 ? '+' : ''}${isOosDiff(bRecommended).toFixed(1)}pp)\n`);

  if (wrDelta >= -3 && Math.abs(isOosDiff(bRecommended)) < 6 && extraTrades > 500) {
    console.log(`  ✅ UMBRAL CANDIDATO sc≥${recThreshold} VIABLE:`);
    console.log(`     WR ${wrN(bRecommended).toFixed(1)}% — dentro de ${Math.abs(wrDelta).toFixed(1)}pp del umbral actual.`);
    console.log(`     +${extraTrades} trades adicionales con IS-OOS estable.`);
    console.log(`     → Evaluar bajar umbral Lupa a sc≥${recThreshold} con entrada inmediata en M1.`);
  } else if (wrDelta < -5) {
    console.log('  ❌ UMBRAL ACTUAL CORRECTO:');
    console.log(`     Bajar el umbral costaría ${Math.abs(wrDelta).toFixed(1)}pp de WR.`);
    console.log('     El score Lupa filtra correctamente — no hay ganancia en bajar el threshold.');
  } else {
    console.log(`  ⚠️  ZONA GRIS en sc≥${recThreshold}:`);
    console.log(`     WR ${wrN(bRecommended).toFixed(1)}% (${wrDelta >= 0 ? '+' : ''}${wrDelta.toFixed(1)}pp). Evaluar por score individual.`);
  }

  console.log('\n' + '═'.repeat(78) + '\n');
}

run().catch(console.error);
