/**
 * h145 — Variables multi-barra 4h: fase del histograma MACD
 *
 * MESA-CIENTIFICA-S1S2.md — Experimento 2
 *
 * Pregunta: ¿capturar la SECUENCIA de barras 4h (no solo el estado de una barra)
 * mejora la discriminación del WR para SHORT y LONG?
 *
 * Variables capturadas (todas calculadas desde map4h, sin lookforward):
 *   histAccel    — segunda derivada del histograma MACD (acelerando vs desacelerando)
 *   consecImpulse — barras consecutivas en el mismo estado Impulse
 *   zeroCrossAge  — barras desde que el hist cruzó el cero (frescura de la señal)
 *   histMagRatio  — magnitud del hist actual vs promedio de últimas 5 barras
 *   distVelocity  — cambio en ema4hDistPct (gap EMA creciendo vs convergiendo)
 *
 * Filtro: anchorFired === true (idéntico a h144)
 * Sin umbrales — rejilla comparativa SHORT vs LONG en cada bucket
 *
 * Símbolos: SOL, ETH, BTC, ADA, XRP | OOS: 2024-12-01 → hoy
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { fetch1mWindow }       from '../framework/data/fetcher-1m';
import { build4hContextMap, build1hContextMap, BarContext4h } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';
import { runTrigger, walkForward1m, DEFAULT_SIM_PARAMS } from '../framework/engine/sim-1m';

const SYMBOLS  = ['SOLUSDT','ETHUSDT','BTCUSDT','ADAUSDT','XRPUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const SLOT_4H  = 4 * 60 * 60 * 1000;

// ── Lookup multi-barra ────────────────────────────────────────────────────────

function prevCtx(map4h: Map<number, BarContext4h>, ts: number, barsBack: number): BarContext4h | undefined {
  return map4h.get(ts - barsBack * SLOT_4H);
}

/**
 * histAccel: segunda derivada del histograma MACD.
 * Si acelera hacia SHORT (más negativo): negativo = Fase 1 (momentum bajista ganando)
 * Si desacelera (menos negativo / sube):  positivo = Fase 3 (momentum bajista perdiendo)
 * Cálculo: slope[i] - slope[i-1] = (hist[i]-hist[i-1]) - (hist[i-1]-hist[i-2])
 * Equivalente: ctx.macdHistSlope - prev1.macdHistSlope
 */
function calcHistAccel(ctx: BarContext4h, prev1: BarContext4h | undefined): number | null {
  if (!prev1) return null;
  return ctx.macdHistSlope - prev1.macdHistSlope;
}

/**
 * consecImpulse: cuántas barras consecutivas (incluyendo la actual) tienen
 * el mismo estado Impulse (BULL/NEUTRAL/BEAR) que ctx.
 * Max lookback: 6 barras.
 */
function calcConsecImpulse(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  const state = ctx.s1;
  let count = 1;
  for (let back = 1; back <= 6; back++) {
    const prev = prevCtx(map4h, ctx.ts, back);
    if (!prev || prev.s1 !== state) break;
    count++;
  }
  return count;
}

/**
 * zeroCrossAge: cuántas barras hace que el histograma cruzó el cero.
 * 0 = esta barra es el cruce (o es el primero que vemos).
 * 1 = cruzó hace 1 barra, lleva 1 barra del mismo lado.
 * Max lookback: 8 barras (si no encontramos cruce = 8+).
 */
