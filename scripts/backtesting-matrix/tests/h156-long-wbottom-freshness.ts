/**
 * h156 — W_BOTTOM freshness: ¿decae el edge a medida que el W envejece?
 *
 * MESA-CIENTIFICA-S1S2 — Etapa G continuación
 *
 * PREGUNTA:
 *   h155 encontró W_BOTTOM = 71.8% N=71 sobre 5 símbolos.
 *   El W_BOTTOM se confirma en 1h cuando valley2 cierra con el mid≥valley1+5pp.
 *   Si la señal 15m llega mucho después de ese cierre, el movimiento puede haber pasado.
 *
 *   Hipótesis: W_BOTTOM fresco (confirmado ≤2 barras 1h antes) > W_BOTTOM viejo.
 *
 * METODOLOGÍA:
 *   Base: S1 LONG (regime≥3 + consec=2) — idéntica a h154/h155.
 *   Filtro: solo señales donde ctx1h tiene W_BOTTOM.
 *   Dimension adicional: barsFromWBottom = barIdx1h − valley2.bar
 *     → Fresh  ≤2  barras
 *     → Mid    3-5 barras
 *     → Stale  ≥6  barras
 *
 * UNIVERSO:
 *   15 símbolos (5 de h155 + 10 nuevos) para crecer el N.
 *
 * HONESTIDAD DE DATOS:
 *   ctx1h = última barra 1h cerrada al momento de la señal 15m.
 *   El W_BOTTOM en ctx1h es un hecho consumado en esa barra → timing válido.
 *   barsFromWBottom mide cuánto tiempo pasó desde que ese hecho ocurrió.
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
import { computeZigZagRsi }    from '../framework/indicators/rsi-shape/zigzag';

const SYMBOLS = [
  // Los 5 de h155
  'SOLUSDT', 'ETHUSDT', 'BTCUSDT', 'ADAUSDT', 'XRPUSDT',
  // 10 nuevos para crecer N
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

// Baseline (S1 LONG puro)
const BASE = nc();

// W_BOTTOM total
const W_ALL = nc();

// W_BOTTOM por freshness
const W_FRESH  = nc();  // ≤2 barras desde valley2
const W_MID    = nc();  // 3-5 barras
const W_STALE  = nc();  // ≥6 barras

// Non-W_BOTTOM como referencia
const NON_W = nc();

// Por símbolo — solo señales W_BOTTOM
const bySymbol: Record<string, { all: Cell; fresh: Cell; stale: Cell }> = {};

// Distribución de barsFromWBottom para entender la densidad
const distBars: Record<number, Cell> = {};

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

  // RSI 1h y shape index
  const closes1h = c1h.map(b => b.c);
  const rsi1hArr = calcWilderRsi(closes1h, 14);

  const getShape1h = buildShapeIndex(rsi1hArr, {
    zigzagMinReversal:  5.0,
    overboughtThresh:   60,
    oversoldThresh:     40,
    trajectoryLookback: 20,
  });

  // Zigzag 1h para encontrar el bar del valley2 del W_BOTTOM
  const zigzag1h = computeZigZagRsi(rsi1hArr, 5.0, 3);

  // Mapa ts→idx para 1h (ambos en ms)
  const ts1hToIdx = new Map<number, number>();
  c1h.forEach((b, i) => ts1hToIdx.set(b.ts, i));

  if (!bySymbol[symbol]) {
    bySymbol[symbol] = { all: nc(), fresh: nc(), stale: nc() };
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

    // Simular
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o = wf.outcome;
    hit(BASE, o);

    // ── Shape en ctx1h ────────────────────────────────────────────────────────
    const barIdx1h = ts1hToIdx.get(ctx1.ts);
    if (barIdx1h === undefined || barIdx1h <= 10) continue;

    const shapeAt = getShape1h(barIdx1h);

    if (shapeAt.shape !== 'W_BOTTOM') {
      hit(NON_W, o);
      continue;
    }

    // ── Encontrar valley2 del W_BOTTOM ────────────────────────────────────────
    // W_BOTTOM = valley1 → peak → valley2 (los 3 pivots más recientes antes de barIdx1h)
    // valley2 es el último VALLEY antes de barIdx1h
    let valley2Bar: number | null = null;
    for (let i = zigzag1h.length - 1; i >= 0; i--) {
      if (zigzag1h[i].bar < barIdx1h && zigzag1h[i].type === 'VALLEY') {
        valley2Bar = zigzag1h[i].bar;
        break;
      }
    }

    const barsFromW = valley2Bar !== null ? barIdx1h - valley2Bar : 99;

    // Acumular
    hit(W_ALL, o);
    hit(bySymbol[symbol].all, o);

    if (barsFromW <= 2) {
      hit(W_FRESH, o);
      hit(bySymbol[symbol].fresh, o);
    } else if (barsFromW <= 5) {
      hit(W_MID, o);
    } else {
      hit(W_STALE, o);
      hit(bySymbol[symbol].stale, o);
    }

    // Distribución numérica (0-15, luego agrupa en "16+")
    const bucket = Math.min(barsFromW, 16);
    if (!distBars[bucket]) distBars[bucket] = nc();
    hit(distBars[bucket], o);
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h156 — W_BOTTOM freshness: ¿decae el edge con la edad del patrón?');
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
  console.log(' W_BOTTOM vs NON-W_BOTTOM');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  W_BOTTOM total    ${fmt(W_ALL)}`);
  console.log(`  Non-W_BOTTOM      ${fmt(NON_W)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' W_BOTTOM por freshness (barras 1h desde valley2)');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  Fresh  ≤2 barras  ${fmt(W_FRESH)}`);
  console.log(`  Mid    3-5 barras ${fmt(W_MID)}`);
  console.log(`  Stale  ≥6 barras  ${fmt(W_STALE)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Distribución numérica de barsFromWBottom');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  bars  WR      N`);
  for (let b = 0; b <= 16; b++) {
    const c = distBars[b];
    if (c && c.n > 0) {
      const label = b === 16 ? '16+' : String(b).padStart(3);
      const wr = (c.win / c.n * 100).toFixed(1);
      console.log(`  ${label}   ${wr.padStart(5)}%  N=${c.n}`);
    }
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Por símbolo (W_BOTTOM: all / fresh≤2 / stale≥6)');
  console.log('══════════════════════════════════════════════════════════');
  for (const sym of SYMBOLS) {
    const s = bySymbol[sym];
    if (!s) { console.log(`  ${sym.padEnd(10)} sin señales`); continue; }
    console.log(`  ${sym.padEnd(10)} ALL: ${fmt(s.all)}  FRESH: ${fmt(s.fresh)}  STALE: ${fmt(s.stale)}`);
  }
}

main().catch(console.error);
