/**
 * tests/ic-matrix-exhaustion-m1-55.ts
 *
 * Pregunta central:
 *   El threshold M1 60/40 es un proxy de agotamiento (Wilder).
 *   ¿Existe agotamiento real a RSI 55-59 detectable con características
 *   nativas del RSI, sin depender del nivel absoluto?
 *
 * Contexto:
 *   - El sweep anterior (m1-threshold-sweep.cjs) mostró que bajar a 55
 *     no suma señales con score≥4 porque Lupa requiere RSI≥65 para puntuar
 *   - Volumen ya fue probado antes y resultó errático en cripto (incluido como control)
 *   - Los features leading ya están en el framework — no se modifica la base
 *
 * Experimentos (zona RSI 55-59 vs baseline 60+):
 *
 *   Exp A — RSI Velocity (ya existe como rsiSlope3/rsiDwellBars)
 *     ¿Picos con subida rápida (rsiSlope3 alto) y dwell corto discriminan
 *     agotamiento real a 55-59?
 *
 *   Exp B — Pullback Depth / Divergencia (ya existe como rsiDivGap)
 *     ¿Picos con divergencia bajista (precio nuevo máximo, RSI más bajo)
 *     tienen mejor WR aunque el pico esté a 58?
 *
 *   Exp C — Volume (ya existe como volRatioM1) — control
 *     ¿El volumen en el pico discrimina a 55-59?
 *     Incluido para confirmar que sigue siendo errático.
 *
 *   Exp D — Combinación: ¿velocity + divergencia mejora vs cada uno solo?
 *
 * Metodología:
 *   - OOS únicamente: 2024-06-01 → hoy (datos nunca vistos en diseño)
 *   - C0 (S1 4h) + Fresh Gate siempre activos
 *   - Scanner con thresholdShort=55 / thresholdLong=45 (llamada directa)
 *   - ATR SL/TP ×0.20 simétrico
 *   - N mínimo para conclusión: 30 trades resueltos en zona 55-59
 *   - Referencia: WR baseline 60+ con score≥4 ≈ 87%
 *
 * Correr:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/ic-matrix-exhaustion-m1-55.ts
 *
 *   SYMBOLS=SOLUSDT,INJUSDT,LINKUSDT,ATOMUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,ARBUSDT,ENAUSDT,XRPUSDT
 *
 * ─── RESULTADO (2026-06-07, OOS 2024-06-01→hoy, 10 símbolos) ─────────────────
 *
 * VEREDICTO: umbral 60/40 es correcto. No bajar a 55/45.
 *
 * Baseline RSI≥60 (C0+FG):  WR=69.5%  N=21796
 * Zona    RSI 55-59 (C0+FG): WR=68.6%  N=8612   ← brecha solo 0.9pp
 *
 * Exp A (RSI Velocity):
 *   - rsiSlope3 >5 → WR=72.7% pero N=33 (insignificante)
 *   - slope≥2+dwell≤2 → WR=70.8% N=931 (2pp mejora, no suficiente)
 *   - rsiDwellBars no mide en zona 55-59 (threshold 60 hardcodeado)
 *   → DESCARTADO: no discrimina agotamiento real en esta zona
 *
 * Exp B (RSI Divergence/Cardwell):
 *   - Con divergencia → WR=65.4% (PEOR que sin divergencia 68.9%)
 *   - Interpretación: precio new high + RSI=58 = momentum aún fuerte, no agotamiento
 *   - failureSwingPhase=4 N=0 (threshold 60 en detectFailureSwing)
 *   → DESCARTADO: divergencia en 55-59 correlaciona con pérdidas, no ganancias
 *
 * Exp C (Volume — control):
 *   - Plano entre 66-69% en todos los buckets de volumen
 *   → CONFIRMADO ERRÁTICO: validación del rechazo original de volumen
 *
 * Exp D (A+B combinados): nada supera 71% con N≥30
 *
 * Nota técnica: rsiDwellBars y failureSwingPhase usan threshold=60 internamente,
 * son inaplicables para analizar la zona 55-59 sin modificar el framework.
 */

import { fetchCandles } from '../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../framework/data/context-builder';
import { scanSignals } from '../framework/engine/signal-scanner';
import {
  extractFeatures, buildBar15mIndicators,
  type SignalFeatures,
} from '../framework/engine/feature-extractor';
import { simulateTrade } from '../framework/engine/trade-simulator';
import { calcAtrRatio } from '../framework/indicators/index';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS = (
  process.env.SYMBOLS ??
  'SOLUSDT,INJUSDT,LINKUSDT,ATOMUSDT,NEARUSDT,AVAXUSDT,DOTUSDT,ARBUSDT,ENAUSDT,XRPUSDT'
).split(',');

