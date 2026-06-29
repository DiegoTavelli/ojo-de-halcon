/**
 * h64-matriz-final-full.ts
 *
 * Prueba robusta final post-refactor arquitectónico.
 * Universo completo del framework (29 símbolos), período máximo disponible.
 *
 * ── Qué cambió desde h63 ──────────────────────────────────────────────────────
 *
 *   - Usa SYMBOLS de framework/model/symbols.ts (29 símbolos vs 16 en h63)
 *   - Período: 180 días (vs 90) para más robustez estadística
 *   - Mismos gates de producción: evaluateM1A + evaluateCIMA
 *   - Misma matriz ATR × RR que h63 (granularidad fina)
 *
 * ── Interpretación ────────────────────────────────────────────────────────────
 *
 *   Producción actual = ATR=0.20, RR=1.0 (★)
 *   Objetivo: encontrar configuración con Δ EV positivo y WR ≥ 65%
 *   Prioridad: EV > WR (máxima ganancia esperada por trade)
 *
 * ── Matriz ────────────────────────────────────────────────────────────────────
 *
 *   atrMult: [0.00, 0.05, 0.10, 0.15, 0.20★, 0.25, 0.30]
 *   rrRatio:  [0.8, 0.9, 1.0★, 1.1, 1.2, 1.3, 1.4, 1.5]
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h64-matriz-final-full.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateM1A, evaluateCIMA }            from '../../framework/engine/gates';
import { SYMBOLS }                              from '../../framework/model/symbols';

const TO   = Date.now();
const FROM = TO - 180 * 86_400_000;
const CTX  = 60  * 86_400_000;

const ATR_MULTS = [0.00, 0.05, 0.10, 0.15, 0.20, 0.25, 0.30];
const RR_RATIOS = [0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5];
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
  let nM1a = 0, nCima = 0, discM1a = 0, discCima = 0;

  for (const sig of sigs) {
    let isCima = false;

    if (sig.mechanism === 'M1A') {
      if (!evaluateM1A(sig).gate) { discM1a++; continue; }
    } else {
      const shapeCtx = sig.rsiShape ?? { shape: undefined };
      if (!evaluateCIMA(sig, shapeCtx as Parameters<typeof evaluateCIMA>[1]).gate) {
        discCima++;
        continue;
      }
      isCima = true;
    }

    // Excluir señales que no resuelven (OPEN) en la config de producción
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

  console.log(` M1A=${nM1a}(disc:${discM1a}) CIMA=${nCima}(disc:${discCima})`);
  return { sym, nM1a, nCima, mx };
}

// ─── Reporte por mecanismo ────────────────────────────────────────────────────

function reportMec(label: string, consN: number, consMx: Cell[][]): void {
  const prodAi = ATR_MULTS.indexOf(0.20);
  const prodRi = RR_RATIOS.indexOf(1.0);
  const prodC  = consMx[prodAi][prodRi];
  const prodN  = prodC.tp + prodC.sl;
  const prodEV = prodN ? prodC.pnl / prodN : 0;
  const prodWR = prodN ? prodC.tp / prodN * 100 : 0;
  const prodSL = prodN ? prodC.slPct / prodN : 0;

  console.log(`\n${'═'.repeat(80)}`);
  console.log(` ${label} | n total=${consN}`);
  console.log(`${'═'.repeat(80)}`);
  console.log(`  Producción base (★ ATR=0.20, RR=1.0): WR=${prodWR.toFixed(1)}%  EV=${prodEV.toFixed(4)}  SLavg=${prodSL.toFixed(2)}%\n`);

  const colW = 9;

  const printTable = (
    title: string,
    valFn: (c: Cell, ai: number, ri: number) => string,
  ) => {
    console.log(`  ${title}:`);
    process.stdout.write(`  ${'atr\\rr'.padEnd(11)}`);
    for (const rr of RR_RATIOS) process.stdout.write((`RR=${rr}`).padStart(colW));
    console.log();
    console.log(`  ${'─'.repeat(11 + RR_RATIOS.length * colW)}`);
    for (let ai = 0; ai < ATR_MULTS.length; ai++) {
      const mark = ai === prodAi ? '★' : ' ';
      process.stdout.write(`  ${(mark + 'ATR=' + ATR_MULTS[ai]).padEnd(11)}`);
      for (let ri = 0; ri < RR_RATIOS.length; ri++) {
        const c = consMx[ai][ri];
        const s = (ai === prodAi && ri === prodRi ? '★' : ' ') + valFn(c, ai, ri);
        process.stdout.write(s.padStart(colW));
      }
      console.log();
    }
    console.log();
  };

  printTable('EV/trade', (c) => {
    const n = c.tp + c.sl;
    return n ? (c.pnl / n).toFixed(3) : '─';
  });

  printTable('WR %', (c) => {
    const n = c.tp + c.sl;
    return n ? (c.tp / n * 100).toFixed(1) + '%' : '─';
  });

  printTable('Δ EV vs producción', (c) => {
    const n = c.tp + c.sl;
    const d = n ? c.pnl / n - prodEV : -prodEV;
    return (d >= 0 ? '+' : '') + d.toFixed(3);
  });

  // SL avg por fila ATR
  console.log(`  SL avg % (varía con ATR mult, no con RR):`);
  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    const c = consMx[ai][0];
    const n = c.tp + c.sl;
    const mark = ai === prodAi ? '★' : ' ';
    console.log(`  ${mark} ATR=${ATR_MULTS[ai]}: ${n ? (c.slPct / n).toFixed(2) : '─'}%`);
  }

  // Top 5 por EV
  const ranking: { ev: number; wr: number; conf: string; sl: number }[] = [];
  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c = consMx[ai][ri];
      const n = c.tp + c.sl;
      if (!n) continue;
      const ev = c.pnl / n;
      const wr = c.tp / n * 100;
      const sl = c.slPct / n;
      ranking.push({ ev, wr, sl, conf: `ATR=${ATR_MULTS[ai]} RR=${RR_RATIOS[ri]}` });
    }
  }
  ranking.sort((a, b) => b.ev - a.ev);

  console.log(`\n  Top 5 por EV:`);
  for (const r of ranking.slice(0, 5)) {
    const delta = r.ev - prodEV;
    console.log(
      `    ${r.conf.padEnd(20)} WR=${r.wr.toFixed(1)}%  EV=${r.ev.toFixed(4)}  SLavg=${r.sl.toFixed(2)}%  Δ=${delta >= 0 ? '+' : ''}${delta.toFixed(4)}`,
    );
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh64 — Prueba robusta final | ${SYMBOLS.length} símbolos | 180 días`);
  console.log(`ATR: [${ATR_MULTS}]  RR: [${RR_RATIOS}]\n`);

  const results: Awaited<ReturnType<typeof runSymbol>>[] = [];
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

  reportMec('M1A  (anchorFired + VAV_RESCUE)', totM1a, consM1a);
  reportMec('CIMA (score ≥ 3)', totCima, consCima);

  // Resumen global
  const pAi = ATR_MULTS.indexOf(0.20);
  const pRi = RR_RATIOS.indexOf(1.0);
  const m1aP = consM1a[pAi][pRi], cimaP = consCima[pAi][pRi];
  const m1aN  = m1aP.tp + m1aP.sl;
  const cimaN = cimaP.tp + cimaP.sl;
  const allN  = m1aN + cimaN;
  const allTP = m1aP.tp + cimaP.tp;
  const allPnl = m1aP.pnl + cimaP.pnl;

  console.log(`\n${'═'.repeat(80)}`);
  console.log(` BASELINE — producción actual (ATR=0.20, RR=1.0)`);
  console.log(`${'═'.repeat(80)}`);
  console.log(`  M1A:   n=${totM1a.toString().padStart(5)}  WR=${m1aN ? (m1aP.tp / m1aN * 100).toFixed(1) : '─'}%  EV=${m1aN ? (m1aP.pnl / m1aN).toFixed(4) : '─'}`);
  console.log(`  CIMA:  n=${totCima.toString().padStart(5)}  WR=${cimaN ? (cimaP.tp / cimaN * 100).toFixed(1) : '─'}%  EV=${cimaN ? (cimaP.pnl / cimaN).toFixed(4) : '─'}`);
  console.log(`  TOTAL: n=${allN.toString().padStart(5)}  WR=${allN ? (allTP / allN * 100).toFixed(1) : '─'}%  EV=${allN ? (allPnl / allN).toFixed(4) : '─'}`);
  console.log(`\n  UI baseline (2026-06-24): n=1140  WR=88.3%  M1A=86%  CIMA=95%`);
}

main().catch(console.error);
