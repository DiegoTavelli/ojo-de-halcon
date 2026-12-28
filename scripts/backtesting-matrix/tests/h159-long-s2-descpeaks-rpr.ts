/**
 * h159 — S2 LONG: DESCENDING_PEAKS AND rpr<40
 *
 * MESA-CIENTIFICA-S1S2 — Etapa H
 *
 * FICHA PRE-PRUEBA (INTEGRIDAD-DATOS.md):
 *   Variables:
 *     S1  sig.ctx4h           → vela 4h cerrada ✓
 *     S1  consec4h            → historial cerrado ✓
 *     S2  ctx1h.rsiShape      → última 1h cerrada, zigzag corregido ✓
 *     S2  calcRpr1h(ctx1h)    → última 1h cerrada ✓
 *     15m anchorFired         → vela 15m cerrada ✓
 *     1m  sim-1m              → post-fill ✓
 *
 * PREGUNTA:
 *   DESCENDING_PEAKS (h158 honesto): 71.6% N=74
 *   rpr<40 (h155): 56.1% N=249
 *   Combinados AND: ¿sube WR? ¿cuánto N queda?
 *
 * FUNDAMENTO (Cardwell + Wilder):
 *   DESCENDING_PEAKS = estructura: bears fallando en cada rebote (lower highs RSI)
 *   rpr<40 = posición: RSI actualmente en piso de rango reciente
 *   Juntos = "RSI en piso con momentum bajista agotado"
 *   → condición pre-reversal análoga al gate SHORT (rpr<30 + rsiDiv<-5)
 *
 * TAMBIÉN TESTEA:
 *   - DESCENDING_PEAKS solo (cross-check vs h158 honesto)
 *   - rpr<40 solo (cross-check vs h155)
 *   - Gradiente rpr: <30, <40, <50 dentro de DESCENDING_PEAKS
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

function calcRegimeScore(ctx: BarContext4h): number {
  const c1 = ctx.ema4hDistPct > 0;
  const c2 = ctx.ema4hSlope   > 0;
  const c3 = ctx.macdHist     > 0;
  const c4 = ctx.macdHistSlope > 0;
  const c5 = ctx.rsi < 65;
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

const BASE    = nc();
const DP_ONLY = nc();   // DESCENDING_PEAKS solo
const RPR_ONLY = nc();  // rpr<40 solo
const DP_AND_RPR40 = nc();  // combinado principal
const DP_AND_RPR30 = nc();  // más estricto
const DP_AND_RPR50 = nc();  // más amplio

const bySym: Record<string, Cell> = {};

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
  const map1h = build1hContextMap(c1h);  // rsiShape ya incluido

  if (!bySym[symbol]) bySym[symbol] = nc();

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

    if (calcRegimeScore(ctx4) < 3) continue;
    if (calcConsec4h(map4h, ctx4) !== 2) continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o     = wf.outcome;
    const isDP  = ctx1.rsiShape === 'DESCENDING_PEAKS';
    const rpr   = calcRpr1h(map1h, ctx1);
    const rprV  = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;

    hit(BASE, o);

    if (isDP)                            hit(DP_ONLY, o);
    if (rprV !== null && rprV < 40)      hit(RPR_ONLY, o);

    if (isDP && rprV !== null) {
      if (rprV < 50) hit(DP_AND_RPR50, o);
      if (rprV < 40) { hit(DP_AND_RPR40, o); hit(bySym[symbol], o); }
      if (rprV < 30) hit(DP_AND_RPR30, o);
    }
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h159 — S2 LONG: DESCENDING_PEAKS AND rpr gradiente');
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
  console.log(' Gates individuales (cross-check)');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  DESCENDING_PEAKS solo   ${fmt(DP_ONLY)}   (h158: 71.6% N=74)`);
  console.log(`  rpr<40 solo             ${fmt(RPR_ONLY)}   (h155: 56.1% N=249)`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' DESCENDING_PEAKS AND rpr — gradiente');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  DP AND rpr<50   ${fmt(DP_AND_RPR50)}`);
  console.log(`  DP AND rpr<40   ${fmt(DP_AND_RPR40)}   ← gate propuesto`);
  console.log(`  DP AND rpr<30   ${fmt(DP_AND_RPR30)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Por símbolo — DP AND rpr<40');
  console.log('══════════════════════════════════════════════════════════');
  for (const sym of SYMBOLS) {
    const s = bySym[sym];
    if (!s || s.n === 0) { console.log(`  ${sym.padEnd(10)} sin señales`); continue; }
    console.log(`  ${sym.padEnd(10)} ${fmt(s)}`);
  }
}

main().catch(console.error);