const LEVERAGE = 10;
const FROM_OOS = new Date('2024-06-01T00:00:00Z').getTime();
const TO_OOS   = Date.now();
const CTX_EXTRA = 60 * 86_400_000;

// ─── Tipos locales ────────────────────────────────────────────────────────────

interface Trade {
  dir:      'SHORT' | 'LONG';
  rsiPeak:  number;
  result:   'TP' | 'SL' | 'OPEN';
  features: SignalFeatures;
}

// ─── Stats helpers ────────────────────────────────────────────────────────────

function wr(trades: Trade[]): string {
  const resolved = trades.filter((t) => t.result !== 'OPEN');
  if (!resolved.length) return '— ';
  const wins = resolved.filter((t) => t.result === 'TP').length;
  return (wins / resolved.length * 100).toFixed(1) + '%';
}

function wrN(trades: Trade[]): { wr: number; n: number; flag: string } {
  const resolved = trades.filter((t) => t.result !== 'OPEN');
  const n = resolved.length;
  if (!n) return { wr: 0, n: 0, flag: '(N=0)' };
  const wins = resolved.filter((t) => t.result === 'TP').length;
  const wrVal = wins / n * 100;
  const flag = n < 30 ? ` (n<30)` : '';
  return { wr: wrVal, n, flag };
}

function row(label: string, trades: Trade[]): void {
  const { wr: wrVal, n, flag } = wrN(trades);
  const bar = n >= 5 ? '█'.repeat(Math.round(wrVal / 5)) : '';
  console.log(
    `  ${label.padEnd(36)} N=${String(n).padStart(5)}  WR=${wrVal.toFixed(1).padStart(5)}%${flag}  ${bar}`
  );
}

function sep(char = '─', len = 76): string { return char.repeat(len); }

// ─── Buckets de features ──────────────────────────────────────────────────────

function bucketByFeature(
  trades: Trade[],
  key: keyof SignalFeatures,
  edges: number[],
  labels: string[],
  title: string,
): void {
  console.log(`\n  ${sep('─', 60)}`);
  console.log(`  ${title}`);
  console.log(`  ${sep('─', 60)}`);

  for (let b = 0; b < labels.length; b++) {
    const lo = b === 0 ? -Infinity : edges[b - 1];
    const hi = edges[b];
    const subset = trades.filter((t) => {
      const v = t.features[key] as number;
      return v > lo && v <= hi;
    });
    row(`  ${labels[b]}`, subset);
  }
}

