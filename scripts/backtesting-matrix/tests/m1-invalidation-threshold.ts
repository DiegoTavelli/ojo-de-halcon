/**
 * tests/m1-invalidation-threshold.ts
 *
 * Valida cuántas trades válidas (A + B) serían canceladas si el RSI 15m
 * rebota X puntos por encima del M1 antes de llegar al TP/SL.
 *
 * Mide para cada trade: max RSI en los primeros N bars post-M1
 * y simula qué pasa si se aplica invalidación +2, +3, +4, +5, +7.
 *
 * Resultado esperado: +2 cancela muchas trades válidas (ruido 15m),
 * +5 es más selectivo y solo cancela trades donde el momentum realmente revertiò.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { extractFeatures } from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio } from '../framework/indicators/index';
import type { ImpulseState } from '../framework/indicators/index';
import type { BarContext4h } from '../framework/data/context-builder';

// ── Config ────────────────────────────────────────────────────────────────────

const SYMBOLS = [
  'SOLUSDT','ETHUSDT','BTCUSDT','XRPUSDT','ADAUSDT',
  'AVAXUSDT','LINKUSDT','NEARUSDT','INJUSDT','BNBUSDT',
];

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const THRESHOLDS = [2, 3, 4, 5, 7, 99]; // 99 = sin invalidación (baseline)

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  // acumuladores por threshold
  const counts: Record<number, { kept: number; cancelled: number; keptTP: number; cancelledTP: number }> =
    Object.fromEntries(THRESHOLDS.map(t => [t, { kept: 0, cancelled: 0, keptTP: 0, cancelledTP: 0 }]));

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);

    const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
    const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
    const bars15m = await fetchCandles(sym, '15m', FROM - 8*3600_000, TO, false);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    const closes15m  = bars15m.map(b => b.c);
    const rsi15m     = calcWilderRsi(closes15m);
    const bb15m      = calcBB(closes15m);
    const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
    const atrRatio4h = calcAtrRatio(atr4hArr);
    const bars4hTs   = bars4h.map(b => b.ts);
    const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as ImpulseState);

    const signals = scanSignals(bars15m, map4h, map1h, {
      from: FROM, to: TO,
      thresholdShort: 60, thresholdLong: 40,
    }).filter(s => s.c0Ok && s.fgOk);

    let symCount = 0;

    for (const sig of signals) {
      const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio4h, s1Arr4h as string[], bars4hTs);
      if (!ft) continue;
      const threshold = ft.lupaScoreV3 > 0
        ? (sig.ctx1h.rsi < 55 && sig.dir === 'SHORT' || sig.ctx1h.rsi > 45 && sig.dir === 'LONG' ? 5 : 7)
        : 4;
      if (ft.lupaScoreV3 < threshold) continue;

      const sim = simulateTrade(sig, bars15m, {});
      if (sim.result === 'OPEN') continue;

      const m1Idx = sig.m1Idx;
      const dir   = sig.dir;
      const m1Rsi = rsi15m[m1Idx - 1]; // pico confirmado = barra anterior al confirmador
      if (isNaN(m1Rsi)) continue;

      // Máximo RSI adverso en los bars post-M1 hasta que se resuelve
      const endIdx = Math.min(m1Idx + sim.bars + 1, bars15m.length - 1);
      let maxAdverse = dir === 'SHORT' ? -Infinity : Infinity;
      for (let j = m1Idx; j <= endIdx; j++) {
        const r = rsi15m[j];
        if (isNaN(r)) continue;
        if (dir === 'SHORT' && r > maxAdverse) maxAdverse = r;
        if (dir === 'LONG'  && r < maxAdverse) maxAdverse = r;
      }

      const bounce = dir === 'SHORT' ? maxAdverse - m1Rsi : m1Rsi - maxAdverse;
      const isTP   = sim.result === 'TP';

      for (const thr of THRESHOLDS) {
        const invalidated = bounce > thr;
        if (invalidated) {
          counts[thr].cancelled++;
          if (isTP) counts[thr].cancelledTP++;
        } else {
          counts[thr].kept++;
          if (isTP) counts[thr].keptTP++;
        }
      }
      symCount++;
    }

    console.log(`${symCount} trades`);
  }

  // ── Tabla de resultados ───────────────────────────────────────────────────
  console.log('\n┌─────────────────────────────────────────────────────────────────────────┐');
  console.log('│  Umbral  │  Kept   │  WR kept  │  Cancelled  │  WR cancel  │  % cancel  │');
  console.log('├─────────────────────────────────────────────────────────────────────────┤');

  for (const thr of THRESHOLDS) {
    const c  = counts[thr];
    const total = c.kept + c.cancelled;
    const wrK = c.kept    > 0 ? (c.keptTP    / c.kept    * 100).toFixed(1) : '-';
    const wrC = c.cancelled > 0 ? (c.cancelledTP / c.cancelled * 100).toFixed(1) : '-';
    const pct = total > 0 ? (c.cancelled / total * 100).toFixed(1) : '0';
    const label = thr === 99 ? 'sin inval' : `M1+${thr}pt `;
    console.log(`│  ${label}  │  ${String(c.kept).padStart(5)}  │  ${String(wrK).padStart(6)}%  │  ${String(c.cancelled).padStart(9)}  │  ${String(wrC).padStart(9)}%  │  ${String(pct).padStart(8)}%  │`);
  }
  console.log('└─────────────────────────────────────────────────────────────────────────┘');
  console.log('\n  Lectura:');
  console.log('  - "Kept WR" = win rate de trades que NO serían invalidadas por ese umbral');
  console.log('  - "Cancel WR" = win rate de las que SE cancelarían (si > baseline WR = bueno cancelarlas)');
  console.log('  - "% cancel" = % del total que se descarta');
}

main().catch(console.error);
