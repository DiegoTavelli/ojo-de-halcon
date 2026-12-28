/**
 * h46-ci-delta-filter.ts
 *
 * Valida si el "CI Delta" (velocidad de cambio del Choppiness Index en 4 velas 1h)
 * es un filtro estadísticamente válido para bloquear entradas en IC Matrix.
 *
 * Hipótesis: cuando CI sube rápido (mercado ENTRANDO en choppiness desde un impulso),
 * el WR% de las señales cae significativamente respecto a CI estable.
 *
 * Buckets de CI delta (CI[i] - CI[i-4]):
 *   TRANSITION_IN  : ci_delta > +6  (mercado entrando en ruido — candidato a bloquear)
 *   STABLE         : -6 ≤ ci_delta ≤ +6  (régimen estable)
 *   TRANSITION_OUT : ci_delta < -6  (mercado saliendo de ruido, trend formando)
 *
 * Símbolos: LDO + INJ + RUNE + SOL + LINK (los activos hoy + 2 grandes para volumen)
 * IS  2024-06-01 → 2025-06-01
 * OOS 2025-06-01 → 2026-06-13
 *
 * Output:
 *  1. WR% por bucket (IS y OOS) — ¿existe diferencia estadística?
 *  2. Simulación: trades de hoy (LDO/INJ/RUNE) — ¿hubieran sido bloqueados? ¿eran ganadores?
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-symbol/h46-ci-delta-filter.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { calcWilderRsi, calcImpulseArray } from '../../framework/indicators/index';

const SYMBOLS    = ['LDOUSDT', 'INJUSDT', 'RUNEUSDT', 'SOLUSDT', 'LINKUSDT'];
const IS_START   = new Date('2024-06-01').getTime();
const IS_END     = new Date('2025-06-01').getTime();
const OOS_START  = new Date('2025-06-01').getTime();
const OOS_END    = Date.now();
const FETCH_FROM = new Date('2023-01-01').getTime();
const CTX_MS     = 90 * 86_400_000;

const CI_DELTA_THRESHOLD = 6; // puntos CI en 4 velas 1h

// ─── Indicadores ──────────────────────────────────────────────────────────────

type S2 = 'LATERAL' | 'GRIS_CLEAN' | 'GRIS_NOISY' | 'TRENDING';
type CiBucket = 'TRANSITION_IN' | 'STABLE' | 'TRANSITION_OUT';

function getCiRegime(ci: number, adx: number): S2 | null {
  if (ci > 62 && adx < 25) return 'LATERAL';
  if (ci >= 50 && ci <= 62 && adx < 20) return 'GRIS_CLEAN';
  if (ci >= 50 && ci <= 62 && adx >= 20) return 'GRIS_NOISY';
  if (ci < 50) return 'TRENDING';
  return null;
}

function getCiBucket(ciNow: number, ciPrev4: number): CiBucket {
  const delta = ciNow - ciPrev4;
  if (delta > CI_DELTA_THRESHOLD)  return 'TRANSITION_IN';
  if (delta < -CI_DELTA_THRESHOLD) return 'TRANSITION_OUT';
  return 'STABLE';
}

function getRsiZone(rsiArr: number[], i: number): string {
  const r = rsiArr[i];
  if (r > 75) return 'EXTREME_OB';
  if (r < 25) return 'EXTREME_OS';
  let obStreak = 0, osStreak = 0;
  for (let j = i; j >= 0 && rsiArr[j] >= 58 && rsiArr[j] <= 72; j--) obStreak++;
  for (let j = i; j >= 0 && rsiArr[j] >= 28 && rsiArr[j] <= 42; j--) osStreak++;
  if (obStreak >= 3) return 'PLATEAU_OB';
  if (osStreak >= 3) return 'PLATEAU_OS';
  if (r > 60 && r <= 72) return 'OB_APPROACH';
  if (r >= 28 && r < 40) return 'OS_APPROACH';
  return 'NEUTRAL';
}

function calcCi(h: number[], l: number[], c: number[], p = 14): number[] {
  const ci = new Array(c.length).fill(55);
  for (let i = p; i < c.length; i++) {
    let s = 0, mxH = -Infinity, mnL = Infinity;
    for (let j = i - p + 1; j <= i; j++) {
      const pv = j === 0 ? c[j] : c[j - 1];
      s += Math.max(h[j] - l[j], Math.abs(h[j] - pv), Math.abs(l[j] - pv));
      if (h[j] > mxH) mxH = h[j];
      if (l[j] < mnL) mnL = l[j];
    }
    const r = mxH - mnL;
    ci[i] = r > 0 ? Math.max(0, Math.min(100, 100 * Math.log10(s / r) / Math.log10(p))) : 55;
  }
  return ci;
}

function calcAdx(h: number[], l: number[], c: number[], p = 14): number[] {
  const adx = new Array(c.length).fill(15);
  if (c.length < p * 2 + 2) return adx;
  const tr  = c.map((v, i) => i === 0 ? h[i] - l[i] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i-1]), Math.abs(l[i] - c[i-1])));
  const dmP = h.map((v, i) => { if (i === 0) return 0; const u = v - h[i-1], d = l[i-1] - l[i]; return u > d && u > 0 ? u : 0; });
  const dmM = l.map((v, i) => { if (i === 0) return 0; const u = h[i] - h[i-1], d = l[i-1] - v; return d > u && d > 0 ? d : 0; });
  let a14 = tr.slice(1, p+1).reduce((s, v) => s + v, 0);
  let p14 = dmP.slice(1, p+1).reduce((s, v) => s + v, 0);
  let m14 = dmM.slice(1, p+1).reduce((s, v) => s + v, 0);
  const dx: number[] = [];
  for (let i = p + 1; i < c.length; i++) {
    a14 = a14 - a14/p + tr[i]; p14 = p14 - p14/p + dmP[i]; m14 = m14 - m14/p + dmM[i];
    const dp = a14 > 0 ? p14/a14*100 : 0, dm = a14 > 0 ? m14/a14*100 : 0;
    const s = dp + dm, d = s > 0 ? Math.abs(dp - dm) / s * 100 : 0;
    dx.push(d);
    if (dx.length === p) adx[i] = dx.reduce((a, b) => a + b, 0) / p;
    else if (dx.length > p) adx[i] = (adx[i-1] * (p-1) + d) / p;
  }
  return adx;
}

// ─── Acumulador por bucket ─────────────────────────────────────────────────────

interface BucketStats {
  isWins: number; isTotal: number;
  oosWins: number; oosTotal: number;
}

function emptyStats(): BucketStats { return { isWins: 0, isTotal: 0, oosWins: 0, oosTotal: 0 }; }

// ─── Observaciones del día de hoy (para simulación) ───────────────────────────

interface TodayObs {
  symbol: string;
  ciDelta: number;
  bucket: CiBucket;
  ci: number;
  adx: number;
  rsi1h: number;
  s2: S2 | null;
  ret4: number; // lo que hizo el precio DESPUÉS de la señal (4h adelante)
  ts: number;
}

const TODAY_SIGNALS = [
  // Los 3 símbolos con ventanas abiertas al momento del error JSON (17:00 ART = 20:00 UTC)
  { symbol: 'LDOUSDT',  signalTs: new Date('2026-06-13T20:00:00Z').getTime() },
  { symbol: 'INJUSDT',  signalTs: new Date('2026-06-13T20:00:00Z').getTime() },
  { symbol: 'RUNEUSDT', signalTs: new Date('2026-06-13T20:00:00Z').getTime() },
];

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(72));
  console.log(' H46 — CI Delta como filtro de entrada IC Matrix');
  console.log(` Threshold: ±${CI_DELTA_THRESHOLD} puntos CI en 4 velas 1h`);
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log('═'.repeat(72) + '\n');

  // Acumuladores globales por bucket
  const globalStats: Record<CiBucket, BucketStats> = {
    TRANSITION_IN:  emptyStats(),
    STABLE:         emptyStats(),
    TRANSITION_OUT: emptyStats(),
  };

  // Por símbolo para ver consistencia
  const perSymbol: Record<string, Record<CiBucket, BucketStats>> = {};

  // Observaciones del día
  const todayResults: TodayObs[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  Procesando ${sym}... `);

    const bars1h = await fetchCandles(sym, '1h', FETCH_FROM - CTX_MS, Date.now(), false);
    const bars4h = await fetchCandles(sym, '4h', FETCH_FROM - CTX_MS, Date.now(), false);

    const c1h  = bars1h.map(b => b.c);
    const h1h  = bars1h.map(b => b.h);
    const l1h  = bars1h.map(b => b.l);
    const rsi1h = calcWilderRsi(c1h);
    const ci1h  = calcCi(h1h, l1h, c1h);
    const adx1h = calcAdx(h1h, l1h, c1h);

    const s1Arr = calcImpulseArray(bars4h.map(b => b.c));
    const impMap = new Map<number, string>();
    bars4h.forEach((b, i) => impMap.set(Math.floor(b.ts / 14_400_000) * 14_400_000, s1Arr[i]));
    const getS1 = (ts: number): string => {
      const slot = Math.floor(ts / 14_400_000) * 14_400_000;
      let best = 'NEUTRAL', bt = -Infinity;
      for (const [t, s] of impMap) if (t <= slot && t > bt) { bt = t; best = s; }
      return best;
    };

    const symStats: Record<CiBucket, BucketStats> = {
      TRANSITION_IN:  emptyStats(),
      STABLE:         emptyStats(),
      TRANSITION_OUT: emptyStats(),
    };

    const WARMUP = 54; // 50 + 4 para ci_delta

    for (let i = WARMUP; i < bars1h.length - 4; i++) {
      const bar = bars1h[i];
      const ts  = bar.ts;

      const inIS  = ts >= IS_START  && ts < IS_END;
      const inOOS = ts >= OOS_START && ts < OOS_END;
      if (!inIS && !inOOS) continue;

      const s2 = getCiRegime(ci1h[i], adx1h[i]);
      if (!s2) continue;

      const s1      = getS1(ts);
      const rz      = getRsiZone(rsi1h, i);
      const bucket  = getCiBucket(ci1h[i], ci1h[i - 4]);
      const ciDelta = ci1h[i] - ci1h[i - 4];

      // Ret SHORT (lo que ganaría un SHORT en las próximas 4h)
      const ret4raw = (bars1h[Math.min(i + 4, bars1h.length - 1)].c - bar.c) / bar.c * 100;
      const retShort = -ret4raw; // positivo = SHORT ganó

      // Solo miramos SHORT (el mecanismo en cuestión)
      const win = retShort > 0.3;

      if (inIS) { symStats[bucket].isTotal++; globalStats[bucket].isTotal++; if (win) { symStats[bucket].isWins++; globalStats[bucket].isWins++; } }
      else       { symStats[bucket].oosTotal++; globalStats[bucket].oosTotal++; if (win) { symStats[bucket].oosWins++; globalStats[bucket].oosWins++; } }

      // Check si esta barra coincide con una señal de hoy
      for (const sig of TODAY_SIGNALS) {
        if (sym === sig.symbol && Math.abs(ts - sig.signalTs) < 3_600_000) {
          todayResults.push({
            symbol: sym, ciDelta, bucket,
            ci: ci1h[i], adx: adx1h[i], rsi1h: rsi1h[i],
            s2, ret4: ret4raw, ts,
          });
        }
      }
    }

    perSymbol[sym] = symStats;
    console.log(`${bars1h.length} velas`);
  }

  // ── Resultados globales ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' RESULTADO GLOBAL — WR% SHORT por CI Delta bucket');
  console.log(' (acumulado sobre 5 símbolos, IS 2024-06→2025-06, OOS 2025-06→hoy)');
  console.log('═'.repeat(72));
  console.log(` ${'Bucket'.padEnd(18)}  ${'IS WR%'.padStart(8)}  ${'IS N'.padStart(7)}  ${'OOS WR%'.padStart(8)}  ${'OOS N'.padStart(7)}  Δ OOS-IS`);
  console.log('─'.repeat(72));

  for (const bucket of ['TRANSITION_IN', 'STABLE', 'TRANSITION_OUT'] as CiBucket[]) {
    const g  = globalStats[bucket];
    const iw = g.isTotal  > 0 ? g.isWins  / g.isTotal  * 100 : 0;
    const ow = g.oosTotal > 0 ? g.oosWins / g.oosTotal * 100 : 0;
    const delta = ow - iw;
    const mark  = bucket === 'TRANSITION_IN' ? ' ← BLOQUEAR?' : '';
    console.log(` ${bucket.padEnd(18)}  ${iw.toFixed(1).padStart(7)}%  ${String(g.isTotal).padStart(7)}  ${ow.toFixed(1).padStart(7)}%  ${String(g.oosTotal).padStart(7)}  ${(delta >= 0 ? '+' : '')}${delta.toFixed(1)}%${mark}`);
  }

  // ── Por símbolo ────────────────────────────────────────────────────────────

  console.log('\n' + '─'.repeat(72));
  console.log(' DETALLE POR SÍMBOLO — OOS WR% por bucket');
  console.log('─'.repeat(72));
  console.log(` ${'Símbolo'.padEnd(12)}  ${'TRANS_IN'.padStart(10)}  ${'STABLE'.padStart(10)}  ${'TRANS_OUT'.padStart(10)}`);
  console.log('─'.repeat(72));

  for (const sym of SYMBOLS) {
    const s = perSymbol[sym];
    const fmtBucket = (b: BucketStats) =>
      b.oosTotal > 0 ? `${(b.oosWins/b.oosTotal*100).toFixed(1)}% N=${b.oosTotal}` : 'N/A';
    console.log(` ${sym.padEnd(12)}  ${fmtBucket(s.TRANSITION_IN).padStart(10)}  ${fmtBucket(s.STABLE).padStart(10)}  ${fmtBucket(s.TRANSITION_OUT).padStart(10)}`);
  }

  // ── Simulación señales de hoy ──────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' SIMULACIÓN — Señales de hoy (17:00 ART) ¿bloqueadas? ¿eran ganadoras?');
  console.log('═'.repeat(72));

  if (todayResults.length === 0) {
    console.log('  (sin datos para la hora exacta de las señales)');
  } else {
    for (const r of todayResults) {
      const bloqueada = r.bucket === 'TRANSITION_IN' ? '🚫 BLOQUEADA' : '✅ PERMITIDA';
      const resultado = r.ret4 < -0.3 ? `✅ SHORT hubiera ganado (+${(-r.ret4).toFixed(2)}%)` :
                        r.ret4 > 0.3  ? `❌ SHORT hubiera perdido (${r.ret4.toFixed(2)}% adverso)` :
                        `⚪ Sin movimiento claro (${r.ret4.toFixed(2)}%)`;
      console.log(`\n  ${r.symbol}`);
      console.log(`    CI delta:  ${(r.ciDelta >= 0 ? '+' : '')}${r.ciDelta.toFixed(1)} → bucket: ${r.bucket}`);
      console.log(`    CI actual: ${r.ci.toFixed(1)}  ADX: ${r.adx.toFixed(1)}  RSI 1h: ${r.rsi1h.toFixed(1)}`);
      console.log(`    Decisión:  ${bloqueada}`);
      console.log(`    Resultado: ${resultado}`);
    }
  }

  // ── Conclusión ─────────────────────────────────────────────────────────────

  const tIn  = globalStats.TRANSITION_IN;
  const stab = globalStats.STABLE;
  const oosIn  = tIn.oosTotal  > 0 ? tIn.oosWins  / tIn.oosTotal  * 100 : 0;
  const oosStab = stab.oosTotal > 0 ? stab.oosWins / stab.oosTotal * 100 : 0;
  const diff = oosStab - oosIn;

  console.log('\n' + '═'.repeat(72));
  console.log(' VEREDICTO');
  console.log('═'.repeat(72));
  if (diff >= 5) {
    console.log(` ✅ CI Delta ES un filtro válido: STABLE supera TRANSITION_IN por +${diff.toFixed(1)}% OOS`);
    console.log(`    Recomendación: bloquear entradas cuando ci_delta > +${CI_DELTA_THRESHOLD}`);
    console.log(`    Trades bloqueados en OOS: ${tIn.oosTotal} (${(tIn.oosTotal/(tIn.oosTotal+stab.oosTotal)*100).toFixed(1)}% del total)`);
  } else if (diff >= 2) {
    console.log(` ⚠️  CI Delta muestra tendencia (+${diff.toFixed(1)}%) pero no es concluyente`);
    console.log(`    Considerar umbral diferente o ventana mayor (ci[i] - ci[i-6])`);
  } else {
    console.log(` ❌ CI Delta no discrimina significativamente (diferencia: ${diff.toFixed(1)}%)`);
    console.log(`    El filtro no agrega valor estadístico con threshold ±${CI_DELTA_THRESHOLD}`);
  }

  console.log('\n' + '═'.repeat(72));
  console.log(' FIN H46');
  console.log('═'.repeat(72));
}

main().catch(console.error);
