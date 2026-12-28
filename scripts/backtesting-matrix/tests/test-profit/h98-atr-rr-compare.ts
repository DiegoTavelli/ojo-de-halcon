/**
 * tests/test-profit/h98-atr-rr-compare.ts
 *
 * Hallazgo h97: 92% de los SL caen en el piso artificial de 0.5% (atrMult=0.05
 * hace que el componente ATR sea casi nulo). El trader recuerda que la config
 * original (antes de bajar a atrMult=0.05/rrRatio=1.2) era atrMult=0.20 con
 * rrRatio=1.0 — la misma que aparece en el plan pendiente de centralización
 * SL/TP (matrix-params.json: atr_mult=0.20, rr_ratio=1.0).
 *
 * Esto SOLO corre contra el framework de backtesting (DEFAULT_SIM_PARAMS no
 * se toca) — no afecta producción ni matrix-params.json real.
 *
 * Compara, sobre el mismo dataset/señales ETHUSDT M1A ungated:
 *   A) atrMult=0.05 rrRatio=1.2 (config actual)
 *   B) atrMult=0.20 rrRatio=1.0 (config vieja recordada por el trader)
 */
import { fetchCandles } from '../../framework/data/fetcher';
import { fetch1mWindow } from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS, type SimParams } from '../../framework/engine/sim-1m';

const SYMBOL = 'ETHUSDT';
const FROM = Date.UTC(2024, 5, 1);
const TO = Date.now();

function runConfig(label: string, params: SimParams, sigs: any[], c15m: any[], bars1m: any[]) {
  let busyUntil = 0;
  const b = { n: 0, tp: 0, sl: 0, lock: 0, open: 0 };
  const slBuckets: Record<string, number> = {};
  let sumSlPct = 0;

  for (const sig of sigs) {
    if (sig.m1Bar.ts < busyUntil) continue;
    const result = runTrigger(sig, c15m, bars1m, params);
    if (result.result === 'CANCELLED' || result.result === 'TIMEOUT') continue;

    const wf = walkForward1m(sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice, bars1m, params);
    const slPct = Math.abs(result.slPrice - result.fillPrice) / result.fillPrice * 100;
    sumSlPct += slPct;
    const bucket = slPct <= 0.501 ? 'piso' : slPct <= 1.0 ? '0.5-1.0%' : slPct <= 1.5 ? '1.0-1.5%' : slPct <= 2.0 ? '1.5-2.0%' : '>2.0%';
    slBuckets[bucket] = (slBuckets[bucket] || 0) + 1;

    b.n++;
    if (wf.outcome === 'TP') b.tp++;
    else if (wf.outcome === 'LOCK') b.lock++;
    else if (wf.outcome === 'SL') b.sl++;
    else b.open++;

    busyUntil = wf.exitTs ?? (result.fillTs + params.capMs);
  }

  const closed = b.tp + b.sl + b.lock;
  const wr = closed > 0 ? ((b.tp + b.lock) / closed * 100).toFixed(1) : 'N/A';
  console.log(`\n── ${label} ──`);
  console.log(`  atrMult=${params.atrMult} rrRatio=${params.rrRatio}`);
  console.log(`  N=${b.n} TP=${b.tp} SL=${b.sl} LOCK=${b.lock} OPEN=${b.open}  WR=${wr}%`);
  console.log(`  SL% promedio: ${(sumSlPct / b.n).toFixed(3)}%`);
  console.log(`  Distribución SL:`, JSON.stringify(slBuckets));
}

async function main() {
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
  ]);
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h, map4h);
  const sigs = scanSignals(c15m, map4h, map1h, { from: FROM, to: TO }).filter((s) => s.mechanism === 'M1A');
  sigs.sort((a, b) => a.m1Bar.ts - b.m1Bar.ts);
  const bars1m = await fetch1mWindow(SYMBOL, FROM, TO);

  runConfig('A) Config actual', DEFAULT_SIM_PARAMS, sigs, c15m, bars1m);
  runConfig('B) Config vieja (atrMult=0.20, rrRatio=1.0)', { ...DEFAULT_SIM_PARAMS, atrMult: 0.20, rrRatio: 1.0 }, sigs, c15m, bars1m);
  // C) variante intermedia: subir solo atrMult, mantener rrRatio=1.2
  runConfig('C) atrMult=0.20, rrRatio=1.2 (solo ATR, RR actual)', { ...DEFAULT_SIM_PARAMS, atrMult: 0.20, rrRatio: 1.2 }, sigs, c15m, bars1m);
}
main().catch((e) => { console.error(e); process.exit(1); });
