/**
 * h126 — Diagnóstico: ¿qué muestra ciRegime 1h en períodos donde S1 está en NONE?
 *
 * Pregunta: el 31% de barras donde S1 no detecta dirección (NONE) —
 *   ¿corresponde mayormente a mercado lateral en 1h (LATERAL/GRIS_CLEAN)?
 *   ¿o hay segmentos con mercado en tendencia (TRENDING/GRIS_NOISY)?
 *
 * Si NONE → LATERAL dominante: el tiempo muerto es real, no recuperable.
 * Si NONE → TRENDING frecuente: hay señal en 1h que 4h todavía no capturó.
 *
 * Dos análisis:
 *   A) Todas las barras 4h — cruce S1-state × ciRegime 1h (visión macro)
 *   B) Señales FS bare gate — distribución ciRegime dentro del NONE (impacto real)
 *
 * Símbolos: SOL, ETH, AVAX
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';

const SYMBOLS  = ['SOLUSDT', 'ETHUSDT', 'AVAXUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const H4       = 14_400_000;
const H1       = 3_600_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }
function alignTo1h(ts: number): number { return Math.floor(ts / H1) * H1; }

function macdVote(hist: number, slope: number, dir: 'SHORT'|'LONG'): number {
  const above = hist > 0, up = slope > 0;
  if ( above &&  up) return dir === 'LONG'  ? +2 : 0;
  if ( above && !up) return dir === 'SHORT' ? +1 : -1;
  if (!above &&  up) return dir === 'LONG'  ? +2 : -2;
  return              dir === 'SHORT' ? +2 : -2;
}
function emaVote(distPct: number, dir: 'SHORT'|'LONG'): number {
  if (dir === 'SHORT') {
    if (distPct < -3) return +2; if (distPct < -1) return +1;
    if (distPct <  0) return  0; return -1;
  } else {
    if (distPct >  3) return +2; if (distPct >  1) return +1;
    if (distPct > -1) return  0; if (distPct > -3) return -1; return -2;
  }
}

type S1State = 'SHORT_ONLY' | 'LONG_ONLY' | 'BOTH' | 'NONE';
type Regime  = 'LATERAL' | 'GRIS_CLEAN' | 'GRIS_NOISY' | 'TRENDING' | 'null';

function getS1State(macdHist: number, macdHistSlope: number, ema4hDistPct: number): S1State {
  const sS = macdVote(macdHist, macdHistSlope, 'SHORT') + emaVote(ema4hDistPct, 'SHORT');
  const lS = macdVote(macdHist, macdHistSlope, 'LONG')  + emaVote(ema4hDistPct, 'LONG');
  if (sS >= 2 && lS >= 2) return 'BOTH';
  if (sS >= 2)             return 'SHORT_ONLY';
  if (lS >= 2)             return 'LONG_ONLY';
  return 'NONE';
}

function pct(n: number, total: number): string {
  return total ? (n / total * 100).toFixed(1).padStart(5) + '%' : '  n/a ';
}

function bar(n: number, total: number, width = 25): string {
  return '█'.repeat(Math.round(n / total * width));
}

const REGIMES: Regime[] = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY', 'TRENDING', 'null'];

async function analyzeSymbol(symbol: string) {
  console.log(`\n${'═'.repeat(65)}`);
  console.log(` ${symbol}`);
  console.log('═'.repeat(65));

  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
  ]);
  const map4h = build4hContextMap(c4h);
  const map1h = build1hContextMap(c1h);

  // ── A) Cruce S1-state × ciRegime para TODAS las barras 4h ────────────────
  //
  // Para cada barra 4h determinamos S1-state.
  // Para el ciRegime usamos la barra 1h que cierra justo antes del slot 4h:
  //   slot 4h = [ts, ts+4h) → barra 1h anterior = ts - 1h
  // Esto simula lo que un trade vería al momento de la señal.

  type StateMap = Record<S1State, Record<Regime, number>>;
  const stateMap: StateMap = {
    SHORT_ONLY: { LATERAL: 0, GRIS_CLEAN: 0, GRIS_NOISY: 0, TRENDING: 0, null: 0 },
    LONG_ONLY:  { LATERAL: 0, GRIS_CLEAN: 0, GRIS_NOISY: 0, TRENDING: 0, null: 0 },
    BOTH:       { LATERAL: 0, GRIS_CLEAN: 0, GRIS_NOISY: 0, TRENDING: 0, null: 0 },
    NONE:       { LATERAL: 0, GRIS_CLEAN: 0, GRIS_NOISY: 0, TRENDING: 0, null: 0 },
  };

  for (const [ts4h, ctx4h] of map4h) {
    const state = getS1State(ctx4h.macdHist, ctx4h.macdHistSlope, ctx4h.ema4hDistPct);

    // Barra 1h anterior al slot 4h
    const ts1h = alignTo1h(ts4h - H1);
    const ctx1h = map1h.get(ts1h);
    const regime = (ctx1h?.ciRegime ?? 'null') as Regime;

    stateMap[state][regime]++;
  }

  const totalBars = Array.from(map4h.values()).length;

  console.log('\n[A] Cruce S1-state × ciRegime 1h (todas las barras 4h):');
  console.log(`    Total barras: ${totalBars}`);
  console.log();

  for (const state of ['NONE', 'SHORT_ONLY', 'LONG_ONLY', 'BOTH'] as S1State[]) {
    const row = stateMap[state];
    const rowTotal = REGIMES.reduce((s, r) => s + row[r], 0);
    console.log(`  ┌─ ${state} (${pct(rowTotal, totalBars)} del tiempo, N=${rowTotal})`);
    for (const regime of REGIMES) {
      const n = row[regime];
      if (n === 0) continue;
      const b = bar(n, rowTotal, 20);
      console.log(`  │  ${(regime as string).padEnd(12)}: ${String(n).padStart(5)} ${pct(n, rowTotal)}  ${b}`);
    }
    console.log('  └');
  }

  // ── B) Señales FS en estado NONE → distribución ciRegime ─────────────────
  //
  // Aquí interesa: de las señales que se pierden por S1=NONE,
  // ¿cuántas ocurren en un mercado 1h que está en tendencia?

  const signals = scanSignals(c15m, map4h, map1h);

  type SigBucket = { total: number; short: number; long: number };
  const noneByRegime: Record<Regime, SigBucket> = {
    LATERAL:    { total: 0, short: 0, long: 0 },
    GRIS_CLEAN: { total: 0, short: 0, long: 0 },
    GRIS_NOISY: { total: 0, short: 0, long: 0 },
    TRENDING:   { total: 0, short: 0, long: 0 },
    null:       { total: 0, short: 0, long: 0 },
  };

  let noneTotal = 0;
  let noneBareTotal = 0;

  for (const sig of signals) {
    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;

    const state = getS1State(ctx4h.macdHist, ctx4h.macdHistSlope, ctx4h.ema4hDistPct);
    if (state !== 'NONE') continue;
    noneTotal++;

    // Bare gate
    if (!sig.anchorFired) continue;
    if (sig.mechanism === 'CIMA' && (sig.effectiveDrop ?? 0) < 5) continue;
    if (sig.mechanism === 'M1A'  && sig.obDistPct !== undefined && sig.obDistPct < 0.5) continue;
    noneBareTotal++;

    const ts1h = alignTo1h(sig.ts - H1);
    const ctx1h = map1h.get(ts1h);
    const regime = (ctx1h?.ciRegime ?? 'null') as Regime;
    const dir = sig.dir as 'SHORT' | 'LONG';

    noneByRegime[regime].total++;
    if (dir === 'SHORT') noneByRegime[regime].short++;
    else                 noneByRegime[regime].long++;
  }

  console.log(`\n[B] Señales FS en estado NONE (las que se pierden actualmente):`);
  console.log(`    Total señales scaneadas en NONE: ${noneTotal}`);
  console.log(`    Con bare gate (calidad 15m): ${noneBareTotal}`);
  console.log();
  console.log(`    ciRegime 1h    │  N   │  %   │ SHORT  LONG │ interpretación`);
  console.log(`    ───────────────┼──────┼──────┼────────────┼────────────────────────`);

  for (const regime of REGIMES) {
    const b = noneByRegime[regime];
    if (b.total === 0) continue;
    const interp =
      regime === 'LATERAL'    ? '← mercado sin dirección, sin potencial' :
      regime === 'GRIS_CLEAN' ? '← ambiguo limpio, bajo volumen'          :
      regime === 'GRIS_NOISY' ? '← ambiguo ruidoso, algo de fuerza'       :
      regime === 'TRENDING'   ? '← ¡mercado en tendencia! potencial S2'   :
      '← sin clasificar';
    const pctStr = noneBareTotal ? (b.total / noneBareTotal * 100).toFixed(1) : '0';
    console.log(`    ${(regime as string).padEnd(15)}: ${String(b.total).padStart(4)}  ${pctStr.padStart(5)}%  ${String(b.short).padStart(4)}  ${String(b.long).padStart(4)}  ${interp}`);
  }

  // ── C) TRENDING dentro de NONE — cuántas señales SHORT vs LONG ──────────
  const trending = noneByRegime['TRENDING'];
  if (trending.total > 0) {
    const pctTrending = noneBareTotal ? (trending.total / noneBareTotal * 100).toFixed(1) : '0';
    console.log(`\n[C] TRENDING dentro de NONE: ${trending.total} señales (${pctTrending}% del NONE bare)`);
    console.log(`    SHORT: ${trending.short} | LONG: ${trending.long}`);
    console.log(`    → Estas son las señales candidatas a recuperar con ciRegime-based unlock`);

    const grisNoisy = noneByRegime['GRIS_NOISY'];
    const recoverable = trending.total + grisNoisy.total;
    const recPct = noneBareTotal ? (recoverable / noneBareTotal * 100).toFixed(1) : '0';
    console.log(`    TRENDING + GRIS_NOISY = ${recoverable} señales (${recPct}%) — zona con algo de fuerza`);
  }
}

(async () => {
  console.log('h126 — Diagnóstico ciRegime 1h en períodos NONE de S1');
  console.log(`Período: 2024-06-01 → hoy | Símbolos: ${SYMBOLS.join(', ')}\n`);

  for (const symbol of SYMBOLS) {
    await analyzeSymbol(symbol);
  }

  console.log('\n\n═══════════════════════════════════════════════════════════════');
  console.log(' LECTURA:');
  console.log('  Si NONE→TRENDING > 20%: hay señal en 1h que 4h no ve todavía');
  console.log('                           → vale explorar ciRegime como unlock');
  console.log('  Si NONE→LATERAL  > 60%: el tiempo muerto es genuinamente muerto');
  console.log('                           → no conviene bypass de S1');
  console.log('═══════════════════════════════════════════════════════════════');
})();
