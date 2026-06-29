/**
 * h60-sl-tp-matrix.ts
 *
 * Matriz ATR mult × R:R ratio — ¿existe una configuración SL/TP mejor que (0.20, 1:1)?
 *
 * ── Modelo actual ──────────────────────────────────────────────────────────────
 *
 *   SL dist = |m1Extreme - entry| + ATR_4h × 0.20
 *   TP      = entry ± SL dist × 1.0  (R:R 1:1)
 *
 * ── Hipótesis a explorar ───────────────────────────────────────────────────────
 *
 *   1. ¿Un ATR mult menor (buffer más ajustado) aumenta la frecuencia de TP sin
 *      destruir el WR? El m1Extreme ya es un nivel estructural — el buffer puede
 *      ser redundante en señales de alta calidad.
 *
 *   2. ¿Un RR > 1 (TP más lejos) genera más EV aunque baje el WR aparente?
 *      Con WR base 58-66%, el Kelly sugiere que TPs más lejanos pueden ganar más.
 *
 *   3. ¿Un RR < 1 (TP más cercano) mejora el WR suficientemente para compensar
 *      el menor ingreso por trade ganado?
 *
 * ── Matriz ────────────────────────────────────────────────────────────────────
 *
 *   atrMult: [0.0, 0.10, 0.20, 0.30, 0.40]
 *   rrRatio: [0.7, 0.8, 1.0, 1.2, 1.5, 2.0]
 *
 *   30 combinaciones × 16 símbolos × 90 días
 *
 * ── Métricas de decisión ──────────────────────────────────────────────────────
 *
 *   PnL norm = Σ (TP=+rrRatio, SL=-1.0) — compara EV por trade normalizada
 *   WR       = TP / (TP + SL)
 *   EV/trade = PnL norm / n — esperanza real por señal
 *   SL avg%  = distancia SL promedio en % del precio
 *
 *   LEER: el PnL norm compara unidades distintas entre RR (un TP a 2.0 vale +2.0
 *   mientras que a 0.7 vale +0.7). El EV/trade es la métrica correcta para comparar.
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h60-sl-tp-matrix.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';

// ── Universo ──────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'XRPUSDT', 'ADAUSDT',
  'APTUSDT', 'DOGEUSDT', 'XMRUSDT', 'BNBUSDT',
  'LINKUSDT', 'AVAXUSDT', 'NEARUSDT', 'INJUSDT',
  'OPUSDT', 'ARBUSDT', 'WLDUSDT', 'DOTUSDT',
];

const TO   = Date.now();
const FROM = TO - 90 * 86_400_000;
const CTX  = 60 * 86_400_000;

// ── Parámetros de la matriz ───────────────────────────────────────────────────

const ATR_MULTS = [0.0, 0.10, 0.20, 0.30, 0.40];
const RR_RATIOS = [0.7, 0.8, 1.0, 1.2, 1.5, 2.0];
const MAX_BARS  = 192;

// ── Estructura celda ──────────────────────────────────────────────────────────

interface Cell {
  tp:     number;
  sl:     number;
  pnl:    number;   // Σ (TP=+rrRatio, SL=-1.0)
  slPct:  number;   // Σ slDistPct para promedio
}
const mkCell = (): Cell => ({ tp: 0, sl: 0, pnl: 0, slPct: 0 });

// ── Correr un símbolo ─────────────────────────────────────────────────────────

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

  // [atrIdx][rrIdx]
  const matrix: Cell[][] = ATR_MULTS.map(() => RR_RATIOS.map(() => mkCell()));

  let n = 0;

  for (const sig of sigs) {
    if (sig.mechanism === 'CIMA') {
      const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
      if (!ev.gate) continue;
    }

    const triggerIdx = sig.m1Idx + 1;
    if (triggerIdx >= b15m.length) continue;

    // Verificar que la señal es válida con config base (atr=0.20, rr=1.0)
    const baseCheck = simulateTrade(sig, b15m, { atrMult: 0.20, rrRatio: 1.0, maxBars: MAX_BARS });
    if (baseCheck.result === 'OPEN') continue;
    n++;

    // Correr todas las combinaciones
    for (let ai = 0; ai < ATR_MULTS.length; ai++) {
      for (let ri = 0; ri < RR_RATIOS.length; ri++) {
        const res = simulateTrade(sig, b15m, {
          atrMult: ATR_MULTS[ai],
          rrRatio: RR_RATIOS[ri],
          maxBars: MAX_BARS,
        });

        if (res.result === 'OPEN') continue; // no contar si no resuelve

        const cell = matrix[ai][ri];
        const rr   = RR_RATIOS[ri];

        if (res.result === 'TP') {
          cell.tp++;
          cell.pnl  += rr;
        } else {
          cell.sl++;
          cell.pnl  -= 1.0;
        }
        cell.slPct += res.slDistPct;
      }
    }
  }

  console.log(` n=${n}`);
  return { sym, n, matrix };
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nSL/TP Matrix — ATR mult × R:R ratio | 90 días | ${SYMBOLS.length} símbolos`);
  console.log(`atrMult: [${ATR_MULTS}]`);
  console.log(`rrRatio: [${RR_RATIOS}]\n`);
  console.log(`PnL norm: TP=+rrRatio, SL=-1.0`);
  console.log(`EV/trade = PnL/n — métrica principal de comparación\n`);

  const results = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  // ── Consolidado ───────────────────────────────────────────────────────────────

  const consN    = results.reduce((a, r) => a + r.n, 0);
  const consMx: Cell[][] = ATR_MULTS.map((_, ai) =>
    RR_RATIOS.map((_, ri) =>
      results.reduce<Cell>((acc, r) => ({
        tp:    acc.tp    + r.matrix[ai][ri].tp,
        sl:    acc.sl    + r.matrix[ai][ri].sl,
        pnl:   acc.pnl   + r.matrix[ai][ri].pnl,
        slPct: acc.slPct + r.matrix[ai][ri].slPct,
      }), mkCell())
    )
  );

  const colW = 10;

  // Encontrar producción (ATR=0.20, RR=1.0)
  const prodAi = ATR_MULTS.indexOf(0.20);
  const prodRi = RR_RATIOS.indexOf(1.0);
  const prodCell = consMx[prodAi][prodRi];
  const prodN    = prodCell.tp + prodCell.sl;
  const prodEV   = prodN ? prodCell.pnl / prodN : 0;
  const prodWR   = prodN ? prodCell.tp / prodN * 100 : 0;

  console.log(`${'═'.repeat(72)}`);
  console.log(` CONSOLIDADO — ${SYMBOLS.length} símbolos | n base = ${consN}`);
  console.log(`${'═'.repeat(72)}`);
  console.log(`  Producción actual (ATR=0.20, RR=1.0): WR=${prodWR.toFixed(1)}% EV=${prodEV.toFixed(4)} PnL=${prodCell.pnl.toFixed(0)} SL avg=${(prodCell.slPct/(prodCell.tp+prodCell.sl)).toFixed(2)}%\n`);

  // ─── Tabla EV/trade ────────────────────────────────────────────────────────
  console.log(`  EV/trade (PnL/n) — mayor = mejor:\n`);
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
      const s  = mark + ev.toFixed(3);
      process.stdout.write(s.padStart(colW));
      if (ev > bestEV) {
        bestEV = ev;
        const wr = n ? (c.tp/n*100).toFixed(1) : '─';
        const slAvg = n ? (c.slPct/n).toFixed(2) : '─';
        bestConf = `ATR=${ATR_MULTS[ai]}, RR=${RR_RATIOS[ri]} → WR=${wr}% EV=${ev.toFixed(4)} PnL=${c.pnl.toFixed(0)} SLavg=${slAvg}%`;
      }
    }
    console.log();
  }

  // ─── Tabla WR ─────────────────────────────────────────────────────────────
  console.log(`\n  WR % por celda:\n`);
  process.stdout.write(`  ${'atr \\ rr'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write((`RR=${rr}`).padStart(colW));
  console.log();
  console.log(`  ${'─'.repeat(12 + RR_RATIOS.length * colW)}`);

  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    process.stdout.write(`  ${('ATR='+ATR_MULTS[ai]).padEnd(12)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c  = consMx[ai][ri];
      const n  = c.tp + c.sl;
      const wr = n ? (c.tp / n * 100).toFixed(1) + '%' : '─';
      const mark = (ai === prodAi && ri === prodRi) ? '★' : ' ';
      process.stdout.write((mark + wr).padStart(colW));
    }
    console.log();
  }

  // ─── Tabla SL avg % ───────────────────────────────────────────────────────
  console.log(`\n  SL distancia promedio (% del precio):\n`);
  process.stdout.write(`  ${'atr \\ rr'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write((`RR=${rr}`).padStart(colW));
  console.log();
  console.log(`  ${'─'.repeat(12 + RR_RATIOS.length * colW)}`);

  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    process.stdout.write(`  ${('ATR='+ATR_MULTS[ai]).padEnd(12)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c  = consMx[ai][ri];
      const n  = c.tp + c.sl;
      // SL dist no cambia con rrRatio — mostrar solo en ri=0 y repetir para claridad
      const sl = n ? (c.slPct / n).toFixed(2) + '%' : '─';
      const mark = (ai === prodAi && ri === prodRi) ? '★' : ' ';
      process.stdout.write((mark + sl).padStart(colW));
    }
    console.log();
  }

  // ─── Δ EV vs producción ───────────────────────────────────────────────────
  console.log(`\n  Δ EV vs producción (ATR=0.20, RR=1.0) — positivo = mejora:\n`);
  process.stdout.write(`  ${'atr \\ rr'.padEnd(12)}`);
  for (const rr of RR_RATIOS) process.stdout.write((`RR=${rr}`).padStart(colW));
  console.log();
  console.log(`  ${'─'.repeat(12 + RR_RATIOS.length * colW)}`);

  for (let ai = 0; ai < ATR_MULTS.length; ai++) {
    process.stdout.write(`  ${('ATR='+ATR_MULTS[ai]).padEnd(12)}`);
    for (let ri = 0; ri < RR_RATIOS.length; ri++) {
      const c  = consMx[ai][ri];
      const n  = c.tp + c.sl;
      const ev = n ? c.pnl / n : 0;
      const delta = ev - prodEV;
      const mark = (ai === prodAi && ri === prodRi) ? '★' : ' ';
      const s  = mark + (delta >= 0 ? '+' : '') + delta.toFixed(3);
      process.stdout.write(s.padStart(colW));
    }
    console.log();
  }

  console.log(`\n  ★ = producción actual (ATR=0.20, RR=1.0)`);
  console.log(`  Δ EV positivo = supera producción en esperanza matemática por trade`);

  if (bestEV > prodEV) {
    console.log(`\n  ✅ MEJOR QUE PRODUCCIÓN: ${bestConf}`);
    console.log(`  Δ EV = +${(bestEV - prodEV).toFixed(4)} vs producción EV=${prodEV.toFixed(4)}`);
  } else {
    console.log(`\n  ✗ Producción (ATR=0.20, RR=1.0) sigue siendo óptima. EV=${prodEV.toFixed(4)}`);
  }
}

main().catch(console.error);
