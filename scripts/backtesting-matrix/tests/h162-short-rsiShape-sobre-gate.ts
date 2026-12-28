/**
 * h162 — SHORT: rsiShape como clasificador sobre gate S1+S2 validado
 *
 * MESA-CIENTIFICA-S1S2 — Etapa I
 *
 * FICHA PRE-PRUEBA (INTEGRIDAD-DATOS.md):
 *   Variables:
 *     S1  sig.ctx4h              → vela 4h cerrada ✓
 *     S1  consec=2               → historial cerrado ✓
 *     S2  rpr<30                 → última 1h cerrada ✓
 *     S2  rsiDiv = ctx1h.rsi - ctx4h.rsi  → últimas barras cerradas ✓
 *     S2  ctx1h.rsiShape         → zigzag guard: pivot.bar + minBars <= barIdx ✓
 *     15m anchorFired            → vela 15m cerrada ✓
 *     1m  sim-1m                 → post-fill ✓
 *
 * PREGUNTA:
 *   Base validada: S1 + rpr<30 AND rsiDiv<-5 → 59.7% N=812 en 48 syms.
 *   ¿Qué shapes RSI en 1h suben WR sobre esa base?
 *   ¿Qué shapes destruyen?
 *
 * NOTA SOBRE rsiShape:
 *   Es un clasificador de régimen — no un indicador de timing.
 *   Se detecta DESPUÉS de que el patrón completa (2+ pivotes confirmados).
 *   No hay look-ahead: el guard zigzag asegura que solo se usan pivotes
 *   confirmados estrictamente antes de la barra de señal.
 *
 * FROM = 2023-01-01 para mayor warm-up de indicadores (RSI, MACD, EMA).
 * Solo se reportan trades OOS (desde 2024-12-01).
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
import { calcRpr1h }           from '../presets/s2/rpr-1h';
import { calcRsiDiv }          from '../presets/s2/rsidiv-1h';
import type { ShapeType }      from '../framework/indicators/rsi-shape/shape-classifier';

const SYMBOLS = [
  'SOLUSDT', 'NEARUSDT', 'ATOMUSDT', 'INJUSDT', 'LINKUSDT',
  'PENDLEUSDT', 'AVAXUSDT', 'DOTUSDT', 'SUIUSDT', 'APTUSDT',
  'OPUSDT', 'ARBUSDT', 'WLDUSDT', 'SEIUSDT', 'LDOUSDT',
  'RUNEUSDT', 'TIAUSDT', 'ENAUSDT', 'JUPUSDT', 'WIFUSDT',
  'BNBUSDT', 'RENDERUSDT', 'STRKUSDT', 'XRPUSDT', 'ETHUSDT',
  'FETUSDT', 'AAVEUSDT', 'CRVUSDT', 'ADAUSDT', 'DOGEUSDT',
  'BCHUSDT', 'LTCUSDT', 'UNIUSDT', 'GRTUSDT', 'VETUSDT',
  'ALGOUSDT', 'SANDUSDT', 'MANAUSDT', 'AXSUSDT', 'ETCUSDT',
  'COMPUSDT', 'SUSHIUSDT', 'EGLDUSDT', 'DASHUSDT', 'XMRUSDT',
  'ZECUSDT', 'KSMUSDT', 'FILUSDT',
];

const FROM     = Date.UTC(2023, 0, 1);   // Ene 2023 — warm-up largo
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);  // Dic 2024
const SLOT_4H  = 4 * 60 * 60 * 1000;

// ── S1 SHORT helpers ────────────────���─────────────────────────────────────────

function calcRegimeScore(ctx: BarContext4h): number {
  const c1 = ctx.ema4hDistPct < 0;
  const c2 = ctx.ema4hSlope   < 0;
  const c3 = ctx.macdHist     < 0;
  const c4 = ctx.macdHistSlope < 0;
  const c5 = ctx.rsi > 35;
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

// ── Acumuladores ───────────────��────────────────────────────────��─────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }

function fmt(c: Cell, ref?: Cell): string {
  if (c.n < 5) return `  (n<5)   N=${String(c.n).padStart(4)}`;
  const w   = c.win / c.n;
  const wr  = (w * 100).toFixed(1) + '%';
  const ev  = (w * 1.2 - (1 - w)).toFixed(3);
  let delta = '';
  if (ref && ref.n >= 5) {
    const d = (w - ref.win / ref.n) * 100;
    delta = ` (${d >= 0 ? '+' : ''}${d.toFixed(1)}pp)`;
  }
  return `${wr.padStart(6)}  N=${String(c.n).padStart(4)}  EV=${ev.padStart(6)}${delta}`;
}

// Acumuladores globales
const BASE      = nc();  // S1 puro
const GATE      = nc();  // S1 + rpr<30 AND rsiDiv<-5
const NO_SHAPE  = nc();  // gate + rsiShape = UNDEFINED

const SHAPES: Record<ShapeType, Cell> = {
  M_TOP:             nc(),
  DESCENDING_PEAKS:  nc(),
  FAILURE_SWING:     nc(),
  W_BOTTOM:          nc(),
  V_BOTTOM:          nc(),
  ASCENDING_VALLEYS: nc(),
  UNDEFINED:         nc(),
};

// ── Por símbolo ─────────────────────────��─────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, OOS_FROM, TO),  // solo OOS para sim-1m
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return;

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);

  const signals = scanSignals(c15m, map4h, map1h);
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM)   continue;
    if (!sig.anchorFired)    continue;
    if (sig.ts < busyUntil)  continue;
    if (sig.dir !== 'SHORT') continue;

    const ctx4 = (sig as any).ctx4h as BarContext4h | undefined;
    const ctx1 = (sig as any).ctx1h as BarContext1h | undefined;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi))                          continue;

    if (calcRegimeScore(ctx4) < 3)       continue;
    if (calcConsec4h(map4h, ctx4) !== 2) continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o = wf.outcome;

    const rpr  = calcRpr1h(map1h, ctx1);
    const div  = calcRsiDiv(ctx1.rsi, ctx4.rsi);
    const rprV = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;
    const divV = div.valid ? div.div : null;

    const isGate = rprV !== null && rprV < 30 && divV !== null && divV < -5;
    const shape  = ctx1.rsiShape;

    hit(BASE, o);

    if (isGate) {
      hit(GATE, o);
      hit(SHAPES[shape], o);
    }
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ────────────��─────────────────────────────────────────────────────────

async function main() {
  console.log('h162 — SHORT: rsiShape sobre gate S1+S2 validado');
  console.log(`FROM: 2023-01-01  OOS: 2024-12-01 → ${new Date(TO).toISOString().slice(0,10)}`);
  console.log(`Símbolos: ${SYMBOLS.length} (universo IC Matrix)\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  console.log('\n════════���═════════════════════════════════════════════════');
  console.log(' BASELINE — S1 SHORT (regime≥3 + consec=2)');
  console.log('═══════════���═════════════════════════════════���════════════');
  console.log(`  ${fmt(BASE)}`);

  console.log('\n═════════════════════���══════════════════════════════���═════');
  console.log(' GATE BASE — rpr<30 AND rsiDiv<-5');
  console.log('════════════════════════════════════════════���═════════════');
  console.log(`  ${fmt(GATE, BASE)}`);

  console.log('\n════════════���═════════════════════���═══════════════════════');
  console.log(' GATE + rsiShape — cada shape sobre el gate base');
  console.log(' (delta = vs gate base)');
  console.log('══════════════════════════════════════════════════════════');

  const order: ShapeType[] = [
    'M_TOP', 'DESCENDING_PEAKS', 'FAILURE_SWING',
    'W_BOTTOM', 'V_BOTTOM', 'ASCENDING_VALLEYS', 'UNDEFINED',
  ];
  for (const s of order) {
    const label = s.padEnd(18);
    console.log(`  ${label} ${fmt(SHAPES[s], GATE)}`);
  }

  console.log('\n═════��════════════════════���══════════════════════════��════');
  console.log(' Cobertura: % de trades del gate cubiertos por cada shape');
  console.log('══════════════════════════════════════════════════��═══════');
  for (const s of order) {
    const pct = GATE.n > 0 ? ((SHAPES[s].n / GATE.n) * 100).toFixed(1) : '0.0';
    console.log(`  ${s.padEnd(18)} ${pct}%  N=${SHAPES[s].n}`);
  }
}

main().catch(console.error);
