/**
 * tests/test-profit/h12-ppco-rolling-window.ts
 *
 * PPCO ventana rodante — ¿conviene evaluar más allá de la vela 2?
 *
 * H11 evaluaba PPCO exactamente en nPost=2 (velas M1+1 y M1+2) y reseteaba si fallaba.
 * Esta hipótesis extiende la ventana: si el gate no pasa en nPost=2, seguir evaluando
 * en nPost=3, 4, 5, 6, 7, 8 con ventana RODANTE (últimas 2 velas cerradas).
 *
 * Métricas nuevas vs H11:
 *   - priceSlipPct: cuánto % del precio ya se movió desde el pico al entrar
 *   - priceSlipAtr:  el mismo slip normalizado por ATR 4h (comparable entre símbolos)
 *   - nPostEntry: en qué vela se activó el gate por primera vez
 *
 * Pregunta central:
 *   ¿El WR extra de entradas en nPost=3-8 compensa el slip de precio?
 *   ¿A partir de qué nPost el slip empieza a comer el R:R?
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h12-ppco-rolling-window.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi, calcAtrRatio } from '../../framework/indicators/index';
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
const NPOST_MAX    = 8;   // máximo de velas post-M1 a evaluar (= 2 horas)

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
 * Evalúa el gate PPCO con ventana RODANTE en nPost=N.
 * Usa las últimas 2 velas cerradas: (M1+N-1, M1+N).
 * rsiDrop siempre desde M1 hasta M1+N (acumula con el tiempo).
 */
function ppcoAtN(
  m1Idx: number,
  m1Rsi: number,
  N: number,
  bars: { h: number; l: number; c: number }[],
  rsi: number[],
): {
  avgClv2: number;
  rsiDropN: number;
  clvPrev: number;
  clvCurr: number;
  passes: boolean;
} | null {
  const idxPrev = m1Idx + N - 1;
  const idxCurr = m1Idx + N;
  if (idxCurr >= bars.length) return null;
  const rN = rsi[idxCurr];
  if (isNaN(rN)) return null;

  const bPrev = bars[idxPrev];
  const bCurr = bars[idxCurr];
  if (!bPrev || !bCurr) return null;

  const clvPrev = clvBar(bPrev);
  const clvCurr = clvBar(bCurr);
  const avgClv2 = (clvPrev + clvCurr) / 2;
  const rsiDropN = m1Rsi - rN;

  return {
    avgClv2,
    rsiDropN,
    clvPrev,
    clvCurr,
    passes: rsiDropN > 3 && avgClv2 < -0.2,
  };
}

