/**
 * tests/test-profit/h97-realism-trace.ts
 *
 * Pedido del trader (2026-06-30): antes de seguir discutiendo números
 * agregados, validar con ejemplos concretos si la capa 15m→1m del
 * simulador es REALISTA — es decir: el pico M1 se detecta en 15m, el
 * quiebre fresco se confirma, el Trigger 1m queda "watching", y en algún
 * momento entra a un precio determinado. Acá se traza ese camino completo
 * para señales reales de ETHUSDT, mostrando:
 *
 *   1. Vela M1 (15m): timestamp, RSI, high/low del pico.
 *   2. Vela de confirmación 15m (entryIdx): drop ≥5pp o anchor fired.
 *   3. Tick por tick en 1m dentro de la ventana watching: qué evalúa
 *      cada vela (freshRsi15m, freshDrop, breach, etc.) hasta ENTER/
 *      CANCELLED/TIMEOUT.
 *   4. Precio y timestamp de fill real.
 *   5. SL/TP calculados desde el fill real.
 *   6. Walk-forward 1m: outcome final y vela donde toca SL/TP/Lock.
 *
 * Sin esto solo veíamos agregados (WR%) sin poder confirmar visualmente
 * que el mecanismo "detecta en 15m → entra en 1m" se comporta de forma
 * realista y no desfasada.
 *
 * Cómo correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h97-realism-trace.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { fetch1mWindow } from '../../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS, type TickTrace } from '../../framework/engine/sim-1m';

const SYMBOL = 'ETHUSDT';
const FROM = Date.UTC(2024, 5, 1);
const TO   = Date.now();
const N_EXAMPLES = 6; // cuántas señales trazar en detalle

function fmtTs(ts: number): string {
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19) + 'Z';
}

async function main() {
  console.log(`Descargando 4h/1h/15m + 1m (caché) para ${SYMBOL}...`);
  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
  ]);
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h, map4h);
  const allSignals = scanSignals(c15m, map4h, map1h, { from: FROM, to: TO });
  const m1aSignals = allSignals.filter((s) => s.mechanism === 'M1A');
  m1aSignals.sort((a, b) => a.m1Bar.ts - b.m1Bar.ts);

  const allBars1m = await fetch1mWindow(SYMBOL, FROM, TO);

  // Tomamos N señales espaciadas a lo largo del dataset (no solo las primeras)
  // para que los ejemplos no estén todos concentrados en 2024.
  const step = Math.max(1, Math.floor(m1aSignals.length / N_EXAMPLES));
  const sample = [];
  for (let i = 0; i < m1aSignals.length && sample.length < N_EXAMPLES; i += step) {
    sample.push(m1aSignals[i]);
  }

  console.log(`\nTotal señales M1A en dataset: ${m1aSignals.length}. Trazando ${sample.length} ejemplos espaciados.\n`);

  for (const sig of sample) {
    console.log(`${'═'.repeat(100)}`);
    console.log(` SEÑAL ${sig.dir} — pico M1 detectado en vela 15m`);
    console.log(`${'═'.repeat(100)}`);
    console.log(`  Vela M1 (pico):       ts=${fmtTs(sig.m1Bar.ts)}  O=${sig.m1Bar.o.toFixed(4)} H=${sig.m1Bar.h.toFixed(4)} L=${sig.m1Bar.l.toFixed(4)} C=${sig.m1Bar.c.toFixed(4)}`);
    console.log(`  RSI 15m en el pico:   ${sig.m1Rsi.toFixed(2)}`);
    console.log(`  anchorFired:          ${sig.anchorFired}`);
    console.log(`  Vela confirmatoria:   entryIdx → ts=${fmtTs(c15m[sig.entryIdx].ts)} (${sig.entryIdx - sig.m1Idx} velas 15m después del pico)`);

    const ticks: TickTrace[] = [];
    const result = runTrigger(sig, c15m, allBars1m, DEFAULT_SIM_PARAMS, (t) => ticks.push(t));

    console.log(`\n  ── Watching 1m: ${ticks.length} velas evaluadas hasta resolución ──`);
    // Mostrar las primeras 3 y las últimas 3 velas del watching para no saturar
    const showTicks = ticks.length <= 8 ? ticks : [...ticks.slice(0, 4), ...ticks.slice(-4)];
    let lastShownIdx = -1;
    for (const t of showTicks) {
      const idxInTicks = ticks.indexOf(t);
      if (lastShownIdx >= 0 && idxInTicks - lastShownIdx > 1) console.log(`    ... (${idxInTicks - lastShownIdx - 1} velas omitidas) ...`);
      lastShownIdx = idxInTicks;
      const trTag = t.transition ? `→ ${t.transition.type}` : '';
      console.log(`    [1m] ts=${fmtTs(t.bar.ts)} O=${t.bar.o.toFixed(4)} H=${t.bar.h.toFixed(4)} L=${t.bar.l.toFixed(4)} C=${t.bar.c.toFixed(4)}  ${trTag}`);
    }

    if (result.result === 'CANCELLED') {
      console.log(`\n  RESULTADO TRIGGER: CANCELLED (${result.windowsChained} ventanas encadenadas) — no entró.`);
      console.log('');
      continue;
    }
    if (result.result === 'TIMEOUT') {
      console.log(`\n  RESULTADO TRIGGER: TIMEOUT (${result.windowsChained} ventanas encadenadas) — nunca confirmó entrada.`);
      console.log('');
      continue;
    }

    const minutesToFill = (result.fillTs - c15m[sig.entryIdx].ts) / 60_000;
    console.log(`\n  ── ENTRADA CONFIRMADA ──`);
    console.log(`  Fill price:            ${result.fillPrice.toFixed(4)}`);
    console.log(`  Fill ts:               ${fmtTs(result.fillTs)}  (+${minutesToFill.toFixed(0)} min desde el cierre de la vela confirmatoria 15m)`);
    console.log(`  SL price:              ${result.slPrice.toFixed(4)}  (dist ${(Math.abs(result.slPrice - result.fillPrice) / result.fillPrice * 100).toFixed(3)}%)`);
    console.log(`  TP price:              ${result.tpPrice.toFixed(4)}  (dist ${(Math.abs(result.tpPrice - result.fillPrice) / result.fillPrice * 100).toFixed(3)}%)`);

    const wf = walkForward1m(sig.dir, result.fillPrice, result.fillTs, result.slPrice, result.tpPrice, allBars1m, DEFAULT_SIM_PARAMS);
    console.log(`\n  ── WALK-FORWARD (post-entrada) ──`);
    console.log(`  Outcome:               ${wf.outcome}`);
    if (wf.exitTs) {
      const hoursHeld = (wf.exitTs - result.fillTs) / 3_600_000;
      console.log(`  Exit ts:               ${fmtTs(wf.exitTs)}  (+${hoursHeld.toFixed(2)}h desde el fill)`);
      console.log(`  Exit price:            ${wf.exitPrice!.toFixed(4)}`);
    } else {
      console.log(`  (sin salida dentro de la ventana de 4h — sigue OPEN al cierre del cap)`);
    }
    console.log('');
  }

  console.log(`${'═'.repeat(100)}`);
  console.log(` Fin de la traza — ${sample.length} ejemplos mostrados de ${m1aSignals.length} señales M1A totales.`);
  console.log(`${'═'.repeat(100)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
