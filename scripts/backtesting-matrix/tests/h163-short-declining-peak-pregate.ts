/**
 * h163 — SHORT: pre-patrón "peak decreciente confirmado" sobre gate S1+S2
 *
 * MESA-CIENTIFICA-S1S2 — Etapa I
 *
 * FICHA PRE-PRUEBA (INTEGRIDAD-DATOS.md):
 *   Variables:
 *     S1  sig.ctx4h                    → vela 4h cerrada ✓
 *     S1  consec=2                     → historial cerrado ✓
 *     S2  rpr<30                       → última 1h cerrada ✓
 *     S2  rsiDiv<-5                    → últimas barras cerradas ✓
 *     S2  ctx1h.lastPeakRsi1h          → pivot 1h confirmado (guard: bar+minBars≤barIdx) ✓
 *     S2  ctx1h.prevPeakRsi1h          → pivot 1h anterior confirmado ✓
 *     15m anchorFired                  → vela 15m cerrada ✓
 *     1m  sim-1m                       → post-fill ✓
 *
 * PREGUNTA:
 *   Gate base: rpr<30 AND rsiDiv<-5 → 59.7% N=812 (h161, 48 syms)
 *
 *   Pre-patrón propuesto (vela cerrada pura):
 *     lastPeakRsi1h < prevPeakRsi1h - 2pp  → hay UN peak decreciente confirmado
 *     ctx1h.rsi < lastPeakRsi1h             → RSI ya bajó desde ese peak
 *
 *   Esto captura el estado pre-DESCENDING_PEAKS (1 peak confirmado, no 2)
 *   y pre-FAILURE_SWING (peak falló en superar al anterior, RSI en descenso).
 *   Sin datos frescos. Sin look-ahead.
 *
 * GRADIENTE TESTEADO:
 *   A: lastPeak < prevPeak - 2pp (declive mínimo)
 *   B: lastPeak < prevPeak - 5pp (declive moderado)
 *   C: lastPeak < prevPeak - 2pp AND rsi < lastPeak (ya bajó del peak)
 *   D: lastPeak < prevPeak - 5pp AND rsi < lastPeak (ambas condiciones estrictas)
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

const FROM     = Date.UTC(2023, 0, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

function calcRegimeScore(ctx: BarContext4h): number {
  return [
    ctx.ema4hDistPct < 0, ctx.ema4hSlope < 0,
    ctx.macdHist < 0, ctx.macdHistSlope < 0, ctx.rsi > 35,
  ].filter(Boolean).length;
}

function calcConsec4h(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  let count = 1;
  for (let back = 1; back <= 6; back++) {
    const prev = map4h.get(ctx.ts - back * SLOT_4H);
    if (!prev || prev.s1 !== ctx.s1) break;
    count++;
  }
  return count;
}

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }
function fmt(c: Cell, ref?: Cell): string {
  if (c.n < 5) return `  (n<5)   N=${String(c.n).padStart(4)}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  const delta = ref && ref.n >= 5 ? ` (${((w - ref.win/ref.n)*100 >= 0 ? '+' : '')}${((w - ref.win/ref.n)*100).toFixed(1)}pp)` : '';
  return `${((w*100).toFixed(1)+'%').padStart(6)}  N=${String(c.n).padStart(4)}  EV=${ev.padStart(6)}${delta}`;
}

const BASE  = nc();  // S1 puro
const GATE  = nc();  // S1 + rpr<30 AND rsiDiv<-5
const A     = nc();  // gate + lastPeak < prevPeak - 2pp
const B     = nc();  // gate + lastPeak < prevPeak - 5pp
const C     = nc();  // gate + A + rsi < lastPeak (ya bajó)
const D     = nc();  // gate + B + rsi < lastPeak

// Sin gate base, solo pre-patrón (para ver si el pre-patrón solo tiene señal)
const C_SOLO = nc(); // solo S1 + C (sin gate rpr/div)

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, OOS_FROM, TO),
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

    // Gate S2 base
    const rpr  = calcRpr1h(map1h, ctx1);
    const div  = calcRsiDiv(ctx1.rsi, ctx4.rsi);
    const rprV = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;
    const divV = div.valid ? div.div : null;
    const isGate = rprV !== null && rprV < 30 && divV !== null && divV < -5;

    // Pre-patrón peaks (vela cerrada)
    const last = ctx1.lastPeakRsi1h;
    const prev = ctx1.prevPeakRsi1h;
    const rsi  = ctx1.rsi;
    const hasPeaks = !isNaN(last) && !isNaN(prev);

    const isA = hasPeaks && last < prev - 2;
    const isB = hasPeaks && last < prev - 5;
    const isC = isA && rsi < last;
    const isD = isB && rsi < last;

    hit(BASE, o);
    if (isGate) hit(GATE, o);
    if (isGate && isA) hit(A, o);
    if (isGate && isB) hit(B, o);
    if (isGate && isC) hit(C, o);
    if (isGate && isD) hit(D, o);
    if (isC)           hit(C_SOLO, o);  // sin gate rpr/div
  }

  console.log(`  ${symbol} completado`);
}

async function main() {
  console.log('h163 — SHORT: pre-patrón peak decreciente sobre gate S1+S2');
  console.log(`FROM: 2023-01-01  OOS: 2024-12-01 → ${new Date(TO).toISOString().slice(0,10)}`);
  console.log(`Símbolos: ${SYMBOLS.length}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' BASELINE — S1 SHORT (regime≥3 + consec=2)');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  ${fmt(BASE)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' GATE BASE — rpr<30 AND rsiDiv<-5');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  ${fmt(GATE, BASE)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' PRE-PATRÓN sobre gate — gradiente');
  console.log(' (delta = vs gate base)');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  A: lastPeak < prevPeak-2pp           ${fmt(A, GATE)}`);
  console.log(`  B: lastPeak < prevPeak-5pp           ${fmt(B, GATE)}`);
  console.log(`  C: A + rsi < lastPeak (ya bajó)      ${fmt(C, GATE)}`);
  console.log(`  D: B + rsi < lastPeak (ya bajó)      ${fmt(D, GATE)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' C sin gate rpr/div (solo S1 + pre-patrón)');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  C solo (S1 puro):                    ${fmt(C_SOLO, BASE)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Cobertura del gate cubierta por cada variante');
  console.log('══════════════════════════════════════════════════════════');
  for (const [label, cell] of [['A',A],['B',B],['C',C],['D',D]] as [string,Cell][]) {
    const pct = GATE.n > 0 ? ((cell.n / GATE.n)*100).toFixed(1) : '0.0';
    console.log(`  ${label}: ${pct}%  N=${cell.n}`);
  }
}

main().catch(console.error);
