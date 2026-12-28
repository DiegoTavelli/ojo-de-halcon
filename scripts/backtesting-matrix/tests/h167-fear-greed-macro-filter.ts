/**
 * h167 — Fear & Greed Index como filtro macro externo
 *
 * PREGUNTA CENTRAL
 * ─────────────────────────────────────────────────────────────────────────────
 * El F&G es el único instrumento externo con historia gratuita completa (2018-hoy).
 * Captura el régimen macro general del mercado crypto — no de un símbolo específico.
 *
 * HIPÓTESIS (basada en Connors + literatura de mean reversion):
 *   F&G FEAR/EXTREME_FEAR → mercado cayó mucho → LONGs favorables (rebote)
 *   F&G GREED/EXTREME_GREED → mercado extendido → SHORTs favorables
 *   F&G NEUTRAL → sin sesgo macro claro
 *
 * ZONAS F&G:
 *   0-25   EXTREME_FEAR  → euforia vendedora, rebote estadístico inminente
 *   26-46  FEAR          → sesgo bajista moderado
 *   47-54  NEUTRAL       → sin sesgo
 *   55-75  GREED         → sesgo alcista moderado
 *   76-100 EXTREME_GREED → euforia compradora, sobreextensión
 *
 * FICHA PRE-PRUEBA (INTEGRIDAD-DATOS.md):
 *   F&G del día D-1 (día cerrado antes de la señal) ✓ — no look-ahead
 *   sig.ctx4h, sig.ctx1h → velas cerradas ✓
 *   anchorFired → vela 15m cerrada ✓
 *   sim-1m → post-fill ✓
 *
 * VARIANTES:
 *   V1 — WR SHORT y LONG por zona F&G pura (sin ningún gate adicional)
 *   V2 — Gate SHORT validado (regime≥3 + consec=2 + rpr<30 + rsiDiv<-5) × F&G zone
 *   V3 — LONG baseline (anchorFired solo) × F&G zone
 *   V4 — LONG con consecImpulse=1 BULL + rsi4h<40 + macdHistSlope>0 × F&G zone
 *        → la hipótesis Connors: "cayó mucho, primera barra de recuperación"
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

// 5 símbolos — representativos del universo IC Matrix
const SYMBOLS = [
  'SOLUSDT', 'ETHUSDT', 'ADAUSDT', 'XRPUSDT', 'BNBUSDT',
];

const FROM     = Date.UTC(2023, 0, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4  * 60 * 60 * 1000;
const SLOT_DAY = 24 * 60 * 60 * 1000;

// ─── Fear & Greed — fetch completo y lookup ───────────────────────────────────

async function fetchFearGreed(): Promise<Map<number, number>> {
  const res  = await fetch('https://api.alternative.me/fng/?limit=0&format=json');
  const json = await res.json() as { data: Array<{ timestamp: string; value: string }> };
  const map  = new Map<number, number>();
  for (const item of json.data) {
    // El timestamp ya es medianoche UTC — lo normalizamos por si acaso
    const dayTs = Math.floor(+item.timestamp * 1000 / SLOT_DAY) * SLOT_DAY;
    map.set(dayTs, +item.value);
  }
  return map;
}

/** F&G del día cerrado antes de la señal (no look-ahead). */
function lookupFng(sigTs: number, fngMap: Map<number, number>): number | null {
  const sigDay  = Math.floor(sigTs / SLOT_DAY) * SLOT_DAY;
  const prevDay = sigDay - SLOT_DAY;
  return fngMap.get(prevDay) ?? fngMap.get(sigDay) ?? null;
}

type FngZone = 'EXTREME_FEAR' | 'FEAR' | 'NEUTRAL' | 'GREED' | 'EXTREME_GREED';

function fngZone(v: number): FngZone {
  if (v <= 25) return 'EXTREME_FEAR';
  if (v <= 46) return 'FEAR';
  if (v <= 54) return 'NEUTRAL';
  if (v <= 75) return 'GREED';
  return 'EXTREME_GREED';
}

// ─── S1 helpers ───────────────────────────────────────────────────────────────

