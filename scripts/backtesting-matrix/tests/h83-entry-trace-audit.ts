/**
 * tests/h83-entry-trace-audit.ts
 *
 * Auditoría vela-por-vela del punto de entrada (entryIdx) que reporta el
 * motor (scanSignals/drop-anchor.ts), comparado contra un recálculo
 * INDEPENDIENTE del drop acumulado de RSI hecho a mano en este test —
 * no contra los valores internos del motor (eso sería circular).
 *
 * Para cada señal en la ventana:
 *   - Imprime el tramo de velas desde el pico (m1Idx) hasta la confirmación
 *     (entryIdx), con RSI, drop acumulado y si el RSI está en descenso.
 *   - Recalcula a mano cuál sería la primera vela donde el drop acumulado
 *     ≥5pp con RSI declinando (misma regla que evalDropAnchor, pero
 *     reescrita desde cero aquí, sin importar drop-anchor.ts).
 *   - Compara contra signal.entryIdx → MATCH / MISMATCH.
 *
 * Símbolo: SOLUSDT, ventana: últimos 60 días.
 *
 * Corrida:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/h83-entry-trace-audit.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals, type RawSignal }          from '../framework/engine/signal-scanner';
import { calcWilderRsi }                        from '../framework/indicators/index';

const SYMBOL = 'SOLUSDT';
const TO     = Date.now();
const FROM   = TO - 60 * 86_400_000;
const CTX    = 60 * 86_400_000;

function fmtTs(ts: number): string {
  return new Date(ts).toISOString().slice(0, 16).replace('T', ' ');
}

/**
 * Recálculo independiente: a partir del pico (peakIdx, peakRsi), camina
 * vela por vela buscando la primera donde el drop acumulado ≥5pp Y el RSI
 * esté en descenso respecto a la vela anterior — misma regla que
 * evalDropAnchor, reescrita a mano, sin reutilizar ese código.
 */
function independentEntrySearch(
  rsi15m:  number[],
  peakIdx: number,
  peakRsi: number,
  dir:     'SHORT' | 'LONG',
  cap:     number, // máximo de velas extra a buscar tras peakIdx+1
): { idx: number; drop: number; declining: boolean }[] {
  const trace: { idx: number; drop: number; declining: boolean }[] = [];
  for (let k = 1; k <= cap + 1; k++) {
    const idx = peakIdx + k;
    const r   = rsi15m[idx];
    const rPrev = rsi15m[idx - 1];
    if (isNaN(r) || isNaN(rPrev)) break;
    const drop      = dir === 'SHORT' ? peakRsi - r : r - peakRsi;
    const declining = dir === 'SHORT' ? r < rPrev : r > rPrev;
    trace.push({ idx, drop, declining });
    if (drop >= 5 && declining) break;
  }
  return trace;
}

async function main() {
  console.log(`\n[h83] ${SYMBOL}  ${fmtTs(FROM)} → ${fmtTs(TO)}  (60 días)\n`);

  const [bars4h, bars1h, bars15m] = await Promise.all([
    fetchCandles(SYMBOL, '4h',  FROM - CTX, TO, false),
    fetchCandles(SYMBOL, '1h',  FROM - CTX, TO, false),
    fetchCandles(SYMBOL, '15m', FROM - 8 * 3600_000, TO, false),
  ]);

  const map4h = build4hContextMap(bars4h);
  const map1h = build1hContextMap(bars1h);
  const rsi15m = calcWilderRsi(bars15m.map(b => b.c), 14);

  const signals = scanSignals(bars15m, map4h, map1h, {
    from: FROM, to: TO,
    thresholdShort: 60, thresholdLong: 40,
  });

  console.log(`Señales en ventana: ${signals.length}\n`);

  let matches = 0, mismatches = 0;

  signals.forEach((sig: RawSignal, n: number) => {
    const isVav = sig.entryIdx === sig.m1Idx + 1;
    const tag   = sig.anchorFired ? 'ANCHOR' : isVav ? 'VAV' : '???';

    console.log('─'.repeat(78));
    console.log(
      `#${n + 1}  ${fmtTs(sig.ts)}  ${sig.dir}  ${sig.mechanism}  [${tag}]  ` +
      `m1Idx=${sig.m1Idx}  entryIdx(motor)=${sig.entryIdx}  m1Rsi=${sig.m1Rsi.toFixed(2)}`,
    );

    // Tramo completo: desde el pico hasta 1 vela después de entryIdx(motor)
    const lastIdx = Math.max(sig.entryIdx + 1, sig.m1Idx + 3);
    console.log(`  ${'idx'.padStart(6)}  ${'ts'.padEnd(16)}  ${'close'.padStart(10)}  ${'rsi'.padStart(7)}  ${'drop'.padStart(7)}  decl?`);
    for (let idx = sig.m1Idx; idx <= lastIdx && idx < bars15m.length; idx++) {
      const b = bars15m[idx];
      const r = rsi15m[idx];
      const drop = idx === sig.m1Idx ? 0 : (sig.dir === 'SHORT' ? sig.m1Rsi - r : r - sig.m1Rsi);
      const declining = idx <= sig.m1Idx ? null
        : (sig.dir === 'SHORT' ? r < rsi15m[idx - 1] : r > rsi15m[idx - 1]);
      const marker =
        idx === sig.m1Idx ? '← PICO' :
        idx === sig.entryIdx ? '← ENTRY(motor)' : '';
      console.log(
        `  ${String(idx).padStart(6)}  ${fmtTs(b.ts).padEnd(16)}  ${b.c.toFixed(4).padStart(10)}  ` +
        `${r.toFixed(2).padStart(7)}  ${drop.toFixed(2).padStart(7)}  ${declining === null ? '  -  ' : (declining ? ' sí ' : ' no ')}  ${marker}`,
      );
    }

    // Recálculo independiente
    const cap = 3; // suficiente margen para VAV (1) y ANCHOR (≤2 extra)
    const trace = independentEntrySearch(rsi15m, sig.m1Idx, sig.m1Rsi, sig.dir, cap);
    const fired = trace.find(t => t.drop >= 5 && t.declining);
    const myEntryIdx = fired?.idx ?? null;

    const isMatch = myEntryIdx === sig.entryIdx;
    if (isMatch) matches++; else mismatches++;

    console.log(
      `  → recálculo independiente: entryIdx=${myEntryIdx}  ` +
      `(motor dice ${sig.entryIdx})  ${isMatch ? '✅ MATCH' : '❌ MISMATCH'}`,
    );
  });

  console.log('\n' + '═'.repeat(78));
  console.log(` RESUMEN: ${matches} MATCH / ${mismatches} MISMATCH  (total=${signals.length})`);
  console.log('═'.repeat(78) + '\n');
}

main().catch(e => { console.error(e); process.exit(1); });
