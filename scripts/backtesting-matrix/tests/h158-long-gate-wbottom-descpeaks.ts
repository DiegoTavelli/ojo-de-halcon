/**
 * h158 — Gate LONG combinado: W_BOTTOM OR DESCENDING_PEAKS
 *
 * MESA-CIENTIFICA-S1S2 — Etapa H
 *
 * OBJETIVO:
 *   Validar el gate expandido W_BOTTOM OR DESCENDING_PEAKS como condición S2 LONG.
 *   h157 encontró: W_BOTTOM=73.5% N=196, DESCENDING_PEAKS=81.0% N=42.
 *   Hipótesis: combinados dan ~74-75% con N≈238 sin diluir.
 *
 * ADEMÁS:
 *   Validar que ctx1h.rsiShape (integrado en context-builder) produce
 *   los mismos números que h156/h157 (que usaban buildShapeIndex manual).
 *   Si los números coinciden, la integración es correcta y los tests futuros
 *   no necesitan más wiring de ts1hToIdx.
 *
 * GATE S2 LONG propuesto:
 *   ctx1h.rsiShape === 'W_BOTTOM' OR ctx1h.rsiShape === 'DESCENDING_PEAKS'
 *
 * 15 símbolos, OOS 2024-12-01 → presente.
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
const BASE     = nc();
// Gates individuales (cross-check con h157)
const W_BOTTOM = nc();
const DESC_PK  = nc();
// Gate combinado
const GATE     = nc();
// Por símbolo
const bySym: Record<string, { w: Cell; d: Cell; gate: Cell }> = {};

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return;

  // ctx1h ahora incluye rsiShape y rsiTraj — sin wiring manual
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);

  if (!bySym[symbol]) bySym[symbol] = { w: nc(), d: nc(), gate: nc() };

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

    const o     = wf.outcome;
    const shape = ctx1.rsiShape;   // ← directo del context, sin ts1hToIdx

    hit(BASE, o);

    if (shape === 'W_BOTTOM')        { hit(W_BOTTOM, o); hit(bySym[symbol].w, o); }
    if (shape === 'DESCENDING_PEAKS'){ hit(DESC_PK,  o); hit(bySym[symbol].d, o); }

    if (shape === 'W_BOTTOM' || shape === 'DESCENDING_PEAKS') {
      hit(GATE, o);
      hit(bySym[symbol].gate, o);
    }
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h158 — Gate LONG: W_BOTTOM OR DESCENDING_PEAKS (via ctx1h.rsiShape)');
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
  console.log(' Gates individuales — cross-check vs h157');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  W_BOTTOM          ${fmt(W_BOTTOM)}   (h157: 73.5% N=196)`);
  console.log(`  DESCENDING_PEAKS  ${fmt(DESC_PK)}   (h157: 81.0% N=42)`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Gate combinado: W_BOTTOM OR DESCENDING_PEAKS');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  ${fmt(GATE)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Por símbolo — gate combinado / W_BOTTOM / DESCENDING_PEAKS');
  console.log('══════════════════════════════════════════════════════════');
  for (const sym of SYMBOLS) {
    const s = bySym[sym];
    if (!s) continue;
    console.log(`  ${sym.padEnd(10)} GATE: ${fmt(s.gate)}  W: ${fmt(s.w)}  D: ${fmt(s.d)}`);
  }
}

main().catch(console.error);