function regimeScoreShort(ctx: BarContext4h): number {
  return [ctx.ema4hDistPct < 0, ctx.ema4hSlope < 0, ctx.macdHist < 0,
          ctx.macdHistSlope < 0, ctx.rsi > 35].filter(Boolean).length;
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

// ─── Acumuladores ─────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }
function fmt(c: Cell, ref?: Cell): string {
  if (c.n < 5) return `  (n<5)   N=${String(c.n).padStart(4)}`;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  const d  = ref && ref.n >= 5
    ? ` (${(w - ref.win / ref.n) * 100 >= 0 ? '+' : ''}${((w - ref.win / ref.n) * 100).toFixed(1)}pp)`
    : '';
  return `${(w * 100).toFixed(1).padStart(5)}%  N=${String(c.n).padStart(4)}  EV=${ev}${d}`;
}

// V1 — SHORT por zona F&G
const shortByZone: Record<FngZone, Cell> = {
  EXTREME_FEAR: nc(), FEAR: nc(), NEUTRAL: nc(), GREED: nc(), EXTREME_GREED: nc(),
};
// V1 — LONG por zona F&G
const longByZone: Record<FngZone, Cell> = {
  EXTREME_FEAR: nc(), FEAR: nc(), NEUTRAL: nc(), GREED: nc(), EXTREME_GREED: nc(),
};

// V2 — gate SHORT (regime≥3 + consec=2 + S2) × F&G zone
const gateShortByZone: Record<FngZone, Cell> = {
  EXTREME_FEAR: nc(), FEAR: nc(), NEUTRAL: nc(), GREED: nc(), EXTREME_GREED: nc(),
};
const GATE_BASE = nc(); // gate S2 sin F&G (referencia)

// V4 — LONG Connors: consecImpulse=1 BULL + rsi4h<40 + macdHistSlope>0
const connorsLong     = nc();  // sin F&G
const connorsLongFear = nc();  // + F&G FEAR o EXTREME_FEAR

// Baseline totales
const ANCHOR_SHORT = nc();
const ANCHOR_LONG  = nc();

// ─── Por símbolo ──────────────────────────────────────────────────────────────

async function runSymbol(
  symbol: string,
  fngMap: Map<number, number>,
): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, OOS_FROM, TO),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return;

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  let busyUntilL = 0;
  let busyUntilS = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (!sig.anchorFired)  continue;

    const busy = sig.dir === 'LONG' ? busyUntilL : busyUntilS;
    if (sig.ts < busy)     continue;

    const ctx4 = sig.ctx4h;
    const ctx1 = sig.ctx1h;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi))                          continue;

    // Simulación
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;

    if (sig.dir === 'LONG')  busyUntilL = wf.exitTs ?? 0;
    else                     busyUntilS = wf.exitTs ?? 0;

    const o    = wf.outcome;
    const fng  = lookupFng(sig.ts, fngMap);
    const zone = fng !== null ? fngZone(fng) : null;

    // V1 — baseline por zona
    if (sig.dir === 'SHORT') {
      hit(ANCHOR_SHORT, o);
      if (zone) hit(shortByZone[zone], o);
    } else {
      hit(ANCHOR_LONG, o);
      if (zone) hit(longByZone[zone], o);
    }

    // V2 — gate SHORT × F&G
    if (sig.dir === 'SHORT') {
      const score  = regimeScoreShort(ctx4);
      const consec = calcConsec4h(map4h, ctx4);
      if (score >= 3 && consec === 2) {
        const rpr  = calcRpr1h(map1h, ctx1);
        const div  = calcRsiDiv(ctx1.rsi, ctx4.rsi);
        const rprV = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;
        const divV = div.valid ? div.div : null;
        if (rprV !== null && rprV < 30 && divV !== null && divV < -5) {
          hit(GATE_BASE, o);
          if (zone) hit(gateShortByZone[zone], o);
        }
      }
    }

    // V4 — LONG Connors: primera barra alcista post-caída + 4h oversold
    if (sig.dir === 'LONG') {
      const consec = calcConsec4h(map4h, ctx4);
      const isConnors =
        consec === 1 &&              // primera barra BULL después del BEAR
        ctx4.s1 === 'BULL' &&        // acaba de cambiar el impulso
        ctx4.rsi < 40 &&             // 4h aún en zona baja ("bajó mucho")
        ctx4.macdHistSlope > 0 &&    // MACD hist girando al alza ("esta vela sube")
        ctx4.ema4hDistPct < -0.5;    // precio aún bajo el EMA (no recuperó del todo)

      if (isConnors) {
        hit(connorsLong, o);
        if (zone && (zone === 'FEAR' || zone === 'EXTREME_FEAR')) {
          hit(connorsLongFear, o);
        }
      }
    }
  }

  console.log(`  ${symbol} completado`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('h167 — Fear & Greed Index como filtro macro externo');
  console.log(`  OOS: 2024-12-01 → ${new Date(TO).toISOString().slice(0, 10)}`);
  console.log(`  Símbolos: ${SYMBOLS.length} | Cargando F&G histórico...`);

  const fngMap = await fetchFearGreed();
  console.log(`  F&G cargado: ${fngMap.size} días históricos\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym, fngMap);
  }

  const oosMonths = (TO - OOS_FROM) / (1000 * 60 * 60 * 24 * 30.44);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' BASELINE — anchor puro (5 símbolos)');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  SHORT: ${fmt(ANCHOR_SHORT)}  | ${(ANCHOR_SHORT.n / oosMonths).toFixed(1)}/mes`);
  console.log(`  LONG:  ${fmt(ANCHOR_LONG)}  | ${(ANCHOR_LONG.n / oosMonths).toFixed(1)}/mes`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' V1 — SHORT por zona Fear & Greed');
  console.log('══════════════════════════════════════════════════════════════');
  const zones: FngZone[] = ['EXTREME_FEAR', 'FEAR', 'NEUTRAL', 'GREED', 'EXTREME_GREED'];
  for (const z of zones) {
    console.log(`  ${z.padEnd(14)}: ${fmt(shortByZone[z], ANCHOR_SHORT)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' V1 — LONG por zona Fear & Greed');
  console.log('══════════════════════════════════════════════════════════════');
  for (const z of zones) {
    console.log(`  ${z.padEnd(14)}: ${fmt(longByZone[z], ANCHOR_LONG)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' V2 — Gate S2 SHORT × Fear & Greed zone');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  Gate base (sin F&G):  ${fmt(GATE_BASE)}`);
  for (const z of zones) {
    console.log(`  ${z.padEnd(14)}: ${fmt(gateShortByZone[z], GATE_BASE)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' V4 — LONG Connors: primera barra BULL + 4h oversold');
  console.log('  (consecImpulse=1 BULL + rsi<40 + macdHistSlope>0 + ema<-0.5%)');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  Sin filtro F&G:            ${fmt(connorsLong, ANCHOR_LONG)}`);
  console.log(`  + F&G FEAR/EXTREME_FEAR:   ${fmt(connorsLongFear, ANCHOR_LONG)}`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' RESUMEN — ¿el F&G macro aporta discriminación?');
  console.log('══════════════════════════════════════════════════════════════');
  // SHORT: ¿GREED/EXTREME_GREED mejora?
  const shortGreed = nc();
  shortGreed.n   = shortByZone.GREED.n   + shortByZone.EXTREME_GREED.n;
  shortGreed.win = shortByZone.GREED.win + shortByZone.EXTREME_GREED.win;
  const shortFear = nc();
  shortFear.n   = shortByZone.FEAR.n   + shortByZone.EXTREME_FEAR.n;
  shortFear.win = shortByZone.FEAR.win + shortByZone.EXTREME_FEAR.win;
  // LONG: ¿FEAR/EXTREME_FEAR mejora?
  const longFear = nc();
  longFear.n   = longByZone.FEAR.n   + longByZone.EXTREME_FEAR.n;
  longFear.win = longByZone.FEAR.win + longByZone.EXTREME_FEAR.win;
  const longGreed = nc();
  longGreed.n   = longByZone.GREED.n   + longByZone.EXTREME_GREED.n;
  longGreed.win = longByZone.GREED.win + longByZone.EXTREME_GREED.win;

  console.log(`  SHORT en FEAR+EX_FEAR:      ${fmt(shortFear,  ANCHOR_SHORT)}`);
  console.log(`  SHORT en GREED+EX_GREED:    ${fmt(shortGreed, ANCHOR_SHORT)}`);
  console.log(`  LONG  en FEAR+EX_FEAR:      ${fmt(longFear,   ANCHOR_LONG)}`);
  console.log(`  LONG  en GREED+EX_GREED:    ${fmt(longGreed,  ANCHOR_LONG)}`);
  console.log('──────────────────────────────────────────────────────────────');
}

main().catch(console.error);
