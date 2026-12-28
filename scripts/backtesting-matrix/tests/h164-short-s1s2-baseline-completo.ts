/**
 * h164 — SHORT: baseline completo S1/S2 en 48 símbolos
 *
 * FICHA PRE-PRUEBA:
 *   S1  sig.ctx4h cerrada ✓ | consec historial cerrado ✓
 *   S2  rpr<30 → 1h cerrada ✓ | rsiDiv → 1h/4h cerradas ✓
 *   15m anchorFired → vela 15m cerrada ✓
 *   1m  sim-1m → post-fill ✓
 *
 * PREGUNTA:
 *   1. ¿Cuánto aporta el anchor solo (sin S2)?
 *   2. ¿Cuánto aporta S2 sobre S1+anchor?
 *   3. ¿Cuál es la frecuencia mensual real de señales en cada configuración?
 *   4. ¿Cuál es la distribución de rachas (SL consecutivos) en cada configuración?
 *   5. Breakdown por símbolo del gate S2.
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

function monthKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }
function wr(c: Cell) { return c.n > 0 ? c.win / c.n : 0; }
function ev(c: Cell) { const w = wr(c); return w * 1.2 - (1 - w); }
function fmt(c: Cell, ref?: Cell): string {
  if (c.n < 5) return `  (n<5)   N=${String(c.n).padStart(5)}`;
  const w = wr(c);
  const d = ref && ref.n >= 5 ? ` (${((w - wr(ref))*100 >= 0 ? '+' : '')}${((w - wr(ref))*100).toFixed(1)}pp)` : '';
  return `${((w*100).toFixed(1)+'%').padStart(6)}  N=${String(c.n).padStart(5)}  EV=${ev(c).toFixed(3).padStart(7)}${d}`;
}

// Acumuladores globales
const S1_NO_ANCHOR = nc();  // S1 sin anchor
const S1_ANCHOR    = nc();  // S1 con anchor
const GATE         = nc();  // S1 + anchor + gate S2

// Frecuencia mensual
const monthS1: Record<string, Cell> = {};
const monthGate: Record<string, Cell> = {};

// Por símbolo
const symGate: Record<string, Cell> = {};

// Para rachas (SL consecutivos)
const allOutcomesS1: string[]   = [];
const allOutcomesGate: string[] = [];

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

  symGate[symbol] = nc();

  for (const sig of signals) {
    if (sig.ts < OOS_FROM)   continue;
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
    const mk = monthKey(sig.ts);

    // S1 sin anchor
    hit(S1_NO_ANCHOR, o);
    if (!monthS1[mk]) monthS1[mk] = nc();
    if (!sig.anchorFired) {
      // no anchor, just count it
    }

    // S1 con anchor
    if (sig.anchorFired) {
      hit(S1_ANCHOR, o);
      if (!monthS1[mk]) monthS1[mk] = nc();
      hit(monthS1[mk], o);
      allOutcomesS1.push(o);

      // Gate S2
      const rpr = calcRpr1h(map1h, ctx1);
      const div = calcRsiDiv(ctx1.rsi, ctx4.rsi);
      const rprV = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;
      const divV = div.valid ? div.div : null;
      const isGate = rprV !== null && rprV < 30 && divV !== null && divV < -5;

      if (isGate) {
        hit(GATE, o);
        hit(symGate[symbol], o);
        if (!monthGate[mk]) monthGate[mk] = nc();
        hit(monthGate[mk], o);
        allOutcomesGate.push(o);
      }
    } else {
      // S1 sin anchor — contar por separado
      // (ya contado en S1_NO_ANCHOR arriba, pero con anchor=false)
    }
  }

  // re-run for no-anchor count
  busyUntil = 0;
  for (const sig of signals) {
    if (sig.ts < OOS_FROM)   continue;
    if (sig.ts < busyUntil)  continue;
    if (sig.dir !== 'SHORT') continue;
    if (sig.anchorFired)     continue; // only no-anchor here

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

    hit(S1_NO_ANCHOR, wf.outcome);
  }

  console.log(`  ${symbol} completado`);
}

function calcMaxStreak(outcomes: string[], type: 'SL'|'TP'): number {
  let max = 0, cur = 0;
  for (const o of outcomes) {
    const isType = type === 'SL' ? (o === 'SL') : (o === 'TP' || o === 'LOCK');
    if (isType) { cur++; max = Math.max(max, cur); }
    else cur = 0;
  }
  return max;
}

function avgStreak(outcomes: string[], type: 'SL'|'TP'): number {
  const streaks: number[] = [];
  let cur = 0;
  for (const o of outcomes) {
    const isType = type === 'SL' ? (o === 'SL') : (o === 'TP' || o === 'LOCK');
    if (isType) cur++;
    else { if (cur > 0) streaks.push(cur); cur = 0; }
  }
  if (cur > 0) streaks.push(cur);
  return streaks.length > 0 ? streaks.reduce((a,b)=>a+b,0)/streaks.length : 0;
}

async function main() {
  console.log('h164 — SHORT: baseline completo S1/S2 en 48 símbolos');
  console.log(`FROM: 2023-01-01  OOS: 2024-12-01 → ${new Date(TO).toISOString().slice(0,10)}`);
  console.log(`Símbolos: ${SYMBOLS.length}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  const oosMonths = (TO - OOS_FROM) / (1000 * 60 * 60 * 24 * 30.44);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' CAPAS — contribución de cada filtro');
  console.log('══════════════════════════════════════════════════════════════');
  console.log(`  S1 solo (sin anchor):         ${fmt(S1_NO_ANCHOR)}`);
  console.log(`  S1 + anchor:                  ${fmt(S1_ANCHOR, S1_NO_ANCHOR)}`);
  console.log(`  S1 + anchor + gate S2:        ${fmt(GATE, S1_ANCHOR)}`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' FRECUENCIA MENSUAL PROMEDIO');
  console.log('══════════════════════════════════════════════════════════════');
  const avgS1   = S1_ANCHOR.n / oosMonths;
  const avgGate = GATE.n / oosMonths;
  console.log(`  S1 + anchor:   ${avgS1.toFixed(1)} señales/mes (${S1_ANCHOR.n} en ${oosMonths.toFixed(1)} meses)`);
  console.log(`  Gate S2:       ${avgGate.toFixed(1)} señales/mes (${GATE.n} en ${oosMonths.toFixed(1)} meses)`);
  console.log(`  Reducción:     ${((1 - GATE.n/S1_ANCHOR.n)*100).toFixed(1)}% de señales filtradas`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' RACHAS — distribución de SL consecutivos');
  console.log('══════════════════════════════════════════════════════════════');
  console.log('  S1 + anchor:');
  console.log(`    Max racha SL:  ${calcMaxStreak(allOutcomesS1, 'SL')}`);
  console.log(`    Avg racha SL:  ${avgStreak(allOutcomesS1, 'SL').toFixed(1)}`);
  console.log(`    Max racha TP:  ${calcMaxStreak(allOutcomesS1, 'TP')}`);
  console.log('  Gate S2:');
  console.log(`    Max racha SL:  ${calcMaxStreak(allOutcomesGate, 'SL')}`);
  console.log(`    Avg racha SL:  ${avgStreak(allOutcomesGate, 'SL').toFixed(1)}`);
  console.log(`    Max racha TP:  ${calcMaxStreak(allOutcomesGate, 'TP')}`);

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' FRECUENCIA MENSUAL — evolución (gate S2)');
  console.log('══════════════════════════════════════════════════════════════');
  const months = Object.keys(monthGate).sort();
  for (const mk of months) {
    const g = monthGate[mk];
    const s = monthS1[mk] ?? nc();
    console.log(`  ${mk}  gate: ${String(g.n).padStart(3)} trades  WR: ${g.n>=5?(g.win/g.n*100).toFixed(0)+'%':'--'}    anchor: ${String(s.n).padStart(3)} trades`);
  }

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log(' POR SÍMBOLO — gate S2 (rpr<30 AND rsiDiv<-5)');
  console.log('══════════════════════════════════════════════════════════════');
  const symsorted = SYMBOLS.slice().sort((a, b) => {
    const wa = symGate[a]?.n >= 5 ? wr(symGate[a]) : 0;
    const wb = symGate[b]?.n >= 5 ? wr(symGate[b]) : 0;
    return wb - wa;
  });
  for (const sym of symsorted) {
    const c = symGate[sym] ?? nc();
    if (c.n === 0) continue;
    const label = sym.replace('USDT','').padEnd(8);
    console.log(`  ${label}  ${fmt(c)}`);
  }
}

main().catch(console.error);
