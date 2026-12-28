/**
 * h161 — SHORT consolidado: S1 + S2 (rpr<30 AND rsiDiv<-5) en 15 símbolos
 *
 * MESA-CIENTIFICA-S1S2 — Etapa I
 *
 * FICHA PRE-PRUEBA (INTEGRIDAD-DATOS.md):
 *   Variables:
 *     S1  sig.ctx4h           → vela 4h cerrada ✓ (EMA, MACD, RSI)
 *     S1  consec4h = 2        → historial cerrado ✓
 *     S2  rpr<30              → última 1h cerrada ✓
 *     S2  rsiDiv<-5           → última 1h cerrada ✓
 *     15m anchorFired         → vela 15m cerrada ✓
 *     1m  sim-1m              → post-fill ✓
 *
 * PREGUNTA:
 *   El gate SHORT (rpr<30 AND rsiDiv<-5) fue validado en 5 símbolos → 68.6% N=86.
 *   ¿Mantiene WR al expandir a 15 símbolos?
 *   ¿Qué símbolos contribuyen y cuáles no?
 *
 * S1 SHORT — 5 condiciones (EMA + MACD + RSI):
 *   c1: ema4hDistPct < 0   (precio bajo la EMA 4h)
 *   c2: ema4hSlope   < 0   (EMA 4h bajando)
 *   c3: macdHist     < 0   (MACD negativo)
 *   c4: macdHistSlope < 0  (MACD acelerando a la baja)
 *   c5: rsi > 35           (no sobrevendido extremo)
 *   → regime_score = suma de condiciones verdaderas
 *   → gate: regime_score ≥ 3 + consec = 2
 *
 * TAMBIÉN REPORTA:
 *   - Gradiente regime_score: ≥2, ≥3, ≥4, =5
 *   - Gate solo rpr<30 (sin rsiDiv)
 *   - Gate solo rsiDiv<-5 (sin rpr)
 *   - Gate combinado AND (el validado)
 *   - Por símbolo con detalle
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

// Universo IC Matrix — 48 símbolos validados en ic-matrix.config.ts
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
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

// ── S1 SHORT helpers ──────────────────────────────────────────────────────────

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

// Baseline y gates
const BASE         = nc();
const RPR_ONLY     = nc();  // rpr<30 solo
const DIV_ONLY     = nc();  // rsiDiv<-5 solo
const GATE         = nc();  // rpr<30 AND rsiDiv<-5 ← el validado
// Gradiente regime
const REG2         = nc();  // regime≥2 + consec=2 + gate
const REG3         = nc();  // regime≥3 + consec=2 + gate  ← config actual
const REG4         = nc();  // regime≥4 + consec=2 + gate
const REG5         = nc();  // regime=5  + consec=2 + gate

const bySym: Record<string, { gate: Cell; rpr: Cell; div: Cell }> = {};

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

  bySym[symbol] = { gate: nc(), rpr: nc(), div: nc() };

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

    const score = calcRegimeScore(ctx4);
    if (score < 3)                        continue;
    if (calcConsec4h(map4h, ctx4) !== 2)  continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o = wf.outcome;

    // S2 gates
    const rpr  = calcRpr1h(map1h, ctx1);
    const div  = calcRsiDiv(ctx1.rsi, ctx4.rsi);
    const rprV = rpr.valid && rpr.rpr20 !== null ? rpr.rpr20 : null;
    const divV = div.valid ? div.div : null;

    const isRpr = rprV !== null && rprV < 30;
    const isDiv = divV !== null && divV < -5;

    hit(BASE, o);

    if (isRpr) hit(RPR_ONLY, o);
    if (isDiv) hit(DIV_ONLY, o);

    if (isRpr && isDiv) {
      hit(GATE, o);
      hit(bySym[symbol].gate, o);
      // gradiente regime
      if (score >= 2) hit(REG2, o);
      if (score >= 3) hit(REG3, o);
      if (score >= 4) hit(REG4, o);
      if (score >= 5) hit(REG5, o);
    }
    if (isRpr) hit(bySym[symbol].rpr, o);
    if (isDiv) hit(bySym[symbol].div, o);
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h161 — SHORT consolidado: S1 + S2 en 15 símbolos');
  console.log(`OOS: ${new Date(OOS_FROM).toISOString().slice(0,10)} → ${new Date(TO).toISOString().slice(0,10)}`);
  console.log(`Símbolos: ${SYMBOLS.join(', ')}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' BASELINE — S1 SHORT (regime≥3 + consec=2)');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  ${fmt(BASE)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Gates S2 individuales');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  rpr<30 solo          ${fmt(RPR_ONLY)}`);
  console.log(`  rsiDiv<-5 solo       ${fmt(DIV_ONLY)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Gate combinado: rpr<30 AND rsiDiv<-5');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  regime≥2 + gate      ${fmt(REG2)}`);
  console.log(`  regime≥3 + gate      ${fmt(REG3)}   ← config validada`);
  console.log(`  regime≥4 + gate      ${fmt(REG4)}`);
  console.log(`  regime=5  + gate     ${fmt(REG5)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Por símbolo — gate combinado / rpr<30 / rsiDiv<-5');
  console.log('══════════════════════════════════════════════════════════');
  for (const sym of SYMBOLS) {
    const s = bySym[sym];
    if (!s) { console.log(`  ${sym.padEnd(10)} sin datos`); continue; }
    const g = s.gate.n === 0 ? 'sin señales' : fmt(s.gate);
    const r = s.rpr.n  === 0 ? '—' : fmt(s.rpr).trim();
    const d = s.div.n  === 0 ? '—' : fmt(s.div).trim();
    console.log(`  ${sym.padEnd(10)} GATE: ${g}`);
    console.log(`             rpr<30: ${r}`);
    console.log(`             div<-5: ${d}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' Referencia validada (h152, 5 syms):  68.6%  N=86');
  console.log('══════════════════════════════════════════════════════════');
}

main().catch(console.error);