interface Bucket { n: number; wins: number; sumSl: number; sumSlip: number; sumSlipAtr: number }
const mk  = (): Bucket => ({ n: 0, wins: 0, sumSl: 0, sumSlip: 0, sumSlipAtr: 0 });
const add = (b: Bucket, sl: number, win: boolean, slip = 0, slipAtr = 0) => {
  b.n++; b.sumSl += sl; b.sumSlip += slip; b.sumSlipAtr += slipAtr;
  if (win) b.wins++;
};
const wr    = (b: Bucket) => b.n > 0 ? `${(b.wins / b.n * 100).toFixed(1)}%` : '  -  ';
const wrN   = (b: Bucket) => b.n > 0 ? b.wins / b.n * 100 : 0;
const ev    = (b: Bucket) => {
  if (b.n === 0) return '   -   ';
  const v = (b.wins / b.n * 2 - 1) * (b.sumSl / b.n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
};
const avgSlip    = (b: Bucket) => b.n > 0 ? (b.sumSlip / b.n).toFixed(2) + '%' : '  -  ';
const avgSlipAtr = (b: Bucket) => b.n > 0 ? (b.sumSlipAtr / b.n).toFixed(2) + ' ATR' : '  -  ';

// ─── Trade record ─────────────────────────────────────────────────────────────

interface TradeRec {
  win: boolean;
  sl: number;
  ts: number;
  score: number;
  nPostEntry: number;        // vela donde el gate pasó por primera vez (2-8)
  priceSlipPct: number;      // % que ya cayó el precio desde el pico al entrar
  priceSlipAtr: number;      // priceSlipPct / ATR4h% (normalizado)
  rsiDropAtEntry: number;
  avgClvAtEntry: number;
}

// ─── Core ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n' + '═'.repeat(76));
  console.log(' H12 — PPCO ventana rodante: evaluar más allá de la vela 2');
  console.log(' Pregunta: ¿WR extra de nPost=3-8 compensa el slip de precio?');
  console.log(` IS: 2024-06→2025-06  |  OOS: 2025-06→hoy  |  nPost_max=${NPOST_MAX}`);
  console.log('═'.repeat(76) + '\n');

  // Referencia H11 (solo nPost=2) vs H12 (ventana rodante hasta nPost_max)
  const refH11:  TradeRec[] = [];   // gate pasa en exactamente nPost=2
  const rescueH12: TradeRec[] = []; // gate pasa en nPost=2..8 (primera aparición)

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

    // ATR 4h en precio (para normalizar slip) — c.atr ya es en precio
    const atr4hPrice = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk && s.dir === 'SHORT');

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk && s.dir === 'SHORT').filter((s: RawSignal) => {
      const inRange = s.m1Rsi >= 55 && s.m1Rsi < 60;
      if (!inRange) return false;
      return s.ctx1h.rsi <= 55 && s.ctx4h.s1 === 'BEAR';
    });

    let nH11 = 0, nH12new = 0;

    for (const sigs of [sigA, sigB]) {
      for (const sig of sigs) {
        const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h as string[], bars4hTs);
        if (!ft) continue;
        if (passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;
        if (ft.lupaScoreV3 < 2 || ft.lupaScoreV3 > 6) continue;

        const m1Idx   = sig.m1Idx;
        const m1Price = bars15m[m1Idx].c;

        // ATR 4h en precio al momento del M1
        const bar4hTs = bars4h.findIndex(b => b.ts >= sig.ts);
        const atrPx   = bar4hTs >= 0 ? (atr4hPrice[bar4hTs] ?? 0) : 0;
        const atrPct  = atrPx > 0 && m1Price > 0 ? (atrPx / m1Price) * 100 : 0;

        // Buscar primera nPost donde pasa el gate (2..NPOST_MAX)
        let entryFound = false;
        for (let N = 2; N <= NPOST_MAX; N++) {
          const pp = ppcoAtN(m1Idx, sig.m1Rsi, N, bars15m as any, rsi15m);
          if (!pp || !pp.passes) continue;

          // Entry: precio de cierre de la vela M1+N
          const entryBar = bars15m[m1Idx + N];
          if (!entryBar) break;

          // Slip: cuánto bajó el precio desde M1.c hasta entryBar.c (SHORT: bajó = positivo)
          const slipPct    = ((m1Price - entryBar.c) / m1Price) * 100;
          const slipAtr    = atrPct > 0 ? slipPct / atrPct : 0;

          // Simular trade desde esta vela de entrada
          const simEntry = simulateTrade(
            { ...sig, m1Idx: m1Idx + N },
            bars15m,
            { atrMult: SIM_ATR_MULT },
          );
          if (simEntry.result === 'OPEN') break;

          const sl  = Math.max(simEntry.slDistPct, SL_FLOOR);
          const win = simEntry.result === 'TP';

          const rec: TradeRec = {
            win, sl, ts: sig.ts,
            score: ft.lupaScoreV3,
            nPostEntry: N,
            priceSlipPct: slipPct,
            priceSlipAtr: slipAtr,
            rsiDropAtEntry: pp.rsiDropN,
            avgClvAtEntry: pp.avgClv2,
          };

          if (N === 2) { refH11.push(rec); nH11++; }
          else         { rescueH12.push(rec); nH12new++; }

          entryFound = true;
          break; // solo primera aparición
        }

        void entryFound;
      }
    }

    console.log(`h11_n2=${nH11}  h12_new=${nH12new}`);
  }

  // ─── Resultados ───────────────────────────────────────────────────────────

  const allRescue = [...refH11, ...rescueH12];

  console.log('\n' + '─'.repeat(76));

  // 1. Resumen global
  const bH11 = mk(), bH12all = mk(), bH12new = mk();
  for (const t of refH11)    add(bH11,    t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
  for (const t of allRescue) add(bH12all, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
  for (const t of rescueH12) add(bH12new, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);

  console.log('\n── 1. COMPARACIÓN GLOBAL\n');
  console.log('  Universo                  N      WR      EV          slip%    slipATR');
  console.log('  ' + '─'.repeat(70));
  const fmt = (label: string, b: Bucket) =>
    `  ${label.padEnd(25)}  ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}  ` +
    `${avgSlip(b).padStart(8)}  ${avgSlipAtr(b).padStart(8)}`;
  console.log(fmt('H11 base (solo nPost=2)',  bH11));
  console.log(fmt('H12 nPost=2..8 (todos)',   bH12all));
  console.log(fmt('H12 solo nPost=3..8 (+)',  bH12new));

  // 2. Desglose por nPost
  console.log('\n── 2. DESGLOSE POR nPost (vela de entrada)\n');
  console.log('  nPost  N       WR      EV          slip%    slipATR   ΔWR vs H11');
  console.log('  ' + '─'.repeat(70));

  const h11Wr = wrN(bH11);
  for (let N = 2; N <= NPOST_MAX; N++) {
    const b = mk();
    const src = N === 2 ? refH11 : rescueH12;
    for (const t of src) if (t.nPostEntry === N) add(b, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
    const delta = wrN(b) - h11Wr;
    const label = N === 2 ? '(H11 ref)' : '';
    console.log(
      `  n=${N}   ${String(b.n).padStart(5)}  ${wr(b).padStart(6)}  ${ev(b).padStart(10)}  ` +
      `${avgSlip(b).padStart(8)}  ${avgSlipAtr(b).padStart(8)}` +
      `   ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pp ${label}`
    );
  }

  // 3. Slip vs WR — tabla de rentabilidad neta
  console.log('\n── 3. ANÁLISIS RENTABILIDAD NETA (WR en % − slip en ATR como coste)\n');
  console.log('  nPost  WR       slip ATR   WR_neta*   favorable?');
  console.log('  ' + '─'.repeat(52));
  console.log('  (* WR_neta = EV normalizado: penaliza WR por slip relativo al ATR)');

  for (let N = 2; N <= NPOST_MAX; N++) {
    const b = mk();
    const src = N === 2 ? refH11 : rescueH12;
    for (const t of src) if (t.nPostEntry === N) add(b, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
    if (b.n === 0) { console.log(`  n=${N}     -       -          -          -`); continue; }
    const wrPct  = wrN(b);
    const slAtr  = b.sumSlipAtr / b.n;
    // WR neta: penaliza el WR por el slip expresado como fracción del SL promedio
    const slPct  = b.sumSl / b.n;
    const slipFracSl = slPct > 0 ? (b.sumSlipPct / b.n) / slPct : 0;
    const wrNeta = wrPct - slipFracSl * 100 * 0.5; // proxy: slip como % del SL erosiona 50% del EV
    const ok = wrNeta >= h11Wr - 2 ? '✓ favorable' : wrNeta >= h11Wr - 5 ? '~ marginal' : '✗ no compensa';
    console.log(
      `  n=${N}   ${wrPct.toFixed(1)}%   ${slAtr.toFixed(2)} ATR   ${wrNeta.toFixed(1)}%     ${ok}`
    );
  }

  // 4. Cap óptimo — cuál es el nPost_max que maximiza volumen sin degradar WR
  console.log('\n── 4. CAP ÓPTIMO — acumulado desde nPost=2 hasta N\n');
  console.log('  hasta nPost  N_total   WR      EV          slip%    slipATR');
  console.log('  ' + '─'.repeat(65));

  for (let maxN = 2; maxN <= NPOST_MAX; maxN++) {
    const b = mk();
    for (const t of allRescue) {
      if (t.nPostEntry <= maxN) add(b, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);
    }
    const marker = maxN === 2 ? ' ← H11' : '';
    console.log(
      `  hasta n=${maxN}   ${String(b.n).padStart(6)}   ${wr(b).padStart(6)}  ${ev(b).padStart(10)}  ` +
      `${avgSlip(b).padStart(8)}  ${avgSlipAtr(b).padStart(8)}${marker}`
    );
  }

  // 5. IS vs OOS con el cap ganador (el que maximiza volumen sin WR < H11 − 2pp)
  // Determinar cap ganador automáticamente
  let bestCap = 2;
  for (let maxN = NPOST_MAX; maxN >= 2; maxN--) {
    const b = mk();
    for (const t of allRescue) if (t.nPostEntry <= maxN) add(b, t.sl, t.win);
    if (wrN(b) >= h11Wr - 2 && b.n >= bH11.n * 1.1) { bestCap = maxN; break; }
  }

  console.log(`\n── 5. IS vs OOS con cap óptimo (nPost≤${bestCap})\n`);
  console.log('  Universo              IS_WR  IS_n   OOS_WR OOS_n  diff');
  console.log('  ' + '─'.repeat(56));

  const cases = [
    { label: 'H11 (nPost=2)',        list: refH11,    cap: 2 },
    { label: `H12 (nPost≤${bestCap})`, list: allRescue, cap: bestCap },
  ];

  for (const { label, list, cap } of cases) {
    const is = mk(), oos = mk();
    for (const t of list) {
      if (t.nPostEntry > cap) continue;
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

  console.log('\n' + '═'.repeat(76));
  console.log(' RESUMEN EJECUTIVO\n');

  const bCap = mk();
  for (const t of allRescue) if (t.nPostEntry <= bestCap) add(bCap, t.sl, t.win, t.priceSlipPct, t.priceSlipAtr);

  const extraTrades = bCap.n - bH11.n;
  const wrDelta     = wrN(bCap) - h11Wr;
  const slipDelta   = bCap.n > 0 ? bCap.sumSlipAtr / bCap.n : 0;

  console.log(`  H11 referencia (nPost=2):    WR=${wr(bH11)}  n=${bH11.n}  slip=${avgSlipAtr(bH11)}`);
  console.log(`  H12 cap óptimo (nPost≤${bestCap}):   WR=${wr(bCap)}  n=${bCap.n}  slip=${avgSlipAtr(bCap)}`);
  console.log(`  Trades adicionales rescatados: +${extraTrades}`);
  console.log(`  Delta WR: ${wrDelta >= 0 ? '+' : ''}${wrDelta.toFixed(1)}pp`);
  console.log(`  Slip promedio: ${slipDelta.toFixed(2)} ATR\n`);

  if (wrDelta >= -2 && extraTrades > 0 && slipDelta < 1.0) {
    console.log(`  ✅ AMPLIAR VENTANA A nPost≤${bestCap}:`);
    console.log(`     WR se mantiene (${wrDelta >= 0 ? '+' : ''}${wrDelta.toFixed(1)}pp) y rescata ${extraTrades} trades extra.`);
    console.log(`     Slip de ${slipDelta.toFixed(2)} ATR no compromete el R:R 1:1.`);
    console.log(`     → Actualizar motor: evaluar hasta nPost=${bestCap} (${bestCap * 15} min post-pico).`);
  } else if (wrDelta < -5 || slipDelta >= 1.5) {
    console.log('  ❌ NO AMPLIAR VENTANA:');
    console.log(`     WR cae ${Math.abs(wrDelta).toFixed(1)}pp y/o slip=${slipDelta.toFixed(2)} ATR erosiona el R:R.`);
    console.log('     → Mantener H11: evaluar solo en nPost=2 y resetear si falla.');
  } else {
    console.log(`  ⚠️  AMPLIAR CON CAUTELA (nPost≤${bestCap}):`);
    console.log(`     WR ${wrDelta >= 0 ? '+' : ''}${wrDelta.toFixed(1)}pp con slip=${slipDelta.toFixed(2)} ATR — zona marginal.`);
    console.log('     Monitorear 30 trades reales antes de confirmar el cambio.');
  }

  console.log('\n' + '═'.repeat(76) + '\n');
}

run().catch(console.error);
