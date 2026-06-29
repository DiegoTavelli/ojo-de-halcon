/**
 * h57-early-momentum.ts
 *
 * ¿El movimiento inmediato post-entrada predice TP vs SL?
 *
 * ── Pregunta ──────────────────────────────────────────────────────────────────
 *
 * Después de que el trigger confirma la entrada, ¿el precio se mueve hacia el TP
 * al menos X × ATR_4h en los primeros N minutos?
 *
 * Si NO lo hace → ¿es señal de que el trade va a SL?
 *
 * ── Matriz ────────────────────────────────────────────────────────────────────
 *
 *   Eje X (ventana): primeros 3m / 5m / 10m / 15m post-entrada
 *   Eje Y (umbral):  MFE mínimo exigido = 0.1× / 0.15× / 0.2× / 0.3× ATR_4h
 *                    donde MFE = máximo movimiento favorable en la ventana
 *
 * Para cada celda:
 *   - Trades que SÍ pasaron el filtro (MFE ≥ umbral): WR y PnL
 *   - Trades que NO pasaron (MFE < umbral):            WR y PnL
 *   - Cobertura: % del universo que pasa el filtro
 *
 * ── Framework ─────────────────────────────────────────────────────────────────
 *   Usa trigger-1m framework para tener velas 1m reales post-entrada.
 *   Baseline: simulateTrade() del framework sin filtro.
 *   El filtro se aplica post-entrada, sobre las primeras N velas 1m.
 *
 * cd scripts/backtesting-matrix
 * ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h57-early-momentum.ts
 */

import { fetchCandles }                         from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals }                          from '../../framework/engine/signal-scanner';
import { simulateTrade }                        from '../../framework/engine/trade-simulator';
import { evaluateCIMA }                         from '../../framework/engine/gates';
import { slice1mWindow }                        from '../../trigger-1m/framework/trigger-sim';
import type { Candle }                          from '../../framework/indicators';
import type { RawSignal }                       from '../../framework/engine/signal-scanner';

const SYMBOLS  = ['SOLUSDT', 'ETHUSDT', 'APTUSDT', 'DOGEUSDT', 'XMRUSDT'];
const TO       = Date.now();
const FROM     = TO - 90 * 86_400_000;
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;
const MAX_BARS = 192;

// ── Parámetros de la matriz ───────────────────────────────────────────────────

// Ventana post-entrada: primeros N minutos
const WINDOWS_MIN = [3, 5, 10, 15];

// Umbral MFE: X × ATR_4h hacia el TP
const ATR_THRESHOLDS = [0.10, 0.15, 0.20, 0.30];

// ── Tipos ─────────────────────────────────────────────────────────────────────

interface Half {
  tp: number; sl: number; pnl: number;
}
const mkHalf = (): Half => ({ tp: 0, sl: 0, pnl: 0 });

interface Cell {
  pass: Half;   // trades que SÍ tuvieron MFE ≥ umbral en la ventana
  fail: Half;   // trades que NO lo tuvieron
}
const mkCell = (): Cell => ({ pass: mkHalf(), fail: mkHalf() });

// ── Calcular MFE máximo en ventana 1m ────────────────────────────────────────

function calcMfe(
  dir:      'SHORT' | 'LONG',
  entry:    number,
  candles1m: Candle[],  // velas 1m desde la entrada, máximo windowMin velas
): number {
  let maxFav = 0;
  for (const c of candles1m) {
    // Mejor precio intra-vela en nuestra dirección
    const fav = dir === 'SHORT' ? entry - c.l : c.h - entry;
    if (fav > maxFav) maxFav = fav;
  }
  return maxFav; // en unidades de precio
}

// ── Correr un símbolo ─────────────────────────────────────────────────────────