function calcZeroCrossAge(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number {
  const currentSign = Math.sign(ctx.macdHist);
  for (let back = 1; back <= 8; back++) {
    const prev = prevCtx(map4h, ctx.ts, back);
    if (!prev) return back;
    if (Math.sign(prev.macdHist) !== currentSign) return back;
  }
  return 9; // 9+ barras sin cruzar = señal muy madura o establecida
}

/**
 * histMagRatio: magnitud del hist actual vs promedio de últimas 5 barras.
 * > 1 = barra actual más grande que el promedio (momentum en expansión)
 * < 1 = barra actual más chica que el promedio (momentum en contracción)
 */
function calcHistMagRatio(map4h: Map<number, BarContext4h>, ctx: BarContext4h): number | null {
  let sum = 0;
  let count = 0;
  for (let back = 1; back <= 5; back++) {
    const prev = prevCtx(map4h, ctx.ts, back);
    if (!prev) continue;
    sum += Math.abs(prev.macdHist);
    count++;
  }
  if (count === 0 || sum === 0) return null;
  return Math.abs(ctx.macdHist) / (sum / count);
}

/**
 * distVelocity: cambio en ema4hDistPct de la barra anterior a esta.
 * Para SHORT: negativo = precio se alejó más del EMA hacia abajo (favorable)
 *             positivo = precio se acercó al EMA (convergiendo, menos favorable)
 * Para LONG: invertido.
 */
function calcDistVelocity(ctx: BarContext4h, prev1: BarContext4h | undefined): number | null {
  if (!prev1) return null;
  return ctx.ema4hDistPct - prev1.ema4hDistPct;
}

// ── Acumulador ────────────────────────────────────────────────────────────────

interface Cell { n: number; win: number; }
const nc = (): Cell => ({ n: 0, win: 0 });
function hit(c: Cell, o: string) { c.n++; if (o === 'TP' || o === 'LOCK') c.win++; }
function fmt(c: Cell): string {
  if (c.n < 10) return `  n<10  N=${String(c.n).padStart(4)}       `;
  const w  = c.win / c.n;
  const ev = (w * 1.2 - (1 - w)).toFixed(3);
  return `${((w * 100).toFixed(1) + '%').padStart(6)} N=${String(c.n).padStart(4)}  EV=${ev.padStart(6)}`;
}

// Buckets para cada variable
// histAccel: ACCEL_STRONG (<-0.001), ACCEL (-0.001..0), FLAT (0), DECEL (0..0.001), DECEL_STRONG (>0.001)
// Para SHORT: ACCEL_STRONG/ACCEL = favorable (momentum bajista ganando)
type AccelKey = 'ACCEL_STRONG' | 'ACCEL' | 'NEAR_ZERO' | 'DECEL' | 'DECEL_STRONG';
type ConsecKey = '1' | '2' | '3' | '4+';
type AgeKey = '1' | '2' | '3' | '4-5' | '6+';
type MagKey = 'SMALL' | 'NORMAL' | 'LARGE';
type VelKey = 'CONV_STRONG' | 'CONV' | 'FLAT' | 'DIV' | 'DIV_STRONG';

function bucketAccel(val: number | null): AccelKey | null {
  if (val === null) return null;
  if (val < -0.002) return 'ACCEL_STRONG';
  if (val < -0.0003) return 'ACCEL';
  if (val <= 0.0003) return 'NEAR_ZERO';
  if (val <= 0.002) return 'DECEL';
  return 'DECEL_STRONG';
}

function bucketConsec(val: number): ConsecKey {
  if (val >= 4) return '4+';
  if (val === 3) return '3';
  if (val === 2) return '2';
  return '1';
}

function bucketAge(val: number): AgeKey {
  if (val <= 1) return '1';
  if (val === 2) return '2';
  if (val === 3) return '3';
  if (val <= 5) return '4-5';
  return '6+';
}

function bucketMag(val: number | null): MagKey | null {
  if (val === null) return null;
  if (val < 0.5) return 'SMALL';
  if (val <= 2.0) return 'NORMAL';
  return 'LARGE';
}

function bucketVel(val: number | null): VelKey | null {
  if (val === null) return null;
  if (val < -3) return 'CONV_STRONG';
  if (val < -0.5) return 'CONV';
  if (val <= 0.5) return 'FLAT';
  if (val <= 3) return 'DIV';
  return 'DIV_STRONG';
}

// Store por dirección
function makeStore() {
  return {
    accel:  { ACCEL_STRONG: nc(), ACCEL: nc(), NEAR_ZERO: nc(), DECEL: nc(), DECEL_STRONG: nc() } as Record<AccelKey, Cell>,
    consec: { '1': nc(), '2': nc(), '3': nc(), '4+': nc() } as Record<ConsecKey, Cell>,
    age:    { '1': nc(), '2': nc(), '3': nc(), '4-5': nc(), '6+': nc() } as Record<AgeKey, Cell>,
    mag:    { SMALL: nc(), NORMAL: nc(), LARGE: nc() } as Record<MagKey, Cell>,
    vel:    { CONV_STRONG: nc(), CONV: nc(), FLAT: nc(), DIV: nc(), DIV_STRONG: nc() } as Record<VelKey, Cell>,
    total:  nc(),
  };
}

const SHORT = makeStore();
const LONG  = makeStore();

function record(
  dir: 'SHORT' | 'LONG',
  outcome: string,
  accel: AccelKey | null,
  consec: ConsecKey,
  age: AgeKey,
  mag: MagKey | null,
  vel: VelKey | null,
) {
  const s = dir === 'SHORT' ? SHORT : LONG;
  hit(s.total, outcome);
  if (accel)  hit(s.accel[accel], outcome);
  hit(s.consec[consec], outcome);
  hit(s.age[age],       outcome);
  if (mag)    hit(s.mag[mag], outcome);
  if (vel)    hit(s.vel[vel], outcome);
}

// ── Por símbolo ───────────────────────────────────────────────────────────────

let nTotalOos = 0, nAnchor = 0, nSimulated = 0;

async function runSymbol(symbol: string): Promise<void> {
  const [c4h, c1h, c15m, c1m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
    fetch1mWindow(symbol, FROM, TO),
  ]);
  if (!c15m.length || !c1h.length || !c4h.length) return;

  const map4h   = build4hContextMap(c4h);
  const map1h   = build1hContextMap(c1h);
  const signals = scanSignals(c15m, map4h, map1h);

  let busyUntil = 0;
  let symOos = 0, symAnchor = 0, symSim = 0;

  for (const sig of signals) {
    if (sig.ts < OOS_FROM) continue;
    symOos++; nTotalOos++;

    if (!sig.anchorFired) continue;
    symAnchor++; nAnchor++;

    if (sig.ts < busyUntil) continue;

    const ctx4h = (sig as any).ctx4h as BarContext4h | undefined;
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.macdHistSlope)) continue;

    // Calcular variables multi-barra usando map4h (no lookforward)
    const prev1 = prevCtx(map4h, ctx4h.ts, 1);

    const accelVal = calcHistAccel(ctx4h, prev1);
    const consecVal = calcConsecImpulse(map4h, ctx4h);
    const ageVal   = calcZeroCrossAge(map4h, ctx4h);
    const magVal   = calcHistMagRatio(map4h, ctx4h);
    const velVal   = calcDistVelocity(ctx4h, prev1);

    const accelBucket = bucketAccel(accelVal);
    const consecBucket = bucketConsec(consecVal);
    const ageBucket   = bucketAge(ageVal);
    const magBucket   = bucketMag(magVal);
    const velBucket   = bucketVel(velVal);

    const tr = runTrigger(sig, c15m, c1m, DEFAULT_SIM_PARAMS);
    if (!tr || tr.result !== 'ENTERED') continue;
    const wf = walkForward1m(sig.dir, tr.fillPrice, tr.fillTs, tr.slPrice, tr.tpPrice, c1m, DEFAULT_SIM_PARAMS);
    if (!wf || wf.outcome === 'OPEN') continue;

    busyUntil = wf.exitTs ?? 0;
    symSim++; nSimulated++;

    record(sig.dir, wf.outcome, accelBucket, consecBucket, ageBucket, magBucket, velBucket);
  }

  console.log(`  ${symbol}: OOS=${symOos} → anchor=${symAnchor} → sim=${symSim}`);
}

