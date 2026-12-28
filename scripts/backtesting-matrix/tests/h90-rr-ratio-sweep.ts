/**
 * tests/h90-rr-ratio-sweep.ts
 *
 * Barrido de RR ratio (tpPct = slPct × rrRatio) sobre el modelo 1m validado,
 * SIN tocar cómo se calcula el SL (sigue siendo desde el fill real, no desde
 * el pico M1 — ese cambio queda pendiente como prueba separada, más compleja).
 * Mismo dataset, misma selección de entrada (gates actuales con slope+OB
 * portados) — solo cambia rrRatio en SimParams.
 *
 * Origen: docs/backtesting-matrix/AUDITORIA-GATES-PRODUCCION-VS-FRAMEWORK.md
 * sección 4-5 — WR>50% con EV≈0 en casi todos los buckets sugiere que el
 * problema es la asimetría de salida (RR=1.2 actual), no la selección de
 * entrada. Literatura (arXiv:1411.5062) sugiere relación inversa SL↔TP —
 * ese ajuste más fino queda para una prueba posterior; esto es el barrido
 * simple primero, como pidió el trader.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { fetch1mWindow } from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS, type SimParams } from '../framework/engine/sim-1m';

const SYMBOL = 'SOLUSDT';
const FROM = Date.UTC(2024, 5, 1);
const TO   = Date.now();

const RR_VALUES = [1.0, 1.2, 1.5, 1.8, 2.0];

interface Bucket { n: number; tp: number; sl: number; lock: number; open: number; sumPct: number; }
function newBucket(): Bucket { return { n: 0, tp: 0, sl: 0, lock: 0, open: 0, sumPct: 0 }; }

function fmtRow(label: string, b: Bucket): string {
  const closed = b.tp + b.sl + b.lock;
  const wr = closed > 0 ? ((b.tp + b.lock) / closed * 100).toFixed(1) : 'N/A';
  const ev = closed > 0 ? (b.sumPct / closed).toFixed(3) : 'N/A';
  return `  ${label.padEnd(22)} N=${String(b.n).padEnd(5)} TP=${String(b.tp).padEnd(5)} SL=${String(b.sl).padEnd(5)} LOCK=${String(b.lock).padEnd(5)} OPEN=${String(b.open).padEnd(4)} WR=${wr.padStart(5)}%  EV/trade=${ev}%`;
}

async function main() {
  console.log(`Descargando 4h/1h/15m para ${SYMBOL}...`);
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
  ]);
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  console.log(`Descargando velas 1m (caché mensual)...`);
  const allBars1m = await fetch1mWindow(SYMBOL, FROM, TO);

  type Tagged = { sig: typeof signals[number]; mechanism: 'M1A' | 'CIMA' };
  const tagged: Tagged[] = [];
  for (const s of signals) {
    if (s.mechanism === 'M1A') {
      if (evaluateM1A(s).gate) tagged.push({ sig: s, mechanism: 'M1A' });
    } else {
      if (evaluateCIMA(s).gate) tagged.push({ sig: s, mechanism: 'CIMA' });
    }
  }
  tagged.sort((a, b) => a.sig.m1Bar.ts - b.sig.m1Bar.ts);
  console.log(`Señales gate-aprobadas: ${tagged.length}\n`);

  console.log(`${'═'.repeat(100)}`);
  console.log(` BARRIDO RR — ${SYMBOL} — SL sin cambios, solo varía tpPct = slPct × RR`);
  console.log(`${'═'.repeat(100)}`);

  for (const rr of RR_VALUES) {
    const params: SimParams = { ...DEFAULT_SIM_PARAMS, rrRatio: rr };

    const byMech: Record<string, Bucket> = { M1A: newBucket(), CIMA: newBucket() };
    const total = newBucket();
    let busyUntil = 0;

    for (const { sig, mechanism } of tagged) {
      if (sig.m1Bar.ts < busyUntil) continue;

      const result = runTrigger(sig, c15m, allBars1m, params);
      if (result.result === 'CANCELLED' || result.result === 'TIMEOUT') continue;

      const wf = walkForward1m(
        sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice,
        allBars1m, params,
      );

      const slPct = Math.abs(result.slPrice - result.fillPrice) / result.fillPrice * 100;
      const tpPct = Math.abs(result.tpPrice - result.fillPrice) / result.fillPrice * 100;

      let pct = 0;
      const m = byMech[mechanism];
      m.n++; total.n++;

      if (wf.outcome === 'TP') { pct = tpPct; m.tp++; total.tp++; }
      else if (wf.outcome === 'LOCK') { pct = tpPct * params.lockFloorFrac; m.lock++; total.lock++; }
      else if (wf.outcome === 'SL') { pct = -slPct; m.sl++; total.sl++; }
      else { m.open++; total.open++; }

      if (wf.outcome !== 'OPEN') { m.sumPct += pct; total.sumPct += pct; }

      busyUntil = wf.exitTs ?? (result.fillTs + params.capMs);
    }

    console.log(`\n RR = ${rr.toFixed(1)}`);
    console.log(fmtRow('M1A', byMech.M1A));
    console.log(fmtRow('CIMA', byMech.CIMA));
    console.log(fmtRow('TOTAL', total));
  }

  console.log(`\n${'═'.repeat(100)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
