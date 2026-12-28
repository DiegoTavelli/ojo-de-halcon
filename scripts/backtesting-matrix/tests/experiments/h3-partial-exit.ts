/**
 * test-profit/h3-partial-exit.ts
 *
 * H3 — Cierre parcial: 50% a 1×SL, 50% corre a 2×SL
 *
 * Hipótesis (Wilder Volatility System / Van Tharp):
 *   Cerrar la mitad al primer TP asegura ganancia mínima y deja correr
 *   el resto para capturar movimientos de alta magnitud.
 *   Con WR=72.8% el modelo tiene el edge suficiente para explotar este enfoque.
 *
 * Lógica de simulación:
 *   sim1 = rrRatio 1.0  (½ posición, TP en 1×SL)
 *   sim2 = rrRatio 2.0  (½ posición, TP en 2×SL)
 *
 *   sim1=SL               → -1.0R  (ambas mitades al SL)
 *   sim1=TP, sim2=TP      → +1.5R  (½×1R + ½×2R)
 *   sim1=TP, sim2=SL      → +0.5R  con SL movido a BE (mitad ganada, mitad en breakeven)
 *   sim1=TP, sim2=SL (sin BE) → 0.0R  (mitad ganada cancela mitad perdida)
 *
 * Se reportan dos variantes:
 *   Conservador: sim1=TP, sim2=SL → 0.0R  (sin mover SL a BE)
 *   Con BE:      sim1=TP, sim2=SL → +0.5R (SL segunda mitad a breakeven al hit del TP1)
 *
 * Baseline: 100% posición, TP = 1×SL, no parcial
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h3-partial-exit.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { extractFeatures } from '../../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../../framework/indicators/index';
import type { ImpulseState } from '../../framework/indicators/index';
import type { BarContext4h } from '../../framework/data/context-builder';

// ─── Config ──────────────────────────────────────────────────────────────────
const FROM = new Date('2024-06-01T00:00:00Z').getTime();
const TO   = Date.now();
const CTX  = 60 * 86_400_000;

const SIM_ATR_MULT = 0.20;
const SL_FLOOR_PCT = 0.5;

const PRODUCTION_SYMBOLS = [
  'SOLUSDT','NEARUSDT','ATOMUSDT','INJUSDT','LINKUSDT','PENDLEUSDT',
  'AVAXUSDT','DOTUSDT','SUIUSDT','APTUSDT','OPUSDT','ARBUSDT',
  'LDOUSDT','WLDUSDT','SEIUSDT','RUNEUSDT','TIAUSDT','ENAUSDT',
  'JUPUSDT','WIFUSDT','BNBUSDT','1000PEPEUSDT','RENDERUSDT','STRKUSDT',
  'XRPUSDT','ETHUSDT',
];

function passesThreshold(score: number, rsi1h: number, dir: 'SHORT' | 'LONG'): boolean {
  const rsi1hLow = dir === 'SHORT' ? rsi1h < 55 : rsi1h > 45;
  return score >= (rsi1hLow ? 5 : 7);
}

// ─── Tipos ───────────────────────────────────────────────────────────────────
type PartialOutcome = 'FULL_LOSS' | 'FULL_WIN' | 'HALF_WIN_BE' | 'HALF_WIN_NOTP2';

interface TradeSample {
  slDistPct: number;
  resultBase: 'TP' | 'SL';  // 100% a 1×
  outcome:    PartialOutcome;
}

// ─── R-múltiplo por outcome ───────────────────────────────────────────────────
function rMultiple(outcome: PartialOutcome, withBe: boolean): number {
  switch (outcome) {
    case 'FULL_LOSS':     return -1.0;
    case 'FULL_WIN':      return  1.5;   // 0.5×1R + 0.5×2R
    case 'HALF_WIN_BE':   return withBe ?  0.5 : 0.0;  // primera mitad ganada
    case 'HALF_WIN_NOTP2': return withBe ? 0.5 : 0.0;   // tp2 no tocado (OPEN)
  }
}

// ─── Core ────────────────────────────────────────────────────────────────────
async function run() {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' H3 — Cierre parcial: 50% a 1×SL + 50% a 2×SL');
  console.log(' Baseline: 100% posición con TP = 1×SL');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  const all: TradeSample[] = [];

  for (const sym of PRODUCTION_SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(14)}`);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const sigA = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    const sigB = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO, thresholdShort: 55, thresholdLong: 45,
    }).filter(s => s.fgOk).filter(s => {
      const inRange = s.dir === 'SHORT' ? s.m1Rsi >= 55 && s.m1Rsi < 60 : s.m1Rsi > 40 && s.m1Rsi <= 45;
      if (!inRange) return false;
      const rsi1h = s.ctx1h.rsi;
      return (s.dir === 'SHORT' ? rsi1h <= 55 : rsi1h >= 45) &&
             (s.dir === 'SHORT' ? s.ctx4h.s1 === 'BEAR' : s.ctx4h.s1 === 'BULL');
    });

    let symN = 0, symBaseWins = 0;
    let symFull = 0, symHalf = 0, symLoss = 0;

    for (const sig of [...sigA, ...sigB]) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      if (!passesThreshold(ft.lupaScoreV3, sig.ctx1h.rsi, sig.dir)) continue;

      const probe = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT });
      if (probe.result === 'OPEN') continue;
      const slPct  = Math.max(probe.slDistPct, SL_FLOOR_PCT);
      const rrBase = slPct / probe.slDistPct;

      // Baseline
      const simBase = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio: rrBase });
      if (simBase.result === 'OPEN') continue;

      // Mitad 1: TP en 1× (misma config que baseline)
      const sim1 = simBase;

      // Mitad 2: TP en 2× (misma entrada, SL sin mover)
      const sim2 = simulateTrade(sig, bars15m, { atrMult: SIM_ATR_MULT, rrRatio: rrBase * 2.0 });

      let outcome: PartialOutcome;
      if (sim1.result === 'SL') {
        outcome = 'FULL_LOSS';
        symLoss++;
      } else if (sim2.result === 'TP') {
        // Precio llegó a 2× → necesariamente pasó por 1× → ambas mitades ganaron
        outcome = 'FULL_WIN';
        symFull++;
      } else if (sim2.result === 'SL') {
        // TP1 tocado, luego precio revirtió al SL
        outcome = 'HALF_WIN_BE';
        symHalf++;
      } else {
        // TP1 tocado, TP2 no resuelto en ventana de 48h
        outcome = 'HALF_WIN_NOTP2';
        symHalf++;
      }

      all.push({ slDistPct: slPct, resultBase: simBase.result, outcome });
      symN++;
      if (simBase.result === 'TP') symBaseWins++;
    }

    const wrB    = symN > 0 ? (symBaseWins / symN * 100).toFixed(1) : '-';
    const pFull  = symN > 0 ? (symFull / symN * 100).toFixed(0) : '-';
    const pHalf  = symN > 0 ? (symHalf / symN * 100).toFixed(0) : '-';
    const pLoss  = symN > 0 ? (symLoss / symN * 100).toFixed(0) : '-';
    console.log(`N=${String(symN).padStart(4)}  WR_base=${wrB}%  full=${pFull}%  half=${pHalf}%  loss=${pLoss}%`);
  }

  // ─── Resumen global ──────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(70));
  console.log('RESUMEN GLOBAL\n');

  const n         = all.length;
  const avgSl     = all.reduce((a, t) => a + t.slDistPct, 0) / n;
  const baseWins  = all.filter(t => t.resultBase === 'TP').length;
  const fullWins  = all.filter(t => t.outcome === 'FULL_WIN').length;
  const halfWins  = all.filter(t => t.outcome === 'HALF_WIN_BE' || t.outcome === 'HALF_WIN_NOTP2').length;
  const fullLoss  = all.filter(t => t.outcome === 'FULL_LOSS').length;

  console.log(`  N total: ${n}`);
  console.log(`  Distribución de outcomes:`);
  console.log(`    FULL_WIN  (ambas mitades ganaron): ${fullWins}  (${(fullWins/n*100).toFixed(1)}%)`);
  console.log(`    HALF_WIN  (tp1 OK, tp2 no):        ${halfWins} (${(halfWins/n*100).toFixed(1)}%)`);
  console.log(`    FULL_LOSS (sl antes del tp1):       ${fullLoss}  (${(fullLoss/n*100).toFixed(1)}%)`);

  // ─── EV comparison ────────────────────────────────────────────────────────
  const evBase    = (baseWins / n * 1.0 - (n - baseWins) / n * 1.0) * avgSl;

  // H3 sin BE: HALF_WIN → 0R
  const sumH3NoBe = all.reduce((acc, t) => acc + rMultiple(t.outcome, false), 0);
  const evH3NoBe  = sumH3NoBe / n * avgSl;

  // H3 con BE: HALF_WIN → +0.5R
  const sumH3Be   = all.reduce((acc, t) => acc + rMultiple(t.outcome, true), 0);
  const evH3Be    = sumH3Be / n * avgSl;

  console.log('\n  EV por trade (en % del capital arriesgado):\n');
  console.log(`  ┌────────────────────────────────────────────────────┐`);
  console.log(`  │ Modelo              WR       avg R-múltiple   EV   │`);
  console.log(`  ├────────────────────────────────────────────────────┤`);
  const wrBase = baseWins / n;
  const rAvgNoBe = sumH3NoBe / n;
  const rAvgBe   = sumH3Be   / n;
  console.log(`  │ Baseline (1:1 sym)  ${(wrBase*100).toFixed(1)}%    1.000×SL        ${evBase >= 0 ? '+' : ''}${evBase.toFixed(4)}% │`);
  console.log(`  │ H3 sin BE          -       ${rAvgNoBe.toFixed(3)}×SL        ${evH3NoBe >= 0 ? '+' : ''}${evH3NoBe.toFixed(4)}% │`);
  console.log(`  │ H3 con BE          -       ${rAvgBe.toFixed(3)}×SL        ${evH3Be >= 0 ? '+' : ''}${evH3Be.toFixed(4)}% │`);
  console.log(`  └────────────────────────────────────────────────────┘`);

  const deltaNo = evH3NoBe - evBase;
  const deltaBe = evH3Be   - evBase;
  console.log(`\n  ΔEV sin BE: ${deltaNo >= 0 ? '+' : ''}${deltaNo.toFixed(4)}%`);
  console.log(`  ΔEV con BE: ${deltaBe >= 0 ? '+' : ''}${deltaBe.toFixed(4)}%`);

  // ─── Desglose por WR del segundo tramo ───────────────────────────────────
  const tp1hits  = all.filter(t => t.outcome !== 'FULL_LOSS');
  const tp2hits  = all.filter(t => t.outcome === 'FULL_WIN');
  const tp2WR    = tp1hits.length > 0 ? tp2hits.length / tp1hits.length * 100 : 0;

  console.log('\n  Análisis del segundo tramo (condicional: dado que TP1 fue tocado):');
  console.log(`    TP1 hit: ${tp1hits.length}  (${(tp1hits.length/n*100).toFixed(1)}% de todos los trades)`);
  console.log(`    TP2 hit dado TP1: ${tp2hits.length} / ${tp1hits.length} = ${tp2WR.toFixed(1)}%`);
  console.log(`    → ¿El precio continúa tras el primer TP?`);
  console.log(`      Si TP2_WR > 50%: tiene sentido dejar correr`);
  console.log(`      Si TP2_WR < 50%: precio revierte más veces de las que continúa`);

  console.log('\n' + '═'.repeat(70));
  console.log('INTERPRETACIÓN:');
  console.log('  H3 reduce el riesgo de "dejar correr y perder todo"');
  console.log('  BE stop: requiere mover SL a entry cuando TP1 se toca (infra a construir)');
  console.log('  TP2_WR condicional es el número clave: si es alto, H3 gana sentido');
  console.log('  Combinar con H1 o H2: score alto / ATR expansión → aplica H3 parcial');
  console.log('═'.repeat(70));
}

run().catch(console.error);
