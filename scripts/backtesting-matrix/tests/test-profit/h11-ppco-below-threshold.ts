/**
 * tests/test-profit/h11-ppco-below-threshold.ts
 *
 * PPCO como rescate de señales BELOW_THRESHOLD — SHORT únicamente.
 *
 * Pregunta: Las señales que Lupa descartó (score 4-6, debajo del umbral de entrada)
 * ¿tienen WR aceptable si las filtramos por PPCO (rsiDrop2>3 AND avgCLV2<-0.2)?
 *
 * Contexto del motor productivo:
 *   - Score ≥7 (o ≥5 con rsi1h boost) → Trigger 1m activa
 *   - Score <threshold → BELOW_THRESHOLD → espera pico más fuerte
 *   - PPCO rescate: score 4-6 + post-peak sólido → ¿vale entrar con sizing conservador?
 *
 * Análisis:
 *   1. WR base de BELOW_THRESHOLD sin filtro
 *   2. WR con filtro PPCO (varios umbrales)
 *   3. Desglose por score (4 / 5 / 6) — ¿algún score rescatable más que otro?
 *   4. Comparar contra base Lupa-aprobado (referencia)
 *   5. IS vs OOS — estabilidad
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h11-ppco-below-threshold.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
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

interface Bucket { n: number; wins: number; sumSl: number }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0 });
const add = (b: Bucket, sl: number, win: boolean) => { b.n++; b.sumSl += sl; if (win) b.wins++; };
const wr  = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const wrN = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const ev  = (b: Bucket) => {
  if (b.n === 0) return '   -   ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};

function clv(bar: { h: number; l: number; c: number }): number {
  const range = bar.h - bar.l;
  return range === 0 ? 0 : (2 * bar.c - bar.l - bar.h) / range;
}

function extractPP(
  m1Idx: number, m1Rsi: number,
  bars: { h: number; l: number; c: number; v: number }[],
  rsi: number[],
): { avgClv2: number; rsiDrop2: number; clv1: number; rsiDrop1: number; maxClv2: number } | null {
  if (m1Idx + 4 >= bars.length || m1Idx < 20) return null;
  const vol20 = bars.slice(m1Idx - 20, m1Idx).map(b => b.v);
  const avg20 = vol20.reduce((a, b) => a + b, 0) / 20;
  if (avg20 === 0) return null;
  const b1 = bars[m1Idx + 1], b2 = bars[m1Idx + 2];
  const r1 = rsi[m1Idx + 1],  r2 = rsi[m1Idx + 2];
  if (!b1 || !b2 || isNaN(r1) || isNaN(r2)) return null;
  const c1 = clv(b1), c2 = clv(b2);
  return {
    clv1: c1,
    avgClv2: (c1 + c2) / 2,
    maxClv2: Math.max(c1, c2),
    rsiDrop1: m1Rsi - r1,
    rsiDrop2: m1Rsi - r2,
  };
}

// ─── Trade record ─────────────────────────────────────────────────────────────

interface TradeRec {
  win: boolean; sl: number; ts: number;
  score: number; mec: 'A' | 'B';
  pp: { avgClv2: number; rsiDrop2: number; clv1: number; rsiDrop1: number; maxClv2: number } | null;
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(72));
  console.log(' H11 — PPCO como rescate de BELOW_THRESHOLD (SHORT)');
  console.log(' Pregunta: score 4-6 + post-peak sólido → ¿WR aceptable?');
  console.log(' IS: 2024-06→2025-06  |  OOS: 2025-06→hoy');
  console.log('═'.repeat(72) + '\n');

  // Dos universos separados
  const approved: TradeRec[]     = [];  // score ≥ threshold (referencia)
  const belowThresh: TradeRec[]  = [];  // score < threshold (candidatos rescate)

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

    // Mec A — SHORT únicamente
    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk && s.dir === 'SHORT');

    // Mec B — SHORT únicamente
    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk && s.dir === 'SHORT').filter((s: RawSignal) => {
      const inRange = s.m1Rsi >= 55 && s.m1Rsi < 60;
      if (!inRange) return false;
      const r1h = s.ctx1h.rsi;
      return r1h <= 55 && s.ctx4h.s1 === 'BEAR';
    });

    let nApp = 0, nBel = 0;

    for (const [mec, sigs] of [['A', sigA], ['B', sigB]] as ['A'|'B', typeof sigA][]) {
      for (const sig of sigs) {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;

        const sim = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
        if (sim.result === 'OPEN') continue;

        const sl  = Math.max(sim.slDistPct, SL_FLOOR);
        const win = sim.result === 'TP';
        const pp  = extractPP(sig.m1Idx, sig.m1Rsi, bars15m, rsi15m);
        const rec: TradeRec = { win, sl, ts: sig.ts, score: ft.lupaScoreV3, mec, pp };

        if (passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) {
          approved.push(rec);
          nApp++;
        } else {
          // Solo capturar scores 2-6 (below threshold pero con señal real)
          if (ft.lupaScoreV3 >= 2 && ft.lupaScoreV3 <= 6) {
            belowThresh.push(rec);
            nBel++;
          }
        }
      }
    }

    console.log(`aprobadas=${nApp} below=${nBel}`);
  }

  // ─── Buckets base ─────────────────────────────────────────────────────────

  const bApp = mk();
  for (const t of approved) add(bApp, t.sl, t.win);

  const bBel = mk();
  for (const t of belowThresh) add(bBel, t.sl, t.win);

  console.log('\n' + '─'.repeat(72));
  console.log(` Aprobadas por Lupa:     n=${bApp.n}  WR=${wr(bApp)}  EV=${ev(bApp)}`);
  console.log(` BELOW_THRESHOLD (2-6):  n=${bBel.n}  WR=${wr(bBel)}  EV=${ev(bBel)}`);
  console.log('─'.repeat(72));

  const baseWr = wrN(bBel);

  // ─── 1. Desglose por score ────────────────────────────────────────────────

  console.log('\n── 1. BELOW_THRESHOLD por score individual\n');
  console.log('  Score    N      WR      EV        vs BELOW base');
  console.log('  ' + '─'.repeat(52));

  for (const sc of [2, 3, 4, 5, 6]) {
    const b = mk();
    for (const t of belowThresh) if (t.score === sc) add(b, t.sl, t.win);
    const d = wrN(b) - baseWr;
    console.log(
      `  sc=${sc}    ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}`
      + `  (${d >= 0 ? '+' : ''}${d.toFixed(1)}pp)`
    );
  }

  // ─── 2. Filtros PPCO sobre BELOW_THRESHOLD ────────────────────────────────

  console.log('\n── 2. PPCO aplicado sobre BELOW_THRESHOLD (sin filtro por score)\n');
  console.log('  Filtro PPCO                   N      WR      EV        vs BELOW base');
  console.log('  ' + '─'.repeat(65));

  const ppFilters: { label: string; fn: (t: TradeRec) => boolean }[] = [
    { label: 'sin filtro (base)',           fn: _ => true },
    { label: 'rsiDrop2 > 2',               fn: t => !!t.pp && t.pp.rsiDrop2 > 2 },
    { label: 'rsiDrop2 > 3',               fn: t => !!t.pp && t.pp.rsiDrop2 > 3 },
    { label: 'rsiDrop2 > 4',               fn: t => !!t.pp && t.pp.rsiDrop2 > 4 },
    { label: 'avgCLV2 < -0.2',             fn: t => !!t.pp && t.pp.avgClv2 < -0.2 },
    { label: 'avgCLV2 < -0.3',             fn: t => !!t.pp && t.pp.avgClv2 < -0.3 },
    { label: 'rsi>2 AND clv<-0.2',         fn: t => !!t.pp && t.pp.rsiDrop2 > 2 && t.pp.avgClv2 < -0.2 },
    { label: 'rsi>3 AND clv<-0.2',         fn: t => !!t.pp && t.pp.rsiDrop2 > 3 && t.pp.avgClv2 < -0.2 },
    { label: 'rsi>3 AND clv<-0.3',         fn: t => !!t.pp && t.pp.rsiDrop2 > 3 && t.pp.avgClv2 < -0.3 },
    { label: 'rsi>4 AND clv<-0.2',         fn: t => !!t.pp && t.pp.rsiDrop2 > 4 && t.pp.avgClv2 < -0.2 },
    { label: 'rsi>3 AND maxClv<0',         fn: t => !!t.pp && t.pp.rsiDrop2 > 3 && t.pp.maxClv2 < 0 },
    { label: 'rsi>4 AND maxClv<0',         fn: t => !!t.pp && t.pp.rsiDrop2 > 4 && t.pp.maxClv2 < 0 },
  ];

  for (const { label, fn } of ppFilters) {
    const b = mk();
    for (const t of belowThresh) if (fn(t)) add(b, t.sl, t.win);
    const d = wrN(b) - baseWr;
    const vsApp = wrN(b) - wrN(bApp);
    console.log(
      `  ${label.padEnd(28)}  ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}`
      + `  (${d >= 0 ? '+' : ''}${d.toFixed(1)}pp | vs aprobadas: ${vsApp >= 0 ? '+' : ''}${vsApp.toFixed(1)}pp)`
    );
  }

  // ─── 3. PPCO × score — grid ───────────────────────────────────────────────

  console.log('\n── 3. GRID: score × filtro PPCO (rsi>3 AND clv<-0.2)\n');
  console.log('  Score  Sin PPCO              Con PPCO (rsi>3+clv<-0.2)    Delta');
  console.log('  ' + '─'.repeat(66));

  const BEST = (t: TradeRec) => !!t.pp && t.pp.rsiDrop2 > 3 && t.pp.avgClv2 < -0.2;

  for (const sc of [2, 3, 4, 5, 6]) {
    const bSin = mk(), bCon = mk();
    for (const t of belowThresh) {
      if (t.score !== sc) continue;
      add(bSin, t.sl, t.win);
      if (BEST(t)) add(bCon, t.sl, t.win);
    }
    const d = wrN(bCon) - wrN(bSin);
    const retainPct = bSin.n > 0 ? (bCon.n / bSin.n * 100).toFixed(0) : '0';
    console.log(
      `  sc=${sc}   ${String(bSin.n).padStart(5)}  ${wr(bSin).padStart(6)}  ${ev(bSin).padStart(10)}` +
      `     ${String(bCon.n).padStart(5)}  ${wr(bCon).padStart(6)}  ${ev(bCon).padStart(10)}` +
      `    ${d >= 0 ? '+' : ''}${d.toFixed(1)}pp (${retainPct}% pasan)`
    );
  }

  // ─── 4. IS vs OOS ─────────────────────────────────────────────────────────

  console.log('\n── 4. ESTABILIDAD IS vs OOS (filtro: rsi>3 AND clv<-0.2)\n');
  console.log('  Universo               IS_WR  IS_n   OOS_WR OOS_n  diff');
  console.log('  ' + '─'.repeat(58));

  const cases = [
    { label: 'BELOW_THRESH base',  list: belowThresh, fn: (_: TradeRec) => true },
    { label: 'BELOW + PPCO',       list: belowThresh, fn: BEST },
    { label: 'Aprobadas (ref)',     list: approved,    fn: (_: TradeRec) => true },
    { label: 'Aprobadas + PPCO',   list: approved,    fn: BEST },
  ];

  for (const { label, list, fn } of cases) {
    const is = mk(), oos = mk();
    for (const t of list) {
      if (!fn(t)) continue;
      t.ts < FROM_OOS ? add(is, t.sl, t.win) : add(oos, t.sl, t.win);
    }
    const diff = wrN(is) - wrN(oos);
    const stable = Math.abs(diff) < 5 ? '✓' : Math.abs(diff) < 10 ? '~' : '✗';
    console.log(
      `  ${label.padEnd(22)} ${wr(is).padStart(6)} ${String(is.n).padStart(5)}` +
      `   ${wr(oos).padStart(6)} ${String(oos.n).padStart(5)}  ${stable} (${diff >= 0 ? '+' : ''}${diff.toFixed(1)}pp)`
    );
  }

  // ─── 5. Resumen ejecutivo ─────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' RESUMEN EJECUTIVO\n');

  // Calcular el filtro recomendado sobre BELOW_THRESHOLD
  const RESCUE = (t: TradeRec) => !!t.pp && t.pp.rsiDrop2 > 3 && t.pp.avgClv2 < -0.2;
  const bRescue = mk(), bRescueDis = mk();
  const bRescueIS = mk(), bRescueOOS = mk();
  for (const t of belowThresh) {
    if (RESCUE(t)) {
      add(bRescue, t.sl, t.win);
      t.ts < FROM_OOS ? add(bRescueIS, t.sl, t.win) : add(bRescueOOS, t.sl, t.win);
    } else {
      add(bRescueDis, t.sl, t.win);
    }
  }

  const appWr  = wrN(bApp);
  const belWr  = wrN(bBel);
  const resWr  = wrN(bRescue);
  const isOosDiff = wrN(bRescueIS) - wrN(bRescueOOS);
  const retainPct = bBel.n > 0 ? (bRescue.n / bBel.n * 100).toFixed(1) : '0';

  console.log(`  Aprobadas Lupa (referencia):   WR=${wr(bApp)}  n=${bApp.n}`);
  console.log(`  BELOW_THRESHOLD sin filtro:    WR=${wr(bBel)}  n=${bBel.n}`);
  console.log(`  BELOW + PPCO (rsi>3+clv<-0.2): WR=${wr(bRescue)}  n=${bRescue.n} (${retainPct}% del BELOW)`);
  console.log(`  Estabilidad IS-OOS rescate:    ${Math.abs(isOosDiff) < 5 ? '✓' : '~'} (${isOosDiff >= 0 ? '+' : ''}${isOosDiff.toFixed(1)}pp)`);
  console.log();

  const wrGapToApproved = resWr - appWr;

  if (resWr >= appWr - 3 && bRescue.n >= 500 && Math.abs(isOosDiff) < 6) {
    console.log('  ✅ IMPLEMENTAR RESCATE:');
    console.log(`     score 4-6 + rsiDrop2>3 + avgCLV2<-0.2 → entrar con sizing 0.375 (conservador)`);
    console.log(`     WR comparable a Lupa aprobado (${wrGapToApproved >= 0 ? '+' : ''}${wrGapToApproved.toFixed(1)}pp)`);
    console.log(`     Recupera ${bRescue.n} señales adicionales (${retainPct}% del universo BELOW)`);
  } else if (resWr >= 75 && bRescue.n >= 300) {
    console.log('  ⚠️  RESCATE MARGINAL:');
    console.log(`     WR ${resWr.toFixed(1)}% — por encima del base pero ${Math.abs(wrGapToApproved).toFixed(1)}pp debajo de Lupa aprobado`);
    console.log('     Implementar con sizing muy conservador (0.25) y monitorear 30 trades.');
  } else if (resWr < 70) {
    console.log('  ❌ NO IMPLEMENTAR RESCATE:');
    console.log(`     WR ${resWr.toFixed(1)}% — demasiado bajo incluso con PPCO.`);
    console.log('     PPCO no puede compensar un score Lupa bajo. Mantener BELOW_THRESHOLD como está.');
  } else {
    console.log('  ⚠️  RESCATE POSIBLE PERO INCIERTO:');
    console.log(`     WR ${resWr.toFixed(1)}% con n=${bRescue.n}. Evaluar desglose por score (sección 3).`);
  }

  console.log('\n' + '═'.repeat(72) + '\n');
}

run().catch(console.error);
