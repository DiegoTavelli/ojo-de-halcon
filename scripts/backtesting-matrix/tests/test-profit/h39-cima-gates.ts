/**
 * h39-cima-gates.ts
 *
 * Investiga si gates adicionales mejoran la calidad de CIMA sin cortar buenas ops.
 *
 * Baseline: h38 (score≥5 OOS=86.7%, score≥7 OOS=91.0%)
 *
 * Variantes probadas:
 *   Gate A — lhMagnitude ≥ 8pp  (Cardwell con peso real, no solo >0 o >5)
 *   Gate B — RSI 1h en declive   (slope negativo en las últimas 4h al momento del pico 15m)
 *   Gate AB — ambos combinados
 *
 * Motivación:
 *   NEAR SHORT 2026-06-13: CIMA score=7 entró con rsi1h=49.6 (neutro) y
 *   lhMagnitude apenas suficiente. Queremos ver si un gate más fuerte
 *   en magnitud Cardwell y/o slope 1h filtra los SL_HIT sin cortar WIN.
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h39-cima-gates.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { buildBar15mIndicators } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import {
  build1hRsiPeaks, build1hRsiTroughs,
  findMostRecentPeak1h, findMostRecentTrough1h,
} from '../../framework/model/rsi-memory-1h';
import { SYMBOLS } from '../../framework/model/symbols';
import {
  mkBucket, addTrade, pWr, pIsWr, pOosWr, pDelta, pStab,
  type Bucket, type ModelTrade,
} from '../../framework/model/stats';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

// Gates a probar
const LH_MAGNITUDE_THRESHOLD = 8;   // Gate A: Cardwell con peso real
const RSI1H_SLOPE_HOURS       = 4;   // Gate B: declive en las últimas N horas

// ─── Tipo extendido con features extra ───────────────────────────────────────

interface ExtTrade extends ModelTrade {
  lhMagnitude:   number;
  isCardwell:    boolean;
  rsi1hSlope4h:  number;   // rsi1h actual - rsi1h hace 4h (negativo = declive)
}

// ─── Colector ─────────────────────────────────────────────────────────────────

async function collectSymbol(sym: string): Promise<ExtTrade[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);
  if (bars15m.length < 200) return [];

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);

  const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
  const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48,
    thresholdLong:  52,
    from: FROM,
    to:   TO,
  });

  const trades: ExtTrade[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (i + 1 >= bars15m.length) continue;
    if (m1Rsi >= 60 || m1Rsi <= 40) continue;  // solo CIMA, no M1A

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;
    const sim  = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const win   = sim.result === 'TP';
    const isOos = signal.ts >= FROM_OOS;

    const prev1h = dir === 'SHORT'
      ? findMostRecentPeak1h(peaks1h, signal.ts)
      : findMostRecentTrough1h(troughs1h, signal.ts);

    const wickRatio = bb15m[i]?.wickRatio;

    const result = detectCima(
      signal, drop, prev1h, wickRatio,
      signal.ctx4h.macdHistSlope,
      signal.ctx1h.macdHistSlope,
    );
    if (!result || !result.fires) continue;

    // ── Gate B: RSI 1h slope en las últimas 4h ──────────────────────────────
    // Buscamos el índice 1h correspondiente al timestamp de la señal.
    // Los timestamps de bars1h vienen en ms del fetcher (igual que signal.ts).
    const signalTs = signal.ts;
    const slotMs   = RSI1H_SLOPE_HOURS * 3_600_000;
    let idxNow  = -1;
    let idxPrev = -1;

    for (let j = bars1h.length - 1; j >= 0; j--) {
      const ts1h = bars1h[j].ts;  // ya en ms — no multiplicar por 1000
      if (idxNow === -1 && ts1h <= signalTs) idxNow = j;
      if (idxNow !== -1 && ts1h <= signalTs - slotMs) { idxPrev = j; break; }
    }

    const rsi1hSlope4h = (idxNow >= 0 && idxPrev >= 0)
      ? rsi1hArr[idxNow] - rsi1hArr[idxPrev]
      : 0;

    // Datos Cardwell del lupa result
    const lhMagnitude = result.lupaCima?.lhMagnitude ?? 0;
    const isCardwell  = result.lupaCima?.isCardwell  ?? false;

    trades.push({
      ts: signal.ts, sym, dir,
      mechanism:    'CIMA',
      score:        result.score,
      capitalRatio: result.capitalRatio,
      conviction:   result.conviction,
      isOos, win,
      validated:    result.validated,
      lhMagnitude,
      isCardwell,
      rsi1hSlope4h,
    });
  }

  return trades;
}

// ─── Formato tabla ────────────────────────────────────────────────────────────

const W = 120;

function fmt(b: Bucket): string {
  if (b.n === 0) return '    0 │   —   │    —   │     —   │  —  │   —   ';
  const d = pDelta(b);
  return (
    `${String(b.n).padStart(5)} │ ${pWr(b).toFixed(1).padStart(5)} │` +
    ` ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │` +
    `  ${pStab(b)}  │ ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp`
  );
}

const HDR = ' Variante                                        │     N │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS';
const SEP = '─'.repeat(W);

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  console.log('═'.repeat(W));
  console.log(' H39 — Investigación de gates CIMA: Cardwell fuerte + RSI 1h slope');
  console.log(` Gate A: lhMagnitude ≥ ${LH_MAGNITUDE_THRESHOLD}pp`);
  console.log(` Gate B: RSI 1h slope negativo (declive últimas ${RSI1H_SLOPE_HOURS}h) para SHORT, positivo para LONG`);
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log('═'.repeat(W));

  const allTrades: ExtTrade[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} cargando...\r`);
    const trades = await collectSymbol(sym);
    allTrades.push(...trades);
    process.stdout.write(`  ${sym.padEnd(16)} CIMA score≥5=${trades.filter(t => t.score >= 5).length}\n`);
  }

  const total = allTrades.length;
  console.log(`\nTotal CIMA score≥5 recolectadas: ${total}\n`);

  // ─── Tabla principal: por score threshold ─────────────────────────────────

  console.log('═'.repeat(W));
  console.log(' BASELINE (h38 — sin gates adicionales)');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (const th of [5, 6, 7]) {
    const b = mkBucket();
    allTrades.filter(t => t.score >= th).forEach(t => addTrade(b, t));
    console.log(` ${'Baseline score≥' + th}${''.padEnd(33 - ('score≥' + th).length)} │ ${fmt(b)}`);
  }

  // ─── Gate A: lhMagnitude ≥ 8 ─────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(` GATE A — lhMagnitude ≥ ${LH_MAGNITUDE_THRESHOLD}pp (Cardwell con peso real)`);
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (const th of [5, 6, 7]) {
    const bWith = mkBucket();
    const bWithout = mkBucket();
    allTrades.filter(t => t.score >= th).forEach(t => {
      if (t.lhMagnitude >= LH_MAGNITUDE_THRESHOLD) addTrade(bWith, t);
      else addTrade(bWithout, t);
    });
    console.log(` ${'score≥' + th + ' CON lhMag≥' + LH_MAGNITUDE_THRESHOLD}${''.padEnd(24)} │ ${fmt(bWith)}`);
    console.log(` ${'score≥' + th + ' SIN (lhMag<' + LH_MAGNITUDE_THRESHOLD + ')'}${''.padEnd(24)} │ ${fmt(bWithout)}`);
    console.log(SEP);
  }

  // ─── Gate B: RSI 1h slope ─────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(` GATE B — RSI 1h slope en declive (últimas ${RSI1H_SLOPE_HOURS}h al momento del pico)`);
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (const th of [5, 6, 7]) {
    const bWith = mkBucket();
    const bWithout = mkBucket();
    allTrades.filter(t => t.score >= th).forEach(t => {
      // SHORT: slope negativo (RSI 1h bajó en 4h) = bearish context
      // LONG:  slope positivo (RSI 1h subió en 4h) = bullish context
      const slopeOk = t.dir === 'SHORT'
        ? t.rsi1hSlope4h < 0
        : t.rsi1hSlope4h > 0;
      if (slopeOk) addTrade(bWith, t);
      else addTrade(bWithout, t);
    });
    console.log(` ${'score≥' + th + ' CON slope ok'}${''.padEnd(30)} │ ${fmt(bWith)}`);
    console.log(` ${'score≥' + th + ' SIN slope (contra tendencia 1h)'}${''.padEnd(12)} │ ${fmt(bWithout)}`);
    console.log(SEP);
  }

  // ─── Gate AB combinado ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(` GATE AB — Ambos: lhMagnitude ≥ ${LH_MAGNITUDE_THRESHOLD}pp AND RSI 1h slope ok`);
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (const th of [5, 6, 7]) {
    const bAB = mkBucket();
    const bNone = mkBucket();
    const bOnlyA = mkBucket();
    const bOnlyB = mkBucket();
    allTrades.filter(t => t.score >= th).forEach(t => {
      const gateA = t.lhMagnitude >= LH_MAGNITUDE_THRESHOLD;
      const gateB = t.dir === 'SHORT' ? t.rsi1hSlope4h < 0 : t.rsi1hSlope4h > 0;
      if (gateA && gateB)       addTrade(bAB, t);
      else if (gateA && !gateB) addTrade(bOnlyA, t);
      else if (!gateA && gateB) addTrade(bOnlyB, t);
      else                      addTrade(bNone, t);
    });
    console.log(` ${'score≥' + th + ' A+B (lhMag≥8 AND slope ok)'}${''.padEnd(18)} │ ${fmt(bAB)}`);
    console.log(` ${'score≥' + th + ' solo A (lhMag≥8, slope malo)'}${''.padEnd(16)} │ ${fmt(bOnlyA)}`);
    console.log(` ${'score≥' + th + ' solo B (slope ok, lhMag<8)'}${''.padEnd(18)} │ ${fmt(bOnlyB)}`);
    console.log(` ${'score≥' + th + ' ninguno'}${''.padEnd(36)} │ ${fmt(bNone)}`);
    console.log(SEP);
  }

  // ─── Distribución lhMagnitude ─────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' DISTRIBUCIÓN lhMagnitude — score≥5 (separado WIN vs SL_HIT, OOS only)');
  console.log('═'.repeat(W));
  console.log(' Bucket lhMag        │  WIN  │ SL_HIT │  Total │  WR%');
  console.log(SEP);

  const oosT = allTrades.filter(t => t.score >= 5 && t.isOos);
  const buckets = [
    { label: 'sin previo (=0)', filter: (t: ExtTrade) => !t.isCardwell },
    { label: '0 < lhMag < 5',   filter: (t: ExtTrade) => t.isCardwell && t.lhMagnitude < 5  },
    { label: '5 ≤ lhMag < 8',   filter: (t: ExtTrade) => t.lhMagnitude >= 5 && t.lhMagnitude < 8 },
    { label: '8 ≤ lhMag < 12',  filter: (t: ExtTrade) => t.lhMagnitude >= 8 && t.lhMagnitude < 12 },
    { label: '12 ≤ lhMag < 16', filter: (t: ExtTrade) => t.lhMagnitude >= 12 && t.lhMagnitude < 16 },
    { label: 'lhMag ≥ 16',      filter: (t: ExtTrade) => t.lhMagnitude >= 16 },
  ];

  for (const { label, filter } of buckets) {
    const subset = oosT.filter(filter);
    const wins   = subset.filter(t => t.win).length;
    const losses = subset.length - wins;
    const wr     = subset.length > 0 ? (wins / subset.length * 100).toFixed(1) : '—';
    console.log(` ${label.padEnd(20)} │ ${String(wins).padStart(5)} │ ${String(losses).padStart(6)} │ ${String(subset.length).padStart(6)} │ ${String(wr).padStart(5)}%`);
  }

  // ─── Distribución RSI 1h slope ────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' DISTRIBUCIÓN RSI 1h slope — score≥5 SHORT (OOS only)');
  console.log('═'.repeat(W));
  console.log(' Bucket slope 4h     │  WIN  │ SL_HIT │  Total │  WR%');
  console.log(SEP);

  const oosShort = allTrades.filter(t => t.score >= 5 && t.isOos && t.dir === 'SHORT');
  const slopeBuckets = [
    { label: 'slope < -10pp',    filter: (t: ExtTrade) => t.rsi1hSlope4h < -10 },
    { label: '-10 ≤ slope < -5', filter: (t: ExtTrade) => t.rsi1hSlope4h >= -10 && t.rsi1hSlope4h < -5 },
    { label: '-5 ≤ slope < 0',   filter: (t: ExtTrade) => t.rsi1hSlope4h >= -5 && t.rsi1hSlope4h < 0 },
    { label: '0 ≤ slope < 5',    filter: (t: ExtTrade) => t.rsi1hSlope4h >= 0 && t.rsi1hSlope4h < 5 },
    { label: 'slope ≥ 5pp',      filter: (t: ExtTrade) => t.rsi1hSlope4h >= 5 },
  ];

  for (const { label, filter } of slopeBuckets) {
    const subset = oosShort.filter(filter);
    const wins   = subset.filter(t => t.win).length;
    const losses = subset.length - wins;
    const wr     = subset.length > 0 ? (wins / subset.length * 100).toFixed(1) : '—';
    console.log(` ${label.padEnd(20)} │ ${String(wins).padStart(5)} │ ${String(losses).padStart(6)} │ ${String(subset.length).padStart(6)} │ ${String(wr).padStart(5)}%`);
  }

  // ─── Gate B desglosado por dirección ─────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' GATE B POR DIRECCIÓN — score≥5, IS vs OOS');
  console.log('═'.repeat(W));
  console.log(HDR);
  console.log(SEP);

  for (const dir of ['SHORT', 'LONG'] as const) {
    const byDir = allTrades.filter(t => t.score >= 5 && t.dir === dir);
    const bOk   = mkBucket();
    const bNok  = mkBucket();
    byDir.forEach(t => {
      const ok = dir === 'SHORT' ? t.rsi1hSlope4h < 0 : t.rsi1hSlope4h > 0;
      if (ok) addTrade(bOk, t); else addTrade(bNok, t);
    });
    console.log(` ${dir} slope ok   ${''.padEnd(32)} │ ${fmt(bOk)}`);
    console.log(` ${dir} slope malo ${''.padEnd(31)} │ ${fmt(bNok)}`);
    console.log(SEP);
  }

  console.log('\n' + '═'.repeat(W));
  console.log(' Interpretación:');
  console.log('   Gate A útil si: CON lhMag≥8 tiene OOS significativamente > SIN');
  console.log('   Gate B útil si: slope ok tiene OOS significativamente > slope en contra');
  console.log('   Ambos deben mantener N razonable (no cortar >60% del volumen)');
  console.log('═'.repeat(W));
}

run().catch(console.error);
