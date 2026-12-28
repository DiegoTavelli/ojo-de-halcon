/**
 * h48-market-mood-15m.ts
 *
 * Valida el Market Mood Gate (framework/model/market-mood.ts) sobre señales CIMA reales.
 *
 * HIPÓTESIS:
 *   - NOISY (CI 15m subiendo): WR% menor → candidato a veto
 *   - CLEAN (CI 15m bajando): WR% mayor → entrada con confianza
 *   - NEUTRAL: comportamiento base
 *
 * VALIDACIÓN h47 previa: el look-ahead bias en peak 1h es mínimo (-0.1pp OOS).
 * Los números de esta prueba reflejan la realidad del sistema en producción.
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
import { buildMarketMood15m, type MarketMoodLabel, DEFAULT_MOOD_CONFIG } from '../../framework/model/market-mood';

const SYM      = 'SOLUSDT';
const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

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

interface TradeResult {
  ts:       number;
  isOos:    boolean;
  win:      boolean;
  mood:     MarketMoodLabel;
  ciNow:    number;
  ciDelta:  number;
  adxNow:   number;
  adxDelta: number;
}

function wr(arr: TradeResult[]): number {
  return arr.length ? arr.filter(t => t.win).length / arr.length * 100 : 0;
}

function icon(w: number): string {
  return w >= 88 ? '✅' : w >= 80 ? '⚠️ ' : '❌';
}

function row(label: string, isArr: TradeResult[], oosArr: TradeResult[]): string {
  const ic = icon(wr(oosArr));
  return ` ${label.padEnd(12)}  ${wr(isArr).toFixed(1).padStart(7)}%  ${String(isArr.length).padStart(6)}  ${ic} ${wr(oosArr).toFixed(1).padStart(6)}%  ${String(oosArr.length).padStart(6)}`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(72));
  console.log(' H48 — Market Mood Gate 15m — validación sobre señales CIMA');
  console.log(` Config: CI period=${DEFAULT_MOOD_CONFIG.ciPeriod} | ADX period=${DEFAULT_MOOD_CONFIG.adxPeriod}`);
  console.log(` Delta: ${DEFAULT_MOOD_CONFIG.deltaBars} velas (1h) | NOISY: ciDelta>+${DEFAULT_MOOD_CONFIG.noisyCiDelta} | CLEAN: ciDelta<${DEFAULT_MOOD_CONFIG.cleanCiDelta}`);
  console.log(' Símbolo: SOLUSDT | IS: 2024-06→2025-06 | OOS: 2025-06→hoy');
  console.log('═'.repeat(72) + '\n');

  process.stdout.write('  Fetching datos... ');
  const bars4h  = await fetchCandles(SYM, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(SYM, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(SYM, '15m', FROM - 8 * 3600_000, TO, false);
  console.log(`4h=${bars4h.length} 1h=${bars1h.length} 15m=${bars15m.length}\n`);

  const map4h    = build4hContextMap(bars4h);
  const map1h    = build1hContextMap(bars1h);
  const rsi15m   = calcWilderRsi(bars15m.map(b => b.c));
  const rsi1hArr = calcWilderRsi(bars1h.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);

  process.stdout.write('  Calculando Market Mood 15m... ');
  const mood15m = buildMarketMood15m(bars15m);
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

    const m = mood15m[i];
    trades.push({
      ts:       signal.ts,
      isOos:    signal.ts >= FROM_OOS,
      win:      sim.result === 'TP',
      mood:     m.mood,
      ciNow:    m.ciNow,
      ciDelta:  m.ciDelta,
      adxNow:   m.adxNow,
      adxDelta: m.adxDelta,
    });
  }

  const is  = trades.filter(t => !t.isOos);
  const oos = trades.filter(t =>  t.isOos);

  // ── Tabla por Mood ─────────────────────────────────────────────────────────

  const header = ` ${'Bucket'.padEnd(12)}  ${'IS WR%'.padStart(8)}  ${'IS N'.padStart(6)}  ${'OOS WR%'.padStart(8)}  ${'OOS N'.padStart(6)}`;
  const sep    = '─'.repeat(72);

  console.log('═'.repeat(72));
  console.log(' RESULTADO — WR% por Market Mood (CI delta 15m)');
  console.log(sep);
  console.log(header);
  console.log(sep);

  for (const mood of ['NOISY', 'NEUTRAL', 'CLEAN'] as MarketMoodLabel[]) {
    console.log(row(mood, is.filter(t => t.mood === mood), oos.filter(t => t.mood === mood)));
  }

  const wrNoisy  = wr(oos.filter(t => t.mood === 'NOISY'));
  const wrNeutral = wr(oos.filter(t => t.mood === 'NEUTRAL'));
  const wrClean  = wr(oos.filter(t => t.mood === 'CLEAN'));
  const diffGate = wrClean - wrNoisy;

  console.log(sep);
  console.log(` CLEAN vs NOISY: ${diffGate >= 0 ? '+' : ''}${diffGate.toFixed(1)}pp`);

  // ── Simulación con veto NOISY ──────────────────────────────────────────────

  const oosFiltered = oos.filter(t => t.mood !== 'NOISY');
  const nVetoed     = oos.filter(t => t.mood === 'NOISY').length;

  console.log('\n' + '═'.repeat(72));
  console.log(' SIMULACIÓN — qué pasa si vetamos NOISY en OOS');
  console.log(sep);
  console.log(` Sin gate:     WR% ${wr(oos).toFixed(1)}%  N=${oos.length}`);
  console.log(` Con gate:     WR% ${wr(oosFiltered).toFixed(1)}%  N=${oosFiltered.length}  (vetados: ${nVetoed} trades, ${(nVetoed/oos.length*100).toFixed(1)}%)`);
  console.log(` Mejora:       ${(wr(oosFiltered) - wr(oos)).toFixed(1)}pp`);

  // ── Breakdown CI nivel ─────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' BREAKDOWN — CI nivel en señal (OOS, sin filtro mood)');
  console.log(sep);
  const ciLevels = [
    { label: 'CI < 45',    fn: (t: TradeResult) => t.ciNow < 45 },
    { label: 'CI 45–55',   fn: (t: TradeResult) => t.ciNow >= 45 && t.ciNow < 55 },
    { label: 'CI 55–61.8', fn: (t: TradeResult) => t.ciNow >= 55 && t.ciNow < 61.8 },
    { label: 'CI > 61.8',  fn: (t: TradeResult) => t.ciNow >= 61.8 },
  ];
  console.log(` ${'Nivel'.padEnd(12)}  ${'OOS WR%'.padStart(8)}  ${'N'.padStart(6)}`);
  console.log(sep);
  for (const b of ciLevels) {
    const sub = oos.filter(b.fn);
    const w   = wr(sub);
    console.log(` ${b.label.padEnd(12)}  ${icon(w)} ${w.toFixed(1).padStart(6)}%  ${String(sub.length).padStart(6)}`);
  }

  // ── ADX delta breakdown ────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' BREAKDOWN — ADX delta 15m en señal (OOS, sin filtro mood)');
  console.log(sep);
  const adxBuckets = [
    { label: 'ADX subiendo', fn: (t: TradeResult) => t.adxDelta > +1.5 },
    { label: 'ADX estable',  fn: (t: TradeResult) => t.adxDelta >= -1.5 && t.adxDelta <= 1.5 },
    { label: 'ADX bajando',  fn: (t: TradeResult) => t.adxDelta < -1.5 },
  ];
  console.log(` ${'Bucket'.padEnd(14)}  ${'OOS WR%'.padStart(8)}  ${'N'.padStart(6)}`);
  console.log(sep);
  for (const b of adxBuckets) {
    const sub = oos.filter(b.fn);
    const w   = wr(sub);
    console.log(` ${b.label.padEnd(14)}  ${icon(w)} ${w.toFixed(1).padStart(6)}%  ${String(sub.length).padStart(6)}`);
  }

  // ── Veredicto ──────────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' VEREDICTO');
  console.log('═'.repeat(72));
  console.log(` Total trades: IS=${is.length} OOS=${oos.length}`);

  if (diffGate >= 5) {
    console.log(` ✅ Market Mood Gate DISCRIMINA: +${diffGate.toFixed(1)}pp (CLEAN vs NOISY en OOS)`);
    const mejora = wr(oosFiltered) - wr(oos);
    if (mejora >= 1) {
      console.log(` ✅ Veto NOISY mejora WR% OOS en +${mejora.toFixed(1)}pp vetando ${(nVetoed/oos.length*100).toFixed(1)}% de trades`);
      console.log('    → Candidato para integración en producción (LOG_ONLY primero)');
    } else {
      console.log(` ⚠️  El veto mejora poco el WR% total (+${mejora.toFixed(1)}pp) aunque el discriminador sí funciona.`);
      console.log('    → Revisar si NOISY N es suficiente para ser estadísticamente concluyente.');
    }
  } else {
    console.log(` ❌ Market Mood Gate no discrimina suficiente: +${diffGate.toFixed(1)}pp (umbral: ≥5pp)`);
    console.log('    → No implementar veto aún. Revisar thresholds.');
  }

  console.log('\n' + '═'.repeat(72));
  console.log(' FIN H48');
  console.log('═'.repeat(72));
}

main().catch(console.error);
