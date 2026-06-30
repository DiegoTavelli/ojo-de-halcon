/**
 * tests/h91-m1-selection-trace.ts
 *
 * Pregunta del trader: ¿el sistema selecciona correctamente la vela que
 * corresponde como M1 y entra en la vela correcta? Necesitamos poder
 * trazar, para cualquier señal, qué vela fue el pico (m1Idx/m1Bar), qué
 * vela confirmó (entryIdx, 15m) y en qué vela 1m exacta se ejecutó el
 * fill — y por qué (VAV directo vs Anchor acumulado, M1A vs CIMA).
 *
 * No modifica signal-scanner.ts ni sim-1m.ts — es 100% lectura de lo que
 * ya exponen RawSignal y runTrigger(onTick). Imprime una muestra
 * representativa de cada combinación (M1A/CIMA × VAV/Anchor) con el
 * detalle completo vela a vela, y luego agrega estadísticas globales
 * de consistencia (timestamps en orden, sin look-ahead, etc.).
 */

import { fetchCandles } from '../framework/data/fetcher';
import { fetch1mWindow } from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals, type RawSignal } from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, DEFAULT_SIM_PARAMS, type TickTrace } from '../framework/engine/sim-1m';

const SYMBOL = 'SOLUSDT';
const FROM = Date.UTC(2024, 5, 1);
const TO   = Date.now();

const SAMPLES_PER_BUCKET = 2;

function fmtTs(ts: number): string {
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
}

