/**
 * h47-lookahead-bias-cima.ts
 *
 * Testa si CIMA tiene look-ahead bias en la detección de picos 1h.
 *
 * PROBLEMA IDENTIFICADO:
 *   build1hRsiPeaks() marca el pico en bar[i] usando rsi[i+1] (look-ahead).
 *   En backtesting, una señal 15m a las (peak.ts + 15min) puede YA usar ese pico.
 *   En live, el pico solo está confirmado cuando bar[i+1] cierra (1h después).
 *
 * TEST:
 *   ESTÁNDAR  → peak.ts < signal.ts         (comportamiento actual)
 *   LIVE-LIKE → peak.ts + 3600000 ≤ signal.ts  (pico debe tener ≥1h de confirmación)
 *
 * Si LIVE-LIKE tiene WR% significativamente menor → bias real que infla el backtesting.
 * Si similar → el bias es mínimo y el sistema es robusto.
 *
 * Símbolo: SOLUSDT (mayor volumen de señales, más representativo)
 * IS:  2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h47-lookahead-bias-cima.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { buildBar15mIndicators, extractFeatures } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import { detectCima } from '../../framework/model/detector';
import { build1hRsiPeaks, build1hRsiTroughs, type Rsi1hExtreme } from '../../framework/model/rsi-memory-1h';

const SYM      = 'SOLUSDT';
const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function findPeak(
  peaks: Rsi1hExtreme[],
  signalTs: number,
  extraDelayMs: number,  // 0 = estándar, 3600000 = live-like
  lookbackMs = 16 * 3_600_000,
): Rsi1hExtreme | null {
  const cutoff = signalTs - lookbackMs;
  let best: Rsi1hExtreme | null = null;
  for (const e of peaks) {
    // peak debe ser anterior a signal.ts - extraDelay (en live-like: también debió haberse confirmado)
    if (e.ts + extraDelayMs <= signalTs && e.ts >= cutoff) {
      if (!best || e.ts > best.ts) best = e;
    }
  }
  return best;
}

interface TradeResult {
  ts: number;
  dir: string;
  isOos: boolean;
  win: boolean;
  score: number;
  peakTs: number;
  delayH: number; // horas entre peak y signal
}

async function collectCima(
  peaks1h: Rsi1hExtreme[],
  troughs1h: Rsi1hExtreme[],
  bars15m: any[],
  bars1h: any[],
  rsi15m: number[],
  rsi1hArr: number[],
  bb15m: any[],
  map4h: any,
  map1h: any,
  atrRatioArr: number[],
  s1Arr4h: string[],
  bars4hTs: number[],
  extraDelayMs: number,
): Promise<TradeResult[]> {
  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 48,
    thresholdLong:  52,
    from: FROM,
    to:   TO,
  });

  const trades: TradeResult[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (m1Rsi < 48 || m1Rsi >= 62) continue; // solo CIMA range
    if (i + 1 >= bars15m.length) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

    const prev1h = dir === 'SHORT'
      ? findPeak(peaks1h,   signal.ts, extraDelayMs)
      : findPeak(troughs1h, signal.ts, extraDelayMs);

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
    const slope  = (idxNow >= 0 && idxPrev >= 0) ? rsi1hArr[idxNow] - rsi1hArr[idxPrev] : 0;
    const slopeOk = dir === 'SHORT' ? slope < 0 : slope > 0;
    if (!slopeOk) continue;

    const sim = simulateTrade(signal, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const delayH = prev1h ? (signal.ts - prev1h.ts) / 3_600_000 : 99;

    trades.push({
      ts: signal.ts,
      dir,
      isOos: signal.ts >= FROM_OOS,
      win: sim.result === 'TP',
      score: result.score,
      peakTs: prev1h?.ts ?? 0,
      delayH,
    });
  }

  return trades;
}

function stats(trades: TradeResult[]) {
  const is  = trades.filter(t => !t.isOos);
  const oos = trades.filter(t =>  t.isOos);
  const wr  = (arr: TradeResult[]) => arr.length ? arr.filter(t => t.win).length / arr.length * 100 : 0;
  return {
    isN:   is.length,  isWr:  wr(is),
    oosN:  oos.length, oosWr: wr(oos),
    total: trades.length,
  };
}

function delayBuckets(trades: TradeResult[]) {
  const oos = trades.filter(t => t.isOos);
  const buckets = [
    { label: '< 1h',   fn: (t: TradeResult) => t.delayH < 1 },
    { label: '1h–3h',  fn: (t: TradeResult) => t.delayH >= 1 && t.delayH < 3 },
    { label: '3h–6h',  fn: (t: TradeResult) => t.delayH >= 3 && t.delayH < 6 },
    { label: '6h–16h', fn: (t: TradeResult) => t.delayH >= 6 },
  ];
  return buckets.map(b => {
    const sub = oos.filter(b.fn);
    const wr  = sub.length ? sub.filter(t => t.win).length / sub.length * 100 : 0;
    return { label: b.label, n: sub.length, wr };
  });
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('═'.repeat(72));
  console.log(' H47 — Look-ahead bias CIMA — SOLUSDT');
  console.log(' ESTÁNDAR:  peak.ts < signal.ts          (actual)');
  console.log(' LIVE-LIKE: peak.ts + 1h ≤ signal.ts    (espera confirmación)');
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
  const s1Arr4h  = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as string);
  const bars4hTs = bars4h.map(b => b.ts);
  const atrRatioArr = new Array(bars4h.length).fill(1);

  const peaks1h   = build1hRsiPeaks(bars1h, rsi1hArr);
  const troughs1h = build1hRsiTroughs(bars1h, rsi1hArr);

  process.stdout.write('  Corriendo CIMA estándar... ');
  const tradesStd = await collectCima(
    peaks1h, troughs1h, bars15m, bars1h, rsi15m, rsi1hArr, bb15m,
    map4h, map1h, atrRatioArr, s1Arr4h, bars4hTs, 0,
  );
  console.log(`${tradesStd.length} trades`);

  process.stdout.write('  Corriendo CIMA live-like... ');
  const tradesLive = await collectCima(
    peaks1h, troughs1h, bars15m, bars1h, rsi15m, rsi1hArr, bb15m,
    map4h, map1h, atrRatioArr, s1Arr4h, bars4hTs, 3_600_000,
  );
  console.log(`${tradesLive.length} trades\n`);

  const sStd  = stats(tradesStd);
  const sLive = stats(tradesLive);

  // ── Tabla comparativa ──────────────────────────────────────────────────────

  console.log('─'.repeat(72));
  console.log(' COMPARACIÓN IS/OOS');
  console.log('─'.repeat(72));
  console.log(` ${'Variante'.padEnd(12)}  ${'IS WR%'.padStart(8)}  ${'IS N'.padStart(6)}  ${'OOS WR%'.padStart(8)}  ${'OOS N'.padStart(6)}`);
  console.log('─'.repeat(72));

  const fmt = (s: ReturnType<typeof stats>, label: string) =>
    ` ${label.padEnd(12)}  ${s.isWr.toFixed(1).padStart(7)}%  ${String(s.isN).padStart(6)}  ${s.oosWr.toFixed(1).padStart(7)}%  ${String(s.oosN).padStart(6)}`;

  console.log(fmt(sStd,  'ESTÁNDAR'));
  console.log(fmt(sLive, 'LIVE-LIKE'));
  console.log('─'.repeat(72));

  const diffOos = sStd.oosWr - sLive.oosWr;
  const tradosExcluidos = sStd.total - sLive.total;
  console.log(` Diferencia OOS: ${diffOos >= 0 ? '+' : ''}${diffOos.toFixed(1)}pp`);
  console.log(` Trades excluidos por delay <1h: ${tradosExcluidos} (${(tradosExcluidos/sStd.total*100).toFixed(1)}% del total estándar)`);

  // ── Breakdown por delay (solo estándar, en OOS) ────────────────────────────

  console.log('\n─'.replace('\n','') + '─'.repeat(71));
  console.log(' WR% OOS por tiempo transcurrido desde el pico 1h → señal');
  console.log(' (cuánto tiempo pasó entre el pico 1h detectado y la entrada)');
  console.log('─'.repeat(72));
  console.log(` ${'Delay'.padEnd(10)}  ${'OOS WR%'.padStart(8)}  ${'N'.padStart(6)}`);
  console.log('─'.repeat(72));

  const buckets = delayBuckets(tradesStd);
  for (const b of buckets) {
    const ok = b.wr >= 84 ? '✅' : b.wr >= 75 ? '⚠️ ' : '❌';
    console.log(` ${b.label.padEnd(10)}  ${ok} ${b.wr.toFixed(1).padStart(6)}%  ${String(b.n).padStart(6)}`);
  }

  // ── Veredicto ──────────────────────────────────────────────────────────────

  console.log('\n' + '═'.repeat(72));
  console.log(' VEREDICTO');
  console.log('═'.repeat(72));

  if (Math.abs(diffOos) < 2) {
    console.log(' ✅ Bias mínimo: ESTÁNDAR y LIVE-LIKE tienen WR% similar.');
    console.log('    El look-ahead de 1h en peak detection NO infla el WR% del backtesting.');
    console.log('    El mecanismo es robusto — la preocupación no aplica para CIMA en SOL.');
  } else if (diffOos >= 2 && diffOos < 5) {
    console.log(` ⚠️  Bias moderado: +${diffOos.toFixed(1)}pp en ESTÁNDAR vs LIVE-LIKE.`);
    console.log('    El backtesting sobreestima ligeramente el WR% real.');
    console.log('    Considerar ajustar el framework para usar peak.ts + 1h como mínimo.');
  } else {
    console.log(` ❌ Bias significativo: +${diffOos.toFixed(1)}pp en ESTÁNDAR vs LIVE-LIKE.`);
    console.log('    El backtesting infla el WR% por usar picos no confirmados todavía.');
    console.log('    ACCIÓN: cambiar findMostRecentPeak1h para exigir peak.ts + 3600000 ≤ signal.ts');
  }

  // Análisis de delay
  const bestBucket = [...buckets].sort((a,b) => b.wr - a.wr)[0];
  const worstBucket = [...buckets].filter(b => b.n > 10).sort((a,b) => a.wr - b.wr)[0];
  if (bestBucket && worstBucket && bestBucket.label !== worstBucket.label) {
    const gap = bestBucket.wr - worstBucket.wr;
    if (gap >= 5) {
      console.log(`\n ⚡ INSIGHT: trades con delay ${bestBucket.label} tienen +${gap.toFixed(1)}pp WR% vs delay ${worstBucket.label}`);
      console.log('    → El tiempo desde el pico SÍ afecta la calidad de la señal.');
    }
  }

  console.log('\n' + '═'.repeat(72));
  console.log(' FIN H47');
  console.log('═'.repeat(72));
}

main().catch(console.error);
