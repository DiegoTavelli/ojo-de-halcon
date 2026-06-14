/**
 * h48-market-mood-15m.ts
 *
 * Valida si el CI delta en 15m y el ADX en 15m discriminan WR% en señales CIMA reales.
 *
 * HIPÓTESIS:
 *   - CI_15m subiendo al momento de la señal → mercado entrando en ruido → WR% menor
 *   - CI_15m bajando → mercado saliendo del ruido → WR% mayor
 *   - ADX_15m dirección → complemento o redundante con CI_15m
 *
 * MÉTODO:
 *   Misma población CIMA que h47 (SOLUSDT, IS/OOS estándar).
 *   Para cada señal calcular:
 *     ci_delta_15m = CI14[i] - CI14[i-4]   (delta en 1 hora = 4 velas 15m)
 *     adx_delta_15m = ADX14[i] - ADX14[i-4]
 *   Bucketear por CI delta y por ADX delta por separado.
 *   Ver WR% OOS por bucket.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h48-market-mood-15m.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';

const SYM      = 'SOLUSDT';
const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;
const CI_PERIOD = 14;
const ADX_PERIOD = 14;
const DELTA_BARS = 4; // 4 velas 15m = 1 hora

// ─── CI sobre barras 15m ──────────────────────────────────────────────────────

function calcCI15m(bars: any[]): number[] {
  const out = new Array<number>(bars.length).fill(50);
  for (let i = CI_PERIOD - 1; i < bars.length; i++) {
    let trSum = 0;
    for (let j = i - CI_PERIOD + 1; j <= i; j++) {
      const pv = j === 0 ? bars[j].c : bars[j - 1].c;
      trSum += Math.max(
        bars[j].h - bars[j].l,
        Math.abs(bars[j].h - pv),
        Math.abs(bars[j].l - pv),
      );
    }
    const slice = bars.slice(i - CI_PERIOD + 1, i + 1);
    const rng = Math.max(...slice.map((b: any) => b.h)) - Math.min(...slice.map((b: any) => b.l));
    out[i] = rng > 0
      ? Math.max(0, Math.min(100, (100 * Math.log10(trSum / rng)) / Math.log10(CI_PERIOD)))
      : 50;
  }
  return out;
}

// ─── ADX sobre barras 15m ─────────────────────────────────────────────────────

function calcADX15m(bars: any[]): number[] {
  const highs  = bars.map((b: any) => b.h);
  const lows   = bars.map((b: any) => b.l);
  const closes = bars.map((b: any) => b.c);
  const n = closes.length;
  const adx = new Array<number>(n).fill(15);
  if (n < ADX_PERIOD * 2 + 2) return adx;

  const tr = closes.map((_: number, i: number) =>
    i === 0 ? highs[i] - lows[i]
    : Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i-1]), Math.abs(lows[i] - closes[i-1]))
  );
  const dmP = highs.map((v: number, i: number) => {
    if (i === 0) return 0;
    const u = v - highs[i-1], d = lows[i-1] - lows[i];
    return u > d && u > 0 ? u : 0;
  });
  const dmM = lows.map((v: number, i: number) => {
    if (i === 0) return 0;
    const u = highs[i] - highs[i-1], d = lows[i-1] - v;
    return d > u && d > 0 ? d : 0;
  });

  let a14 = tr.slice(1, ADX_PERIOD + 1).reduce((s: number, v: number) => s + v, 0);
  let p14 = dmP.slice(1, ADX_PERIOD + 1).reduce((s: number, v: number) => s + v, 0);
  let m14 = dmM.slice(1, ADX_PERIOD + 1).reduce((s: number, v: number) => s + v, 0);
  const dx: number[] = [];
  let adxSum = 0;

  for (let i = ADX_PERIOD + 1; i < n; i++) {
    a14 = a14 - a14 / ADX_PERIOD + tr[i];
    p14 = p14 - p14 / ADX_PERIOD + dmP[i];
    m14 = m14 - m14 / ADX_PERIOD + dmM[i];
    const dp = a14 > 0 ? (p14 / a14) * 100 : 0;
    const dm = a14 > 0 ? (m14 / a14) * 100 : 0;
    const s  = dp + dm;
    const d  = s > 0 ? (Math.abs(dp - dm) / s) * 100 : 0;
    dx.push(d);
    if (dx.length < ADX_PERIOD) {
      adxSum += d;
    } else if (dx.length === ADX_PERIOD) {
      adxSum += d;
      adx[i] = adxSum / ADX_PERIOD;
    } else {
      adx[i] = (adx[i - 1] * (ADX_PERIOD - 1) + d) / ADX_PERIOD;
    }
  }
  return adx;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function findPeak(peaks: Rsi1hExtreme[], signalTs: number, lookbackMs = 16 * 3_600_000): Rsi1hExtreme | null {
  const cutoff = signalTs - lookbackMs;
  let best: Rsi1hExtreme | null = null;
  for (const e of peaks) {
    if (e.ts < signalTs && e.ts >= cutoff) {
      if (!best || e.ts > best.ts) best = e;
    }
  }
  return best;
}

function ciLabel(delta: number): string {
  if (delta > +6) return 'SUBIENDO';
  if (delta < -6) return 'BAJANDO';
  return 'ESTABLE';
}

function adxLabel(delta: number): string {
  if (delta > +1.5) return 'SUBIENDO';
  if (delta < -1.5) return 'BAJANDO';
  return 'ESTABLE';
}

interface TradeResult {
  ts: number;
  isOos: boolean;
  win: boolean;
  ciDelta: number;
  adxDelta: number;
  ciNow: number;
  adxNow: number;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(72));
  console.log(' H48 — Market Mood 15m — CI delta + ADX delta sobre señales CIMA');
  console.log(' Símbolo: SOLUSDT | IS: 2024-06→2025-06 | OOS: 2025-06→hoy');
  console.log('═'.repeat(72) + '\n');

  process.stdout.write('  Fetching datos... ');
  const bars4h  = await fetchCandles(SYM, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(SYM, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(SYM, '15m', FROM - 8 * 3600_000, TO, false);
  console.log(`4h=${bars4h.length} 1h=${bars1h.length} 15m=${bars15m.length}\n`);

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map((b: any) => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map((b: any) => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);

  process.stdout.write('  Calculando CI y ADX en 15m... ');
  const ci15m  = calcCI15m(bars15m);
  const adx15m = calcADX15m(bars15m);
  console.log('listo\n');

  const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
  const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48,
    thresholdLong:  52,
    from: FROM,
    to:   TO,
  });

  const trades: TradeResult[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (m1Rsi < 48 || m1Rsi >= 62) continue;
    if (i + 1 >= bars15m.length) continue;
    if (i < DELTA_BARS + CI_PERIOD) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

    const prev1h = dir === 'SHORT'
      ? findPeak(peaks1h,   signal.ts)
      : findPeak(troughs1h, signal.ts);

    const wickRatio = bb15m[i]?.wickRatio;
    const result = detectCima(
      signal, drop, prev1h, wickRatio,
      signal.ctx4h.macdHistSlope,
      signal.ctx1h.macdHistSlope,
    );
    if (!result?.fires) continue;

    // Gate B: slope RSI 1h últimas 4h
    const slotMs = 4 * 3_600_000;
    let idxNow = -1, idxPrev = -1;
    for (let j = bars1h.length - 1; j >= 0; j--) {
      if (idxNow  === -1 && bars1h[j].ts <= signal.ts)           idxNow  = j;
      if (idxNow  !== -1 && bars1h[j].ts <= signal.ts - slotMs) { idxPrev = j; break; }
    }
    const slope   = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
    const slopeOk = dir === 'SHORT' ? slope < 0 : slope > 0;
    if (!slopeOk) continue;

    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const ciDelta  = ci15m[i]  - ci15m[i - DELTA_BARS];
    const adxDelta = adx15m[i] - adx15m[i - DELTA_BARS];

    trades.push({
      ts: signal.ts,
      isOos: signal.ts >= FROM_OOS,
      win: sim.result === 'TP',
      ciDelta,
      adxDelta,
      ciNow:  ci15m[i],
      adxNow: adx15m[i],
    });
  }

  // ── Tabla CI delta ─────────────────────────────────────────────────────────

  const oos = trades.filter(t => t.isOos);
  const is  = trades.filter(t => !t.isOos);
  const wr  = (arr: TradeResult[]) =>
    arr.length ? arr.filter(t => t.win).length / arr.length * 100 : 0;

  const ciBuckets = ['SUBIENDO', 'ESTABLE', 'BAJANDO'];
  const adxBuckets = ['SUBIENDO', 'ESTABLE', 'BAJANDO'];

  console.log('═'.repeat(72));
  console.log(' RESULTADO — WR% por CI delta 15m (ci[i] - ci[i-4])');
  console.log(' threshold ±6 puntos CI en 4 velas 15m (= 1 hora)');
  console.log('─'.repeat(72));
  console.log(` ${'Bucket'.padEnd(12)}  ${'IS WR%'.padStart(8)}  ${'IS N'.padStart(6)}  ${'OOS WR%'.padStart(8)}  ${'OOS N'.padStart(6)}`);
  console.log('─'.repeat(72));

  for (const label of ciBuckets) {
    const isB  = is.filter(t  => ciLabel(t.ciDelta)  === label);
    const oosB = oos.filter(t => ciLabel(t.ciDelta)  === label);
    const icon = wr(oosB) >= 88 ? '✅' : wr(oosB) >= 80 ? '⚠️ ' : '❌';
    console.log(` ${label.padEnd(12)}  ${wr(isB).toFixed(1).padStart(7)}%  ${String(isB.length).padStart(6)}  ${icon} ${wr(oosB).toFixed(1).padStart(6)}%  ${String(oosB.length).padStart(6)}`);
  }

  const diffCi = wr(oos.filter(t => ciLabel(t.ciDelta) === 'BAJANDO')) -
                 wr(oos.filter(t => ciLabel(t.ciDelta) === 'SUBIENDO'));
  console.log('─'.repeat(72));
  console.log(` BAJANDO vs SUBIENDO: ${diffCi >= 0 ? '+' : ''}${diffCi.toFixed(1)}pp`);

  // ── Tabla ADX delta ────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' RESULTADO — WR% por ADX delta 15m (adx[i] - adx[i-4])');
  console.log(' threshold ±1.5 puntos ADX en 4 velas 15m');
  console.log('─'.repeat(72));
  console.log(` ${'Bucket'.padEnd(12)}  ${'IS WR%'.padStart(8)}  ${'IS N'.padStart(6)}  ${'OOS WR%'.padStart(8)}  ${'OOS N'.padStart(6)}`);
  console.log('─'.repeat(72));

  for (const label of adxBuckets) {
    const isB  = is.filter(t  => adxLabel(t.adxDelta)  === label);
    const oosB = oos.filter(t => adxLabel(t.adxDelta)  === label);
    const icon = wr(oosB) >= 88 ? '✅' : wr(oosB) >= 80 ? '⚠️ ' : '❌';
    console.log(` ${label.padEnd(12)}  ${wr(isB).toFixed(1).padStart(7)}%  ${String(isB.length).padStart(6)}  ${icon} ${wr(oosB).toFixed(1).padStart(6)}%  ${String(oosB.length).padStart(6)}`);
  }

  const diffAdx = wr(oos.filter(t => adxLabel(t.adxDelta) === 'BAJANDO')) -
                  wr(oos.filter(t => adxLabel(t.adxDelta) === 'SUBIENDO'));
  console.log('─'.repeat(72));
  console.log(` BAJANDO vs SUBIENDO: ${diffAdx >= 0 ? '+' : ''}${diffAdx.toFixed(1)}pp`);

  // ── CI nivel actual ────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' BREAKDOWN — CI nivel en el momento de la señal (OOS)');
  console.log('─'.repeat(72));
  const ciLevelBuckets = [
    { label: 'CI < 45',      fn: (t: TradeResult) => t.ciNow < 45 },
    { label: 'CI 45–55',     fn: (t: TradeResult) => t.ciNow >= 45 && t.ciNow < 55 },
    { label: 'CI 55–61.8',   fn: (t: TradeResult) => t.ciNow >= 55 && t.ciNow < 61.8 },
    { label: 'CI > 61.8',    fn: (t: TradeResult) => t.ciNow >= 61.8 },
  ];
  console.log(` ${'Nivel'.padEnd(12)}  ${'OOS WR%'.padStart(8)}  ${'N'.padStart(6)}`);
  console.log('─'.repeat(72));
  for (const b of ciLevelBuckets) {
    const sub = oos.filter(b.fn);
    const w   = wr(sub);
    const icon = w >= 88 ? '✅' : w >= 80 ? '⚠️ ' : '❌';
    console.log(` ${b.label.padEnd(12)}  ${icon} ${w.toFixed(1).padStart(6)}%  ${String(sub.length).padStart(6)}`);
  }

  // ── Veredicto ──────────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' VEREDICTO');
  console.log('═'.repeat(72));
  console.log(` Total trades: IS=${is.length} OOS=${oos.length}`);

  if (Math.abs(diffCi) >= 5) {
    console.log(` ✅ CI delta 15m DISCRIMINA: ${diffCi.toFixed(1)}pp diferencia BAJANDO vs SUBIENDO`);
    console.log('    Usar ci_delta_15m como input primario del Market Mood Gate.');
  } else {
    console.log(` ❌ CI delta 15m no discrimina suficiente: ${diffCi.toFixed(1)}pp (umbral: ±5pp)`);
  }

  if (Math.abs(diffAdx) >= 5) {
    console.log(` ✅ ADX delta 15m DISCRIMINA: ${diffAdx.toFixed(1)}pp diferencia BAJANDO vs SUBIENDO`);
    console.log('    ADX delta 15m agrega valor independiente al CI delta.');
  } else {
    console.log(` ❌ ADX delta 15m no discrimina suficiente: ${diffAdx.toFixed(1)}pp`);
    console.log('    ADX 15m es redundante con CI 15m o no es discriminante en esta escala.');
  }

  console.log('\n' + '═'.repeat(72));
  console.log(' FIN H48');
  console.log('═'.repeat(72));
}

main().catch(console.error);