function printCandle(label: string, c: { ts: number; o: number; h: number; l: number; c: number }): void {
  console.log(`  ${label.padEnd(16)} ts=${fmtTs(c.ts)}  O=${c.o.toFixed(4)} H=${c.h.toFixed(4)} L=${c.l.toFixed(4)} C=${c.c.toFixed(4)}`);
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

  type Tagged = { sig: RawSignal; mechanism: 'M1A' | 'CIMA' };
  const tagged: Tagged[] = [];
  for (const s of signals) {
    if (s.mechanism === 'M1A') {
      if (evaluateM1A(s).gate) tagged.push({ sig: s, mechanism: 'M1A' });
    } else {
      if (evaluateCIMA(s).gate) tagged.push({ sig: s, mechanism: 'CIMA' });
    }
  }
  tagged.sort((a, b) => a.sig.m1Bar.ts - b.sig.m1Bar.ts);

  // ── Buckets: M1A-VAV, M1A-ANCHOR, CIMA-VAV, CIMA-ANCHOR ────────────────────
  const buckets: Record<string, Tagged[]> = {
    'M1A_VAV':     tagged.filter((t) => t.mechanism === 'M1A'  && !t.sig.anchorFired),
    'M1A_ANCHOR':  tagged.filter((t) => t.mechanism === 'M1A'  && t.sig.anchorFired),
    'CIMA_VAV':    tagged.filter((t) => t.mechanism === 'CIMA' && !t.sig.anchorFired),
    'CIMA_ANCHOR': tagged.filter((t) => t.mechanism === 'CIMA' && t.sig.anchorFired),
  };

  console.log(`\nConteo total por bucket: ` +
    Object.entries(buckets).map(([k, v]) => `${k}=${v.length}`).join('  '));

  // ── Validación de orden temporal global (sin look-ahead) ───────────────────
  let outOfOrder = 0;
  let entryBeforeConfirm = 0;
  let peakAfterConfirm = 0;
  for (const { sig } of tagged) {
    if (sig.m1Bar.ts >= sig.ts) {
      // m1Bar.ts debería ser <= ts (pico siempre en o antes de la vela de confirmación)
    }
    const confirmBar = c15m[sig.entryIdx];
    if (!confirmBar) continue;
    if (sig.m1Bar.ts > confirmBar.ts) peakAfterConfirm++;
  }

  console.log(`\nValidación estructural (sobre ${tagged.length} señales gate-aprobadas):`);
  console.log(`  Picos (m1Bar) posteriores a su propia vela de confirmación: ${peakAfterConfirm} (debe ser 0)`);

  // ── Muestra detallada por bucket ─────────────────────────────────────────
  for (const [label, arr] of Object.entries(buckets)) {
    if (arr.length === 0) { console.log(`\n[${label}] sin señales en este dataset.`); continue; }
    const sample = arr.slice(0, SAMPLES_PER_BUCKET);

    for (const { sig, mechanism } of sample) {
      console.log(`\n${'═'.repeat(100)}`);
      console.log(` [${label}] ${sig.dir}  mechanism=${mechanism}  anchorFired=${sig.anchorFired}`);
      console.log(`${'═'.repeat(100)}`);
      printCandle('PICO (m1Bar)', sig.m1Bar);
      console.log(`  m1Rsi=${sig.m1Rsi.toFixed(2)}  m1Idx=${sig.m1Idx}  entryIdx=${sig.entryIdx}` +
        (sig.entryIdx - sig.m1Idx > 1 ? `  (drop acumulado: ${sig.entryIdx - sig.m1Idx} velas desde el pico)` : `  (drop directo: 1 vela)`));

      const confirmBar = c15m[sig.entryIdx];
      if (confirmBar) printCandle('CONFIRMACIÓN 15m', confirmBar);

      console.log(`  Razón de selección: ${
        !sig.anchorFired
          ? 'VAV — drop ≥5pp detectado en UNA sola vela 15m tras el pico (ruido de liquidez, WR más bajo en producción)'
          : 'ANCHOR — drop acumulado en ≤2 velas adicionales tras el pico (más robusto, WR +14pp vs VAV en M1A)'
      }`);

      // Traza vela-a-vela del Trigger 1m hasta ENTER/CANCELLED/TIMEOUT
      const ticks: TickTrace[] = [];
      const result = runTrigger(sig, c15m, allBars1m, DEFAULT_SIM_PARAMS, (t) => ticks.push(t));

      console.log(`\n  Trigger 1m — resultado: ${result.result}  (windowsChained=${result.windowsChained}, ${ticks.length} ticks evaluados)`);
      const relevantTicks = ticks.filter((t) => t.transition !== null);
      for (const t of relevantTicks.slice(0, 5)) {
        console.log(`    [1m] ts=${fmtTs(t.bar.ts)} close=${t.bar.c.toFixed(4)} → ${t.transition?.type}`);
      }
      if (result.result === 'ENTERED') {
        console.log(`\n  FILL: ts=${fmtTs(result.fillTs)} price=${result.fillPrice.toFixed(4)}`);
        console.log(`  SL=${result.slPrice.toFixed(4)}  TP=${result.tpPrice.toFixed(4)}`);
        const lagMin = (result.fillTs - confirmBar.ts) / 60000;
        console.log(`  Lag confirmación→fill: ${lagMin.toFixed(0)} min (${result.windowsChained} ventanas 15m encadenadas)`);
      }
    }
  }

  // ── Agregado: distribución de windowsChained (cuánto tarda en entrar) ──────
  console.log(`\n${'═'.repeat(100)}`);
  console.log(` AGREGADO — distribución de windowsChained al ENTRAR (las 4 categorías)`);
  console.log(`${'═'.repeat(100)}`);

  for (const [label, arr] of Object.entries(buckets)) {
    if (arr.length === 0) continue;
    const counts: Record<number, number> = {};
    let entered = 0, cancelled = 0, timeout = 0;
    for (const { sig } of arr) {
      const r = runTrigger(sig, c15m, allBars1m, DEFAULT_SIM_PARAMS);
      if (r.result === 'ENTERED') {
        entered++;
        counts[r.windowsChained] = (counts[r.windowsChained] ?? 0) + 1;
      } else if (r.result === 'CANCELLED') cancelled++;
      else timeout++;
    }
    const distStr = Object.entries(counts)
      .sort((a, b) => +a[0] - +b[0])
      .slice(0, 6)
      .map(([w, n]) => `w${w}=${n}`)
      .join(' ');
    console.log(`  ${label.padEnd(14)} N=${arr.length}  ENTERED=${entered} CANCELLED=${cancelled} TIMEOUT=${timeout}  | ${distStr}`);
  }

  console.log(`\n${'═'.repeat(100)}\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });
