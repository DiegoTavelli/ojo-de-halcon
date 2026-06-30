/**
 * h100 — RR=1.0 con distintos pisos de SL (en vez de 0.5% fijo).
 * Sigue la hipótesis h97/h98: el componente ATR estructural es casi nulo,
 * así que mover atrMult no alcanza — hay que mover el piso directo.
 * Reusa el dataset cacheado ETHUSDT (sin redescarga).
 */
import { fetchCandles } from '../../framework/data/fetcher';
import { fetch1mWindow } from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS, type SimParams, type Sim1mResult } from '../../framework/engine/sim-1m';

const SYMBOL = 'ETHUSDT';
const FROM = Date.UTC(2024, 5, 1);
const TO = Date.now();

// Aplica un piso de SL distinto sobre el resultado ya calculado por runTrigger,
// re-derivando slPrice/tpPrice desde el fillPrice real con rr=1.0.
function applyFloor(r: Sim1mResult, dir: 'SHORT'|'LONG', floorPct: number, rr: number) {
  if (r.result !== 'ENTERED') return r;
  const baseSlPct = Math.abs(r.slPrice - r.fillPrice) / r.fillPrice * 100;
  const slPct = Math.max(baseSlPct, floorPct);
  const tpPct = slPct * rr;
  const slDist = (slPct/100) * r.fillPrice;
  const tpDist = (tpPct/100) * r.fillPrice;
  const slPrice = dir === 'SHORT' ? r.fillPrice + slDist : r.fillPrice - slDist;
  const tpPrice = dir === 'SHORT' ? r.fillPrice - tpDist : r.fillPrice + tpDist;
  return { ...r, slPrice, tpPrice };
}

function runConfig(label: string, floorPct: number, rr: number, sigs: any[], c15m: any[], bars1m: any[]) {
  let busyUntil = 0;
  const b = { n: 0, tp: 0, sl: 0, lock: 0, open: 0 };
  let sumSl = 0;

  for (const sig of sigs) {
    if (sig.m1Bar.ts < busyUntil) continue;
    let result = runTrigger(sig, c15m, bars1m, DEFAULT_SIM_PARAMS);
    if (result.result === 'CANCELLED' || result.result === 'TIMEOUT') continue;
    result = applyFloor(result, sig.dir, floorPct, rr) as any;
    const wf = walkForward1m(sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice, bars1m, DEFAULT_SIM_PARAMS);
    const slPct = Math.abs(result.slPrice - result.fillPrice) / result.fillPrice * 100;
    sumSl += slPct;
    b.n++;
    if (wf.outcome === 'TP') b.tp++;
    else if (wf.outcome === 'LOCK') b.lock++;
    else if (wf.outcome === 'SL') b.sl++;
    else b.open++;
    busyUntil = wf.exitTs ?? (result.fillTs + DEFAULT_SIM_PARAMS.capMs);
  }
  const closed = b.tp + b.sl + b.lock;
  const wr = closed > 0 ? ((b.tp+b.lock)/closed*100).toFixed(1) : 'N/A';
  console.log(`${label}: floor=${floorPct}% rr=${rr}  N=${b.n} TP=${b.tp} SL=${b.sl} LOCK=${b.lock} OPEN=${b.open}  WR=${wr}%  SL%prom=${(sumSl/b.n).toFixed(3)}%`);
}

async function main() {
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
  ]);
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h, map4h);
  const sigs = scanSignals(c15m, map4h, map1h, { from: FROM, to: TO }).filter(s => s.mechanism === 'M1A');
  sigs.sort((a,b)=>a.m1Bar.ts-b.m1Bar.ts);
  const bars1m = await fetch1mWindow(SYMBOL, FROM, TO);

  runConfig('A) baseline actual', 0.5, 1.2, sigs, c15m, bars1m);
  runConfig('B) floor 0.5% rr=1.0', 0.5, 1.0, sigs, c15m, bars1m);
  runConfig('C) floor 0.75% rr=1.0', 0.75, 1.0, sigs, c15m, bars1m);
  runConfig('D) floor 1.0% rr=1.0', 1.0, 1.0, sigs, c15m, bars1m);
  runConfig('E) floor 1.5% rr=1.0', 1.5, 1.0, sigs, c15m, bars1m);
  runConfig('F) floor 2.0% rr=1.0', 2.0, 1.0, sigs, c15m, bars1m);
  runConfig('G) floor 1.0% rr=1.2', 1.0, 1.2, sigs, c15m, bars1m);
  runConfig('H) floor 1.5% rr=1.2', 1.5, 1.2, sigs, c15m, bars1m);
}
main().catch(e=>{console.error(e);process.exit(1);});
