/**
 * tests/h87-sim1m-trace-audit.ts
 *
 * Auditoría visual vela-a-vela del mecanismo 1m completo (sim-1m.ts).
 * Para una muestra de señales, imprime:
 *   1. El handoff 15m→1m: vela pico (m1Bar, high/low), vela de entrada (entryIdx),
 *      inicio de la ventana del Trigger.
 *   2. Cada vela 1m dentro de la ventana, con su OHLC y la transición que dispara
 *      (o null si sigue esperando), hasta ENTER/CANCELLED.
 *   3. El walk-forward: cada vela 1m del camino post-entrada con su high/low,
 *      el SL vigente (con Lock si aplica), hasta TP/SL/LOCK/OPEN.
 *
 * Objetivo: verificar a ojo que la sincronización 15m↔1m es correcta y que el
 * fill/SL/TP corresponden a precios reales de las velas 1m, no a aproximaciones.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { fetch1mWindow } from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import type { Candle } from '../framework/indicators/index';

const SYMBOL = 'SOLUSDT';
const FROM = Date.UTC(2024, 5, 1);
const TO   = Date.now();

function fmtTs(ts: number): string {
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
}

async function main() {
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
  ]);
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);
  const gated = signals.filter((s) => {
    if (s.mechanism === 'M1A') return evaluateM1A(s).gate;
    return evaluateCIMA(s).gate;
  }).sort((a, b) => a.m1Bar.ts - b.m1Bar.ts);

  const allBars1m = await fetch1mWindow(SYMBOL, FROM, TO);

  // Muestra: 3 M1A + 3 CIMA, espaciadas en el tiempo (no las primeras 6 consecutivas)
  const m1aSigs  = gated.filter((s) => s.mechanism === 'M1A');
  const cimaSigs = gated.filter((s) => s.mechanism === 'CIMA');
  const pick = (arr: typeof gated, n: number) =>
    Array.from({ length: n }, (_, i) => arr[Math.floor((i + 1) * arr.length / (n + 1))]).filter(Boolean);
  const sample = [...pick(m1aSigs, 3), ...pick(cimaSigs, 3)];

  let busyUntil = 0;
  for (const sig of sample) {
    if (sig.m1Bar.ts < busyUntil) {
      console.log(`\n(saltada — símbolo ocupado por trade anterior hasta ${fmtTs(busyUntil)})`);
      continue;
    }

    console.log(`\n${'═'.repeat(90)}`);
    console.log(` SEÑAL ${sig.mechanism} ${sig.dir}  m1Idx=${sig.m1Idx}  entryIdx=${sig.entryIdx}  m1Rsi=${sig.m1Rsi.toFixed(2)}`);
    console.log(`${'═'.repeat(90)}`);
    const m1Bar = sig.m1Bar;
    const entryCandle15m = c15m[sig.entryIdx];
    const m1High = sig.dir === 'SHORT' ? m1Bar.h : m1Bar.l;
    console.log(` Vela pico (M1)     ts=${fmtTs(m1Bar.ts)}  O=${m1Bar.o} H=${m1Bar.h} L=${m1Bar.l} C=${m1Bar.c}  → nivel estructural (${sig.dir === 'SHORT' ? 'high' : 'low'})=${m1High}`);
    console.log(` Vela confirmatoria ts=${fmtTs(entryCandle15m.ts)}  O=${entryCandle15m.o} H=${entryCandle15m.h} L=${entryCandle15m.l} C=${entryCandle15m.c}`);
    const windowStart = entryCandle15m.ts + 900_000;
    console.log(` Ventana Trigger 1m arranca en: ${fmtTs(windowStart)}  (cierre de la vela confirmatoria + 0, próxima vela 15m)`);

    console.log(`\n  -- velas 1m dentro de la ventana --`);
    let tickCount = 0;
    const result = runTrigger(sig, c15m, allBars1m, DEFAULT_SIM_PARAMS, (t) => {
      tickCount++;
      if (tickCount > 20) return; // no saturar la salida
      const inWin = t.bar.ts >= windowStart && t.bar.ts < windowStart + 900_000;
      console.log(
        `    [w${t.windowIdx}] ts=${fmtTs(t.bar.ts)} ${inWin ? '' : '(OTRA VENTANA!)'} ` +
        `O=${t.bar.o} H=${t.bar.h} L=${t.bar.l} C=${t.bar.c}  → ${t.transition ? JSON.stringify(t.transition) : 'wait'}`,
      );
    });

    if (result.result === 'CANCELLED') {
      console.log(`  RESULTADO: CANCELLED (windowsChained=${result.windowsChained})`);
      continue;
    }
    if (result.result === 'TIMEOUT') {
      console.log(`  RESULTADO: TIMEOUT (windowsChained=${result.windowsChained})`);
      continue;
    }

    console.log(`\n  ENTRY → fillPrice=${result.fillPrice}  fillTs=${fmtTs(result.fillTs)}  windowsChained=${result.windowsChained}`);
    console.log(`  SL inicial=${result.slPrice.toFixed(4)}  TP=${result.tpPrice.toFixed(4)}`);

    console.log(`\n  -- walk-forward 1m (SL/TP/Lock) --`);
    let wfCount = 0;
    const wf = walkForward1m(
      sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice,
      allBars1m, DEFAULT_SIM_PARAMS,
      (bar: Candle, curSl: number, locked: boolean) => {
        wfCount++;
        if (wfCount > 15) return;
        console.log(
          `    ts=${fmtTs(bar.ts)}  O=${bar.o} H=${bar.h} L=${bar.l} C=${bar.c}  ` +
          `SLvigente=${curSl.toFixed(4)}${locked ? ' (LOCKED)' : ''}`,
        );
      },
    );
    console.log(`\n  SALIDA: ${wf.outcome}` + (wf.exitTs ? `  ts=${fmtTs(wf.exitTs)}  precio=${wf.exitPrice?.toFixed(4)}` : ''));

    busyUntil = wf.exitTs ?? (result.fillTs + DEFAULT_SIM_PARAMS.capMs);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
