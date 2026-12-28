/**
 * h154 — Instrumentos LONG: exploración independiente
 *
 * MESA-CIENTIFICA-S1S2 — Etapa G
 *
 * METODOLOGÍA:
 *   Testear cada instrumento de forma INDEPENDIENTE sobre el mismo baseline S1 LONG.
 *   No combinar. El objetivo es el mapa de discriminación individual primero.
 *   Las combinaciones, si las hay, vienen en experimentos posteriores.
 *
 * ESTRUCTURA DE RESULTADOS:
 *   T0: Baseline — S1 LONG solo (regime≥3 LONG, sin filtro adicional)
 *   T1: Baseline + consec=2 LONG (impulso recién confirmado)
 *   T2: T1 + S2 FS 1h activa (ventana Failure Swing 1h LONG en curso)
 *   T3: T1 + shape=HIGH (W_BOTTOM o ASCENDING_VALLEYS en los pivotes 1h)
 *   T4: T1 + mrmContra LONG ≥2 (precio vino de abajo — instrumento validado en h152)
 *   T5: T1 + rsiZone 1h = EXTREME_OS o OS_APPROACH (RSI 1h en zona baja)
 *   T6: T1 + tsiAboveSignal=true (TSI 1h cruzó por encima del signal)
 *   T7: T1 + rsiSlope1h positivo (RSI 1h subiendo en últimas 4 barras)
 *   T8: T1 + h0 en ventana 4h (primera hora del bloque 4h)
 *
 *   Distribuciones (sin filtrar — solo observar patrón):
 *   D1: WR por shape type del RSI 1h
 *   D2: WR por rsiZone 1h
 *   D3: WR por tsiAboveSignal
 *   D4: WR por hora en ventana 4h (h0/h1/h2/h3)
 *   D5: WR por mrmContra LONG (0/1/2/3+)
 *
 * NOTA sobre consec=2 en LONG:
 *   Al igual que en SHORT, consec=2 significa que el impulso 4h cambió a BULL
 *   hace exactamente 1 barra. Es el "primer bar de confirmación" — fresco pero
 *   con al menos una vela de evidencia. Consec>2 = régimen viejo, menos señal.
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
import { buildS2Windows, findActiveS2Window } from '../framework/engine/s2-fs-1h';
import { calcWilderRsi }       from '../framework/indicators/index';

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

// Filtros independientes — cada uno aplicado SOLO sobre T1 (baseline + consec=2)
const T: Record<string, Cell> = {
  T0_baseline:     nc(),  // regime≥3 LONG, sin consec
  T1_consec2:      nc(),  // + consec=2
  T2_s2fs1h:       nc(),  // + ventana FS 1h activa
  T3_shapeHIGH:    nc(),  // + shape HIGH (W_BOTTOM o ASCENDING_VALLEYS)
  T3_shapeMED:     nc(),  // + shape MEDIUM (V_BOTTOM o UNDEFINED drop≥15)
  T4_mrmContra2:   nc(),  // + mrmContra LONG ≥2
  T5_rsiZoneOS:    nc(),  // + rsiZone=EXTREME_OS o OS_APPROACH
  T6_tsiAbove:     nc(),  // + tsiAboveSignal=true
  T7_rsiSlopePos:  nc(),  // + rsi1h subiendo (ctx1.rsi > ctx1h_prev4.rsi)
  T8_h0:           nc(),  // + primera hora de la ventana 4h
};

// Distribuciones sin filtro adicional — sobre T1 base
const D: Record<string, Record<string, Cell>> = {
  D1_shape:    {},  // por shape type
  D2_rsiZone:  {},  // por rsiZone 1h
  D3_tsi:      { 'tsi_above': nc(), 'tsi_below': nc() },
  D4_hInWin:   { h0: nc(), h1: nc(), h2: nc(), h3: nc() },
  D5_mrm:      { 'mrm0': nc(), 'mrm1': nc(), 'mrm2': nc(), 'mrm3+': nc() },
};

function dHit(dist: Record<string, Cell>, key: string, o: string) {
  if (!dist[key]) dist[key] = nc();
  hit(dist[key], o);
}

// Por símbolo (sobre T1)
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

  const map4h  = build4hContextMap(c4h);
  const map1h  = build1hContextMap(c1h);

  // RSI 1h como array (alineado con c1h por índice) — requerido por buildS2Windows
  const closes1h  = c1h.map(b => b.c);
  const rsi1hArr  = calcWilderRsi(closes1h, 14);

  // Barras 1h con ts en ms (buildS2Windows espera ms para que coincida con signalTs)
  const bars1h_ms = c1h.map(b => ({ ts: b.ts * 1000, o: b.o, h: b.h, l: b.l, c: b.c }));

  // Construir ventanas S2 FS 1h (ambas direcciones — usaremos solo LONG)
  const s2Windows = buildS2Windows(bars1h_ms, rsi1hArr, map1h);

  const signals = scanSignals(c15m, map4h, map1h);
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (!sig.anchorFired)  continue;
    if (sig.ts < busyUntil) continue;
    if (sig.dir !== 'LONG') continue;  // solo LONG en este test

    const ctx4 = (sig as any).ctx4h as BarContext4h | undefined;
    const ctx1 = (sig as any).ctx1h as BarContext1h | undefined;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi)) continue;

    // S1 baseline LONG
    const regime = calcRegimeScore(ctx4, 'LONG');
    if (regime < 3) continue;

    // Simular siempre para tener outcome
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o = wf.outcome;

    // T0 — baseline (regime≥3, sin consec)
    hit(T.T0_baseline, o);

    // Consec=2
    const consec = calcConsec4h(map4h, ctx4);
    if (consec !== 2) continue;  // a partir de aquí, todos los tests aplican sobre consec=2

    hit(T.T1_consec2, o);

    if (!bySymbol[symbol]) bySymbol[symbol] = nc();
    hit(bySymbol[symbol], o);

    // Hora en ventana 4h
    const floor4h   = Math.floor(sig.ts / SLOT_4H) * SLOT_4H;
    const floor1h   = Math.floor(sig.ts / SLOT_1H) * SLOT_1H;
    const hInWindow = Math.min(3, Math.floor((floor1h - floor4h) / SLOT_1H));

    // mrmContra LONG (precio vino de abajo — contrario a LONG = MRM SHORT)
    const mrmShort = calcMrm(map4h, ctx4, 'SHORT');
    const mrmV     = mrmShort.valid ? mrmShort.vote : 0;

    // RSI slope: rsi[now] vs rsi[4 barras atrás en 1h]
    const ctx1h_4ago = map1h.get(ctx1.ts - 4 * SLOT_1H);
    const rsiSlopePos = ctx1h_4ago ? ctx1.rsi > ctx1h_4ago.rsi : false;

    // Ventana S2 FS 1h activa
    const s2Win = findActiveS2Window(s2Windows, sig.ts, 'LONG');

    // ── Filtros independientes (cada uno solo sobre T1) ────────────────────────

    // T2: FS 1h activa
    if (s2Win) hit(T.T2_s2fs1h, o);

    // T3: shape quality
    if (s2Win && s2Win.shapeQuality === 'HIGH')   hit(T.T3_shapeHIGH, o);
    if (s2Win && s2Win.shapeQuality === 'MEDIUM') hit(T.T3_shapeMED,  o);

    // T4: mrmContra LONG ≥2
    if (mrmV >= 2) hit(T.T4_mrmContra2, o);

    // T5: RSI 1h en zona OS
    const zoneOS = ctx1.rsiZone === 'EXTREME_OS' || ctx1.rsiZone === 'OS_APPROACH';
    if (zoneOS) hit(T.T5_rsiZoneOS, o);

    // T6: TSI above signal
    if (ctx1.tsiAboveSignal) hit(T.T6_tsiAbove, o);

    // T7: RSI slope positivo
    if (rsiSlopePos) hit(T.T7_rsiSlopePos, o);

    // T8: primera hora de la ventana 4h
    if (hInWindow === 0) hit(T.T8_h0, o);

    // ── Distribuciones (sobre todos los T1) ───────────────────────────────────

    const shapeName = s2Win ? s2Win.shape : 'NO_S2WIN';
    dHit(D.D1_shape,   shapeName, o);
    dHit(D.D2_rsiZone, ctx1.rsiZone ?? 'N/A', o);
    hit(ctx1.tsiAboveSignal ? D.D3_tsi['tsi_above'] : D.D3_tsi['tsi_below'], o);
    hit(D.D4_hInWin[`h${hInWindow}`], o);

    const mrmKey = mrmV >= 3 ? 'mrm3+' : `mrm${mrmV}`;
    hit(D.D5_mrm[mrmKey], o);
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h154 — Instrumentos LONG: exploración independiente');
  console.log(`OOS: ${new Date(OOS_FROM).toISOString().slice(0,10)} → ${new Date(TO).toISOString().slice(0,10)}`);
  console.log(`Símbolos: ${SYMBOLS.join(', ')}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' FILTROS INDEPENDIENTES SOBRE S1 LONG');
  console.log('══════════════════════════════════════════════════════════');
  console.log('(cada fila aplica UN filtro adicional sobre su base, sin combinar)');
  console.log();
  console.log(`T0  baseline  regime≥3 LONG:          ${fmt(T.T0_baseline)}`);
  console.log(`T1  + consec=2 (impulso fresco):      ${fmt(T.T1_consec2)}`);
  console.log(`────────── filtros independientes sobre T1 ──────────────`);
  console.log(`T2  + S2 FS 1h activa:                ${fmt(T.T2_s2fs1h)}`);
  console.log(`T3a + S2 shape=HIGH (W/ASCENDING):    ${fmt(T.T3_shapeHIGH)}`);
  console.log(`T3b + S2 shape=MEDIUM (V_BOTTOM/UND): ${fmt(T.T3_shapeMED)}`);
  console.log(`T4  + mrmContra LONG ≥2:              ${fmt(T.T4_mrmContra2)}`);
  console.log(`T5  + rsiZone=OS o OS_APPROACH:       ${fmt(T.T5_rsiZoneOS)}`);
  console.log(`T6  + tsiAboveSignal=true:            ${fmt(T.T6_tsiAbove)}`);
  console.log(`T7  + rsiSlope 1h positivo:           ${fmt(T.T7_rsiSlopePos)}`);
  console.log(`T8  + h0 en ventana 4h:               ${fmt(T.T8_h0)}`);

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' POR SÍMBOLO (base T1)');
  console.log('══════════════════════════════════════════════════════════');
  for (const sym of SYMBOLS) {
    console.log(`  ${sym.padEnd(10)} ${fmt(bySymbol[sym] ?? nc())}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' D1 — WR por shape RSI 1h (base T1)');
  console.log('══════════════════════════════════════════════════════════');
  const shapeOrder = ['W_BOTTOM','ASCENDING_VALLEYS','V_BOTTOM','UNDEFINED','M_TOP','DESCENDING_PEAKS','FAILURE_SWING','NO_S2WIN'];
  for (const k of shapeOrder) {
    const c = D.D1_shape[k];
    if (c && c.n > 0) console.log(`  ${k.padEnd(22)} ${fmt(c)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' D2 — WR por RSI zone 1h (base T1)');
  console.log('══════════════════════════════════════════════════════════');
  const zoneOrder = ['EXTREME_OS','OS_APPROACH','NEUTRAL','OB_APPROACH','EXTREME_OB','PLATEAU_OS','PLATEAU_OB'];
  for (const k of zoneOrder) {
    const c = D.D2_rsiZone[k];
    if (c && c.n > 0) console.log(`  ${k.padEnd(14)} ${fmt(c)}`);
  }

  console.log('\n══════════════════════════════════════════════════════════');
  console.log(' D3 — TSI  |  D4 — Hora en ventana  |  D5 — MRM contra');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`  tsi_above:   ${fmt(D.D3_tsi['tsi_above'])}   tsi_below:   ${fmt(D.D3_tsi['tsi_below'])}`);
  console.log();
  for (const h of ['h0','h1','h2','h3']) {
    console.log(`  ${h}: ${fmt(D.D4_hInWin[h])}`);
  }
  console.log();
  for (const k of ['mrm0','mrm1','mrm2','mrm3+']) {
    console.log(`  ${k.padEnd(8)} ${fmt(D.D5_mrm[k])}`);
  }
}

main().catch(console.error);
