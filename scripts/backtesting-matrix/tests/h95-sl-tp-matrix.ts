/**
 * tests/h95-sl-tp-matrix.ts
 *
 * Pedido del trader (2026-06-30): probar dos variantes que NO se habían
 * probado todavía, usando siempre el ATR 4h real de cada señal como base
 * (sin inventar una distancia nueva, solo escalando la metodología actual):
 *
 *   A) Ensanchar SL y TP por igual (mismo RR, mayor distancia absoluta) —
 *      slMultiplier > 1, decoupleTp=false.
 *   B) TP fijo (en la distancia base actual), solo variar el SL — prueba
 *      directa de la relación inversa SL↔TP sugerida por la literatura
 *      (arXiv:1411.5062, citado en sección 4 de la auditoría) —
 *      slMultiplier variable, decoupleTp=true.
 *
 * Misma selección de entrada (gates + gate fresh-drop M1A ya validados),
 * mismo dataset SOLUSDT. Cada celda de la matriz usa exclusividad por
 * símbolo igual que las pruebas anteriores (busyUntil).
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

interface Bucket { n: number; tp: number; sl: number; lock: number; open: number; sumPct: number; }
function newBucket(): Bucket { return { n: 0, tp: 0, sl: 0, lock: 0, open: 0, sumPct: 0 }; }

function fmtRow(label: string, b: Bucket): string {
  const closed = b.tp + b.sl + b.lock;
  const wr = closed > 0 ? ((b.tp + b.lock) / closed * 100).toFixed(1) : 'N/A';
  const ev = closed > 0 ? (b.sumPct / closed).toFixed(3) : 'N/A';
  return `  ${label.padEnd(34)} N=${String(b.n).padEnd(5)} TP=${String(b.tp).padEnd(5)} SL=${String(b.sl).padEnd(5)} LOCK=${String(b.lock).padEnd(5)} WR=${wr.padStart(5)}%  EV/trade=${ev}%`;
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

  function run(params: SimParams) {
    const total = newBucket();
    let busyUntil = 0;
    for (const { sig } of tagged) {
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
      total.n++;
      if (wf.outcome === 'TP') { pct = tpPct; total.tp++; }
      else if (wf.outcome === 'LOCK') { pct = tpPct * params.lockFloorFrac; total.lock++; }
      else if (wf.outcome === 'SL') { pct = -slPct; total.sl++; }
      else { total.open++; }
      if (wf.outcome !== 'OPEN') total.sumPct += pct;

      busyUntil = wf.exitTs ?? (result.fillTs + params.capMs);
    }
    return total;
  }

  const MULTS = [1.0, 1.5, 2.0, 3.0];

  console.log(`${'═'.repeat(100)}`);
  console.log(` VARIANTE A — ensanchar SL y TP por igual (mismo RR=1.2, mayor distancia absoluta)`);
  console.log(`${'═'.repeat(100)}`);
  for (const m of MULTS) {
    const params: SimParams = { ...DEFAULT_SIM_PARAMS, slMultiplier: m, decoupleTp: false };
    console.log(fmtRow(`slMultiplier=${m.toFixed(1)} (RR fijo 1.2)`, run(params)));
  }

  console.log(`\n${'═'.repeat(100)}`);
  console.log(` VARIANTE B — TP fijo en la distancia base actual, solo varía el SL (relación inversa)`);
  console.log(`${'═'.repeat(100)}`);
  for (const m of MULTS) {
    const params: SimParams = { ...DEFAULT_SIM_PARAMS, slMultiplier: m, decoupleTp: true };
    console.log(fmtRow(`slMultiplier=${m.toFixed(1)} (TP fijo)`, run(params)));
  }

  console.log(`\n${'═'.repeat(100)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
