/**
 * LOCK MATRIX — Trailing Lock proporcional al ATR
 *
 * Contexto: con SL/TP ATR×0.20 simétrico 1:1, las comisiones hacen que
 * la expectativa sea levemente negativa en neto. Un trailing lock que activa
 * cuando el trade avanza X% hacia el TP y mueve el SL a Y% del recorrido
 * puede mejorar la expectativa por trade.
 *
 * Sweep: [triggerPct] × [lockPct] para todas las combinaciones razonables
 * Métricas: WR%, avgWin (×R), avgLoss (×R), expectativa (= WR×W - (1-WR)×L)
 *
 * Símbolos: SOL + NEAR + LINK + ADA (señales M1A validadas OOS)
 *
 * Ejecutar:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/lock-matrix.ts
 */

import { fetchCandles }                          from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap }  from '../framework/data/context-builder';
import { scanSignals }                           from '../framework/engine/signal-scanner';
import { extractFeatures }                       from '../framework/engine/feature-extractor';
import { calcWilderRsi, calcBB, calcAtrRatio }   from '../framework/indicators/index';
import type { RawSignal }                        from '../framework/engine/signal-scanner';
import type { BarContext4h }                     from '../framework/data/context-builder';
import type { Bar }                              from '../framework/data/fetcher';

// ─── Config ──────────────────────────────────────────────────────────────────

const SYMBOLS  = ['SOLUSDT', 'NEARUSDT', 'LINKUSDT', 'ADAUSDT'] as const;
const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;
const RR_RATIO = 1.0;
const MAX_BARS = 192;   // 48h en 15m

// ─── Parámetros de lock a explorar ───────────────────────────────────────────
// triggerPct: cuando el precio avanza este % del recorrido entry→TP, activa el lock
// lockPct:    el SL se mueve a este % del recorrido entry→TP (siempre < trigger)

// Un solo lock stage (el más común y fácil de entender)
const TRIGGER_PCTS  = [0.50, 0.60, 0.70, 0.80, 0.90] as const;
const LOCK_OFFSETS  = [0.10, 0.20, 0.30] as const;  // lock = trigger - offset

// Además: cascada de 2 locks simultáneos (trigger1/lock1 y trigger2/lock2)
const CASCADE_COMBOS: [number, number, number, number][] = [
  [0.50, 0.00, 0.80, 0.60],   // 50%→BE + 80%→60%
  [0.60, 0.10, 0.90, 0.70],   // 60%→50% + 90%→70%
  [0.70, 0.40, 0.90, 0.70],   // 70%→30% + 90%→70%
];

// ─── Tipos ───────────────────────────────────────────────────────────────────

interface LockConfig {
  label:    string;
  stages:   { trigger: number; lock: number }[];  // trigger y lock en fracción del TP dist
}

interface TradeResult {
  result:   'TP' | 'SL' | 'LOCK';
  exitPct:  number;    // % del slDist ganado/perdido. +1.0 = TP completo, -1.0 = SL completo
  bars:     number;
}

// ─── Simulador con lock ───────────────────────────────────────────────────────

