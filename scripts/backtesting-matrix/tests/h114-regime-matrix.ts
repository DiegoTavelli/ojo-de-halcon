/**
 * tests/h114-regime-matrix.ts
 *
 * Rediseño de S2: en lugar de leer el contexto del breach de la ventana S2
 * (que puede ser 0-8h viejo), leemos el estado PRESENTE al momento de la señal S3.
 *
 * Fuente: ctx1hMap[alignTo1h(sig.ts)] — última vela 1h cerrada antes de la señal.
 *         ctx4hMap[alignTo4h(sig.ts)] — última vela 4h cerrada antes de la señal.
 *
 * Velas 1m: patrón correcto — fetch1mWindow(FROM, TO) una sola vez, array
 * completo por referencia a runTrigger (que filtra internamente por ventana).
 * Ver ARQUITECTURA-FRAMEWORK-1M.md — nunca cargar 1m en loop por señal.
 *
 * Dimensiones analizadas:
 *   TSI (4 estados): aboveZero × aboveSignal
 *   CI Régimen: LATERAL / GRIS_CLEAN / GRIS_NOISY / TRENDING
 *   MACD 4h: aboveZero × histSlope positivo/negativo
 *   S2 activo: boolean (ventana S2 como una dimensión más, no el eje central)
 *   Cruce TSI × CI
 *
 * Baseline: ETHUSDT 5217 trades WR=53.0% (OOS 53.2%)
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { evaluateM1A, evaluateCIMA } from '../framework/engine/gates';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';
import { buildS2Windows, findActiveS2Window } from '../framework/engine/s2-fs-1h';

const SYMBOL   = 'ETHUSDT';
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1); // dic 2024

// ── Helpers ───────────────────────────────────────────────────────────────────

function alignTo1h(ts: number): number { return Math.floor(ts / 3_600_000)  * 3_600_000;  }
function alignTo4h(ts: number): number { return Math.floor(ts / 14_400_000) * 14_400_000; }

interface Bucket {
  n: number; tp: number; sl: number; lock: number; sumPct: number;
  oosN: number; oosTP: number; oosSL: number; oosLOCK: number;
}
function nb(): Bucket { return { n:0, tp:0, sl:0, lock:0, sumPct:0, oosN:0, oosTP:0, oosSL:0, oosLOCK:0 }; }

function wr(b: Bucket): string {
  const c = b.tp + b.sl + b.lock;
  return c > 0 ? ((b.tp + b.lock) / c * 100).toFixed(1) : 'N/A';
}
function wrOos(b: Bucket): string {
  const c = b.oosTP + b.oosSL + b.oosLOCK;
  return c > 0 ? ((b.oosTP + b.oosLOCK) / c * 100).toFixed(1) : 'N/A';
}
function ev(b: Bucket): string {
  const c = b.tp + b.sl + b.lock;
  return c > 0 ? (b.sumPct / c).toFixed(3) : 'N/A';
}
function row(label: string, b: Bucket): string {
  return `  ${label.padEnd(38)} N=${String(b.n).padEnd(5)} WR=${wr(b).padStart(5)}%  OOS_WR=${wrOos(b).padStart(5)}%  EV=${ev(b)}%`;
}

function addToBucket(b: Bucket, outcome: string, pnlPct: number, isOos: boolean) {
  b.n++;
  if (outcome === 'TP')   { b.tp++;   if (isOos) { b.oosTP++;   b.oosN++; } }
  if (outcome === 'SL')   { b.sl++;   if (isOos) { b.oosSL++;   b.oosN++; } }
  if (outcome === 'LOCK') { b.lock++;  if (isOos) { b.oosLOCK++; b.oosN++; } }
  b.sumPct += pnlPct;
}

function tsiLabel(tsi: number, sig: number): string {
  const z = tsi > 0;
  const s = tsi > sig;
  if ( z &&  s) return 'BULL_STRONG';
  if ( z && !s) return 'BULL_FADING';
  if (!z && !s) return 'BEAR_STRONG';
  return 'BEAR_FADING';
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n[h114] Régimen presente al momento de señal S3 — ${SYMBOL}\n`);

  // Carga correcta: todo de una vez, array por referencia a runTrigger
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(SYMBOL, '4h', FROM, TO, true),
    fetchCandles(SYMBOL, '1h', FROM, TO, true),
    fetchCandles(SYMBOL, '15m', FROM, TO, true),
    fetch1mWindow(SYMBOL, FROM, TO),
  ]);

  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);

  const rsi1hArr = c1h.map(b => map1h.get(b.ts)?.rsi ?? NaN);
  const s2Windows = buildS2Windows(c1h, rsi1hArr, map1h);

  const signals = scanSignals(c15m, map4h, map1h);
  console.log(`Señales: ${signals.length} | S2 ventanas: ${s2Windows.filter(w => w.dir === 'SHORT').length} SHORT, ${s2Windows.filter(w => w.dir === 'LONG').length} LONG\n`);

  // Buckets
  const total     = nb();
  const byDir:    Record<string, Bucket> = { SHORT: nb(), LONG: nb() };
  const byTsi:    Record<string, Bucket> = {};
  const byCi:     Record<string, Bucket> = {};
  const byMacd4h: Record<string, Bucket> = {};
  const byS2:     Record<string, Bucket> = { S2_ACTIVE: nb(), S2_NONE: nb() };
  const byTsiCi:  Record<string, Bucket> = {};

  let busyUntil = 0;
  let processed = 0;

  for (const sig of signals) {
    if (!evaluateM1A(sig).gate && !evaluateCIMA(sig).gate) continue;
    if (sig.ts < busyUntil) continue;

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;

    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;

    const isOos   = sig.ts >= OOS_FROM;
    const outcome = wf.outcome;
    const slPct   = Math.abs(tr.slPrice - tr.fillPrice) / tr.fillPrice * 100;
    const tpPct   = Math.abs(tr.tpPrice - tr.fillPrice) / tr.fillPrice * 100;
    const pnlPct  = outcome === 'TP' ? tpPct
                  : outcome === 'LOCK' ? tpPct * DEFAULT_SIM_PARAMS.lockFloorFrac
                  : -slPct;

    // Contexto PRESENTE — última vela cerrada al momento de la señal
    const ctx1h = map1h.get(alignTo1h(sig.ts));
    const ctx4h = map4h.get(alignTo4h(sig.ts));

    addToBucket(total, outcome, pnlPct, isOos);
    addToBucket(byDir[sig.dir], outcome, pnlPct, isOos);

    // TSI 1h
    if (ctx1h && !isNaN(ctx1h.tsi) && !isNaN(ctx1h.tsiSignal)) {
      const k = tsiLabel(ctx1h.tsi, ctx1h.tsiSignal);
      if (!byTsi[k]) byTsi[k] = nb();
      addToBucket(byTsi[k], outcome, pnlPct, isOos);
    }

    // CI régimen 1h
    if (ctx1h) {
      const k = ctx1h.ciRegime ?? 'TRENDING';
      if (!byCi[k]) byCi[k] = nb();
      addToBucket(byCi[k], outcome, pnlPct, isOos);
    }

    // MACD 4h
    if (ctx4h && !isNaN(ctx4h.macdHist)) {
      const k = `${ctx4h.macdHist > 0 ? 'ABOVE0' : 'BELOW0'}_${ctx4h.macdHistSlope > 0 ? 'UP' : 'DOWN'}`;
      if (!byMacd4h[k]) byMacd4h[k] = nb();
      addToBucket(byMacd4h[k], outcome, pnlPct, isOos);
    }

    // S2 ventana activa
    const s2k = findActiveS2Window(s2Windows, sig.ts, sig.dir) ? 'S2_ACTIVE' : 'S2_NONE';
    addToBucket(byS2[s2k], outcome, pnlPct, isOos);

    // TSI × CI
    if (ctx1h && !isNaN(ctx1h.tsi) && !isNaN(ctx1h.tsiSignal)) {
      const k = `${tsiLabel(ctx1h.tsi, ctx1h.tsiSignal)} × ${ctx1h.ciRegime ?? 'TRENDING'}`;
      if (!byTsiCi[k]) byTsiCi[k] = nb();
      addToBucket(byTsiCi[k], outcome, pnlPct, isOos);
    }

    processed++;
    if (processed % 500 === 0) process.stdout.write(`  ... ${processed}\n`);
  }

  // ── Reporte ───────────────────────────────────────────────────────────────
  const SEP = '═'.repeat(80);
  console.log(`\n${SEP}`);
  console.log(' h114 — Régimen presente al momento de señal S3');
  console.log(SEP);
  console.log(row('BASELINE (todos)', total));

  console.log('\n── Por dirección ────────────────────────────────────────────────');
  for (const [k, b] of Object.entries(byDir))
    if (b.n > 0) console.log(row(k, b));

  console.log('\n── TSI estado 1h (vela cerrada más reciente) ───────────────────');
  console.log('  BULL_STRONG: TSI>0 y TSI>señal   BULL_FADING: TSI>0 y TSI<señal');
  console.log('  BEAR_STRONG: TSI<0 y TSI<señal   BEAR_FADING: TSI<0 y TSI>señal');
  for (const [k, b] of Object.entries(byTsi).sort((a,b) => b[1].n - a[1].n))
    if (b.n >= 20) console.log(row(k, b));

  console.log('\n── CI Régimen 1h (vela cerrada más reciente) ───────────────────');
  for (const [k, b] of Object.entries(byCi).sort((a,b) => b[1].n - a[1].n))
    if (b.n >= 20) console.log(row(k, b));

  console.log('\n── MACD histograma 4h (vela cerrada más reciente) ──────────────');
  console.log('  ABOVE0/BELOW0 = posición vs cero | UP/DOWN = pendiente histograma');
  for (const [k, b] of Object.entries(byMacd4h).sort((a,b) => b[1].n - a[1].n))
    if (b.n >= 20) console.log(row(k, b));

  console.log('\n── S2 ventana activa en el momento de señal ────────────────────');
  for (const [k, b] of Object.entries(byS2))
    if (b.n >= 20) console.log(row(k, b));

  console.log('\n── TSI × CI (cruce, N≥50) ──────────────────────────────────────');
  for (const [k, b] of Object.entries(byTsiCi).sort((a,b) => b[1].n - a[1].n))
    if (b.n >= 50) console.log(row(k, b));

  console.log(`\n${SEP}\n`);
}

main().catch(console.error);
