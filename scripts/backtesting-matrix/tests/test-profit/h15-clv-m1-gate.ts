/**
 * tests/test-profit/h15-clv-m1-gate.ts
 *
 * Idea A: CLV de la vela M1 como gate inmediato.
 *
 * La vela del pico M1 ya cerró cuando el sistema la detecta.
 * Su CLV está disponible en ese instante — sin esperar candles post-pico.
 * Si la vela del pico tiene sellers dominantes (CLV bajo), es una señal
 * de calidad en el momento exacto. Activar Trigger sin delay.
 *
 * Preguntas:
 *   1. ¿El CLV de la vela M1 predice WR? — correlación CLV_M1 × resultado
 *   2. ¿Qué umbral de CLV_M1 maximiza WR sin destruir volumen?
 *   3. ¿Aplica diferente para Lupa-aprobadas vs BELOW_THRESHOLD?
 *   4. ¿CLV_M1 + score Lupa juntos superan a cada uno por separado?
 *   5. IS vs OOS — estabilidad
 *
 * Entrada simulada: M1 (sin delay — el Trigger entra en ese tick).
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h15-clv-m1-gate.ts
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

function clvBar(bar: { h: number; l: number; c: number }): number {
  const range = bar.h - bar.l;
  return range === 0 ? 0 : (2 * bar.c - bar.l - bar.h) / range;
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
const retain = (filtered: Bucket, base: Bucket) =>
  base.n > 0 ? `${(filtered.n / base.n * 100).toFixed(0)}%` : '-';

interface TradeRec {
  win: boolean; sl: number; ts: number;
  score: number; lupaApproved: boolean;
  clvM1: number;   // CLV de la vela del pico M1
  wickRatioM1: number; // mecha superior relativa al rango (vendedor en el pico)
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(72));
  console.log(' H15 — CLV de la vela M1 como gate inmediato (Idea A)');
  console.log(' Pregunta: ¿el CLV del pico predice WR sin esperar candles post-peak?');
  console.log(' Entrada simulada desde M1 (sin delay)');
  console.log(' IS: 2024-06→2025-06  |  OOS: 2025-06→hoy');
  console.log('═'.repeat(72) + '\n');

  const approved: TradeRec[]    = [];
  const belowThresh: TradeRec[] = [];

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

    let nApp = 0, nBel = 0;

    for (const sigs of [sigA, sigB]) {
      for (const sig of sigs) {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        if (ft.lupaScoreV3 < 2) continue;

        const sim = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
        if (sim.result === 'OPEN') continue;

        // La vela M1 es la que está EN m1Idx (el pico — prevRsi en el detector)
        // m1Idx en signal-scanner apunta a la vela del pico ya cerrada
        const m1Bar = bars15m[sig.m1Idx];
        if (!m1Bar) continue;

        const clvM1 = clvBar(m1Bar);
        const range = m1Bar.h - m1Bar.l;
        // Mecha superior / rango — cuánto rechazó el precio desde el high
        const wickRatioM1 = range > 0
          ? (m1Bar.h - Math.max(m1Bar.o ?? m1Bar.c, m1Bar.c)) / range
          : 0;

        const rec: TradeRec = {
          win: sim.result === 'TP',
          sl: Math.max(sim.slDistPct, SL_FLOOR),
          ts: sig.ts,
          score: ft.lupaScoreV3,
          lupaApproved: passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir),
          clvM1,
          wickRatioM1,
        };

        if (rec.lupaApproved) { approved.push(rec); nApp++; }
        else                  { belowThresh.push(rec); nBel++; }
      }
    }
    console.log(`aprobadas=${nApp} below=${nBel}`);
  }

  const all = [...approved, ...belowThresh];

  // ─── 1. Distribución del CLV_M1 ──────────────────────────────────────────

  const clvs = all.map(t => t.clvM1).sort((a, b) => a - b);
  const pct  = (arr: number[], p: number) => arr[Math.floor(arr.length * p / 100)] ?? 0;

  console.log('\n' + '─'.repeat(72));
  console.log('\n── 1. DISTRIBUCIÓN CLV DE LA VELA M1\n');
  console.log('  Percentil   CLV_M1');
  console.log('  ' + '─'.repeat(25));
  for (const p of [10, 25, 50, 75, 90]) {
    console.log(`  p${String(p).padStart(2)}         ${pct(clvs, p).toFixed(3)}`);
  }
  const negCLV = all.filter(t => t.clvM1 < 0).length;
  console.log(`\n  CLV_M1 < 0 (vendedor presente): ${negCLV} / ${all.length} (${(negCLV/all.length*100).toFixed(1)}%)`);

  // ─── 2. WR por bucket de CLV_M1 — base sin filtros ───────────────────────

  console.log('\n── 2. WR POR BUCKET CLV_M1 (todos los scores, entrada en M1)\n');
  console.log('  Bucket CLV_M1        N_tot   WR_tot  EV_tot    N_app  WR_app   N_bel  WR_bel');
  console.log('  ' + '─'.repeat(76));

  const clvBuckets: { label: string; lo: number; hi: number }[] = [
    { label: 'CLV ≥ +0.3  (comprador)',  lo:  0.3, hi:  1.1 },
    { label: 'CLV [0, +0.3)',            lo:  0.0, hi:  0.3 },
    { label: 'CLV [-0.2, 0)',            lo: -0.2, hi:  0.0 },
    { label: 'CLV [-0.4, -0.2)',         lo: -0.4, hi: -0.2 },
    { label: 'CLV [-0.6, -0.4)',         lo: -0.6, hi: -0.4 },
    { label: 'CLV < -0.6  (vendedor)',   lo: -1.1, hi: -0.6 },
  ];

  const bBase = mk();
  for (const t of all) add(bBase, t.sl, t.win);
  const baseWr = wrN(bBase);

  for (const { label, lo, hi } of clvBuckets) {
    const bTot = mk(), bApp = mk(), bBel = mk();
    for (const t of all) {
      if (t.clvM1 < lo || t.clvM1 >= hi) continue;
      add(bTot, t.sl, t.win);
      if (t.lupaApproved) add(bApp, t.sl, t.win);
      else                add(bBel, t.sl, t.win);
    }
    const delta = wrN(bTot) - baseWr;
    console.log(
      `  ${label.padEnd(22)}  ${String(bTot.n).padStart(6)}  ${wr(bTot).padStart(6)}  ${ev(bTot).padStart(10)}` +
      `  ${String(bApp.n).padStart(5)}  ${wr(bApp).padStart(6)}   ${String(bBel.n).padStart(5)}  ${wr(bBel).padStart(6)}` +
      `  (${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp)`
    );
  }

  // ─── 3. Grid de umbrales CLV_M1 — WR y volumen retenido ──────────────────

  console.log('\n── 3. GRID DE UMBRALES CLV_M1 (filtro CLV_M1 < X)\n');
  console.log('  Umbral    N_tot  retain  WR_tot  EV_tot      N_app  WR_app  N_bel  WR_bel  ΔWR');
  console.log('  ' + '─'.repeat(80));

  for (const thr of [0.0, -0.1, -0.2, -0.3, -0.4, -0.5, -0.6, -0.7]) {
    const bTot = mk(), bApp = mk(), bBel = mk();
    for (const t of all) {
      if (t.clvM1 >= thr) continue;
      add(bTot, t.sl, t.win);
      if (t.lupaApproved) add(bApp, t.sl, t.win);
      else                add(bBel, t.sl, t.win);
    }
    const delta = wrN(bTot) - baseWr;
    console.log(
      `  < ${thr.toFixed(1).padStart(4)}   ${String(bTot.n).padStart(6)}  ${retain(bTot, bBase).padStart(6)}  ` +
      `${wr(bTot).padStart(6)}  ${ev(bTot).padStart(10)}  ` +
      `${String(bApp.n).padStart(5)}  ${wr(bApp).padStart(6)}  ${String(bBel.n).padStart(5)}  ${wr(bBel).padStart(6)}` +
      `  ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`
    );
  }

  // ─── 4. CLV_M1 × score — ¿dónde aporta más? ─────────────────────────────

  console.log('\n── 4. GRID CLV_M1 × SCORE (umbral < -0.2 y < -0.4 sobre BELOW_THRESHOLD)\n');

  for (const thr of [-0.2, -0.4]) {
    console.log(`  CLV_M1 < ${thr}:`);
    console.log('  Score    N_sin   WR_sin    N_con   WR_con    ΔWR   retain');
    console.log('  ' + '─'.repeat(58));
    for (const sc of [2, 3, 4, 5, 6]) {
      const bSin = mk(), bCon = mk();
      for (const t of belowThresh) {
        if (t.score !== sc) continue;
        add(bSin, t.sl, t.win);
        if (t.clvM1 < thr) add(bCon, t.sl, t.win);
      }
      const delta = wrN(bCon) - wrN(bSin);
      console.log(
        `  sc=${sc}   ${String(bSin.n).padStart(6)}  ${wr(bSin).padStart(7)}   ${String(bCon.n).padStart(6)}  ${wr(bCon).padStart(7)}` +
        `   ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp  ${retain(bCon, bSin)}`
      );
    }
    console.log();
  }

  // ─── 5. Combinación CLV_M1 + wickRatio ───────────────────────────────────

  console.log('\n── 5. COMBINACIÓN CLV_M1 + MECHA SUPERIOR (wickRatio ≥ 0.3)\n');
  console.log('  Filtro                            N      WR      EV          ΔWR vs base');
  console.log('  ' + '─'.repeat(66));

  const combFilters: { label: string; fn: (t: TradeRec) => boolean }[] = [
    { label: 'sin filtro (base)',                fn: _ => true },
    { label: 'CLV_M1 < -0.2',                   fn: t => t.clvM1 < -0.2 },
    { label: 'CLV_M1 < -0.4',                   fn: t => t.clvM1 < -0.4 },
    { label: 'wick ≥ 0.3',                       fn: t => t.wickRatioM1 >= 0.3 },
    { label: 'CLV_M1 < -0.2 AND wick ≥ 0.3',    fn: t => t.clvM1 < -0.2 && t.wickRatioM1 >= 0.3 },
    { label: 'CLV_M1 < -0.4 AND wick ≥ 0.3',    fn: t => t.clvM1 < -0.4 && t.wickRatioM1 >= 0.3 },
    { label: 'CLV_M1 < -0.2 AND wick ≥ 0.4',    fn: t => t.clvM1 < -0.2 && t.wickRatioM1 >= 0.4 },
  ];

  for (const { label, fn } of combFilters) {
    const bTot = mk();
    for (const t of all) if (fn(t)) add(bTot, t.sl, t.win);
    const delta = wrN(bTot) - baseWr;
    console.log(
      `  ${label.padEnd(36)}${String(bTot.n).padStart(6)}  ${wr(bTot).padStart(6)}  ${ev(bTot).padStart(10)}  ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp`
    );
  }

  // ─── 6. IS vs OOS con el mejor umbral ────────────────────────────────────

  // Determinar mejor umbral automáticamente (max WR con n >= 3000)
  let bestThr = 0.0, bestWr = 0;
  for (const thr of [0.0, -0.1, -0.2, -0.3, -0.4, -0.5]) {
    const b = mk();
    for (const t of all) if (t.clvM1 < thr) add(b, t.sl, t.win);
    if (b.n >= 3000 && wrN(b) > bestWr) { bestWr = wrN(b); bestThr = thr; }
  }

  console.log(`\n── 6. IS vs OOS con mejor umbral (CLV_M1 < ${bestThr})\n`);
  console.log('  Universo              IS_WR  IS_n   OOS_WR OOS_n  diff');
  console.log('  ' + '─'.repeat(56));

  const groups = [
    { label: 'Sin filtro (base)',  fn: (_: TradeRec) => true,                   list: all },
    { label: `CLV_M1 < ${bestThr} (todos)`, fn: (t: TradeRec) => t.clvM1 < bestThr, list: all },
    { label: '  Lupa aprobadas',  fn: (t: TradeRec) => t.clvM1 < bestThr,      list: approved },
    { label: '  BELOW_THRESH',    fn: (t: TradeRec) => t.clvM1 < bestThr,      list: belowThresh },
  ];

  for (const { label, fn, list } of groups) {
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

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' RESUMEN EJECUTIVO\n');

  const bBest = mk();
  for (const t of all) if (t.clvM1 < bestThr) add(bBest, t.sl, t.win);
  const wrBest  = wrN(bBest);
  const evBest  = bBest.n > 0 ? (bBest.wins / bBest.n * 2 - 1) * (bBest.sumSl / bBest.n) : 0;
  const deltaWr = wrBest - baseWr;

  console.log(`  Sin filtro (base):          WR=${wr(bBase)}  n=${bBase.n}`);
  console.log(`  CLV_M1 < ${bestThr} (mejor umbral):  WR=${wr(bBest)}  n=${bBest.n}  retain=${retain(bBest, bBase)}`);
  console.log(`  Delta WR:                   ${deltaWr >= 0 ? '+' : ''}${deltaWr.toFixed(1)}pp`);
  console.log(`  EV:                         ${ev(bBest)}\n`);

  if (wrBest >= 80 && evBest > 0.1) {
    console.log('  ✅ CLV_M1 ES UN GATE VÁLIDO — IMPLEMENTAR IDEA A:');
    console.log(`     WR ${wrBest.toFixed(1)}% con EV ${evBest.toFixed(4)}%.`);
    console.log(`     Umbral recomendado: CLV_M1 < ${bestThr}`);
    console.log('     → Agregar como gate en Lupa o gate previo al Trigger.');
  } else if (wrBest >= 75 && evBest > 0) {
    console.log('  ✅ CLV_M1 MEJORA WR — IMPLEMENTAR:');
    console.log(`     WR ${wrBest.toFixed(1)}% (+${deltaWr.toFixed(1)}pp). Umbral: CLV_M1 < ${bestThr}`);
  } else if (deltaWr >= 5 && evBest > 0) {
    console.log('  ⚠️  CLV_M1 MEJORA MODERADAMENTE:');
    console.log(`     WR ${wrBest.toFixed(1)}% (+${deltaWr.toFixed(1)}pp). Evaluar combinación con Idea B (score boost).`);
  } else {
    console.log('  ❌ CLV_M1 NO APORTA EDGE SIGNIFICATIVO:');
    console.log(`     WR ${wrBest.toFixed(1)}% (+${deltaWr.toFixed(1)}pp) — diferencia marginal.`);
    console.log('     El CLV de la vela M1 no predice el resultado. Explorar Idea B o C.');
  }

  console.log('\n' + '═'.repeat(72) + '\n');
}

run().catch(console.error);
