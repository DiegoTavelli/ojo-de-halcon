/**
 * h65-is-oos-robusto.ts
 *
 * Validación IS/OOS del modelo IC Matrix con parámetros óptimos (ATR=0.05 RR=1.2).
 *
 * ── Por qué IS/OOS importa ────────────────────────────────────────────────────
 *
 * h64 usó Jan-Jun 2026 (180 días) para elegir ATR=0.05 RR=1.2.
 * Si el modelo solo funciona en ese período, puede ser overfitting al mercado reciente.
 * IS/OOS separa la validación: los parámetros se fijaron con h64,
 * y acá se prueban en períodos completamente distintos.
 *
 * ── Períodos ──────────────────────────────────────────────────────────────────
 *
 *   IS  (In-Sample):  2023-01-01 → 2024-06-30  (18 meses, historia vieja)
 *   OOS (Out-of-Sample): 2024-07-01 → 2025-12-31  (18 meses, no usados en h64)
 *   RECIENTE: 2026-01-01 → hoy  (el período de h64, referencia)
 *
 * Expectativa de robustez:
 *   - WR IS y OOS dentro de ±5pp entre sí → modelo estable
 *   - EV IS y OOS positivos → el edge existe en ambas épocas
 *   - Si OOS colapsa (WR <55% o EV negativo) → overfitting al período reciente
 *
 * ── Símbolos ──────────────────────────────────────────────────────────────────
 *
 *   5 más líquidos con mayor historia: SOLUSDT, ETHUSDT, BNBUSDT, XRPUSDT, LINKUSDT
 *
 * ── Parámetros fijados ────────────────────────────────────────────────────────
 *
 *   ATR=0.05  RR=1.2  (elegidos en h64, NO se tocan acá)
 *   Producción base: ATR=0.20 RR=1.0 (referencia comparación)
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h65-is-oos-robusto.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateM1A, evaluateCIMA }            from '../../framework/engine/gates';

const SYMBOLS = ['SOLUSDT', 'ETHUSDT', 'BNBUSDT', 'XRPUSDT', 'LINKUSDT'];

// ─── Períodos ─────────────────────────────────────────────────────────────────

const IS_FROM  = new Date('2023-01-01').getTime();
const IS_TO    = new Date('2024-06-30').getTime();
const OOS_FROM = new Date('2024-07-01').getTime();
const OOS_TO   = new Date('2025-12-31').getTime();
const REC_FROM = new Date('2026-01-01').getTime();
const REC_TO   = Date.now();

// Contexto extra para calcular indicadores en el inicio de cada período
const CTX = 90 * 86_400_000;

// ─── Parámetros fijados ───────────────────────────────────────────────────────

const OPT_ATR = 0.05;
const OPT_RR  = 1.2;
const PROD_ATR = 0.20;
const PROD_RR  = 1.0;
const MAX_BARS = 192;

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface PeriodResult {
  nM1a: number;
  nCima: number;
  discM1a: number;
  discCima: number;
  // [opt, prod] para M1A
  m1aOpt:  { tp: number; sl: number; pnl: number };
  m1aProd: { tp: number; sl: number; pnl: number };
  // [opt, prod] para CIMA
  cimaOpt:  { tp: number; sl: number; pnl: number };
  cimaProd: { tp: number; sl: number; pnl: number };
}

const mkPR = (): PeriodResult => ({
  nM1a: 0, nCima: 0, discM1a: 0, discCima: 0,
  m1aOpt:  { tp: 0, sl: 0, pnl: 0 },
  m1aProd: { tp: 0, sl: 0, pnl: 0 },
  cimaOpt:  { tp: 0, sl: 0, pnl: 0 },
  cimaProd: { tp: 0, sl: 0, pnl: 0 },
});

// ─── Correr un símbolo para un período dado ───────────────────────────────────

async function runPeriod(
  sym: string,
  b15m: ReturnType<typeof Array.prototype.slice>,
  b1h:  ReturnType<typeof Array.prototype.slice>,
  b4h:  ReturnType<typeof Array.prototype.slice>,
  from: number,
  to:   number,
): Promise<PeriodResult> {
  const map4h = build4hContextMap(b4h as any[]);
  const map1h = build1hContextMap(b1h as any[]);
  const sigs  = scanSignals(b15m as any[], map4h, map1h, { from, to });

  const pr = mkPR();

  for (const sig of sigs) {
    let isCima = false;

    if (sig.mechanism === 'M1A') {
      if (!evaluateM1A(sig).gate) { pr.discM1a++; continue; }
    } else {
      const shapeCtx = sig.rsiShape ?? { shape: undefined };
      if (!evaluateCIMA(sig, shapeCtx as Parameters<typeof evaluateCIMA>[1]).gate) {
        pr.discCima++;
        continue;
      }
      isCima = true;
    }

    // Excluir OPEN en producción base
    const baseCheck = simulateTrade(sig, b15m as any[], { atrMult: PROD_ATR, rrRatio: PROD_RR, maxBars: MAX_BARS });
    if (baseCheck.result === 'OPEN') continue;

    if (isCima) pr.nCima++; else pr.nM1a++;

    const mxOpt  = isCima ? pr.cimaOpt  : pr.m1aOpt;
    const mxProd = isCima ? pr.cimaProd : pr.m1aProd;

    // Config óptima
    const resOpt = simulateTrade(sig, b15m as any[], { atrMult: OPT_ATR, rrRatio: OPT_RR, maxBars: MAX_BARS });
    if (resOpt.result !== 'OPEN') {
      if (resOpt.result === 'TP') { mxOpt.tp++; mxOpt.pnl += OPT_RR; }
      else                        { mxOpt.sl++; mxOpt.pnl -= 1.0; }
    }

    // Config producción
    const resProd = simulateTrade(sig, b15m as any[], { atrMult: PROD_ATR, rrRatio: PROD_RR, maxBars: MAX_BARS });
    if (resProd.result !== 'OPEN') {
      if (resProd.result === 'TP') { mxProd.tp++; mxProd.pnl += PROD_RR; }
      else                         { mxProd.sl++; mxProd.pnl -= 1.0; }
    }
  }

  return pr;
}

// ─── Métricas de una celda ────────────────────────────────────────────────────

function metrics(c: { tp: number; sl: number; pnl: number }) {
  const n = c.tp + c.sl;
  return {
    n,
    wr: n ? (c.tp / n * 100) : 0,
    ev: n ? (c.pnl / n)      : 0,
  };
}

// ─── Reporte de un mecanismo ──────────────────────────────────────────────────

function printMec(
  label: string,
  n: number,
  is:  { opt: { tp: number; sl: number; pnl: number }; prod: { tp: number; sl: number; pnl: number } },
  oos: { opt: { tp: number; sl: number; pnl: number }; prod: { tp: number; sl: number; pnl: number } },
  rec: { opt: { tp: number; sl: number; pnl: number }; prod: { tp: number; sl: number; pnl: number } },
): void {
  const [isO,  isP]  = [metrics(is.opt),  metrics(is.prod)];
  const [oosO, oosP] = [metrics(oos.opt), metrics(oos.prod)];
  const [recO, recP] = [metrics(rec.opt), metrics(rec.prod)];

  console.log(`\n  ── ${label} ──────────────────────────────────────────────────────`);
  console.log(`  ${'Período'.padEnd(14)} ${'Config'.padEnd(18)} ${'n'.padStart(5)} ${'WR'.padStart(7)} ${'EV'.padStart(7)}  Δ EV`);
  console.log(`  ${'─'.repeat(65)}`);

  const row = (
    period: string,
    opt: ReturnType<typeof metrics>,
    prod: ReturnType<typeof metrics>,
  ) => {
    const dEV = opt.ev - prod.ev;
    console.log(`  ${period.padEnd(14)} ${'ATR=0.05 RR=1.2'.padEnd(18)} ${opt.n.toString().padStart(5)} ${(opt.wr.toFixed(1)+'%').padStart(7)} ${opt.ev.toFixed(3).padStart(7)}  ${dEV >= 0 ? '+' : ''}${dEV.toFixed(3)}`);
    console.log(`  ${''.padEnd(14)} ${'★ ATR=0.20 RR=1.0'.padEnd(18)} ${prod.n.toString().padStart(5)} ${(prod.wr.toFixed(1)+'%').padStart(7)} ${prod.ev.toFixed(3).padStart(7)}`);
  };

  row('IS (2023-H1 24)', isO, isP);
  console.log(`  ${'─'.repeat(65)}`);
  row('OOS (H2 24-2025)', oosO, oosP);
  console.log(`  ${'─'.repeat(65)}`);
  row('RECIENTE (2026)', recO, recP);

  // Chequeo de consistencia IS vs OOS
  const wrDiff  = Math.abs(isO.wr - oosO.wr);
  const evBothPos = isO.ev > 0 && oosO.ev > 0;
  const stable  = wrDiff <= 5.0 && evBothPos;
  console.log(`\n  Consistencia IS↔OOS: Δ WR = ${wrDiff.toFixed(1)}pp | EV ambos positivos: ${evBothPos ? 'SÍ' : 'NO'} | ${stable ? '✅ ROBUSTO' : '⚠️  REVISAR'}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nh65 — Validación IS/OOS | ${SYMBOLS.length} símbolos | ATR=${OPT_ATR} RR=${OPT_RR}`);
  console.log(`  IS:       2023-01-01 → 2024-06-30`);
  console.log(`  OOS:      2024-07-01 → 2025-12-31`);
  console.log(`  Reciente: 2026-01-01 → hoy`);
  console.log(`  (★ producción anterior: ATR=0.20 RR=1.0 como referencia)\n`);

  // Rango global para fetch único por símbolo
  const FETCH_FROM = IS_FROM - CTX;
  const FETCH_TO   = REC_TO;

  const isAgg  = mkPR();
  const oosAgg = mkPR();
  const recAgg = mkPR();

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}...`);

    const [b15m, b1h, b4h] = await Promise.all([
      fetchCandles(sym, '15m', FETCH_FROM, FETCH_TO),
      fetchCandles(sym, '1h',  FETCH_FROM, FETCH_TO),
      fetchCandles(sym, '4h',  FETCH_FROM, FETCH_TO),
    ]);

    const [prIs, prOos, prRec] = await Promise.all([
      runPeriod(sym, b15m, b1h, b4h, IS_FROM,  IS_TO),
      runPeriod(sym, b15m, b1h, b4h, OOS_FROM, OOS_TO),
      runPeriod(sym, b15m, b1h, b4h, REC_FROM, REC_TO),
    ]);

    console.log(
      ` IS: M1A=${prIs.nM1a} CIMA=${prIs.nCima} |` +
      ` OOS: M1A=${prOos.nM1a} CIMA=${prOos.nCima} |` +
      ` REC: M1A=${prRec.nM1a} CIMA=${prRec.nCima}`,
    );

    // Acumular
    for (const [agg, pr] of [[isAgg, prIs], [oosAgg, prOos], [recAgg, prRec]] as const) {
      agg.nM1a   += pr.nM1a;
      agg.nCima  += pr.nCima;
      agg.discM1a  += pr.discM1a;
      agg.discCima += pr.discCima;
      for (const k of ['tp', 'sl', 'pnl'] as const) {
        agg.m1aOpt[k]  += pr.m1aOpt[k];
        agg.m1aProd[k] += pr.m1aProd[k];
        agg.cimaOpt[k]  += pr.cimaOpt[k];
        agg.cimaProd[k] += pr.cimaProd[k];
      }
    }
  }

  console.log(`\n${'═'.repeat(70)}`);
  console.log(` RESULTADOS CONSOLIDADOS — ${SYMBOLS.length} símbolos`);
  console.log(`${'═'.repeat(70)}`);
  console.log(`  Total señales IS:  M1A=${isAgg.nM1a}  CIMA=${isAgg.nCima}  (disc: M1A=${isAgg.discM1a} CIMA=${isAgg.discCima})`);
  console.log(`  Total señales OOS: M1A=${oosAgg.nM1a}  CIMA=${oosAgg.nCima}  (disc: M1A=${oosAgg.discM1a} CIMA=${oosAgg.discCima})`);
  console.log(`  Total señales REC: M1A=${recAgg.nM1a}  CIMA=${recAgg.nCima}  (disc: M1A=${recAgg.discM1a} CIMA=${recAgg.discCima})`);

  printMec(
    'M1A (anchorFired + VAV_RESCUE)',
    isAgg.nM1a + oosAgg.nM1a + recAgg.nM1a,
    { opt: isAgg.m1aOpt,  prod: isAgg.m1aProd  },
    { opt: oosAgg.m1aOpt, prod: oosAgg.m1aProd },
    { opt: recAgg.m1aOpt, prod: recAgg.m1aProd },
  );

  printMec(
    'CIMA (score ≥ 3)',
    isAgg.nCima + oosAgg.nCima + recAgg.nCima,
    { opt: isAgg.cimaOpt,  prod: isAgg.cimaProd  },
    { opt: oosAgg.cimaOpt, prod: oosAgg.cimaProd },
    { opt: recAgg.cimaOpt, prod: recAgg.cimaProd },
  );

  console.log(`\n${'═'.repeat(70)}`);
  console.log(` VEREDICTO`);
  console.log(`${'═'.repeat(70)}`);
  console.log(`  Si IS y OOS muestran WR y EV similares: ATR=0.05 RR=1.2 es robusto.`);
  console.log(`  Si OOS cae significativamente vs IS: los params son específicos de 2026.`);
}

main().catch(console.error);
