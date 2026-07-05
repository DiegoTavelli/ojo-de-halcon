/**
 * h155 — Calibración LONG: gradiente de umbrales por instrumento
 *
 * MESA-CIENTIFICA-S1S2 — Etapa G
 *
 * METODOLOGÍA:
 *   Base: S1 LONG (regime≥3 LONG + consec=2) — idéntico a S1 SHORT pero para LONG.
 *   Para cada instrumento: gradient de umbrales INDEPENDIENTE del resto.
 *   Un solo instrumento a la vez. No combinar. Encontrar el punto óptimo de cada uno.
 *
 *   Los instrumentos son los mismos que para SHORT, usando sus funciones voteLong.
 *   RSI shape 1h es el único instrumento nuevo que agregamos.
 *
 * INSTRUMENTOS A CALIBRAR:
 *
 *   A — mrmContra LONG (price came from below)
 *       Gradiente: ≥1 / ≥2 / ≥3
 *
 *   B — rpr voteLong (RPR 1h — posición relativa del RSI 1h en rango reciente)
 *       Gradiente: distintos rangos para encontrar el zona óptima LONG
 *       (en SHORT el piso era <30; para LONG puede ser otro rango)
 *
 *   C — rsiDiv voteLong (divergencia RSI 1h vs 4h)
 *       Gradiente: distintos umbrales positivos (1h líder sobre 4h)
 *
 *   SHAPE — RSI shape 1h al momento de la señal
 *       Shapes LONG favorables: W_BOTTOM, ASCENDING_VALLEYS, V_BOTTOM
 *       Shapes LONG desfavorables: FAILURE_SWING, DESCENDING_PEAKS, M_TOP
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
import { calcMrm }             from '../presets/s1/price-momentum-multi-scale';
import { calcRpr1h }           from '../presets/s2/rpr-1h';
import { calcRsiDiv }          from '../presets/s2/rsidiv-1h';
import { calcWilderRsi }       from '../framework/indicators/index';
import { buildShapeIndex }     from '../framework/indicators/rsi-shape/precompute';

const SYMBOLS  = ['SOLUSDT', 'ETHUSDT', 'BTCUSDT', 'ADAUSDT', 'XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;
const SLOT_1H  =     60 * 60 * 1000;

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
  if (c.n < 10) return `  (n<10)  N=${String(c.n).padStart(4)}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  return `${((w * 100).toFixed(1) + '%').padStart(6)}  N=${String(c.n).padStart(4)}  EV=${ev.padStart(6)}`;
}

// Baseline
const BASE = nc();

// A — mrmContra LONG gradiente
const A: Record<string, Cell> = {
  'A_ge1': nc(), 'A_ge2': nc(), 'A_ge3': nc(),
};

// B — rpr ranges para LONG
const B: Record<string, Cell> = {
  'B_lt30':     nc(),  // rpr < 30 (zona que sirve en SHORT — ¿sirve en LONG?)
  'B_lt40':     nc(),  // rpr < 40
  'B_30_60':    nc(),  // rpr 30-60 (pullback moderado-bajo)
  'B_40_70':    nc(),  // rpr 40-70 (el voteLong default — mostró 45.8% en h152)
  'B_50_80':    nc(),  // rpr 50-80 (RSI en zona media-alta)
  'B_gt50':     nc(),  // rpr > 50 (RSI por encima de su mediana reciente)
  'B_gt60':     nc(),  // rpr > 60 (RSI relativamente alto — momentum)
};

// C — rsiDiv LONG gradiente
const C: Record<string, Cell> = {
  'C_gt0':  nc(),  // div > 0 (1h cualquier cosa sobre 4h)
  'C_gt1':  nc(),  // div > 1
  'C_gt3':  nc(),  // div > 3 (el voteLong default)
  'C_gt5':  nc(),  // div > 5
  'C_lt0':  nc(),  // div < 0 (4h domina — el que funciona para SHORT)
  'C_ltm3': nc(),  // div < -3 (4h domina fuerte)
};

// SHAPE — RSI shape 1h al momento de la señal
const SHAPE: Record<string, Cell> = {};

// Por símbolo
const bySymbol: Record<string, Cell> = {};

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

  // RSI 1h como array — necesario para buildShapeIndex
  const closes1h = c1h.map(b => b.c);
  const rsi1hArr = calcWilderRsi(closes1h, 14);

  // Índice de shapes 1h — O(n) una sola vez, lookup O(k) por señal
  const getShape1h = buildShapeIndex(rsi1hArr, {
    zigzagMinReversal:  5.0,
    overboughtThresh:   60,
    oversoldThresh:     40,
    trajectoryLookback: 20,
  });

  // Mapa ts (ms) → índice para lookup de barra 1h
  // Tanto b.ts como ctx1.ts vienen en ms (Binance retorna ms, context-builder no convierte)
  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((b, i) => ts1hToIdx.set(b.ts, i));

  const signals = scanSignals(c15m, map4h, map1h);
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (!sig.anchorFired)  continue;
    if (sig.ts < busyUntil) continue;
    if (sig.dir !== 'LONG') continue;

    const ctx4 = (sig as any).ctx4h as BarContext4h | undefined;
    const ctx1 = (sig as any).ctx1h as BarContext1h | undefined;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi)) continue;

    // S1 LONG base
    const regime = calcRegimeScore(ctx4, 'LONG');
    const consec = calcConsec4h(map4h, ctx4);
    if (regime < 3 || consec !== 2) continue;

    // Simular
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o = wf.outcome;

    // Baseline
    hit(BASE, o);

    // ── Instrumento A — mrmContra LONG ───────────────────────────────────────
    // Para LONG: el "contrario" es precio que vino de abajo = MRM SHORT alto
    const mrmShort = calcMrm(map4h, ctx4, 'SHORT');
    const mrmV = mrmShort.valid ? mrmShort.vote : 0;
    if (mrmV >= 1) hit(A['A_ge1'], o);
    if (mrmV >= 2) hit(A['A_ge2'], o);
    if (mrmV >= 3) hit(A['A_ge3'], o);

    // ── Instrumento B — rpr 1h rangos ────────────────────────────────────────
    const rpr = calcRpr1h(map1h, ctx1);
    if (rpr.valid && rpr.rpr20 !== null) {
      const r = rpr.rpr20;
      if (r < 30)            hit(B['B_lt30'],  o);
      if (r < 40)            hit(B['B_lt40'],  o);
      if (r >= 30 && r < 60) hit(B['B_30_60'], o);
      if (r >= 40 && r < 70) hit(B['B_40_70'], o);
      if (r >= 50 && r < 80) hit(B['B_50_80'], o);
      if (r >= 50)           hit(B['B_gt50'],  o);
      if (r >= 60)           hit(B['B_gt60'],  o);
    }

    // ── Instrumento C — rsiDiv LONG ───────────────────────────────────────────
    const rsidiv = calcRsiDiv(ctx1.rsi, ctx4.rsi);
    if (rsidiv.valid) {
      const d = rsidiv.div;
      if (d > 0)  hit(C['C_gt0'],  o);
      if (d > 1)  hit(C['C_gt1'],  o);
      if (d > 3)  hit(C['C_gt3'],  o);
      if (d > 5)  hit(C['C_gt5'],  o);
      if (d < 0)  hit(C['C_lt0'],  o);
      if (d < -3) hit(C['C_ltm3'], o);
    }

    // ── RSI shape 1h ──────────────────────────────────────────────────────────
    const barIdx1h = ts1hToIdx.get(ctx1.ts);  // ambos en ms
    if (barIdx1h !== undefined && barIdx1h > 10) {
      const shapeAt = getShape1h(barIdx1h);
      const sk = shapeAt.shape;
      if (!SHAPE[sk]) SHAPE[sk] = nc();
      hit(SHAPE[sk], o);
    }

    // Por símbolo
    if (!bySymbol[symbol]) bySymbol[symbol] = nc();
    hit(bySymbol[symbol], o);
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h155 — Calibración LONG: gradiente de umbrales por instrumento');
  console.log(`OOS: ${new Date(OOS_FROM).toISOString().slice(0,10)} → ${new Date(TO).toISOString().slice(0,10)}`);
  console.log(`Símbolos: ${SYMBOLS.join(', ')}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(` BASELINE — S1 LONG (regime≥3 + consec=2)`);
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  ${fmt(BASE)}`);

  console.log('\nPor símbolo:');
  for (const sym of SYMBOLS) {
    console.log(`  ${sym.padEnd(10)} ${fmt(bySymbol[sym] ?? nc())}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' A — mrmContra LONG (precio vino de abajo)');
  console.log('══════════════════════════════════════════════════════════');
  for (const [k, c] of Object.entries(A)) {
    console.log(`  ${k.padEnd(10)} ${fmt(c)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' B — rpr 1h: gradiente de rangos');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  (baseline: ${fmt(BASE)})`);
  for (const [k, c] of Object.entries(B)) {
    console.log(`  ${k.padEnd(12)} ${fmt(c)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' C — rsiDiv 1h vs 4h: gradiente de umbrales');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  (baseline: ${fmt(BASE)})`);
  for (const [k, c] of Object.entries(C)) {
    console.log(`  ${k.padEnd(10)} ${fmt(c)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' SHAPE — RSI shape 1h al momento de la señal');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  (baseline: ${fmt(BASE)})`);
  const shapeOrder = [
    'W_BOTTOM', 'ASCENDING_VALLEYS', 'V_BOTTOM',
    'UNDEFINED',
    'FAILURE_SWING', 'DESCENDING_PEAKS', 'M_TOP',
  ];
  for (const k of shapeOrder) {
    const c = SHAPE[k];
    if (c && c.n > 0) console.log(`  ${k.padEnd(22)} ${fmt(c)}`);
  }
  // Cualquier shape no listado arriba
  for (const [k, c] of Object.entries(SHAPE)) {
    if (!shapeOrder.includes(k) && c.n > 0) {
      console.log(`  ${k.padEnd(22)} ${fmt(c)}`);
    }
  }
}

main().catch(console.error);
