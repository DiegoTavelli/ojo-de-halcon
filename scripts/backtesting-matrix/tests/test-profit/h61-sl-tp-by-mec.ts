/**
 * h61-sl-tp-by-mec.ts
 *
 * Matriz ATR mult × R:R ratio separada por mecanismo (M1A vs CIMA)
 *
 * ── Hipótesis ─────────────────────────────────────────────────────────────────
 *
 * M1A y CIMA tienen perfiles estructuralmente distintos:
 *
 *   M1A  (RSI pico ≥60):  señal fuerte, momentum claro.
 *        El m1Extreme es un HIGH de RSI extremo → SL estructural más confiable.
 *        Puede tolerar ATR=0 (sin buffer) porque el HIGH del pico es suficientemente
 *        extremo para no ser alcanzado por ruido normal.
 *
 *   CIMA (RSI pico [48,62), drop ≥5pp): señal más sutil, RSI menos extremo.
 *        El pico es menos pronunciado → más probabilidad de wick falso.
 *        Puede necesitar más buffer, o responde mejor a RR conservador.
 *
 * ── Lo que medimos ────────────────────────────────────────────────────────────
 *
 *   Para cada mecanismo por separado:
 *     - EV/trade (PnL norm / n) — métrica principal
 *     - WR
 *     - SL avg %
 *     - Δ EV vs producción de ese mecanismo
 *
 *   Producción base de cada mecanismo:
 *     ATR=0.20, RR=1.0 (igual para ambos actualmente)
 *
 * ── Matriz ────────────────────────────────────────────────────────────────────
 *
 *   atrMult: [0.0, 0.10, 0.20, 0.30, 0.40]
 *   rrRatio: [0.7, 0.8, 1.0, 1.2, 1.5, 2.0]
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h61-sl-tp-by-mec.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';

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

// Dos matrices independientes: una por mecanismo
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
    if (sig.mechanism === 'CIMA') {
      const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
      if (!ev.gate) continue;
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
        const rr   = RR_RATIOS[ri];
        if (res.result === 'TP') { cell.tp++; cell.pnl += rr; }
        else                     { cell.sl++; cell.pnl -= 1.0; }
        cell.slPct += res.slDistPct;
      }
    }
  }

  console.log(` M1A=${nM1a} CIMA=${nCima}`);
  return { sym, nM1a, nCima, mx };
}

// ── Consolidar y reportar una matriz de mecanismo ─────────────────────────────

function reportMec(
  label:   string,
  consN:   number,
  consMx:  Cell[][],
) {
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

  // ── EV/trade ─────────────────────────────────────────────────────────────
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

  // ── WR ───────────────────────────────────────────────────────────────────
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

  // ── Δ EV vs producción ───────────────────────────────────────────────────
  console.log(`\n  Δ EV vs producción (positivo = mejora):`);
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
      const s     = mark + (delta >= 0 ? '+' : '') + delta.toFixed(3);
      process.stdout.write(s.padStart(colW));
    }
    console.log();
  }

  // ── SL avg % (solo varía con atrMult, no con rrRatio) ────────────────────
  console.log(`\n  SL avg % (varía solo con ATR mult):`);
  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    const c = consMx[ai][0]; // RR no afecta SL dist
    const n = c.tp + c.sl;
    const sl = n ? (c.slPct / n).toFixed(2) : '─';
    const mark = ai === prodAi ? '★' : ' ';
    console.log(`  ${mark} ATR=${ATR_MULTS[ai]}: SL avg=${sl}%`);
  }

  if (bestEV > prodEV) {
    console.log(`\n  ✅ Mejor que producción: ${bestConf}`);
    console.log(`  Δ EV = +${(bestEV - prodEV).toFixed(4)}`);
  } else {
    console.log(`\n  ✗ Producción óptima para este mecanismo. EV=${prodEV.toFixed(4)}`);
  }
}

async function main() {
  console.log(`\nSL/TP Matrix por mecanismo — M1A vs CIMA | 90 días | ${SYMBOLS.length} símbolos`);
  console.log(`atrMult: [${ATR_MULTS}]  rrRatio: [${RR_RATIOS}]\n`);

  const results = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  const consNm1a  = results.reduce((a, r) => a + r.nM1a,  0);
  const consNcima = results.reduce((a, r) => a + r.nCima, 0);

  // Consolidar matrices por mecanismo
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

  reportMec('M1A  (RSI pico ≥60 — señal fuerte)', consNm1a, consM1a);
  reportMec('CIMA (RSI pico [48,62) drop ≥5pp — señal sutil)', consNcima, consCima);

  // ── Comparación directa producción ───────────────────────────────────────
  const prodAi = ATR_MULTS.indexOf(0.20);
  const prodRi = RR_RATIOS.indexOf(1.0);
  const m1aProd  = consM1a[prodAi][prodRi];
  const cimaProd = consCima[prodAi][prodRi];
  const m1aEV    = m1aProd.tp+m1aProd.sl ? m1aProd.pnl/(m1aProd.tp+m1aProd.sl) : 0;
  const cimaEV   = cimaProd.tp+cimaProd.sl ? cimaProd.pnl/(cimaProd.tp+cimaProd.sl) : 0;
  const m1aWR    = m1aProd.tp+m1aProd.sl ? m1aProd.tp/(m1aProd.tp+m1aProd.sl)*100 : 0;
  const cimaWR   = cimaProd.tp+cimaProd.sl ? cimaProd.tp/(cimaProd.tp+cimaProd.sl)*100 : 0;

  console.log(`\n${'═'.repeat(76)}`);
  console.log(` COMPARACIÓN DIRECTA — producción (ATR=0.20, RR=1.0)`);
  console.log(`${'═'.repeat(76)}`);
  console.log(`  M1A  n=${consNm1a}  WR=${m1aWR.toFixed(1)}%  EV=${m1aEV.toFixed(4)}  PnL=${m1aProd.pnl.toFixed(0)}  SLavg=${(m1aProd.slPct/(m1aProd.tp+m1aProd.sl)).toFixed(2)}%`);
  console.log(`  CIMA n=${consNcima} WR=${cimaWR.toFixed(1)}%  EV=${cimaEV.toFixed(4)}  PnL=${cimaProd.pnl.toFixed(0)}  SLavg=${(cimaProd.slPct/(cimaProd.tp+cimaProd.sl)).toFixed(2)}%`);
  console.log(`\n  Si M1A tiene EV y WR mayores → tolera mejor ATR ajustado y RR alto`);
  console.log(`  Si CIMA tiene EV menor → probablemente necesita parámetros distintos`);
}

main().catch(console.error);
