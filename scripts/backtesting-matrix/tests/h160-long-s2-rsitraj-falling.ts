/**
 * h160 — S2 LONG: rsiTraj=FALLING + rsi<50
 *
 * MESA-CIENTIFICA-S1S2 — Etapa I
 *
 * FICHA PRE-PRUEBA (INTEGRIDAD-DATOS.md):
 *   Variables:
 *     S1  sig.ctx4h           → vela 4h cerrada ✓
 *     S1  consec4h            → historial cerrado ✓
 *     S2  ctx1h.rsiTraj       → última 1h cerrada, lookback hacia atrás ✓
 *     S2  ctx1h.rsi           → última 1h cerrada ✓
 *     15m anchorFired         → vela 15m cerrada ✓
 *     1m  sim-1m              → post-fill ✓
 *
 * PREGUNTA:
 *   rsiTraj=FALLING = "RSI 1h bajando" — sin confirmación de pivot.
 *   No hay giro estructural en S2: solo dirección + posición.
 *   El único confirmatorio sigue siendo el FS 15m (anchorFired).
 *
 *   Hipótesis: S1 LONG hace suficiente trabajo de contexto.
 *   Riesgo: demasiado permisivo → N alto pero WR baja.
 *
 *   Comparación objetivo:
 *     DESCENDING_PEAKS: 71.6% N=74  (sólido pero escaso)
 *     rsiTraj=FALLING:  ??? N=???   (¿tradeoff N vs WR?)
 *
 * TAMBIÉN TESTEA:
 *   - rsi<40 (zona Cardwell oversold LONG) como variante más estricta
 *   - rsi<45 como punto intermedio
 *   - rsiTraj=FALLING solo (sin gate de posición)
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

const BASE         = nc();
const TRAJ_ONLY    = nc();   // rsiTraj=FALLING solo
const TRAJ_RSI50   = nc();   // FALLING + rsi<50
const TRAJ_RSI45   = nc();   // FALLING + rsi<45
const TRAJ_RSI40   = nc();   // FALLING + rsi<40 (zona Cardwell)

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
  const map1h = build1hContextMap(c1h);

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

    if (calcRegimeScore(ctx4) < 3)        continue;
    if (calcConsec4h(map4h, ctx4) !== 2)  continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o    = wf.outcome;
    const traj = ctx1.rsiTraj;
    const rsi  = ctx1.rsi;
    const isFalling = traj === 'FROM_ABOVE' || traj === 'FALLING';

    hit(BASE, o);

    if (isFalling)                    hit(TRAJ_ONLY,  o);
    if (isFalling && rsi < 50)      { hit(TRAJ_RSI50, o); hit(bySym[symbol], o); }
    if (isFalling && rsi < 45)        hit(TRAJ_RSI45, o);
    if (isFalling && rsi < 40)        hit(TRAJ_RSI40, o);
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h160 — S2 LONG: rsiTraj=FALLING + rsi gradiente');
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
  console.log(' rsiTraj=FALLING — gradiente de posición RSI');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  FALLING solo      ${fmt(TRAJ_ONLY)}`);
  console.log(`  FALLING + rsi<50  ${fmt(TRAJ_RSI50)}   ← gate principal`);
  console.log(`  FALLING + rsi<45  ${fmt(TRAJ_RSI45)}`);
  console.log(`  FALLING + rsi<40  ${fmt(TRAJ_RSI40)}   ← zona Cardwell oversold`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Por símbolo — FALLING + rsi<50');
  console.log('══════════════════════════════════════════════════════════');
  for (const sym of SYMBOLS) {
    const s = bySym[sym];
    if (!s || s.n === 0) { console.log(`  ${sym.padEnd(10)} sin señales`); continue; }
    console.log(`  ${sym.padEnd(10)} ${fmt(s)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Referencia DESCENDING_PEAKS (h158):  71.6%  N=74');
  console.log('══════════════════════════════════════════════════════════');
}

main().catch(console.error);
