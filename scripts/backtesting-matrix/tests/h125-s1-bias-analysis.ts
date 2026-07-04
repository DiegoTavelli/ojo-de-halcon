/**
 * h125 — Análisis de sesgo S1 (MACD+EMA 4h)
 *
 * Pregunta: ¿Qué % del tiempo S1 permite solo SHORT / solo LONG / ambos / ninguno?
 * Y: ¿cuántas señales FS caen en cada estado? (sin simular el outcome)
 *
 * Importante para diseño S2: si S1 casi siempre da BOTH, S2 tiene mucho margen
 * para agregar confianza diferencial. Si S1 ya discrimina fuerte (ONLY states),
 * S2 refuerza pero tiene menos impacto relativo.
 *
 * Símbolos: SOL, ETH, AVAX
 * Período: 2024-06-01 → now
 */

import { fetchCandles }        from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals }         from '../framework/engine/signal-scanner';

const SYMBOLS  = ['SOLUSDT', 'ETHUSDT', 'AVAXUSDT'];
const FROM     = Date.UTC(2024, 5, 1);
const TO       = Date.now();
const OOS_FROM = Date.UTC(2024, 11, 1);
const H4       = 14_400_000;

function alignTo4h(ts: number): number { return Math.floor(ts / H4) * H4; }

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

function s1Score(macdHist: number, macdHistSlope: number, ema4hDistPct: number, dir: 'SHORT'|'LONG'): number {
  return macdVote(macdHist, macdHistSlope, dir) + emaVote(ema4hDistPct, dir);
}

type S1State = 'BOTH' | 'SHORT_ONLY' | 'LONG_ONLY' | 'NONE';

function getS1State(macdHist: number, macdHistSlope: number, ema4hDistPct: number): S1State {
  const shortOk = s1Score(macdHist, macdHistSlope, ema4hDistPct, 'SHORT') >= 2;
  const longOk  = s1Score(macdHist, macdHistSlope, ema4hDistPct, 'LONG')  >= 2;
  if ( shortOk &&  longOk) return 'BOTH';
  if ( shortOk && !longOk) return 'SHORT_ONLY';
  if (!shortOk &&  longOk) return 'LONG_ONLY';
  return 'NONE';
}