// ─── Análisis principal ───────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`\n${sep('═')}`);
  console.log(' IC Matrix — Exhaustion Quality a RSI 55-59');
  console.log(' Exp A: RSI Velocity  |  Exp B: RSI Divergence  |  Exp C: Volume (control)');
  console.log(` OOS: 2024-06-01 → hoy  |  C0 + FG  |  leverage ${LEVERAGE}x`);
  console.log(` Símbolos: ${SYMBOLS.join(', ')}`);
  console.log(sep('═'));

  const allBaseline: Trade[] = [];  // RSI ≥60
  const allZone5559: Trade[] = [];  // RSI 55-59

  for (const symbol of SYMBOLS) {
    process.stdout.write(`\n  ${symbol}... `);

    const ctxFrom = FROM_OOS - CTX_EXTRA;
    const bars4h  = await fetchCandles(symbol, '4h', ctxFrom, TO_OOS, false);
    const bars1h  = await fetchCandles(symbol, '1h', ctxFrom, TO_OOS, false);
    const bars15m = await fetchCandles(symbol, '15m', FROM_OOS - 8 * 3600_000, TO_OOS, true);

    console.log(`4h:${bars4h.length} 1h:${bars1h.length} 15m:${bars15m.length}`);

    const map4h = build4hContextMap(bars4h);
    const map1h = build1hContextMap(bars1h);

    // Scanner extendido a threshold 55 — llamada directa (no template)
    const signals = scanSignals(bars15m, map4h, map1h, {
      thresholdShort: 55,
      thresholdLong:  45,
      from: FROM_OOS,
      to:   TO_OOS,
    });

    // Filtros fijos: C0 + Fresh Gate
    const filtered = signals.filter((s) => s.c0Ok && s.fgOk);

    // Precalcular indicadores para feature extractor
    const { rsi15m, bb15m } = buildBar15mIndicators(bars15m);
    const atr4hArr    = Array.from(map4h.values()).map((c) => c.atr);
    const atrRatio4h  = calcAtrRatio(atr4hArr);
    const bars4hTs    = bars4h.map((b) => b.ts);
    const s1Arr4h     = bars4h.map((b) => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL'));

    let baselineCount = 0;
    let zoneCount = 0;

    for (const sig of filtered) {
      const sim = simulateTrade(sig, bars15m);
      if (sim.result === 'OPEN') continue; // solo resueltos

      const features = extractFeatures(
        sig, bars15m, rsi15m, bb15m,
        atrRatio4h, s1Arr4h, bars4hTs,
      );
      if (!features) continue;

      const trade: Trade = {
        dir: sig.dir,
        rsiPeak: sig.m1Rsi,
        result: sim.result as 'TP' | 'SL',
        features,
      };

      // Baseline: RSI ≥60 (SHORT) o ≤40 (LONG)
      const isBaseline = sig.dir === 'SHORT' ? sig.m1Rsi >= 60 : sig.m1Rsi <= 40;
      if (isBaseline) { allBaseline.push(trade); baselineCount++; }
      else { allZone5559.push(trade); zoneCount++; }
    }

    console.log(`    baseline≥60: ${baselineCount}  zona55-59: ${zoneCount}`);
  }

  // ── TABLA 1: REFERENCIA ─────────────────────────────────────────────────────
  console.log(`\n\n${sep('═')}`);
  console.log(' REFERENCIA — Baseline RSI ≥60 (C0 + FG, sin score filter)');
  console.log(sep('═'));
  row('RSI ≥60 todos', allBaseline);
  row('RSI ≥60 + score≥4 (Lupa v1)', allBaseline.filter((t) => t.features.lupaScoreV1 >= 4));
  row('RSI ≥60 + score≥4 (Lupa v3)', allBaseline.filter((t) => t.features.lupaScoreV3 >= 4));
  row('RSI ≥65 + score≥4 (producción)', allBaseline.filter((t) => {
    const rsiOk = t.dir === 'SHORT' ? t.rsiPeak >= 65 : t.rsiPeak <= 35;
    return rsiOk && t.features.lupaScoreV1 >= 4;
  }));

  // ── TABLA 2: ZONA 55-59 ─────────────────────────────────────────────────────
  console.log(`\n${sep('═')}`);
  console.log(' ZONA 55-59 — todas las señales (C0 + FG)');
  console.log(sep('═'));
  row('55-59 todas', allZone5559);
  row('55-59 + score≥4 (Lupa v1)', allZone5559.filter((t) => t.features.lupaScoreV1 >= 4));
  row('55-59 + score≥4 (Lupa v3)', allZone5559.filter((t) => t.features.lupaScoreV3 >= 4));

  // ── EXP A: RSI Velocity (rsiSlope3 + rsiDwellBars) ─────────────────────────
  console.log(`\n${sep('═')}`);
  console.log(' EXP A — RSI Velocity en zona 55-59');
  console.log(' Hipótesis: subida rápida al pico (slope alto) + dwell corto = exhaustion real');
  console.log(sep('═'));

  bucketByFeature(
    allZone5559,
    'rsiSlope3',
    [0, 1, 2, 3, 5, Infinity],
    ['rsiSlope3 ≤0 (bajando)', '0-1', '1-2', '2-3', '3-5', '>5 (subida rápida)'],
    'Exp A — RSI Slope3 (velocidad subida al pico)',
  );

  bucketByFeature(
    allZone5559,
    'rsiDwellBars',
    [1, 2, 3, 5, Infinity],
    ['dwell=1 (inversión inmediata)', 'dwell=2', 'dwell=3-4', 'dwell=5+'],
    'Exp A — RSI Dwell Bars (tiempo en zona alta)',
  );

  // Combinación: slope alto + dwell bajo
  console.log(`\n  ${sep('─', 60)}`);
  console.log('  Exp A — Combinación slope≥2 + dwell≤2 (exhaustion "brusco")');
  console.log(`  ${sep('─', 60)}`);
  row('slope≥2 + dwell≤2', allZone5559.filter((t) => t.features.rsiSlope3 >= 2 && t.features.rsiDwellBars <= 2));
  row('slope≥3 + dwell≤2', allZone5559.filter((t) => t.features.rsiSlope3 >= 3 && t.features.rsiDwellBars <= 2));
  row('slope≥3 + dwell≤3', allZone5559.filter((t) => t.features.rsiSlope3 >= 3 && t.features.rsiDwellBars <= 3));

  // Comparar con baseline al mismo criterio
  console.log('\n  vs Baseline RSI ≥60:');
  row('slope≥2 + dwell≤2 (baseline)', allBaseline.filter((t) => t.features.rsiSlope3 >= 2 && t.features.rsiDwellBars <= 2));

  // ── EXP B: RSI Divergence (rsiDivGap) ──────────────────────────────────────
  console.log(`\n${sep('═')}`);
  console.log(' EXP B — RSI Divergence en zona 55-59 (Cardwell)');
  console.log(' Hipótesis: precio new high + RSI lower → agotamiento confirmado aunque pico sea bajo');
  console.log(sep('═'));

  row('55-59 sin divergencia', allZone5559.filter((t) => !t.features.bearishDivergence));
  row('55-59 con divergencia (rsiDivGap>0)', allZone5559.filter((t) => t.features.bearishDivergence));

  bucketByFeature(
    allZone5559,
    'rsiDivGap',
    [0, 3, 6, 10, Infinity],
    ['sin div (=0)', 'div leve 0-3', 'div media 3-6', 'div fuerte 6-10', 'div máxima >10'],
    'Exp B — RSI Divergence Gap (profundidad entre picos)',
  );

  // Divergencia + failure swing phase como confirmación doble
  console.log(`\n  ${sep('─', 60)}`);
  console.log('  Exp B — Divergencia + FS phase ≥3 (estructura Wilder confirmada)');
  console.log(`  ${sep('─', 60)}`);
  row('divergencia + fsPhase≥2 (pullback encontrado)', allZone5559.filter((t) =>
    t.features.bearishDivergence && t.features.failureSwingPhase >= 2
  ));
  row('divergencia + fsPhase=4 (FS CONFIRMED)', allZone5559.filter((t) =>
    t.features.bearishDivergence && t.features.failureSwingPhase >= 4
  ));

  // ── EXP C: Volume (control) ─────────────────────────────────────────────────
  console.log(`\n${sep('═')}`);
  console.log(' EXP C — Volume en zona 55-59 (CONTROL — ya probado, esperamos ruido)');
  console.log(sep('═'));

  bucketByFeature(
    allZone5559,
    'volRatioM1',
    [0.6, 0.9, 1.3, 1.8, Infinity],
    ['vol<0.6 (muy bajo)', '0.6-0.9 (bajo)', '0.9-1.3 (normal)', '1.3-1.8 (alto)', '>1.8 (extremo)'],
    'Exp C — Volume Ratio M1',
  );

  // ── EXP D: Combinación A+B ──────────────────────────────────────────────────
  console.log(`\n${sep('═')}`);
  console.log(' EXP D — Combinación A+B (velocity + divergence)');
  console.log(sep('═'));

  row('slope≥2 + divergencia', allZone5559.filter((t) =>
    t.features.rsiSlope3 >= 2 && t.features.bearishDivergence
  ));
  row('slope≥3 + divergencia', allZone5559.filter((t) =>
    t.features.rsiSlope3 >= 3 && t.features.bearishDivergence
  ));
  row('slope≥2 + div + dwell≤2', allZone5559.filter((t) =>
    t.features.rsiSlope3 >= 2 && t.features.bearishDivergence && t.features.rsiDwellBars <= 2
  ));
  row('slope≥2 + div + fsPhase≥3', allZone5559.filter((t) =>
    t.features.rsiSlope3 >= 2 && t.features.bearishDivergence && t.features.failureSwingPhase >= 3
  ));

  // ── RESUMEN DIRECTIVO ───────────────────────────────────────────────────────
  const baselineRef = allBaseline.filter((t) => {
    const rsiOk = t.dir === 'SHORT' ? t.rsiPeak >= 65 : t.rsiPeak <= 35;
    return rsiOk && t.features.lupaScoreV1 >= 4;
  });
  const baseRefStats = wrN(baselineRef);

  console.log(`\n${sep('═')}`);
  console.log(' RESUMEN — CÓMO LEER ESTE OUTPUT');
  console.log(sep('═'));
  console.log(`  Referencia productiva (RSI≥65 + score≥4): WR=${baseRefStats.wr.toFixed(1)}% N=${baseRefStats.n}`);
  console.log('');
  console.log('  Para cada experimento en zona 55-59:');
  console.log('  - WR ≥85% con N≥30 → el criterio discrimina agotamiento real');
  console.log('  - WR 75-85% → evidencia parcial, analizar si vale ajustar score Lupa');
  console.log('  - WR <75%   → el criterio no funciona en esta zona');
  console.log('');
  console.log('  Si Exp A o B son efectivos → se integran como ejes nuevos en Lupa');
  console.log('  Si Exp C (volumen) iguala A y B → volumen sí funciona (revisitar decisión)');
  console.log('  Si ninguno → 60/40 es el umbral correcto, no bajar más');
  console.log(sep('═'));
}

main().catch((err) => {
  console.error('\n[ERROR]', err.message, '\n', err.stack);
  process.exit(1);
});