function simulateWithLock(
  signal:  RawSignal,
  bars15m: Bar[],
  lock:    LockConfig,
): TradeResult | null {
  const { m1Idx, dir, ctx4h } = signal;
  const bar     = bars15m[m1Idx];
  const entry   = bar.c;
  const extreme = dir === 'SHORT' ? bar.h : bar.l;
  const slDist  = Math.abs(extreme - entry) + ctx4h.atr * ATR_MULT;

  if (slDist <= 0) return null;

  const slBase  = dir === 'SHORT' ? entry + slDist : entry - slDist;
  const tpPrice = dir === 'SHORT' ? entry - slDist * RR_RATIO : entry + slDist * RR_RATIO;
  const tpDist  = Math.abs(tpPrice - entry);

  let currentSL = slBase;  // SL dinámico que se mueve cuando activa el lock

  for (let k = 1; k <= MAX_BARS && m1Idx + k < bars15m.length; k++) {
    const b = bars15m[m1Idx + k];

    // Calcular el progreso actual del precio hacia el TP (en la vela cerrada)
    const bestPrice = dir === 'SHORT' ? b.l : b.h;    // mejor punto de la vela
    const progress  = dir === 'SHORT'
      ? (entry - bestPrice) / tpDist
      : (bestPrice - entry) / tpDist;

    // Actualizar SL según stages de lock (el más favorable para el trader)
    for (const stage of lock.stages) {
      if (progress >= stage.trigger) {
        const newSL = dir === 'SHORT'
          ? entry - tpDist * stage.lock    // lock en % del recorrido TP
          : entry + tpDist * stage.lock;
        // Solo mover si mejora (SL sube para SHORT, baja para LONG)
        if (dir === 'SHORT' && newSL < currentSL) currentSL = newSL;
        if (dir === 'LONG'  && newSL > currentSL) currentSL = newSL;
      }
    }

    // Check TP
    if (dir === 'SHORT' && b.l <= tpPrice) {
      return { result: 'TP', exitPct: +RR_RATIO, bars: k };
    }
    if (dir === 'LONG'  && b.h >= tpPrice) {
      return { result: 'TP', exitPct: +RR_RATIO, bars: k };
    }

    // Check SL (puede ser el lock activado o el SL original)
    if (dir === 'SHORT' && b.h >= currentSL) {
      const exitPct = (entry - currentSL) / slDist;  // fracción del SL ganada
      const result  = exitPct > 0.05 ? 'LOCK' : 'SL';
      return { result, exitPct, bars: k };
    }
    if (dir === 'LONG'  && b.l <= currentSL) {
      const exitPct = (currentSL - entry) / slDist;
      const result  = exitPct > 0.05 ? 'LOCK' : 'SL';
      return { result, exitPct, bars: k };
    }
  }

  return { result: 'SL', exitPct: 0, bars: MAX_BARS };  // timeout = SL
}

// ─── Carga y filtrado de señales M1A ─────────────────────────────────────────