async function runSymbol(sym: string) {
  process.stdout.write(`  ${sym}...`);
  const [b15m, b1h, b4h, b1m] = await Promise.all([
    fetchCandles(sym, '15m', FROM - CTX, TO),
    fetchCandles(sym, '1h',  FROM - CTX, TO),
    fetchCandles(sym, '4h',  FROM - CTX, TO),
    fetchCandles(sym, '1m',  FROM, TO),
  ]);

  const map4h = build4hContextMap(b4h);
  const map1h = build1hContextMap(b1h);
  const sigs  = scanSignals(b15m, map4h, map1h, { from: FROM, to: TO });

  // Timestamp de cada vela 15m en ms
  const b15mMs = b15m.map((c: Candle) => ({
    ...c,
    ts: c.ts < 1e12 ? c.ts * 1000 : c.ts,
  }));

  const baseline = mkHalf();
  // matriz [winIdx][thrIdx]
  const matrix: Cell[][] = WINDOWS_MIN.map(() => ATR_THRESHOLDS.map(() => mkCell()));

  let n = 0, noData1m = 0;

  for (const sig of sigs) {
    if (sig.mechanism === 'CIMA') {
      const ev = evaluateCIMA(sig, (sig as any).shapeCtx ?? { shape: undefined });
      if (!ev.gate) continue;
    }

    const triggerIdx = sig.m1Idx + 1;
    if (triggerIdx >= b15m.length) continue;

    // Entry = cierre de la vela trigger (igual que simulateTrade)
    const entryBar  = b15m[triggerIdx];
    const entry     = entryBar.c;
    const atr4h     = sig.ctx4h.atr;

    // Baseline outcome
    const base = simulateTrade(sig, b15m, { atrMult: ATR_MULT, rrRatio: 1.0, maxBars: MAX_BARS });
    if (base.result === 'OPEN') continue;
    n++;

    const baseWin = base.result === 'TP';
    baseline.tp  += baseWin ? 1 : 0;
    baseline.sl  += baseWin ? 0 : 1;
    baseline.pnl += baseWin ? 1.0 : -1.0;

    // Timestamp de apertura de la vela trigger (entry moment)
    const entryTs = b15mMs[triggerIdx].ts;

    // Evaluar cada combinación de ventana × umbral
    for (let wi = 0; wi < WINDOWS_MIN.length; wi++) {
      const windowMs = WINDOWS_MIN[wi] * 60_000;
      const candles1m = slice1mWindow(b1m, entryTs, entryTs + windowMs);

      if (candles1m.length === 0) {
        // Sin datos 1m para esta señal en esta ventana
        noData1m++;
        for (let ti = 0; ti < ATR_THRESHOLDS.length; ti++) {
          // Contar como "sin dato" — no contaminar ni pass ni fail
        }
        continue;
      }

      const mfe = calcMfe(sig.dir, entry, candles1m);

      for (let ti = 0; ti < ATR_THRESHOLDS.length; ti++) {
        const threshold = ATR_THRESHOLDS[ti] * atr4h;
        const cell      = matrix[wi][ti];
        const half      = mfe >= threshold ? cell.pass : cell.fail;
        half.tp  += baseWin ? 1 : 0;
        half.sl  += baseWin ? 0 : 1;
        half.pnl += baseWin ? 1.0 : -1.0;
      }
    }
  }

  const pct = (a: number, b: number) => b ? (a / b * 100).toFixed(1) + '%' : '─';
  console.log(` n=${n} noData1m=${noData1m}`);
  return { sym, n, noData1m, baseline, matrix };
}

// ── Reporte ───────────────────────────────────────────────────────────────────

