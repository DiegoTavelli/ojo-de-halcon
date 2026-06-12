/**
 * tests/test-profit/h14-ppco-parallel-lupa.ts
 *
 * PPCO en paralelo con Lupa — nueva arquitectura propuesta.
 *
 * Idea: en lugar de que PPCO espere fijo 2 velas (H11/H13), PPCO corre
 * en paralelo desde el momento que Lupa detecta M1. Cada candle que cierra
 * se re-evalúa el gate. Se entra en la primera vela donde PPCO confirma,
 * sin importar si Lupa aprobó o no (el sizing viene del score Lupa igual).
 *
 * Esto resuelve el problema de H13 (entrada tarde en M1+2 fija) porque:
 *   - Si PPCO confirma en M1+1 → entrada más temprana, menos slip
 *   - Si tarda hasta M1+4 → el precio todavía no se movió (el gate lo detecta)
 *
 * Métricas centrales:
 *   1. En qué nPost confirma PPCO (distribución)
 *   2. WR desde ese punto de entrada
 *   3. Slip de precio M1 → entrada (% y ATR)
 *   4. Comparación: Lupa solo vs PPCO paralelo vs H13 (M1+2 fijo)
 *   5. IS vs OOS
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h14-ppco-parallel-lupa.ts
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
const NPOST_MAX    = 8;   // máximo velas post-M1 (= 2 horas)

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

/**
 * Evalúa PPCO con ventana rodante en nPost=N.
 * Usa las últimas 2 velas cerradas: (M1+N-1, M1+N).
 * rsiDrop acumula desde M1.
 * Nota: para N=1 usa (M1, M1+1) — la vela del pico como primera referencia.
 */
function ppcoRolling(
  m1Idx: number,
  m1Rsi: number,
  N: number,
  bars: { h: number; l: number; c: number }[],
  rsi: number[],
): { avgClv2: number; rsiDropN: number; passes: boolean } | null {
  const idxA = N === 1 ? m1Idx     : m1Idx + N - 1;
  const idxB = m1Idx + N;
  if (idxB >= bars.length) return null;
  const rN = rsi[idxB];
  if (isNaN(rN)) return null;
  const bA = bars[idxA], bB = bars[idxB];
  if (!bA || !bB) return null;
  const avgClv2  = (clvBar(bA) + clvBar(bB)) / 2;
  const rsiDropN = m1Rsi - rN;
  return { avgClv2, rsiDropN, passes: rsiDropN > 3 && avgClv2 < -0.2 };
}