async function loadSignals(symbol: string): Promise<{ signals: RawSignal[]; bars15m: Bar[] }> {
  const bars4h  = await fetchCandles(symbol, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(symbol, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(symbol, '15m', FROM - 8 * 3600_000, TO, false);

  const map4h   = build4hContextMap(bars4h);
  const map1h   = build1hContextMap(bars1h);

  const closes  = bars15m.map(b => b.c);
  const rsi15m  = calcWilderRsi(closes);
  const bb15m   = calcBB(closes);
  const bars4hTs = bars4h.map(b => b.ts);
  const s1Arr4h  = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL'));
  const atr4h    = Array.from(map4h.values()).map(c => c.atr);
  const atrRatio = calcAtrRatio(atr4h);

  const raw = scanSignals(bars15m, map4h, map1h, { from: FROM, to: TO });

  // Filtro M1A con Lupa (mismo que producción)
  const isLow = (rsi: number, dir: string) => dir === 'SHORT' ? rsi < 55 : rsi > 45;
  const signals: RawSignal[] = [];

  for (const sig of raw) {
    if (!sig.c0Ok || !sig.fgOk) continue;  // h3Ok siempre true (removido en prod)

    const ft = extractFeatures(sig, bars15m, rsi15m, bb15m, atrRatio, s1Arr4h, bars4hTs);
    if (!ft) continue;

    const threshold = ft.wickRatio != null || ft.rsiSlope3 != null || ft.rsi4hDirectional != null
      ? (isLow(sig.ctx1h.rsi, sig.dir) ? 5 : 7)
      : 4;
    if (ft.lupaScoreV3 < threshold) continue;

    signals.push(sig);
  }

  return { signals, bars15m };
}

// ─── Calcular métricas para un conjunto de resultados ────────────────────────

interface Metrics {
  n:          number;
  tp:         number;
  lock:       number;
  sl:         number;
  wr:         number;   // (TP + LOCK) / n
  avgWin:     number;   // media de exitPct en ganadores (×R)
  avgLoss:    number;   // media de abs(exitPct) en perdedores (×R), siempre positivo
  expectancy: number;   // WR*avgWin - (1-WR)*avgLoss  en unidades de R
}

function calcMetrics(results: TradeResult[]): Metrics {
  const resolved = results.filter(r => r !== null);
  const n    = resolved.length;
  if (n === 0) return { n:0, tp:0, lock:0, sl:0, wr:0, avgWin:0, avgLoss:0, expectancy:0 };

  const winners = resolved.filter(r => r.exitPct > 0.05);
  const losers  = resolved.filter(r => r.exitPct <= 0.05);
  const tp      = resolved.filter(r => r.result === 'TP').length;
  const lock    = resolved.filter(r => r.result === 'LOCK').length;
  const sl      = resolved.filter(r => r.result === 'SL').length;

  const wr      = winners.length / n;
  const avgWin  = winners.length > 0
    ? winners.reduce((a, r) => a + r.exitPct, 0) / winners.length
    : 0;
  const avgLoss = losers.length > 0
    ? losers.reduce((a, r) => a + Math.abs(r.exitPct), 0) / losers.length
    : 0;
  const expectancy = wr * avgWin - (1 - wr) * avgLoss;

  return { n, tp, lock, sl, wr, avgWin, avgLoss, expectancy };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  process.stdout.write('\nCargando señales M1A (con Lupa) para ' + SYMBOLS.join(', ') + '...\n');

  const allPairs: { sym: string; signal: RawSignal; bars15m: Bar[] }[] = [];

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym}... `);
    const { signals, bars15m } = await loadSignals(sym);
    process.stdout.write(`${signals.length} señales M1A\n`);
    for (const signal of signals) allPairs.push({ sym, signal, bars15m });
  }
  process.stdout.write(`  Total: ${allPairs.length} señales\n\n`);

  // ─── Construir todas las configs de lock ─────────────────────────────────

  const configs: LockConfig[] = [
    { label: 'SIN LOCK (baseline)                 ', stages: [] },
  ];

  // Single lock
  for (const trigger of TRIGGER_PCTS) {
    for (const offset of LOCK_OFFSETS) {
      const lock = trigger - offset;
      if (lock < 0) continue;
      const label = `T${(trigger*100).toFixed(0)}%→L${(lock*100).toFixed(0)}%                       `.slice(0,36);
      configs.push({ label, stages: [{ trigger, lock }] });
    }
  }

  // Break-even especial: T50%→BE (lock=0)
  configs.push({ label: 'T50%→BE (lock=0%)                    ', stages: [{ trigger: 0.5, lock: 0 }] });
  configs.push({ label: 'T60%→BE (lock=0%)                    ', stages: [{ trigger: 0.6, lock: 0 }] });
  configs.push({ label: 'T70%→BE (lock=0%)                    ', stages: [{ trigger: 0.7, lock: 0 }] });

  // Cascade 2 stages
  for (const [t1, l1, t2, l2] of CASCADE_COMBOS) {
    const label = `CASCADE T${(t1*100).toFixed(0)}→${(l1*100).toFixed(0)} + T${(t2*100).toFixed(0)}→${(l2*100).toFixed(0)}           `.slice(0,36);
    configs.push({ label, stages: [{ trigger: t1, lock: l1 }, { trigger: t2, lock: l2 }] });
  }

  // ─── Simular todas las configs ────────────────────────────────────────────

  type Row = { config: LockConfig; metrics: Metrics };
  const rows: Row[] = [];

  for (const config of configs) {
    const results: TradeResult[] = [];

    for (const { signal, bars15m } of allPairs) {
      const r = simulateWithLock(signal, bars15m, config);
      if (r) results.push(r);
    }

    rows.push({ config, metrics: calcMetrics(results) });
  }

  // Ordenar por expectativa desc (con baseline al principio)
  const [baseline, ...rest] = rows;
  rest.sort((a, b) => b.metrics.expectancy - a.metrics.expectancy);

  // ─── Output ───────────────────────────────────────────────────────────────

  const header = [
    'Config'.padEnd(36),
    'N'.padStart(5),
    'TP'.padStart(5),
    'LOCK'.padStart(5),
    'SL'.padStart(5),
    'WR%'.padStart(6),
    'AvgW×R'.padStart(8),
    'AvgL×R'.padStart(8),
    'E(R)'.padStart(8),    // expectancia en R por trade
    'ΔE vs base'.padStart(11),
  ].join(' │ ');

  const baseE = baseline.metrics.expectancy;

  console.log('\n' + '═'.repeat(header.length));
  console.log(' LOCK MATRIX — M1A+Lupa — ' + SYMBOLS.join('+') + ' — 2024-06 → presente');
  console.log(' Comisión estimada: ~0.04% por lado = ~0.08% round trip → resta ~0.04R por trade');
  console.log('═'.repeat(header.length));
  console.log(header);
  console.log('─'.repeat(header.length));

  const printRow = (row: Row, isBase = false) => {
    const m = row.metrics;
    const deltaE = m.expectancy - baseE;
    const deltaStr = isBase ? '   baseline' : (deltaE >= 0 ? `  +${deltaE.toFixed(3)}R` : `  ${deltaE.toFixed(3)}R`);
    console.log([
      (isBase ? '★ ' : '  ') + row.config.label.padEnd(34),
      String(m.n).padStart(5),
      String(m.tp).padStart(5),
      String(m.lock).padStart(5),
      String(m.sl).padStart(5),
      (m.wr * 100).toFixed(1).padStart(5) + '%',
      m.avgWin.toFixed(3).padStart(8),
      m.avgLoss.toFixed(3).padStart(8),
      m.expectancy.toFixed(3).padStart(8),
      deltaStr.padStart(11),
    ].join(' │ '));
  };

  printRow(baseline, true);
  console.log('─'.repeat(header.length));
  for (const row of rest) {
    printRow(row);
  }

  console.log('─'.repeat(header.length));

  // Resumen ejecutivo
  const top3 = [baseline, ...rest].filter(r => r.metrics.n >= 20).slice(0, 3);
  console.log('\n── Resumen ejecutivo ────────────────────────────────────────────────────');
  console.log(`  Baseline sin lock:  E = ${baseE.toFixed(3)}R por trade  WR=${(baseline.metrics.wr*100).toFixed(1)}%`);
  console.log(`  Comisión ~0.04R/trade → E neta baseline: ${(baseE - 0.04).toFixed(3)}R`);

  const bestLock = [baseline, ...rest].filter(r => r.metrics.n >= 20).sort((a,b) => b.metrics.expectancy - a.metrics.expectancy)[0];
  if (bestLock && bestLock !== baseline) {
    const gain = bestLock.metrics.expectancy - baseE;
    console.log(`  Mejor lock encontrado: "${bestLock.config.label.trim()}" → E = ${bestLock.metrics.expectancy.toFixed(3)}R  ΔE = +${gain.toFixed(3)}R`);
    console.log(`  E neta con mejor lock: ${(bestLock.metrics.expectancy - 0.04).toFixed(3)}R por trade`);
  }

  console.log('\n  Nota: E(R) = (WR × AvgWin) - ((1-WR) × AvgLoss). Comisión no incluida en E(R).');
  console.log('  LOCK = cerró en ganancia por el lock (SL movido). TP = llegó al target completo.');
}

main().catch(e => { console.error(e.message ?? e); process.exit(1); });
