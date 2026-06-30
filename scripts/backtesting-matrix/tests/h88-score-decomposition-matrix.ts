/**
 * tests/h88-score-decomposition-matrix.ts
 *
 * Matriz comparativa de WR/N/EV por mecanismo y tier de score, corriendo
 * TODAS las señales gateadas (no una muestra) a través del modelo 1m
 * validado (sim-1m.ts, post-fixes de sincronización). Objetivo: ver qué
 * variables del score (M1A tiers 1-4/VAV_RESCUE, CIMA PREMIUM/BASE) realmente
 * sostienen WR/EV, y si VAV_RESCUE (M1A) está arrastrando el WR global hacia
 * abajo, como sospecha el trader.
 *
 * EV por trade (% sobre el fill, no apalancado):
 *   TP   → +tpPct
 *   LOCK → +tpPct * lockFloorFrac (ganancia parcial garantizada)
 *   SL   → -slPct
 *   OPEN → excluido del WR/EV (no cerró dentro del cap de 4h)
 */

import { fetchCandles } from '../framework/data/fetcher';
import { fetch1mWindow } from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOL = 'SOLUSDT';
const FROM = Date.UTC(2024, 5, 1);
const TO   = Date.now();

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
  console.log(`Señales crudas: ${signals.length}`);

  console.log(`Descargando velas 1m (caché mensual)...`);
  const allBars1m = await fetch1mWindow(SYMBOL, FROM, TO);
  console.log(`1m bars: ${allBars1m.length}`);

  // Gate + tag de tier/score (se conserva la señal cruda + su clasificación)
  type Tagged = { sig: typeof signals[number]; mechanism: 'M1A' | 'CIMA'; label: string };
  const tagged: Tagged[] = [];
  for (const s of signals) {
    if (s.mechanism === 'M1A') {
      const g = evaluateM1A(s);
      if (!g.gate) continue;
      tagged.push({ sig: s, mechanism: 'M1A', label: `M1A_tier${g.tier}` });
    } else {
      const g = evaluateCIMA(s);
      if (!g.gate) continue;
      tagged.push({ sig: s, mechanism: 'CIMA', label: `CIMA_${g.tier}` });
    }
  }
  tagged.sort((a, b) => a.sig.m1Bar.ts - b.sig.m1Bar.ts);
  console.log(`Señales gate-aprobadas: ${tagged.length}`);

  const byLabel: Record<string, Bucket> = {};
  const byMech: Record<string, Bucket> = { M1A: newBucket(), CIMA: newBucket() };
  const total = newBucket();

  let busyUntil = 0;
  let nCancelled = 0;

  for (const { sig, mechanism, label } of tagged) {
    if (sig.m1Bar.ts < busyUntil) continue; // exclusividad por símbolo

    const result = runTrigger(sig, c15m, allBars1m, DEFAULT_SIM_PARAMS);
    if (result.result === 'CANCELLED') { nCancelled++; continue; }
    if (result.result === 'TIMEOUT') continue;

    const wf = walkForward1m(
      sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice,
      allBars1m, DEFAULT_SIM_PARAMS,
    );

    const slPct = Math.abs(result.slPrice - result.fillPrice) / result.fillPrice * 100;
    const tpPct = Math.abs(result.tpPrice - result.fillPrice) / result.fillPrice * 100;
    const lockFloorFrac = DEFAULT_SIM_PARAMS.lockFloorFrac;

    let pct = 0;
    const b = (byLabel[label] ??= newBucket());
    const m = byMech[mechanism];
    b.n++; m.n++; total.n++;

    if (wf.outcome === 'TP') { pct = tpPct; b.tp++; m.tp++; total.tp++; }
    else if (wf.outcome === 'LOCK') { pct = tpPct * lockFloorFrac; b.lock++; m.lock++; total.lock++; }
    else if (wf.outcome === 'SL') { pct = -slPct; b.sl++; m.sl++; total.sl++; }
    else { b.open++; m.open++; total.open++; }

    if (wf.outcome !== 'OPEN') { b.sumPct += pct; m.sumPct += pct; total.sumPct += pct; }

    busyUntil = wf.exitTs ?? (result.fillTs + DEFAULT_SIM_PARAMS.capMs);
  }

  console.log(`\n${'═'.repeat(100)}`);
  console.log(` MATRIZ DE DESGLOSE — ${SYMBOL} — modelo 1m validado (post-fixes sincronización)`);
  console.log(`${'═'.repeat(100)}`);
  console.log(`\n Por tier/score:`);
  for (const label of Object.keys(byLabel).sort()) console.log(fmtRow(label, byLabel[label]));
  console.log(`\n Por mecanismo:`);
  console.log(fmtRow('M1A (total)', byMech.M1A));
  console.log(fmtRow('CIMA (total)', byMech.CIMA));
  console.log(`\n Total general:`);
  console.log(fmtRow('TOTAL', total));
  console.log(`\n CANCELLED (no llegó a entrar): ${nCancelled}`);
  console.log(`${'═'.repeat(100)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
