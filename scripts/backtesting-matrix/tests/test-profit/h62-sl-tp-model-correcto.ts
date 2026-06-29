/**
 * h62-sl-tp-model-correcto.ts
 *
 * Igual a h61 pero aplicando el gate COMPLETO de producción para M1A.
 *
 * ── El bug de h60/h61 ─────────────────────────────────────────────────────────
 *
 * h60/h61 aplicaban evaluateCIMA() para CIMA (correcto) pero NO aplicaban
 * evaluateM1A() para M1A. Resultado: incluían todas las señales VAV no-anchor,
 * que producción DESCARTA. Eso bajó el WR de 69-74% (gates.ts) a 57%.
 *
 * ── Gate correcto de producción ───────────────────────────────────────────────
 *
 * M1A:  evaluateM1A(sig).gate === true
 *         anchorFired → tiers 1-4, WR ~69-74%
 *         VAV + rsi1hNorm ≤ 40 → VAV_RESCUE, WR ~60%
 *         VAV + rsi1hNorm > 40 → DISCARD
 *
 * CIMA: evaluateCIMA(sig, shapeCtx).gate === true
 *         score ≥ 3 → operar
 *
 * ── Hipótesis ─────────────────────────────────────────────────────────────────
 *
 * Con el modelo correcto WR debería estar en rango 70-86%.
 * Si WR sube, los parámetros óptimos de SL/TP pueden diferir de h61.
 * Con WR más alto, Kelly soporta RR más alto y ATR=0 se vuelve más válido.
 *
 * ── Matriz ────────────────────────────────────────────────────────────────────
 *
 *   atrMult: [0.0, 0.10, 0.20, 0.30, 0.40]
 *   rrRatio: [0.7, 0.8, 1.0, 1.2, 1.5, 2.0]
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h62-sl-tp-model-correcto.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateM1A, evaluateCIMA }            from '../../framework/engine/gates';

const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'XRPUSDT', 'ADAUSDT',
  'APTUSDT', 'DOGEUSDT', 'XMRUSDT', 'BNBUSDT',
  'LINKUSDT', 'AVAXUSDT', 'NEARUSDT', 'INJUSDT',
  'OPUSDT', 'ARBUSDT', 'WLDUSDT', 'DOTUSDT',
];

const TO   = Date.now();
const FROM = TO - 90 * 86_400_000;
const CTX  = 60 * 86_400_000;

const ATR_MULTS = [0.0, 0.10, 0.20, 0.30, 0.40];
const RR_RATIOS = [0.7, 0.8, 1.0, 1.2, 1.5, 2.0];
const MAX_BARS  = 192;

interface Cell { tp: number; sl: number; pnl: number; slPct: number; }
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0, slPct: 0 });

interface MecMatrix { m1a: Cell[][]; cima: Cell[][]; }
const mkMx = (): MecMatrix => ({
  m1a:  ATR_MULTS.map(() => RR_RATIOS.map(() => mkCell())),
  cima: ATR_MULTS.map(() => RR_RATIOS.map(() => mkCell())),
});

async function runSymbol(sym: string) {
  process.stdout.write(`  ${sym}...`);
  const [b15m, b1h, b4h] = await Promise.all([
    fetchCandles(sym, '15m', FROM - CTX, TO),
    fetchCandles(sym, '1h',  FROM - CTX, TO),
    fetchCandles(sym, '4h',  FROM - CTX, TO),
  ]);

  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

  const mx = mkMx();
  let nM1a = 0, nCima = 0;
  let discardedM1a = 0, discardedCima = 0;

  for (const sig of sigs) {
    let isCima = false;

    if (sig.mechanism === 'M1A') {
      const m1aGate = evaluateM1A(sig);
      if (!m1aGate.gate) { discardedM1a++; continue; }
    } else {
      // CIMA — usar sig.rsiShape como ShapeContext
      const shapeCtx = sig.rsiShape ?? { shape: undefined };
      const cimaGate = evaluateCIMA(sig, shapeCtx as any);
      if (!cimaGate.gate) { discardedCima++; continue; }
      isCima = true;
    }

    const triggerIdx = sig.m1Idx + 1;
    if (triggerIdx >= b15m.length) continue;

    const baseCheck = simulateTrade(sig, b15m, { atrMult: 0.20, rrRatio: 1.0, maxBars: MAX_BARS });
    if (baseCheck.result === 'OPEN') continue;

    if (isCima) nCima++; else nM1a++;
    const targetMx = isCima ? mx.cima : mx.m1a;

    for (let ai = 0; ai < ATR_MULTS.length; ai++) {
      for (let ri = 0; ri < RR_RATIOS.length; ri++) {
        const res = simulateTrade(sig, b15m, {
          atrMult: ATR_MULTS[ai],
          rrRatio: RR_RATIOS[ri],
          maxBars: MAX_BARS,
        });
        if (res.result === 'OPEN') continue;

        const cell = targetMx[ai][ri];
        if (res.result === 'TP') { cell.tp++; cell.pnl += RR_RATIOS[ri]; }
        else                     { cell.sl++; cell.pnl -= 1.0; }
        cell.slPct += res.slDistPct;
      }
    }
  }

  console.log(` M1A=${nM1a}(disc:${discardedM1a}) CIMA=${nCima}(disc:${discardedCima})`);
  return { sym, nM1a, nCima, mx };
}

function reportMec(label: string, consN: number, consMx: Cell[][]) {
  const prodAi = ATR_MULTS.indexOf(0.20);
  const prodRi = RR_RATIOS.indexOf(1.0);
  const prodC  = consMx[prodAi][prodRi];
  const prodN  = prodC.tp + prodC.sl;
  const prodEV = prodN ? prodC.pnl / prodN : 0;
  const prodWR = prodN ? prodC.tp / prodN * 100 : 0;

  console.log(`\n${'═'.repeat(76)}`);
  console.log(` ${label} | n=${consN}`);
  console.log(`${'═'.repeat(76)}`);
  console.log(`  Producción (ATR=0.20, RR=1.0): WR=${prodWR.toFixed(1)}% EV=${prodEV.toFixed(4)} SLavg=${prodN?(prodC.slPct/prodN).toFixed(2):'─'}%\n`);

  const colW = 10;

  console.log(`  EV/trade:`);
  process.stdout.write(`  ${'atr \\ rr'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write((`RR=${rr}`).padStart(colW));
  console.log();
  console.log(`  ${'─'.repeat(12 + RR_RATIOS.length * colW)}`);

  let bestEV = -Infinity, bestConf = '';
  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    process.stdout.write(`  ${('ATR='+ATR_MULTS[ai]).padEnd(12)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c  = consMx[ai][ri];
      const n  = c.tp + c.sl;
      const ev = n ? c.pnl / n : 0;
      const mark = (ai === prodAi && ri === prodRi) ? '★' : ' ';
      process.stdout.write((mark + ev.toFixed(3)).padStart(colW));
      if (ev > bestEV) {
        bestEV = ev;
        const wr = n ? (c.tp/n*100).toFixed(1) : '─';
        bestConf = `ATR=${ATR_MULTS[ai]} RR=${RR_RATIOS[ri]} WR=${wr}% EV=${ev.toFixed(4)} SLavg=${n?(c.slPct/n).toFixed(2):'─'}%`;
      }
    }
    console.log();
  }

  console.log(`\n  WR %:`);
  process.stdout.write(`  ${'atr \\ rr'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write((`RR=${rr}`).padStart(colW));
  console.log();
  console.log(`  ${'─'.repeat(12 + RR_RATIOS.length * colW)}`);

  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    process.stdout.write(`  ${('ATR='+ATR_MULTS[ai]).padEnd(12)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c  = consMx[ai][ri];
      const n  = c.tp + c.sl;
      const wr = n ? (c.tp/n*100).toFixed(1)+'%' : '─';
      const mark = (ai === prodAi && ri === prodRi) ? '★' : ' ';
      process.stdout.write((mark + wr).padStart(colW));
    }
    console.log();
  }

  console.log(`\n  Δ EV vs producción:`);
  process.stdout.write(`  ${'atr \\ rr'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write((`RR=${rr}`).padStart(colW));
  console.log();
  console.log(`  ${'─'.repeat(12 + RR_RATIOS.length * colW)}`);

  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    process.stdout.write(`  ${('ATR='+ATR_MULTS[ai]).padEnd(12)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c     = consMx[ai][ri];
      const n     = c.tp + c.sl;
      const ev    = n ? c.pnl / n : 0;
      const delta = ev - prodEV;
      const mark  = (ai === prodAi && ri === prodRi) ? '★' : ' ';
      process.stdout.write((mark + (delta >= 0 ? '+' : '') + delta.toFixed(3)).padStart(colW));
    }
    console.log();
  }

  console.log(`\n  SL avg %:`);
  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    const c = consMx[ai][0];
    const n = c.tp + c.sl;
    const mark = ai === prodAi ? '★' : ' ';
    console.log(`  ${mark} ATR=${ATR_MULTS[ai]}: ${n?(c.slPct/n).toFixed(2):'─'}%`);
  }

  console.log(bestEV > prodEV
    ? `\n  ✅ Mejor: ${bestConf}\n  Δ EV = +${(bestEV - prodEV).toFixed(4)}`
    : `\n  ✗ Producción es óptima. EV=${prodEV.toFixed(4)}`);
}

async function main() {
  console.log(`\nh62 — SL/TP con modelo de producción correcto (M1A gate aplicado)`);
  console.log(`16 símbolos | 90 días | atrMult: [${ATR_MULTS}] | rrRatio: [${RR_RATIOS}]\n`);

  const results = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  const totM1a  = results.reduce((a, r) => a + r.nM1a,  0);
  const totCima = results.reduce((a, r) => a + r.nCima, 0);

  const consM1a: Cell[][] = ATR_MULTS.map((_, ai) =>
    RR_RATIOS.map((_, ri) =>
      results.reduce<Cell>((acc, r) => ({
        tp:    acc.tp    + r.mx.m1a[ai][ri].tp,
        sl:    acc.sl    + r.mx.m1a[ai][ri].sl,
        pnl:   acc.pnl   + r.mx.m1a[ai][ri].pnl,
        slPct: acc.slPct + r.mx.m1a[ai][ri].slPct,
      }), mkCell())
    )
  );

  const consCima: Cell[][] = ATR_MULTS.map((_, ai) =>
    RR_RATIOS.map((_, ri) =>
      results.reduce<Cell>((acc, r) => ({
        tp:    acc.tp    + r.mx.cima[ai][ri].tp,
        sl:    acc.sl    + r.mx.cima[ai][ri].sl,
        pnl:   acc.pnl   + r.mx.cima[ai][ri].pnl,
        slPct: acc.slPct + r.mx.cima[ai][ri].slPct,
      }), mkCell())
    )
  );

  reportMec('M1A  (anchorFired + VAV_RESCUE — modelo correcto)', totM1a, consM1a);
  reportMec('CIMA (score ≥ 3 — modelo correcto)', totCima, consCima);

  // Comparación de base
  const pAi = ATR_MULTS.indexOf(0.20), pRi = RR_RATIOS.indexOf(1.0);
  const m1aP = consM1a[pAi][pRi], cimaP = consCima[pAi][pRi];
  const m1aN = m1aP.tp+m1aP.sl, cimaN = cimaP.tp+cimaP.sl;
  const totN = totM1a + totCima;

  console.log(`\n${'═'.repeat(76)}`);
  console.log(` BASELINE MODELO CORRECTO — ATR=0.20, RR=1.0`);
  console.log(`${'═'.repeat(76)}`);
  console.log(`  M1A:  n=${totM1a}  WR=${m1aN?(m1aP.tp/m1aN*100).toFixed(1):'─'}%  EV=${m1aN?(m1aP.pnl/m1aN).toFixed(4):'─'}`);
  console.log(`  CIMA: n=${totCima} WR=${cimaN?(cimaP.tp/cimaN*100).toFixed(1):'─'}%  EV=${cimaN?(cimaP.pnl/cimaN).toFixed(4):'─'}`);

  const allP  = { tp: m1aP.tp+cimaP.tp, sl: m1aP.sl+cimaP.sl, pnl: m1aP.pnl+cimaP.pnl };
  const allN  = allP.tp + allP.sl;
  console.log(`  TOTAL: n=${totN}  WR=${allN?(allP.tp/allN*100).toFixed(1):'─'}%  EV=${allN?(allP.pnl/allN).toFixed(4):'─'}`);
  console.log(`\n  Baseline UI (2026-06-24): n=1140  WR=88.3%  M1A=86%  CIMA=95%`);
  console.log(`  ← Diferencia residual puede ser por: período diferente, símbolos distintos,`);
  console.log(`     o gates adicionales de producción no modelados (H3, Score Lupa M1A)`);
}

main().catch(console.error);