function report(sym: string, n: number, baseline: Half, matrix: Cell[][]) {
  const bWR  = (baseline.tp + baseline.sl) ? baseline.tp / (baseline.tp + baseline.sl) * 100 : NaN;
  console.log(`\n  ── ${sym} | n=${n} ──`);
  console.log(`  Baseline: WR=${bWR.toFixed(1)}% PnL=${baseline.pnl.toFixed(0)} (TP=${baseline.tp} SL=${baseline.sl})\n`);

  const colW = 13;
  const wr = (h: Half) => {
    const tot = h.tp + h.sl;
    return tot ? (h.tp / tot * 100).toFixed(1) + '%' : '─';
  };

  // Para cada ventana: tabla de WR_pass / WR_fail / cobertura_pass
  for (let wi = 0; wi < WINDOWS_MIN.length; wi++) {
    console.log(`  ── Ventana ${WINDOWS_MIN[wi]}m ──`);

    // Header
    process.stdout.write(`  ${'ATR threshold'.padEnd(16)}`);
    for (const t of ATR_THRESHOLDS) process.stdout.write((`${t}×ATR`).padStart(colW));
    console.log();
    console.log(`  ${'─'.repeat(16 + ATR_THRESHOLDS.length * colW)}`);

    // WR si MFE ≥ umbral (trades que confirmaron momentum)
    process.stdout.write(`  ${'WR(MFE≥thr)'.padEnd(16)}`);
    for (let ti = 0; ti < ATR_THRESHOLDS.length; ti++) {
      const h = matrix[wi][ti].pass;
      process.stdout.write(wr(h).padStart(colW));
    }
    console.log();

    // WR si MFE < umbral (trades sin momentum)
    process.stdout.write(`  ${'WR(MFE<thr)'.padEnd(16)}`);
    for (let ti = 0; ti < ATR_THRESHOLDS.length; ti++) {
      const h = matrix[wi][ti].fail;
      process.stdout.write(wr(h).padStart(colW));
    }
    console.log();

    // Δ WR (pass - fail): separación entre los dos grupos
    process.stdout.write(`  ${'Δ WR'.padEnd(16)}`);
    for (let ti = 0; ti < ATR_THRESHOLDS.length; ti++) {
      const p = matrix[wi][ti].pass;
      const f = matrix[wi][ti].fail;
      const pN = p.tp + p.sl, fN = f.tp + f.sl;
      const pWR = pN ? p.tp / pN * 100 : NaN;
      const fWR = fN ? f.tp / fN * 100 : NaN;
      const delta = (!isNaN(pWR) && !isNaN(fWR)) ? pWR - fWR : NaN;
      const s = isNaN(delta) ? '─' : (delta >= 0 ? '+' : '') + delta.toFixed(1) + 'pp';
      process.stdout.write(s.padStart(colW));
    }
    console.log();

    // Cobertura pass (% de trades que pasan el filtro)
    process.stdout.write(`  ${'Cob pass%'.padEnd(16)}`);
    for (let ti = 0; ti < ATR_THRESHOLDS.length; ti++) {
      const p  = matrix[wi][ti].pass;
      const f  = matrix[wi][ti].fail;
      const tot = p.tp + p.sl + f.tp + f.sl;
      const cob = tot ? (p.tp + p.sl) / tot * 100 : NaN;
      process.stdout.write((isNaN(cob) ? '─' : cob.toFixed(0) + '%').padStart(colW));
    }
    console.log();

    // n_pass / n_fail
    process.stdout.write(`  ${'n(pass/fail)'.padEnd(16)}`);
    for (let ti = 0; ti < ATR_THRESHOLDS.length; ti++) {
      const p = matrix[wi][ti].pass;
      const f = matrix[wi][ti].fail;
      const s = `${p.tp+p.sl}/${f.tp+f.sl}`;
      process.stdout.write(s.padStart(colW));
    }
    console.log('\n');
  }

  // Buscar la combinación con mayor Δ WR y cobertura ≥ 30%
  let bestDelta = -Infinity, bestConf = '';
  for (let wi = 0; wi < WINDOWS_MIN.length; wi++) {
    for (let ti = 0; ti < ATR_THRESHOLDS.length; ti++) {
      const p   = matrix[wi][ti].pass;
      const f   = matrix[wi][ti].fail;
      const pN  = p.tp + p.sl, fN = f.tp + f.sl;
      const tot = pN + fN;
      if (tot === 0 || pN / tot < 0.25) continue; // cobertura mínima 25%
      const pWR = pN ? p.tp / pN * 100 : NaN;
      const fWR = fN ? f.tp / fN * 100 : NaN;
      if (isNaN(pWR) || isNaN(fWR)) continue;
      const delta = pWR - fWR;
      if (delta > bestDelta) {
        bestDelta = delta;
        bestConf  = `ventana=${WINDOWS_MIN[wi]}m, umbral=${ATR_THRESHOLDS[ti]}×ATR (WR_pass=${pWR.toFixed(1)}% WR_fail=${fWR.toFixed(1)}% n=${pN}/${fN})`;
      }
    }
  }

  if (bestDelta > 2) {
    console.log(`  ★ Mayor separación (cob≥25%): ${bestConf} → Δ${bestDelta.toFixed(1)}pp`);
  } else {
    console.log(`  ✗ No hay separación significativa (Δ<2pp con cobertura≥25%)`);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nEarly Momentum — MFE post-entrada vs resultado final | 90 días`);
  console.log(`Pregunta: ¿el precio moverse X×ATR hacia el TP en los primeros N min predice TP vs SL?`);
  console.log(`MFE = máximo movimiento favorable (low para SHORT, high para LONG) en ventana 1m\n`);
  console.log(`Ventanas: ${WINDOWS_MIN.join(', ')} min`);
  console.log(`Umbrales: ${ATR_THRESHOLDS.join(', ')} × ATR_4h\n`);

  const results = [];
  for (const sym of SYMBOLS) results.push(await runSymbol(sym));

  for (const r of results) report(r.sym, r.n, r.baseline, r.matrix);

  // ── Consolidado ───────────────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(70)}`);
  console.log(` CONSOLIDADO — 5 símbolos`);
  console.log(`${'═'.repeat(70)}`);

  const consBase = results.reduce<Half>((acc, r) => ({
    tp: acc.tp + r.baseline.tp, sl: acc.sl + r.baseline.sl, pnl: acc.pnl + r.baseline.pnl,
  }), mkHalf());

  const consMx: Cell[][] = WINDOWS_MIN.map((_, wi) =>
    ATR_THRESHOLDS.map((_, ti) =>
      results.reduce<Cell>((acc, r) => ({
        pass: { tp: acc.pass.tp+r.matrix[wi][ti].pass.tp, sl: acc.pass.sl+r.matrix[wi][ti].pass.sl, pnl: acc.pass.pnl+r.matrix[wi][ti].pass.pnl },
        fail: { tp: acc.fail.tp+r.matrix[wi][ti].fail.tp, sl: acc.fail.sl+r.matrix[wi][ti].fail.sl, pnl: acc.fail.pnl+r.matrix[wi][ti].fail.pnl },
      }), mkCell())
    )
  );

  const bN  = consBase.tp + consBase.sl;
  const bWR = bN ? consBase.tp / bN * 100 : NaN;
  console.log(`  Baseline: n=${bN} WR=${bWR.toFixed(1)}% PnL=${consBase.pnl.toFixed(0)}\n`);
  console.log(`  Δ WR (pass - fail) consolidado — solo celdas con cobertura pass ≥ 25%:\n`);

  const colW = 13;
  process.stdout.write(`  ${'win \\ thr'.padEnd(12)}`);
  for (const t of ATR_THRESHOLDS) process.stdout.write((`${t}×ATR`).padStart(colW));
  console.log();
  console.log(`  ${'─'.repeat(12 + ATR_THRESHOLDS.length * colW)}`);

  let bestDelta = -Infinity, bestConf = '';
  for (let wi = 0; wi < WINDOWS_MIN.length; wi++) {
    process.stdout.write(`  ${(WINDOWS_MIN[wi]+'m').padEnd(12)}`);
    for (let ti = 0; ti < ATR_THRESHOLDS.length; ti++) {
      const p   = consMx[wi][ti].pass;
      const f   = consMx[wi][ti].fail;
      const pN  = p.tp + p.sl, fN = f.tp + f.sl, tot = pN + fN;
      const pWR = pN ? p.tp / pN * 100 : NaN;
      const fWR = fN ? f.tp / fN * 100 : NaN;
      const cob = tot ? pN / tot : 0;
      const delta = (!isNaN(pWR) && !isNaN(fWR)) ? pWR - fWR : NaN;
      const s = (isNaN(delta) || cob < 0.25) ? '─' : (delta >= 0 ? '+' : '') + delta.toFixed(1) + 'pp';
      if (!isNaN(delta) && cob >= 0.25 && delta > bestDelta) {
        bestDelta = delta;
        bestConf  = `${WINDOWS_MIN[wi]}m, ${ATR_THRESHOLDS[ti]}×ATR (cob=${(cob*100).toFixed(0)}% WR_pass=${pWR.toFixed(1)}% WR_fail=${fWR.toFixed(1)}%)`;
      }
      process.stdout.write(s.padStart(colW));
    }
    console.log();
  }

  console.log(`\n  LEER:`);
  console.log(`  Δ WR positivo = trades con momentum inmediato tienen mayor WR`);
  console.log(`  Si Δ > 5pp con cob ≥ 25% → hay señal real de momentum temprano`);
  console.log(`  Si Δ < 2pp → el movimiento inicial no predice el resultado`);
  if (bestDelta > 2) {
    console.log(`\n  ★ Mejor combinación consolidada: ${bestConf} Δ${bestDelta.toFixed(1)}pp`);
  } else {
    console.log(`\n  ✗ Sin separación significativa en consolidado`);
  }
}

main().catch(console.error);
