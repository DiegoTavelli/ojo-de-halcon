/**
 * tests/h94-m1a-fresh-gate-comparison.ts
 *
 * Compara WR/EV con el nuevo gate freshDrop>=5pp para M1A (sim-1m.ts,
 * réplica de WATCHING_FRESH_DROP, validada en vivo en h93) vs. el
 * comportamiento anterior (entrada ciega en el primer tick). El "sin gate"
 * se simula con m1aFreshDropThreshold=-100 (nunca bloquea, ya que freshDrop
 * siempre será >= -100) — mismo código, sin tocar producción.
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

interface Bucket { n: number; tp: number; sl: number; lock: number; open: number; sumPct: number; cancelled: number; }
function newBucket(): Bucket { return { n: 0, tp: 0, sl: 0, lock: 0, open: 0, sumPct: 0, cancelled: 0 }; }

function fmtRow(label: string, b: Bucket): string {
  const closed = b.tp + b.sl + b.lock;
  const wr = closed > 0 ? ((b.tp + b.lock) / closed * 100).toFixed(1) : 'N/A';
  const ev = closed > 0 ? (b.sumPct / closed).toFixed(3) : 'N/A';
  return `  ${label.padEnd(22)} N=${String(b.n).padEnd(5)} CANCEL=${String(b.cancelled).padEnd(5)} TP=${String(b.tp).padEnd(5)} SL=${String(b.sl).padEnd(5)} LOCK=${String(b.lock).padEnd(5)} WR=${wr.padStart(5)}%  EV/trade=${ev}%`;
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

  const variants: { label: string; params: SimParams }[] = [
    { label: 'SIN GATE (comportamiento anterior, entrada ciega)', params: { ...DEFAULT_SIM_PARAMS, m1aFreshDropThreshold: -100 } },
    { label: 'CON GATE (freshDrop>=5pp, réplica producción)',     params: { ...DEFAULT_SIM_PARAMS, m1aFreshDropThreshold: 5 } },
  ];

  console.log(`\n${'═'.repeat(100)}`);
  console.log(` GATE M1A freshDrop — ${SYMBOL} — comparación con/sin, mismo dataset (${tagged.length} señales gate-aprobadas)`);
  console.log(`${'═'.repeat(100)}`);

  for (const { label, params } of variants) {
    const byMech: Record<string, Bucket> = { M1A: newBucket(), CIMA: newBucket() };
    const total = newBucket();
    let busyUntil = 0;

    for (const { sig, mechanism } of tagged) {
      if (sig.m1Bar.ts < busyUntil) continue;

      const result = runTrigger(sig, c15m, allBars1m, params);
      const m = byMech[mechanism];

      if (result.result === 'CANCELLED' || result.result === 'TIMEOUT') {
        if (mechanism === 'M1A') { m.cancelled++; total.cancelled++; }
        continue;
      }

      const wf = walkForward1m(
        sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice,
        allBars1m, params,
      );

      const slPct = Math.abs(result.slPrice - result.fillPrice) / result.fillPrice * 100;
      const tpPct = Math.abs(result.tpPrice - result.fillPrice) / result.fillPrice * 100;

      let pct = 0;
      m.n++; total.n++;

      if (wf.outcome === 'TP') { pct = tpPct; m.tp++; total.tp++; }
      else if (wf.outcome === 'LOCK') { pct = tpPct * params.lockFloorFrac; m.lock++; total.lock++; }
      else if (wf.outcome === 'SL') { pct = -slPct; m.sl++; total.sl++; }
      else { m.open++; total.open++; }

      if (wf.outcome !== 'OPEN') { m.sumPct += pct; total.sumPct += pct; }

      busyUntil = wf.exitTs ?? (result.fillTs + params.capMs);
    }

    console.log(`\n ${label}`);
    console.log(fmtRow('M1A', byMech.M1A));
    console.log(fmtRow('CIMA', byMech.CIMA));
    console.log(fmtRow('TOTAL', total));
  }

  console.log(`\n${'═'.repeat(100)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