async function analyzeSymbol(symbol: string) {
  console.log(`\n${'═'.repeat(60)}`);
  console.log(` ${symbol}`);
  console.log('═'.repeat(60));

  const [c4h, c1h, c15m] = await Promise.all([
    fetchCandles(symbol, '4h',  FROM, TO, true),
    fetchCandles(symbol, '1h',  FROM, TO, true),
    fetchCandles(symbol, '15m', FROM, TO, true),
  ]);
  const map4h  = build4hContextMap(c4h);
  const map1h  = build1hContextMap(c1h);

  // ── A) Distribución estados S1 por barra 4h ──────────────────────────────
  const stateCounts: Record<S1State, number> = { BOTH: 0, SHORT_ONLY: 0, LONG_ONLY: 0, NONE: 0 };
  const scoreDistShort: Record<number, number> = {};
  const scoreDistLong:  Record<number, number> = {};

  for (const [, ctx] of map4h) {
    const state = getS1State(ctx.macdHist, ctx.macdHistSlope, ctx.ema4hDistPct);
    stateCounts[state]++;
    const ss = s1Score(ctx.macdHist, ctx.macdHistSlope, ctx.ema4hDistPct, 'SHORT');
    const sl = s1Score(ctx.macdHist, ctx.macdHistSlope, ctx.ema4hDistPct, 'LONG');
    scoreDistShort[ss] = (scoreDistShort[ss] ?? 0) + 1;
    scoreDistLong[sl]  = (scoreDistLong[sl]  ?? 0) + 1;
  }

  const total4h = Object.values(stateCounts).reduce((a, b) => a + b, 0);

  console.log('\n[A] Distribución estados S1 (por barra 4h):');
  console.log(`    Total barras 4h: ${total4h} (≈ ${Math.round(total4h / 6)} días)`);
  for (const state of ['SHORT_ONLY', 'LONG_ONLY', 'BOTH', 'NONE'] as S1State[]) {
    const count = stateCounts[state];
    const pct = (count / total4h * 100).toFixed(1);
    const bar = '█'.repeat(Math.round(count / total4h * 30));
    console.log(`    ${state.padEnd(12)}: ${String(count).padStart(5)} (${pct.padStart(5)}%)  ${bar}`);
  }

  const shortAllowed = stateCounts.SHORT_ONLY + stateCounts.BOTH;
  const longAllowed  = stateCounts.LONG_ONLY  + stateCounts.BOTH;
  console.log(`\n    → Barras donde SHORT está disponible: ${shortAllowed} (${(shortAllowed/total4h*100).toFixed(1)}%)`);
  console.log(`    → Barras donde LONG  está disponible: ${longAllowed}  (${(longAllowed/total4h*100).toFixed(1)}%)`);

  // Score distribution
  console.log('\n[A2] Score S1 SHORT | threshold ≥ 2:');
  for (const score of [-4, -3, -2, -1, 0, 1, 2, 3, 4]) {
    const n = scoreDistShort[score] ?? 0;
    if (n === 0) continue;
    const pct = (n / total4h * 100).toFixed(1);
    const flag = score >= 2 ? ' ← PERMITE' : '';
    console.log(`    score=${String(score).padStart(2)}: ${String(n).padStart(5)} (${pct}%)${flag}`);
  }

  console.log('\n[A3] Score S1 LONG | threshold ≥ 2:');
  for (const score of [-4, -3, -2, -1, 0, 1, 2, 3, 4]) {
    const n = scoreDistLong[score] ?? 0;
    if (n === 0) continue;
    const pct = (n / total4h * 100).toFixed(1);
    const flag = score >= 2 ? ' ← PERMITE' : '';
    console.log(`    score=${String(score).padStart(2)}: ${String(n).padStart(5)} (${pct}%)${flag}`);
  }

  // ── B) Señales FS por estado S1 (sin simular outcome) ────────────────────
  const signals = scanSignals(c15m, map4h, map1h);

  // Contar señales bare FS por estado S1 y dirección
  const sigByState: Record<S1State, { total: number; short: number; long: number; s1Ok: number; s1Short: number; s1Long: number }> = {
    BOTH:       { total:0, short:0, long:0, s1Ok:0, s1Short:0, s1Long:0 },
    SHORT_ONLY: { total:0, short:0, long:0, s1Ok:0, s1Short:0, s1Long:0 },
    LONG_ONLY:  { total:0, short:0, long:0, s1Ok:0, s1Short:0, s1Long:0 },
    NONE:       { total:0, short:0, long:0, s1Ok:0, s1Short:0, s1Long:0 },
  };

  let totalSigs = 0;
  let bareGateSigs = 0;

  for (const sig of signals) {
    totalSigs++;
    if (!sig.anchorFired) continue;
    if (sig.mechanism === 'CIMA' && (sig.effectiveDrop ?? 0) < 5) continue;
    if (sig.mechanism === 'M1A'  && sig.obDistPct !== undefined && sig.obDistPct < 0.5) continue;
    bareGateSigs++;

    const ctx4h = map4h.get(alignTo4h(sig.ts));
    if (!ctx4h) continue;

    const state = getS1State(ctx4h.macdHist, ctx4h.macdHistSlope, ctx4h.ema4hDistPct);
    const dir   = sig.dir as 'SHORT'|'LONG';
    if (!ctx4h || isNaN(ctx4h.macdHist) || isNaN(ctx4h.ema4hDistPct)) continue;
    const score = s1Score(ctx4h.macdHist, ctx4h.macdHistSlope, ctx4h.ema4hDistPct, dir);
    const s1Ok  = score >= 2;

    const row = sigByState[state];
    row.total++;
    if (dir === 'SHORT') row.short++; else row.long++;
    if (s1Ok) {
      row.s1Ok++;
      if (dir === 'SHORT') row.s1Short++; else row.s1Long++;
    }
  }

  console.log(`\n[B] Señales FS — distribución por estado S1:`);
  console.log(`    Total señales scaneadas: ${totalSigs}`);
  console.log(`    Con bare gate (anchorFired+gate): ${bareGateSigs}`);
  console.log();
  console.log(`    Estado       │  N_bare │ SHORT  LONG │  con S1≥2 │ S_SHORT S_LONG`);
  console.log(`    ─────────────┼─────────┼────────────┼───────────┼────────────────`);
  for (const state of ['SHORT_ONLY', 'LONG_ONLY', 'BOTH', 'NONE'] as S1State[]) {
    const r = sigByState[state];
    const pct = bareGateSigs ? (r.total / bareGateSigs * 100).toFixed(0) : '0';
    console.log(`    ${state.padEnd(12)} │ ${String(r.total).padStart(4)} (${pct.padStart(2)}%) │ ${String(r.short).padStart(4)}  ${String(r.long).padStart(4)} │ ${String(r.s1Ok).padStart(6)} (${r.total ? (r.s1Ok/r.total*100).toFixed(0) : 0}%) │ ${String(r.s1Short).padStart(4)}  ${String(r.s1Long).padStart(4)}`);
  }

  const isOosCutStr = new Date(OOS_FROM).toISOString().slice(0,10);
  console.log(`\n    [OOS desde ${isOosCutStr}]`);

  return stateCounts;
}

(async () => {
  console.log('h125 — Análisis de sesgo S1 (MACD+EMA 4h)');
  console.log('Threshold S1: score ≥ 2 para cada dirección\n');

  for (const symbol of SYMBOLS) {
    await analyzeSymbol(symbol);
  }

  console.log('\n\n═══════════════════════════════════════════════════════════════');
  console.log(' INTERPRETACIÓN:');
  console.log('  BOTH > 30%    → S2 tiene amplio margen para modular confianza');
  console.log('  SHORT/LONG ONLY dominan → S1 ya discrimina dirección efectivamente');
  console.log('  NONE > 30%    → muchas barras sin oportunidad = señal de que el');
  console.log('                   threshold S1≥2 es muy restrictivo');
  console.log('  Señales en NONE → estas señales se pierden en el modelo actual');
  console.log('═══════════════════════════════════════════════════════════════');
})();
