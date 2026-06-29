/**
 * h63-matriz-fina.ts
 *
 * Prueba definitiva: ATR mult × RR ratio con granularidad fina.
 * Modelo de producción correcto — evaluateM1A + evaluateCIMA aplicados.
 *
 * ── Parámetros ────────────────────────────────────────────────────────────────
 *
 *   atrMult: [0.00, 0.05, 0.10, 0.15, 0.20★, 0.25, 0.30]
 *             ↑ más ajustado              ↑ actual   ↑ más amplio
 *
 *   rrRatio:  [0.8, 0.9, 1.0★, 1.1, 1.2, 1.3, 1.4, 1.5]
 *                         ↑ actual
 *
 * ── Modelo ────────────────────────────────────────────────────────────────────
 *
 *   M1A:  evaluateM1A(sig).gate === true
 *           anchorFired → operar (tiers 1-4)
 *           VAV + rsi1hNorm ≤ 40 → VAV_RESCUE
 *           VAV + rsi1hNorm > 40 → DISCARD
 *
 *   CIMA: evaluateCIMA(sig, rsiShape).gate === true
 *           computeCimaLupa score ≥ 3 → operar
 *
 * ── Output ────────────────────────────────────────────────────────────────────
 *
 *   Para M1A y CIMA por separado:
 *     • EV/trade (tabla completa)
 *     • WR % (tabla completa)
 *     • Δ EV vs producción (tabla completa)
 *     • SL avg % por atrMult
 *     • Ranking top 10 combinaciones por EV
 *     • Heatmap ASCII (EV relativa)
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h63-matriz-fina.ts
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

const ATR_MULTS = [0.00, 0.05, 0.10, 0.15, 0.20, 0.25, 0.30];
const RR_RATIOS = [0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5];
const MAX_BARS  = 192;

const PROD_ATR = 0.20;
const PROD_RR  = 1.0;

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

  for (const sig of sigs) {
    let isCima = false;

    if (sig.mechanism === 'M1A') {
      if (!evaluateM1A(sig).gate) continue;
    } else {
      const shapeCtx = sig.rsiShape ?? { shape: undefined };
      if (!evaluateCIMA(sig, shapeCtx as any).gate) continue;
      isCima = true;
    }

    if (sig.m1Idx + 1 >= b15m.length) continue;

    // Verificar que resuelve con config base (para consistencia del universo)
    const base = simulateTrade(sig, b15m, { atrMult: PROD_ATR, rrRatio: PROD_RR, maxBars: MAX_BARS });
    if (base.result === 'OPEN') continue;

    if (isCima) nCima++; else nM1a++;
    const mx2 = isCima ? mx.cima : mx.m1a;

    for (let ai = 0; ai < ATR_MULTS.length; ai++) {
      for (let ri = 0; ri < RR_RATIOS.length; ri++) {
        const res = simulateTrade(sig, b15m, {
          atrMult: ATR_MULTS[ai],
          rrRatio: RR_RATIOS[ri],
          maxBars: MAX_BARS,
        });
        if (res.result === 'OPEN') continue;
        const c = mx2[ai][ri];
        if (res.result === 'TP') { c.tp++; c.pnl += RR_RATIOS[ri]; }
        else                     { c.sl++; c.pnl -= 1.0; }
        c.slPct += res.slDistPct;
      }
    }
  }

  console.log(` M1A=${nM1a} CIMA=${nCima}`);
  return { sym, nM1a, nCima, mx };
}

// ── Reporte completo de un mecanismo ──────────────────────────────────────────

function reportMec(label: string, consN: number, consMx: Cell[][]) {
  const prodAi = ATR_MULTS.indexOf(PROD_ATR);
  const prodRi = RR_RATIOS.indexOf(PROD_RR);
  const prodC  = consMx[prodAi][prodRi];
  const prodN  = prodC.tp + prodC.sl;
  const prodEV = prodN ? prodC.pnl / prodN : 0;
  const prodWR = prodN ? prodC.tp / prodN * 100 : 0;
  const prodSL = prodN ? prodC.slPct / prodN : 0;

  const colW = 9;
  const sep  = '═'.repeat(76);
  const thin = '─'.repeat(12 + RR_RATIOS.length * colW);

  console.log(`\n${sep}`);
  console.log(` ${label} | n=${consN}`);
  console.log(sep);
  console.log(`  Producción base: WR=${prodWR.toFixed(1)}%  EV=${prodEV.toFixed(4)}  SL avg=${prodSL.toFixed(2)}%`);
  console.log(`  (★ = producción actual  ATR=${PROD_ATR}  RR=${PROD_RR})\n`);

  // ── Tabla EV/trade ─────────────────────────────────────────────────────────
  console.log(`  ┌─ EV/trade (PnL norm / n)`);
  process.stdout.write(`  ${'ATR \\ RR'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write((`${rr}`).padStart(colW));
  console.log();
  console.log(`  ${thin}`);

  let bestEV = -Infinity, bestAi = 0, bestRi = 0;
  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    const mark = ai === prodAi ? '►' : ' ';
    process.stdout.write(`  ${mark}${('ATR='+ATR_MULTS[ai]).padEnd(11)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c  = consMx[ai][ri];
      const n  = c.tp + c.sl;
      const ev = n ? c.pnl / n : 0;
      const star = (ai === prodAi && ri === prodRi) ? '*' : '';
      process.stdout.write((star + ev.toFixed(3)).padStart(colW));
      if (ev > bestEV) { bestEV = ev; bestAi = ai; bestRi = ri; }
    }
    console.log();
  }

  // ── Tabla WR ───────────────────────────────────────────────────────────────
  console.log(`\n  ┌─ WR %`);
  process.stdout.write(`  ${'ATR \\ RR'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write((`${rr}`).padStart(colW));
  console.log();
  console.log(`  ${thin}`);

  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    const mark = ai === prodAi ? '►' : ' ';
    process.stdout.write(`  ${mark}${('ATR='+ATR_MULTS[ai]).padEnd(11)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c  = consMx[ai][ri];
      const n  = c.tp + c.sl;
      const wr = n ? (c.tp/n*100).toFixed(1)+'%' : '─';
      const star = (ai === prodAi && ri === prodRi) ? '*' : '';
      process.stdout.write((star + wr).padStart(colW));
    }
    console.log();
  }

  // ── Tabla Δ EV ─────────────────────────────────────────────────────────────
  console.log(`\n  ┌─ Δ EV vs producción (positivo = mejora)`);
  process.stdout.write(`  ${'ATR \\ RR'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write((`${rr}`).padStart(colW));
  console.log();
  console.log(`  ${thin}`);

  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    const mark = ai === prodAi ? '►' : ' ';
    process.stdout.write(`  ${mark}${('ATR='+ATR_MULTS[ai]).padEnd(11)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c     = consMx[ai][ri];
      const n     = c.tp + c.sl;
      const ev    = n ? c.pnl / n : 0;
      const delta = ev - prodEV;
      const star  = (ai === prodAi && ri === prodRi) ? '*' : '';
      const sign  = delta >= 0 ? '+' : '';
      process.stdout.write((star + sign + delta.toFixed(3)).padStart(colW));
    }
    console.log();
  }

  // ── SL avg % por ATR ───────────────────────────────────────────────────────
  console.log(`\n  ┌─ SL avg % (varía solo con ATR mult, no con RR)`);
  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    const c = consMx[ai][0];
    const n = c.tp + c.sl;
    const slAvg = n ? (c.slPct/n).toFixed(2) : '─';
    const mark = ai === prodAi ? '►' : ' ';
    const best = ai === bestAi ? ' ← mejor EV' : '';
    console.log(`  ${mark} ATR=${ATR_MULTS[ai]}: SL avg=${slAvg}%${best}`);
  }

  // ── Heatmap ASCII (Δ EV) ───────────────────────────────────────────────────
  console.log(`\n  ┌─ Heatmap Δ EV (████ ≥+0.10 | ▓▓▓▓ +0.05→+0.10 | ░░░░ 0→+0.05 | ···· <0)`);
  process.stdout.write(`  ${'ATR \\ RR'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write(rr.toFixed(1).padStart(colW));
  console.log();
  console.log(`  ${thin}`);

  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    const mark = ai === prodAi ? '►' : ' ';
    process.stdout.write(`  ${mark}${('ATR='+ATR_MULTS[ai]).padEnd(11)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c     = consMx[ai][ri];
      const n     = c.tp + c.sl;
      const ev    = n ? c.pnl / n : 0;
      const delta = ev - prodEV;
      let block: string;
      if      (delta >= 0.10) block = '████';
      else if (delta >= 0.05) block = '▓▓▓▓';
      else if (delta >= 0.00) block = '░░░░';
      else                    block = '····';
      if (ai === prodAi && ri === prodRi) block = ' ★  ';
      process.stdout.write(block.padStart(colW));
    }
    console.log();
  }

  // ── Top 10 por EV ──────────────────────────────────────────────────────────
  console.log(`\n  ┌─ Top 10 combinaciones por EV/trade`);
  console.log(`  ${'#'.padEnd(4)} ${'ATR'.padEnd(6)} ${'RR'.padEnd(6)} ${'WR'.padEnd(8)} ${'EV'.padEnd(8)} ${'Δ EV'.padEnd(8)} ${'SL avg'}  ${'TP avg'}`);
  console.log(`  ${'─'.repeat(60)}`);

  const ranking: { ai: number; ri: number; ev: number; wr: number; n: number }[] = [];
  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c = consMx[ai][ri];
      const n = c.tp + c.sl;
      const ev = n ? c.pnl / n : 0;
      const wr = n ? c.tp / n * 100 : 0;
      ranking.push({ ai, ri, ev, wr, n });
    }
  }
  ranking.sort((a, b) => b.ev - a.ev);

  for (let rank = 0; rank < Math.min(10, ranking.length); rank++) {
    const { ai, ri, ev, wr } = ranking[rank];
    const c     = consMx[ai][ri];
    const n     = c.tp + c.sl;
    const delta = ev - prodEV;
    const slAvg = n ? c.slPct/n : 0;
    const tpAvg = slAvg * RR_RATIOS[ri];
    const isProd = ai === prodAi && ri === prodRi;
    const star = isProd ? '★' : `${rank+1}`;
    console.log(`  ${star.padEnd(4)} ${('ATR='+ATR_MULTS[ai]).padEnd(6)} ${'RR='+RR_RATIOS[ri]}`.padEnd(20) +
      `  WR=${wr.toFixed(1)}%`.padEnd(10) +
      `  EV=${ev.toFixed(4)}`.padEnd(10) +
      `  Δ${(delta>=0?'+':'')+delta.toFixed(4)}`.padEnd(10) +
      `  SL=${slAvg.toFixed(2)}%  TP≈${tpAvg.toFixed(2)}%`
    );
  }

  const bestC  = consMx[bestAi][bestRi];
  const bestN  = bestC.tp + bestC.sl;
  const bestWR = bestN ? bestC.tp/bestN*100 : 0;
  console.log(`\n  ✅ MEJOR: ATR=${ATR_MULTS[bestAi]} RR=${RR_RATIOS[bestRi]} | WR=${bestWR.toFixed(1)}% | EV=${bestEV.toFixed(4)} | Δ=+${(bestEV-prodEV).toFixed(4)}`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh63 — Matriz fina SL/TP | Modelo correcto | 16 símbolos | 90 días`);
  console.log(`ATR: [${ATR_MULTS}]`);
  console.log(`RR:  [${RR_RATIOS}]`);
  console.log(`Producción actual: ATR=${PROD_ATR}  RR=${PROD_RR}\n`);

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

  reportMec('M1A  (anchorFired + VAV_RESCUE, gate evaluateM1A)', totM1a, consM1a);
  reportMec('CIMA (score ≥ 3, gate evaluateCIMA + rsiShape)', totCima, consCima);

  // Resumen comparativo
  const pAi = ATR_MULTS.indexOf(PROD_ATR), pRi = RR_RATIOS.indexOf(PROD_RR);
  const m1aP = consM1a[pAi][pRi], cimaP = consCima[pAi][pRi];
  const m1aN = m1aP.tp+m1aP.sl, cimaN = cimaP.tp+cimaP.sl;
  const allTP = m1aP.tp+cimaP.tp, allSL = m1aP.sl+cimaP.sl;
  const allN  = allTP + allSL;
  const allPnL = m1aP.pnl + cimaP.pnl;

  console.log(`\n${'═'.repeat(76)}`);
  console.log(` RESUMEN BASELINE — ATR=${PROD_ATR}  RR=${PROD_RR}`);
  console.log(`${'═'.repeat(76)}`);
  console.log(`  M1A:   n=${totM1a.toString().padStart(5)}  WR=${m1aN?(m1aP.tp/m1aN*100).toFixed(1):'─'}%  EV=${m1aN?(m1aP.pnl/m1aN).toFixed(4):'─'}`);
  console.log(`  CIMA:  n=${totCima.toString().padStart(5)}  WR=${cimaN?(cimaP.tp/cimaN*100).toFixed(1):'─'}%  EV=${cimaN?(cimaP.pnl/cimaN).toFixed(4):'─'}`);
  console.log(`  TOTAL: n=${(totM1a+totCima).toString().padStart(5)}  WR=${allN?(allTP/allN*100).toFixed(1):'─'}%  EV=${allN?(allPnL/allN).toFixed(4):'─'}`);
  console.log(`\n  Ref UI (2026-06-24): n=1140  WR=88.3%  M1A=86%  CIMA=95%`);
}

main().catch(console.error);
