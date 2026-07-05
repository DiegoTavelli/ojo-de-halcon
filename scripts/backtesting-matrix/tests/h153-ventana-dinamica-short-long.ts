/**
 * h153 — Ventana dinámica SHORT/LONG por hora
 *
 * MESA-CIENTIFICA-S1S2 — Etapa F
 *
 * HIPÓTESIS:
 *   Dentro de una ventana S1 válida (regime≥3 + consec=2), el sistema opera
 *   en dos modos hora a hora según el estado del S2:
 *
 *   MODO SHORT: S2 SHORT-favorable (B AND C activos para SHORT)
 *     → aceptar señales SHORT del FS 15m
 *
 *   MODO LONG: S2 no SHORT-favorable (B o C caídos para SHORT)
 *     → liberar el ancla 15m para operar LONG
 *
 * OBJETIVO:
 *   1. Cuantificar qué % del tiempo la ventana está en modo SHORT vs LONG
 *   2. Capturar resultados brutos de LONG en modo "libre" (sin gate S2 LONG)
 *   3. Incluir EMA Z-score y RSI zone como features adicionales para análisis
 *   4. Ver si el modo LONG captura algo útil o es ruido puro
 *
 * INSTRUMENTOS:
 *   SHORT gate (activa modo SHORT): B=voteShort(rpr<30) AND C=voteShort(div<-5)
 *   LONG libre: cualquier FS LONG que dispare cuando no está en modo SHORT
 *   Features capturados: rpr, rsi_div, mrmContra, rsi_zone_1h, ema_zscore, h_in_window
 *
 * MÉTRICAS:
 *   - N total, N por símbolo
 *   - N horas en modo SHORT vs LONG
 *   - WR SHORT (con gate B+C), WR LONG (libre, sin gate adicional)
 *   - Distribución LONG por bucket de features
 *   - % ventana 4h ocupada por modo SHORT vs LONG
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
import { calcRpr1h, voteShort as rprVoteShort, rprBucket } from '../presets/s2/rpr-1h';
import { calcRsiDiv, voteShort as divVoteShort }            from '../presets/s2/rsidiv-1h';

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

// Resultados globales
const res = {
  SHORT: {
    total:         nc(),
    bySymbol:      {} as Record<string, Cell>,
    byHourInWin:   [nc(), nc(), nc(), nc()] as Cell[], // h=0,1,2,3
    byRprBucket:   {} as Record<string, Cell>,
  },
  LONG: {
    total:         nc(),
    bySymbol:      {} as Record<string, Cell>,
    byHourInWin:   [nc(), nc(), nc(), nc()] as Cell[],
    byRprBucket:   {} as Record<string, Cell>,
    byDivBucket:   {} as Record<string, Cell>,
    byMrmContra:   {} as Record<string, Cell>,  // 0,1,2,3+
  },
};

// Conteo de horas por modo (para % ventana)
let hoursInShortMode = 0;
let hoursInLongMode  = 0;

// Conjunto de (symbol+floor4h+hourInWindow) procesados para contar horas únicas
const seenHours = new Set<string>();

// ── Por símbolo ───────────────────────────────────────────────────────────────

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c4h.length || !c1h.length || !c15m.length) return;

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);
  let busyUntil = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    if (!sig.anchorFired)  continue;
    if (sig.ts < busyUntil) continue;

    const dir  = sig.dir as 'SHORT' | 'LONG';
    const ctx4 = (sig as any).ctx4h as BarContext4h | undefined;
    const ctx1 = (sig as any).ctx1h as BarContext1h | undefined;
    if (!ctx4 || isNaN(ctx4.macdHist) || isNaN(ctx4.rsi)) continue;
    if (!ctx1 || isNaN(ctx1.rsi)) continue;

    // S1: solo aceptar cuando el contexto 4h es SHORT-válido (regime y consec simétricos)
    const regime = calcRegimeScore(ctx4, 'SHORT');
    const consec = calcConsec4h(map4h, ctx4);
    if (regime < 3 || consec !== 2) continue;

    // ── Calcular features S2 ──────────────────────────────────────────────────
    const rpr    = calcRpr1h(map1h, ctx1);
    const rsidiv = calcRsiDiv(ctx1.rsi, ctx4.rsi);
    const mrmOpp = calcMrm(map4h, ctx4, 'LONG'); // contrario a SHORT = precio vino de arriba

    // Gate SHORT: B AND C activos para SHORT
    const gateB_short = rprVoteShort(rpr, 30) === true;   // rpr < 30
    const gateC_short = divVoteShort(rsidiv, 5) === true; // div < -5
    const isShortMode = gateB_short && gateC_short;

    // Hora dentro de la ventana 4h (0=primera, 1=segunda, 2=tercera, 3=cuarta)
    const floor4h    = Math.floor(sig.ts / SLOT_4H) * SLOT_4H;
    const floor1h    = Math.floor(sig.ts / SLOT_1H) * SLOT_1H;
    const hInWindow  = Math.min(3, Math.floor((floor1h - floor4h) / SLOT_1H));

    // Registrar modo de esta hora (una vez por hora por símbolo)
    const hourKey = `${symbol}:${floor4h}:${hInWindow}`;
    if (!seenHours.has(hourKey)) {
      seenHours.add(hourKey);
      if (isShortMode) hoursInShortMode++;
      else             hoursInLongMode++;
    }

    // Filtrar por modo: SHORT acepta solo SHORT signals, LONG acepta solo LONG signals
    if (isShortMode  && dir !== 'SHORT') continue;
    if (!isShortMode && dir !== 'LONG')  continue;

    // ── Simular ───────────────────────────────────────────────────────────────
    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;
    busyUntil = wf.exitTs ?? 0;

    const o = wf.outcome;

    if (isShortMode) {
      // ── Modo SHORT ────────────────────────────────────────────────────────
      hit(res.SHORT.total, o);
      if (!res.SHORT.bySymbol[symbol]) res.SHORT.bySymbol[symbol] = nc();
      hit(res.SHORT.bySymbol[symbol], o);
      hit(res.SHORT.byHourInWin[hInWindow], o);
      const rb = rprBucket(rpr.rpr20) ?? 'n/a';
      if (!res.SHORT.byRprBucket[rb]) res.SHORT.byRprBucket[rb] = nc();
      hit(res.SHORT.byRprBucket[rb], o);

    } else {
      // ── Modo LONG (ventana libre) ─────────────────────────────────────────
      hit(res.LONG.total, o);
      if (!res.LONG.bySymbol[symbol]) res.LONG.bySymbol[symbol] = nc();
      hit(res.LONG.bySymbol[symbol], o);
      hit(res.LONG.byHourInWin[hInWindow], o);

      // Distribución por RPR bucket
      const rb = rprBucket(rpr.rpr20) ?? 'n/a';
      if (!res.LONG.byRprBucket[rb]) res.LONG.byRprBucket[rb] = nc();
      hit(res.LONG.byRprBucket[rb], o);

      // Distribución por div bucket
      const div = rsidiv.div;
      const db = div < -8  ? '4H_DOMINA_FUERTE'
               : div < -3  ? '4H_DOMINA'
               : div <= 3  ? 'ALINEADO'
               : div <= 8  ? '1H_LIDERA'
               :              '1H_LIDERA_FUERTE';
      if (!res.LONG.byDivBucket[db]) res.LONG.byDivBucket[db] = nc();
      hit(res.LONG.byDivBucket[db], o);

      // Distribución por mrmContra (precio vino de abajo = contrario a LONG)
      const mrmShortContra = calcMrm(map4h, ctx4, 'SHORT');
      const mrmV = Math.min(3, mrmShortContra.valid ? mrmShortContra.vote : 0);
      const mk = `mrm≥${mrmV}`;
      if (!res.LONG.byMrmContra[mk]) res.LONG.byMrmContra[mk] = nc();
      hit(res.LONG.byMrmContra[mk], o);
    }
  }

  console.log(`  ${symbol} completado`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h153 — Ventana dinámica SHORT/LONG');
  console.log(`OOS: ${new Date(OOS_FROM).toISOString().slice(0,10)} → ${new Date(TO).toISOString().slice(0,10)}`);
  console.log(`Símbolos: ${SYMBOLS.join(', ')}\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`Procesando ${sym}...`);
    await runSymbol(sym);
  }

  const totalHours = hoursInShortMode + hoursInLongMode;
  const pctShort   = totalHours > 0 ? (hoursInShortMode / totalHours * 100).toFixed(1) : '0';
  const pctLong    = totalHours > 0 ? (hoursInLongMode  / totalHours * 100).toFixed(1) : '0';

  console.log('\n══════════════════════════════════════════════════════');
  console.log(' DISTRIBUCIÓN DE TIEMPO EN VENTANA');
  console.log('══════════════════════════════════════════════════════');
  console.log(`Horas en modo SHORT (B+C activos): ${hoursInShortMode}  (${pctShort}%)`);
  console.log(`Horas en modo LONG  (ventana libre): ${hoursInLongMode}  (${pctLong}%)`);
  console.log(`Total horas analizadas: ${totalHours}`);

  console.log('\n══════════════════════════════════════════════════════');
  console.log(' RESULTADOS SHORT — modo gate B+C (rpr<30 AND div<-5)');
  console.log('══════════════════════════════════════════════════════');
  console.log(`Total SHORT:  ${fmt(res.SHORT.total)}`);
  console.log('\nPor símbolo:');
  for (const sym of SYMBOLS) {
    const c = res.SHORT.bySymbol[sym] ?? nc();
    console.log(`  ${sym.padEnd(10)} ${fmt(c)}`);
  }
  console.log('\nPor hora en ventana 4h:');
  for (let h = 0; h < 4; h++) {
    console.log(`  h${h}: ${fmt(res.SHORT.byHourInWin[h])}`);
  }
  console.log('\nPor RPR bucket:');
  for (const [k, c] of Object.entries(res.SHORT.byRprBucket).sort((a,b) => b[1].n - a[1].n)) {
    console.log(`  ${k.padEnd(10)} ${fmt(c)}`);
  }

  console.log('\n══════════════════════════════════════════════════════');
  console.log(' RESULTADOS LONG — modo libre (S2 SHORT no activo)');
  console.log('══════════════════════════════════════════════════════');
  console.log(`Total LONG:   ${fmt(res.LONG.total)}`);
  console.log('\nPor símbolo:');
  for (const sym of SYMBOLS) {
    const c = res.LONG.bySymbol[sym] ?? nc();
    console.log(`  ${sym.padEnd(10)} ${fmt(c)}`);
  }
  console.log('\nPor hora en ventana 4h:');
  for (let h = 0; h < 4; h++) {
    console.log(`  h${h}: ${fmt(res.LONG.byHourInWin[h])}`);
  }
  console.log('\nPor RPR bucket (distribución del RSI 1h cuando LONG libre):');
  const rprOrder = ['FLOOR','LOW','MID','HIGH','CEILING'];
  for (const k of rprOrder) {
    const c = res.LONG.byRprBucket[k];
    if (c) console.log(`  ${k.padEnd(10)} ${fmt(c)}`);
  }
  console.log('\nPor RSI div bucket (relación 1h vs 4h cuando LONG libre):');
  const divOrder = ['4H_DOMINA_FUERTE','4H_DOMINA','ALINEADO','1H_LIDERA','1H_LIDERA_FUERTE'];
  for (const k of divOrder) {
    const c = res.LONG.byDivBucket[k];
    if (c) console.log(`  ${k.padEnd(20)} ${c ? fmt(c) : '  (n<10)  N=   0'}`);
  }
  console.log('\nPor MRM contrario (precio vino de abajo):');
  for (const k of ['mrm≥0','mrm≥1','mrm≥2','mrm≥3']) {
    const c = res.LONG.byMrmContra[k];
    if (c) console.log(`  ${k.padEnd(10)} ${fmt(c)}`);
  }

  console.log('\n══════════════════════════════════════════════════════');
  console.log(' RESUMEN EJECUTIVO');
  console.log('══════════════════════════════════════════════════════');
  const ns = res.SHORT.total.n;
  const nl = res.LONG.total.n;
  console.log(`SHORT (gate B+C):  ${fmt(res.SHORT.total)}`);
  console.log(`LONG  (libre):     ${fmt(res.LONG.total)}`);
  console.log(`Ratio SHORT/LONG: ${ns}/${nl} trades`);
  console.log(`Tiempo SHORT/LONG: ${pctShort}% / ${pctLong}% de las horas analizadas`);
}

main().catch(console.error);