// ── Helpers de impresión ──────────────────────────────────────────────────────

const SEP = '═'.repeat(78);

function printGrid<K extends string>(
  title: string,
  label: string,
  keys: K[],
  shortMap: Record<K, Cell>,
  longMap: Record<K, Cell>,
  favShort: K[],  // buckets favorables para SHORT (marcados con *)
) {
  console.log(`\n\n${SEP}`);
  console.log(` ${title}`);
  console.log(` Hipótesis SHORT favorable: [${favShort.join(', ')}] | LONG favorable: opuesto`);
  console.log(SEP);
  console.log(` ${label.padEnd(14)}│  SHORT                          │  LONG`);
  console.log(` ${'─'.repeat(14)}┼${'─'.repeat(33)}┼${'─'.repeat(32)}`);
  for (const k of keys) {
    const marker = favShort.includes(k) ? '*' : ' ';
    console.log(` ${marker}${k.padEnd(13)}│  ${fmt(shortMap[k])}  │  ${fmt(longMap[k])}`);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log('h145 — Variables multi-barra 4h: fase MACD (histAccel, consec, age, mag, vel)');
  console.log(`Símbolos: ${SYMBOLS.join(', ')} | OOS: 2024-12-01 → hoy\n`);

  for (const sym of SYMBOLS) {
    process.stdout.write(`[${SYMBOLS.indexOf(sym)+1}/${SYMBOLS.length}] ${sym}... `);
    await runSymbol(sym);
  }

  console.log(`\n\n${SEP}`);
  console.log(' EMBUDO');
  console.log(SEP);
  console.log(` OOS total:     ${nTotalOos}`);
  console.log(` anchorFired:   ${nAnchor}  (${(nAnchor/nTotalOos*100).toFixed(1)}%)`);
  console.log(` Simuladas:     ${nSimulated}  (${(nSimulated/nTotalOos*100).toFixed(1)}%)`);
  console.log(` TOTAL SHORT:   ${fmt(SHORT.total)}`);
  console.log(` TOTAL LONG:    ${fmt(LONG.total)}`);

  // ── V1: histAccel ──────────────────────────────────────────────────────────
  printGrid(
    'V1 — histAccel (segunda derivada MACD hist)',
    'Bucket',
    ['ACCEL_STRONG', 'ACCEL', 'NEAR_ZERO', 'DECEL', 'DECEL_STRONG'] as AccelKey[],
    SHORT.accel, LONG.accel,
    ['ACCEL_STRONG', 'ACCEL'],  // favorable SHORT: momentum bajista acelerando
  );
  console.log(` Nota SHORT: ACCEL = hist bajando más = bears ganando (Fase 1/2)`);
  console.log(` Nota LONG:  DIV/ACCEL_STRONG hacia arriba = bulls ganando (leer DECEL_STRONG como favorable LONG)`);

  // ── V2: consecImpulse ─────────────────────────────────────────────────────
  printGrid(
    'V2 — consecImpulse (barras consecutivas en mismo Impulse state)',
    'Barras',
    ['1', '2', '3', '4+'] as ConsecKey[],
    SHORT.consec, LONG.consec,
    ['3', '4+'],  // favorable: Elder pide 2-3+ barras para confirmar
  );

  // ── V3: zeroCrossAge ──────────────────────────────────────────────────────
  printGrid(
    'V3 — zeroCrossAge (barras desde que histograma cruzó el cero)',
    'Barras',
    ['1', '2', '3', '4-5', '6+'] as AgeKey[],
    SHORT.age, LONG.age,
    ['1', '2'],  // hipótesis: señal fresca (1-2 barras post-cruce) = mejor momentum
  );

  // ── V4: histMagRatio ──────────────────────────────────────────────────────
  printGrid(
    'V4 — histMagRatio (magnitud hist actual vs promedio últimas 5 barras)',
    'Bucket',
    ['SMALL', 'NORMAL', 'LARGE'] as MagKey[],
    SHORT.mag, LONG.mag,
    ['LARGE'],  // hipótesis: barra grande = momentum en expansión = más confiable
  );

  // ── V5: distVelocity ──────────────────────────────────────────────────────
  printGrid(
    'V5 — distVelocity (cambio en ema4hDistPct: precio alejándose vs convergiendo al EMA)',
    'Bucket',
    ['CONV_STRONG', 'CONV', 'FLAT', 'DIV', 'DIV_STRONG'] as VelKey[],
    SHORT.vel, LONG.vel,
    ['CONV_STRONG', 'CONV'],  // favorable SHORT: precio convergiendo (retroceso al EMA = entry zone)
  );
  console.log(` Nota: CONV = precio acercándose al EMA (setup entry). DIV = precio alejándose del EMA.`);

  console.log(`\n\nFIN h145`);
}

main().catch(console.error);