interface Bucket {
  n: number; wins: number; sumSl: number;
  sumSlipPct: number; sumSlipAtr: number;
}
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0, sumSlipPct: 0, sumSlipAtr: 0 });
const add = (b: Bucket, sl: number, win: boolean, slipPct = 0, slipAtr = 0) => {
  b.n++; b.sumSl += sl; b.sumSlipPct += slipPct; b.sumSlipAtr += slipAtr;
  if (win) b.wins++;
};
const wr      = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const wrN_    = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const ev      = (b: Bucket) => {
  if (b.n === 0) return '   -   ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};
const slipPct = (b: Bucket) => b.n > 0 ? `${(b.sumSlipPct / b.n).toFixed(2)}%`   : '  -  ';
const slipAtr = (b: Bucket) => b.n > 0 ? `${(b.sumSlipAtr / b.n).toFixed(2)}ATR` : '  -  ';

interface TradeRec {
  win: boolean; sl: number; ts: number;
  score: number; lupaApproved: boolean;
  nPostEntry: number;        // vela donde PPCO confirmó (1-8), o -1 si nunca confirmó
  priceSlipPct: number;      // (m1Price - entryPrice) / m1Price × 100 — positivo = precio ya bajó
  priceSlipAtr: number;
  // Referencia: WR si hubiera entrado desde M1 directamente
  winIfM1: boolean; slIfM1: number;
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(74));
  console.log(' H14 — PPCO paralelo: entrada en primera vela que confirma (nPost 1-8)');
  console.log(' Pregunta: ¿PPCO paralelo mejora el WR real vs entrada fija en M1+2?');
  console.log(` IS: 2024-06→2025-06  |  OOS: 2025-06→hoy  |  nPost_max=${NPOST_MAX}`);
  console.log('═'.repeat(74) + '\n');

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

        const lupaApproved = passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir);
        const m1Price = bars15m[sig.m1Idx].c;

        // ATR 4h en precio al momento del M1
        const bar4hIdx = bars4h.findIndex(b => b.ts >= sig.ts);
        const atrPx    = bar4hIdx >= 0 ? (atr4hArr[bar4hIdx] ?? 0) : 0;
        const atrPct   = atrPx > 0 && m1Price > 0 ? (atrPx / m1Price) * 100 : 0;

        // Referencia: WR desde M1 (H11 baseline)
        const simM1 = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
        if (simM1.result === 'OPEN') continue;

        // Buscar primera nPost (1..NPOST_MAX) donde PPCO confirma
        let nPostEntry = -1;
        let entryWin   = false;
        let entrySl    = 0;
        let slipPctVal = 0;
        let slipAtrVal = 0;

        for (let N = 1; N <= NPOST_MAX; N++) {
          const pp = ppcoRolling(sig.m1Idx, sig.m1Rsi, N, bars15m as any, rsi15m);
          if (!pp?.passes) continue;

          const entryBar = bars15m[sig.m1Idx + N];
          if (!entryBar) break;

          const sim = simulateTrade(
            { ...sig, m1Idx: sig.m1Idx + N },
            bars15m,
            { atrMult: SIM_ATR_MULT },
          );
          if (sim.result === 'OPEN') break;

          nPostEntry = N;
          entryWin   = sim.result === 'TP';
          entrySl    = Math.max(sim.slDistPct, SL_FLOOR);
          slipPctVal = ((m1Price - entryBar.c) / m1Price) * 100;
          slipAtrVal = atrPct > 0 ? slipPctVal / atrPct : 0;
          break;
        }

        if (nPostEntry === -1) continue; // PPCO nunca confirmó en la ventana

        const rec: TradeRec = {
          win: entryWin, sl: entrySl, ts: sig.ts,
          score: ft.lupaScoreV3, lupaApproved,
          nPostEntry, priceSlipPct: slipPctVal, priceSlipAtr: slipAtrVal,
          winIfM1: simM1.result === 'TP',
          slIfM1:  Math.max(simM1.slDistPct, SL_FLOOR),
        };

        if (lupaApproved) { approved.push(rec); nApp++; }
        else              { belowThresh.push(rec); nBel++; }
      }
    }

    console.log(`aprobadas=${nApp} below=${nBel}`);
  }

  const all = [...approved, ...belowThresh];

  // ─── 1. Comparación global de estrategias ────────────────────────────────

  // H14: entrada en primera vela PPCO (nPost 1-NPOST_MAX)
  // Ref M1: WR si hubieran entrado en M1 (H11 optimista)

  const bH14all = mk(), bH14app = mk(), bH14bel = mk();
  const bRefM1all = mk();

  for (const t of all) {
    add(bH14all, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
    add(bRefM1all, t.slIfM1, t.winIfM1);
  }
  for (const t of approved)    add(bH14app, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
  for (const t of belowThresh) add(bH14bel, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);

  console.log('\n' + '─'.repeat(74));
  console.log('\n── 1. COMPARACIÓN GLOBAL DE ESTRATEGIAS\n');
  console.log('  Estrategia                      N       WR      EV          slip%   slipATR');
  console.log('  ' + '─'.repeat(72));

  const fmtRow = (label: string, b: Bucket) =>
    `  ${label.padEnd(32)}${String(b.n).padStart(6)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}  ${slipPct(b).padStart(7)} ${slipAtr(b).padStart(8)}`;

  console.log(fmtRow('Ref M1 (H11 optimista, todos)',  bRefM1all));
  console.log(fmtRow('H14 PPCO paralelo (todos)',      bH14all));
  console.log(fmtRow('  Lupa aprobadas + PPCO',        bH14app));
  console.log(fmtRow('  BELOW + PPCO paralelo',        bH14bel));

  // ─── 2. Distribución por nPost ────────────────────────────────────────────

  console.log('\n── 2. DISTRIBUCIÓN: en qué vela confirma PPCO\n');
  console.log('  nPost  N_tot   N_app   N_bel   WR_tot  WR_app  WR_bel  slip%   slipATR');
  console.log('  ' + '─'.repeat(72));

  for (let N = 1; N <= NPOST_MAX; N++) {
    const bTot = mk(), bApp = mk(), bBel = mk();
    for (const t of all)        if (t.nPostEntry === N) add(bTot, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
    for (const t of approved)   if (t.nPostEntry === N) add(bApp, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
    for (const t of belowThresh)if (t.nPostEntry === N) add(bBel, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
    console.log(
      `  n=${N}   ${String(bTot.n).padStart(5)}  ${String(bApp.n).padStart(5)}  ${String(bBel.n).padStart(5)}` +
      `   ${wr(bTot).padStart(6)}  ${wr(bApp).padStart(6)}  ${wr(bBel).padStart(6)}` +
      `  ${slipPct(bTot).padStart(7)} ${slipAtr(bTot).padStart(8)}`
    );
  }

  // ─── 3. Slip de precio: distribución de cuánto se movió antes de entrar ──

  console.log('\n── 3. SLIP DE PRECIO M1 → ENTRADA (percentiles)\n');

  const slipsAll = all.map(t => t.priceSlipPct).sort((a, b) => a - b);
  const pct = (arr: number[], p: number) => arr[Math.floor(arr.length * p / 100)] ?? 0;

  console.log('  Percentil   slip%   Interpretación');
  console.log('  ' + '─'.repeat(50));
  for (const [p, label] of [[10,'10% de trades entró aquí o antes'],[25,''],[50,'mediana'],[75,''],[90,'10% de trades ya movió tanto']]) {
    console.log(`  p${String(p).padStart(2)}         ${pct(slipsAll, p as number).toFixed(2)}%   ${label}`);
  }

  // Cuántos entran con precio a favor (slip negativo = precio subió, SHORT se pone mejor)
  const favorable = all.filter(t => t.priceSlipPct < 0).length;
  const neutral   = all.filter(t => Math.abs(t.priceSlipPct) < 0.1).length;
  const late      = all.filter(t => t.priceSlipPct > 0.5).length;
  console.log(`\n  Precio subió desde M1 (entrada mejor):  ${favorable} (${(favorable/all.length*100).toFixed(1)}%)`);
  console.log(`  Precio casi igual (slip < 0.1%):        ${neutral} (${(neutral/all.length*100).toFixed(1)}%)`);
  console.log(`  Precio bajó >0.5% (entrada tardía):     ${late} (${(late/all.length*100).toFixed(1)}%)`);

  // ─── 4. WR por bucket de slip ─────────────────────────────────────────────

  console.log('\n── 4. WR SEGÚN SLIP DE PRECIO\n');
  console.log('  Bucket slip     N      WR      EV');
  console.log('  ' + '─'.repeat(44));

  const slipBuckets: { label: string; fn: (t: TradeRec) => boolean }[] = [
    { label: 'slip < -0.5% (mejor)',   fn: t => t.priceSlipPct < -0.5 },
    { label: 'slip [-0.5%, 0%)',        fn: t => t.priceSlipPct >= -0.5 && t.priceSlipPct < 0 },
    { label: 'slip [0%, 0.3%)',         fn: t => t.priceSlipPct >= 0 && t.priceSlipPct < 0.3 },
    { label: 'slip [0.3%, 0.7%)',       fn: t => t.priceSlipPct >= 0.3 && t.priceSlipPct < 0.7 },
    { label: 'slip >= 0.7% (tardía)',   fn: t => t.priceSlipPct >= 0.7 },
  ];

  for (const { label, fn } of slipBuckets) {
    const b = mk();
    for (const t of all) if (fn(t)) add(b, t.sl, t.win);
    console.log(`  ${label.padEnd(22)}  ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}  ${ev(b)}`);
  }

  // ─── 5. IS vs OOS ─────────────────────────────────────────────────────────

  console.log('\n── 5. IS vs OOS\n');
  console.log('  Universo           IS_WR  IS_n   OOS_WR OOS_n  diff');
  console.log('  ' + '─'.repeat(55));

  const groups = [
    { label: 'Ref M1 (H11)',     list: all,        useM1: true  },
    { label: 'H14 PPCO paralelo',list: all,        useM1: false },
    { label: '  Lupa aprobadas', list: approved,   useM1: false },
    { label: '  BELOW_THRESH',   list: belowThresh,useM1: false },
  ];

  for (const { label, list, useM1 } of groups) {
    const is = mk(), oos = mk();
    for (const t of list) {
      const w  = useM1 ? t.winIfM1 : t.win;
      const sl = useM1 ? t.slIfM1  : t.sl;
      t.ts < FROM_OOS ? add(is, sl, w) : add(oos, sl, w);
    }
    const diff = wrN_(is) - wrN_(oos);
    const stable = Math.abs(diff) < 5 ? '✓' : Math.abs(diff) < 10 ? '~' : '✗';
    console.log(
      `  ${label.padEnd(20)} ${wr(is).padStart(6)} ${String(is.n).padStart(5)}` +
      `   ${wr(oos).padStart(6)} ${String(oos.n).padStart(5)}  ${stable} (${diff >= 0 ? '+' : ''}${diff.toFixed(1)}pp)`
    );
  }

  // ─── Resumen ejecutivo ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(74));
  console.log(' RESUMEN EJECUTIVO\n');

  const wrH14   = wrN_(bH14all);
  const wrRef   = wrN_(bRefM1all);
  const wrApp   = wrN_(bH14app);
  const wrBel   = wrN_(bH14bel);
  const evH14   = bH14all.n > 0 ? (bH14all.wins / bH14all.n * 2 - 1) * (bH14all.sumSl / bH14all.n) : 0;
  const slipAvg = bH14all.n > 0 ? bH14all.sumSlipAtr / bH14all.n : 0;

  // Cuánto recupera de los 35pp que perdía H13
  const h13Wr  = 47.9; // benchmark fijo del H13
  const recov  = wrH14 - h13Wr;

  console.log(`  H11 (referencia optimista, M1):   WR=${wrRef.toFixed(1)}%  n=${bRefM1all.n}`);
  console.log(`  H13 (M1+2 fijo, real anterior):   WR=${h13Wr}%  n=${bH14all.n} (ref)`);
  console.log(`  H14 (PPCO paralelo, primera conf): WR=${wrH14.toFixed(1)}%  n=${bH14all.n}  slip=${slipAvg.toFixed(2)}ATR`);
  console.log(`    Lupa aprobadas + PPCO:           WR=${wrApp.toFixed(1)}%  n=${bH14app.n}`);
  console.log(`    BELOW_THRESHOLD + PPCO paralelo: WR=${wrBel.toFixed(1)}%  n=${bH14bel.n}`);
  console.log(`  Recuperado vs H13:                 ${recov >= 0 ? '+' : ''}${recov.toFixed(1)}pp\n`);

  if (wrH14 >= 75 && evH14 > 0) {
    console.log('  ✅ ARQUITECTURA VÁLIDA — IMPLEMENTAR:');
    console.log(`     WR ${wrH14.toFixed(1)}% con EV positivo. PPCO paralelo justifica la entrada.`);
    console.log(`     Slip promedio ${slipAvg.toFixed(2)} ATR — dentro del R:R 1:1.`);
  } else if (wrH14 >= 60 && evH14 > 0) {
    console.log('  ⚠️  MEJORA REAL vs H13 pero no llega a H11:');
    console.log(`     WR ${wrH14.toFixed(1)}% — recupera ${recov.toFixed(1)}pp vs M1+2 fijo.`);
    console.log('     Evaluar si vale implementar con sizing reducido o solo para aprobadas.');
  } else if (wrH14 > h13Wr + 3) {
    console.log(`  ⚠️  MEJORA MARGINAL vs H13 (+${recov.toFixed(1)}pp) pero EV negativo.`);
    console.log('     No suficiente para justificar la complejidad del cambio de arquitectura.');
  } else {
    console.log('  ❌ SIN MEJORA SIGNIFICATIVA:');
    console.log(`     WR ${wrH14.toFixed(1)}% — no supera M1+2 fijo (${h13Wr}%).`);
    console.log('     El problema no es dónde en la ventana se entra sino el mecanismo en sí.');
  }

  console.log('\n' + '═'.repeat(74) + '\n');
}

run().catch(console.error);
