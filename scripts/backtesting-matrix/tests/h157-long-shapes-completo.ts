/**
 * h157 — Todos los shapes RSI como gates independientes para LONG
 *
 * MESA-CIENTIFICA-S1S2 — Etapa H
 *
 * PREGUNTA:
 *   W_BOTTOM = 73.5% N=196 en 15 símbolos.
 *   ¿Pueden otros shapes RSI ampliar el N manteniendo WR alta?
 *   Cada shape se evalúa de forma independiente — no se combinan.
 *
 * SHAPES A EVALUAR:
 *   W_BOTTOM          → validado en h155/h156 (73.5%) — referencia
 *   V_BOTTOM          → rebote en V desde oversold (<35 RSI), recuperación ≥15pp en ≤5 barras
 *   ASCENDING_VALLEYS → valles crecientes — momentum alcista
 *                        (en h155 destruía. Acá vemos si es diferente en este universo más grande)
 *   FAILURE_SWING     → peak→valley→lower peak — señal de reversión bajista
 *                        (adverso para LONG en teoría — verificamos)
 *   DESCENDING_PEAKS  → picos decrecientes — momentum bajista
 *                        (adverso para LONG — verificamos)
 *   M_TOP             → doble pico — distribución (adverso para LONG — verificamos)
 *   UNDEFINED         → sin patrón claro — ¿es simplemente el resto del universo?
 *
 * NOTA SOBRE ASCENDING_VALLEYS:
 *   En h155 (5 símbolos) ASCENDING_VALLEYS destruía (46.8%).
 *   La hipótesis era "late confirmation". Acá validamos si eso escala a 15 símbolos
 *   o era ruido de muestra.
 *
 * METODOLOGÍA:
 *   Base: S1 LONG (regime≥3 + consec=2) — idéntica a h154/h155/h156.
 *   Para cada señal: registrar el shape en ctx1h y acumular por shape.
 *   Un solo test, sin combinaciones.
 *   15 símbolos, OOS 2024-12-01 → presente.
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import {
  build4hContextMap,
  build1hContextMap,
  BarContext4h,
  BarContext1h,
} from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { calcWilderRsi }       from '../framework/indicators/index';
import { buildShapeIndex }     from '../framework/indicators/rsi-shape/precompute';

const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'BTCUSDT', 'ADAUSDT', 'XRPUSDT',
  'BNBUSDT', 'DOGEUSDT', 'AVAXUSDT', 'LINKUSDT', 'DOTUSDT',
  'LTCUSDT', 'UNIUSDT', 'MATICUSDT', 'NEARUSDT', 'ATOMUSDT',
];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

// ── S1 helpers ────────────────────────────────────────────────────────────────

function calcRegimeScore(ctx: BarContext4h, dir: 'SHORT' | 'LONG'): number {
  const c1 = dir === 'SHORT' ? ctx.ema4hDistPct < 0 : ctx.ema4hDistPct > 0;
  const c2 = dir === 'SHORT' ? ctx.ema4hSlope   < 0 : ctx.ema4hSlope   > 0;
  const c3 = dir === 'SHORT' ? ctx.macdHist     < 0 : ctx.macdHist     > 0;
  const c4 = dir === 'SHORT' ? ctx.macdHistSlope < 0 : ctx.macdHistSlope > 0;
  const c5 = dir === 'SHORT' ? ctx.rsi > 35          : ctx.rsi < 65;
  return [c1, c2, c3, c4, c5].filter(Boolean).length;
}

function calcConsec4h(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  const state = ctx.s1;
  let count = 1;
  for (let back = 1; back <= 6; back++) {
    const prev = map4h.get(ctx.ts - back * SLOT_4H);
    if (!prev || prev.s1 !== state) break;
    count++;
  }
  return count;
}

// ── Acumuladores ──────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }

function fmt(c: Cell): string {
  if (c.n < 5) return `  (n<5)   N=${String(c.n).padStart(4)}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  return `${((w * 100).toFixed(1) + '%').padStart(6)}  N=${String(c.n).padStart(4)}  EV=${ev.padStart(6)}`;
}

// Baseline
const BASE = nc();

// Por shape
const SHAPES: Record<string, Cell> = {
  W_BOTTOM:          nc(),
  V_BOTTOM:          nc(),
  ASCENDING_VALLEYS: nc(),
  FAILURE_SWING:     nc(),
  DESCENDING_PEAKS:  nc(),
  M_TOP:             nc(),
  UNDEFINED:         nc(),
};

// Por símbolo → por shape (para ver consistencia cross-sym)
const bySym: Record<string, Record<string, Cell>> = {};

// Combinaciones W_BOTTOM OR V_BOTTOM (ambos son patrones de fondo)
const W_OR_V = nc();

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return;

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);

  const closes1h = c1h.map(b => b.c);
  const rsi1hArr = calcWilderRsi(closes1h, 14);

  const getShape1h = buildShapeIndex(rsi1hArr, {
    zigzagMinReversal:  5.0,
    overboughtThresh:   60,
    oversoldThresh:     40,
    trajectoryLookback: 20,
  });

  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((b, i) => ts1hToIdx.set(b.ts, i));

  if (!bySym[symbol]) {
    bySym[symbol] = {};
    for (const k of Object.keys(SHAPES)) bySym[symbol][k] = nc();
  }

  const signals = scanSignals(c15m, map4h, map1h);
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM)   continue;
    if (!sig.anchorFired)    continue;
    if (sig.ts < busyUntil)  continue;
    if (sig.dir !== 'LONG')  continue;

    const ctx4 = (sig as any).ctx4h as BarContext4h | undefined;
    const ctx1 = (sig as any).ctx1h as BarContext1h | undefined;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi))                          continue;

    const regime = calcRegimeScore(ctx4, 'LONG');
    const consec = calcConsec4h(map4h, ctx4);
    if (regime < 3 || consec !== 2) continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o = wf.outcome;
    hit(BASE, o);

    const barIdx1h = ts1hToIdx.get(ctx1.ts);
    if (barIdx1h === undefined || barIdx1h <= 10) continue;

    const { shape } = getShape1h(barIdx1h);
    const sk = shape in SHAPES ? shape : 'UNDEFINED';

    hit(SHAPES[sk], o);
    hit(bySym[symbol][sk], o);

    if (sk === 'W_BOTTOM' || sk === 'V_BOTTOM') hit(W_OR_V, o);
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h157 — Todos los shapes RSI como gates LONG independientes');
  console.log(`OOS: ${new Date(OOS_FROM).toISOString().slice(0,10)} → ${new Date(TO).toISOString().slice(0,10)}`);
  console.log(`Símbolos: ${SYMBOLS.join(', ')}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' BASELINE — S1 LONG (regime≥3 + consec=2)');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  ${fmt(BASE)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Por shape (independientes)');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  ${'Shape'.padEnd(22)} WR       N      EV`);
  console.log(`  ${'──────'.padEnd(22)} ──────   ────   ──────`);
  const order = ['W_BOTTOM', 'V_BOTTOM', 'ASCENDING_VALLEYS', 'UNDEFINED', 'FAILURE_SWING', 'DESCENDING_PEAKS', 'M_TOP'];
  for (const k of order) {
    console.log(`  ${k.padEnd(22)} ${fmt(SHAPES[k])}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' W_BOTTOM OR V_BOTTOM (ampliación del gate de fondo)');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  ${fmt(W_OR_V)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Por símbolo — shapes positivos (W_BOTTOM / V_BOTTOM / ASC_V)');
  console.log('══════════════════════════════════════════════════════════');
  for (const sym of SYMBOLS) {
    const s = bySym[sym];
    if (!s) continue;
    const total = Object.values(s).reduce((a, c) => a + c.n, 0);
    if (total === 0) { console.log(`  ${sym.padEnd(10)} sin señales`); continue; }
    console.log(`  ${sym.padEnd(10)} W_B: ${fmt(s['W_BOTTOM'])}  V_B: ${fmt(s['V_BOTTOM'])}  ASC: ${fmt(s['ASCENDING_VALLEYS'])}`);
  }
}

main().catch(console.error);
