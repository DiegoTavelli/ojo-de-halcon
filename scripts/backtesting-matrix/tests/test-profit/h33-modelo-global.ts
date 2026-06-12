/**
 * h33-modelo-global.ts
 *
 * Test global del modelo IC Matrix completo: M1A + M1B + Mec C por símbolo.
 *
 * Emula producción exactamente:
 *   M1A  — pico ≥60/≤40, drop≥5pp, Lupa v3 (threshold 7, boost rsi1h<55)
 *   M1B  — pico [52,60)/(40,48], gates rsi1h+S1+flip, drop≥5pp, Lupa M1B v2 (threshold 6 + recovery)
 *   Mec  C — Peak1≥60 → pullback ≤48 → Peak2[52,60); capitalRatio=0.50 ⚠ SIN VALIDAR
 *
 * Tablas:
 *   1. Resumen por mecanismo (M1A / M1B / Mec C)
 *   2. Por símbolo combinado (M1A + M1B + C)
 *   3. SHORT y LONG por separado en cada mecanismo
 *
 * IS:  2024-06-01 → 2025-06-01
 * OOS: 2025-06-01 → hoy
 *
 * USO:
 *   cd scripts/backtesting-matrix
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/test-profit/h33-modelo-global.ts
 */

import { fetchCandles } from '../../framework/data/fetcher';
import { build4hContextMap, build1hContextMap } from '../../framework/data/context-builder';
import { calcWilderRsi, calcAtrRatio } from '../../framework/indicators/index';
import { scanSignals } from '../../framework/engine/signal-scanner';
import { buildBar15mIndicators, extractFeatures } from '../../framework/engine/feature-extractor';
import { simulateTrade } from '../../framework/engine/trade-simulator';
import type { BarContext4h } from '../../framework/data/context-builder';
import { detectM1A, detectM1B, makeMecCState, stepMecC } from '../../framework/model/detector';
import type { MecCState } from '../../framework/model/detector';
import {
  SYMBOLS, M1B_EXCLUDED,
} from '../../framework/model/symbols';
import {
  mkBucket, addTrade, pWr, pIsWr, pOosWr, pDelta, pStab,
  printMechanismHeader, printMechanismRow,
  printSymbolHeader, printSymbolRow, printSymbolFooter,
  type ModelTrade,
} from '../../framework/model/stats';

// ─── Config ───────────────────────────────────────────────────────────────────

const FROM     = new Date('2024-06-01T00:00:00Z').getTime();
const FROM_OOS = new Date('2025-06-01T00:00:00Z').getTime();
const TO       = Date.now();
const CTX      = 60 * 86_400_000;
const ATR_MULT = 0.20;
const SL_FLOOR = 0.5;

// ─── Colector por símbolo ─────────────────────────────────────────────────────

async function collectSymbol(sym: string): Promise<ModelTrade[]> {
  const bars4h  = await fetchCandles(sym, '4h',  FROM - CTX, TO, false);
  const bars1h  = await fetchCandles(sym, '1h',  FROM - CTX, TO, false);
  const bars15m = await fetchCandles(sym, '15m', FROM - 8 * 3600_000, TO, false);

  if (bars15m.length < 200) return [];

  const map4h   = build4hContextMap(bars4h);
  const map1h   = build1hContextMap(bars1h);
  const rsi15m  = calcWilderRsi(bars15m.map(b => b.c));
  const { bb15m } = buildBar15mIndicators(bars15m);
  const atr4hArr   = Array.from(map4h.values()).map((c: BarContext4h) => c.atr);
  const atrRatioArr = calcAtrRatio(atr4hArr);
  const bars4hTs   = bars4h.map(b => b.ts);
  const s1Arr4h    = bars4h.map(b => (map4h.get(b.ts)?.s1 ?? 'NEUTRAL') as string);

  // Estado Mec C por dirección
  const mecCState: Record<'SHORT' | 'LONG', MecCState> = {
    SHORT: makeMecCState(),
    LONG:  makeMecCState(),
  };

  // Scanner con threshold 52/48 para capturar M1A y M1B en una sola pasada
  const allSignals = scanSignals(bars15m, map4h, map1h, {
    thresholdShort: 52,
    thresholdLong:  48,
    from: FROM,
    to:   TO,
  });

  const trades: ModelTrade[] = [];

  for (const signal of allSignals) {
    const { m1Idx: i, dir, m1Rsi } = signal;
    if (i + 1 >= bars15m.length) continue;

    const rsiNext = rsi15m[i + 1];
    if (isNaN(rsiNext)) continue;

    const drop = dir === 'SHORT' ? m1Rsi - rsiNext : rsiNext - m1Rsi;

    // ── Mec C: actualizar estado con la barra actual (para TODAS las barras del rango)
    // Nota: stepMecC maneja el pico actual y el estado previo
    const mecCDir = dir;
    const { result: mecCResult, newState } = stepMecC(
      mecCState[mecCDir], signal, m1Rsi, i,
    );
    mecCState[mecCDir] = newState;

    // ── Extraer features (necesario para M1A y M1B Lupa)
    const features = extractFeatures(signal, bars15m, rsi15m, bb15m, atrRatioArr, s1Arr4h, bars4hTs);
    if (!features) continue;

    // ── Simular trade (necesario para saber resultado)
    const rawSig = { ...signal, score: signal.score };
    const sim = simulateTrade(rawSig, bars15m, { atrMult: ATR_MULT });
    if (sim.result === 'OPEN') continue;

    const win   = sim.result === 'TP';
    const isOos = signal.ts >= FROM_OOS;

    // ── Intentar M1A primero (tiene precedencia sobre M1B para el mismo pico)
    const m1aResult = detectM1A(signal, features, drop);
    if (m1aResult && m1aResult.fires) {
      trades.push({
        ts: signal.ts, sym, dir, mechanism: 'M1A',
        score: m1aResult.score, capitalRatio: m1aResult.capitalRatio,
        conviction: m1aResult.conviction, isOos, win, validated: true,
      } as ModelTrade);
      continue;  // un pico = un mecanismo
    }

    // ── Intentar M1B
    const m1bResult = detectM1B(signal, features, drop, sym);
    if (m1bResult && m1bResult.fires) {
      trades.push({
        ts: signal.ts, sym, dir, mechanism: 'M1B',
        score: m1bResult.score, capitalRatio: m1bResult.capitalRatio,
        conviction: m1bResult.conviction, isOos, win, validated: true,
      } as ModelTrade);
      continue;
    }

    // ── Mec C (si disparó en este paso)
    if (mecCResult && mecCResult.fires) {
      trades.push({
        ts: signal.ts, sym, dir, mechanism: 'MEC_C',
        score: 0, capitalRatio: 0.50,
        conviction: 'LOW', isOos, win, validated: false,
      } as ModelTrade);
    }
  }

  return trades;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  const W = 104;
  console.log('═'.repeat(W));
  console.log(' H33 — IC Matrix: Modelo Global Completo (M1A + M1B + Mec C)');
  console.log(' IS: 2024-06 → 2025-06  |  OOS: 2025-06 → hoy');
  console.log(' Nota: Mec C marcado ⚠ — sin backtest validado');
  console.log('═'.repeat(W));

  const allTrades: ModelTrade[] = [];
  const bySymbol: Record<string, ModelTrade[]> = {};

  for (const sym of SYMBOLS) {
    process.stdout.write(`  ${sym.padEnd(16)} cargando...\r`);
    const trades = await collectSymbol(sym);
    bySymbol[sym] = trades;
    allTrades.push(...trades);
    const m1a = trades.filter(t => t.mechanism === 'M1A').length;
    const m1b = trades.filter(t => t.mechanism === 'M1B').length;
    const mc  = trades.filter(t => t.mechanism === 'MEC_C').length;
    const excl = M1B_EXCLUDED.has(sym) ? ' (M1B excl)' : '';
    process.stdout.write(`  ${sym.padEnd(16)} M1A=${m1a}  M1B=${m1b}  C=${mc}${excl}\n`);
  }

  // ─── Tabla 1: Resumen por mecanismo ────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 1 — Resumen por mecanismo y dirección');
  console.log('═'.repeat(W));
  printMechanismHeader();

  const mechs: Array<{ mech: 'M1A' | 'M1B' | 'MEC_C'; dir: 'SHORT' | 'LONG' | 'AMBOS'; validated: boolean }> = [
    { mech: 'M1A',   dir: 'SHORT', validated: true  },
    { mech: 'M1A',   dir: 'LONG',  validated: true  },
    { mech: 'M1B',   dir: 'SHORT', validated: true  },
    { mech: 'M1B',   dir: 'LONG',  validated: true  },
    { mech: 'MEC_C', dir: 'AMBOS', validated: false },
  ];

  for (const { mech, dir, validated } of mechs) {
    const subset = allTrades.filter(t =>
      t.mechanism === mech && (dir === 'AMBOS' || t.dir === dir),
    );
    const b = mkBucket();
    subset.forEach(t => addTrade(b, t));
    const label = `${mech} ${dir === 'AMBOS' ? '    ' : dir}`;
    printMechanismRow(label, b, validated);
  }

  // Fila combinada M1A+M1B (validados)
  console.log('─'.repeat(90));
  const bValidated = mkBucket();
  allTrades.filter(t => t.validated).forEach(t => addTrade(bValidated, t));
  printMechanismRow('M1A+M1B   ', bValidated, true);

  const bAll = mkBucket();
  allTrades.forEach(t => addTrade(bAll, t));
  printMechanismRow('TOTAL+C   ', bAll, false);

  // ─── Tabla 2: Por símbolo combinado ────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 2 — Por símbolo (M1A + M1B + Mec C combinados)');
  console.log('═'.repeat(W));
  printSymbolHeader();

  for (const sym of SYMBOLS) {
    printSymbolRow(sym, bySymbol[sym] ?? []);
  }
  printSymbolFooter(allTrades);

  // ─── Tabla 3: M1A por símbolo ──────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 3 — M1A por símbolo (SHORT + LONG)');
  console.log('═'.repeat(W));
  console.log(' Símbolo          │   N  │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS');
  console.log('─'.repeat(W));
  const totM1A = mkBucket();
  for (const sym of SYMBOLS) {
    const trades = (bySymbol[sym] ?? []).filter(t => t.mechanism === 'M1A');
    const b = mkBucket();
    trades.forEach(t => { addTrade(b, t); addTrade(totM1A, t); });
    if (b.n === 0) {
      console.log(` ${sym.padEnd(16)} │    0 │   —   │    —   │     —   │  —  │   —`);
    } else {
      const d = pDelta(b);
      console.log(
        ` ${sym.padEnd(16)} │ ${String(b.n).padStart(4)} │ ${pWr(b).toFixed(1).padStart(5)} │` +
        ` ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │  ${pStab(b)}  │` +
        ` ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp`,
      );
    }
  }
  console.log('─'.repeat(W));
  {
    const d = pDelta(totM1A);
    console.log(
      ` ${'TOTAL'.padEnd(16)} │ ${String(totM1A.n).padStart(4)} │ ${pWr(totM1A).toFixed(1).padStart(5)} │` +
      ` ${pIsWr(totM1A).toFixed(1).padStart(6)} │ ${pOosWr(totM1A).toFixed(1).padStart(7)} │  ${pStab(totM1A)}  │` +
      ` ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp`,
    );
  }

  // ─── Tabla 4: M1B por símbolo ──────────────────────────────────────────────

  console.log('\n' + '═'.repeat(W));
  console.log(' TABLA 4 — M1B por símbolo (SHORT + LONG)');
  console.log('═'.repeat(W));
  console.log(' Símbolo          │   N  │  WR%  │ IS WR% │ OOS WR% │ Stab │ ΔIS→OOS │ Excluido');
  console.log('─'.repeat(W));
  const totM1B = mkBucket();
  for (const sym of SYMBOLS) {
    if (M1B_EXCLUDED.has(sym)) {
      console.log(` ${sym.padEnd(16)} │  excluido M1B`);
      continue;
    }
    const trades = (bySymbol[sym] ?? []).filter(t => t.mechanism === 'M1B');
    const b = mkBucket();
    trades.forEach(t => { addTrade(b, t); addTrade(totM1B, t); });
    if (b.n === 0) {
      console.log(` ${sym.padEnd(16)} │    0 │   —   │    —   │     —   │  —  │   —     │`);
    } else {
      const d = pDelta(b);
      console.log(
        ` ${sym.padEnd(16)} │ ${String(b.n).padStart(4)} │ ${pWr(b).toFixed(1).padStart(5)} │` +
        ` ${pIsWr(b).toFixed(1).padStart(6)} │ ${pOosWr(b).toFixed(1).padStart(7)} │  ${pStab(b)}  │` +
        ` ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp  │`,
      );
    }
  }
  console.log('─'.repeat(W));
  {
    const d = pDelta(totM1B);
    console.log(
      ` ${'TOTAL'.padEnd(16)} │ ${String(totM1B.n).padStart(4)} │ ${pWr(totM1B).toFixed(1).padStart(5)} │` +
      ` ${pIsWr(totM1B).toFixed(1).padStart(6)} │ ${pOosWr(totM1B).toFixed(1).padStart(7)} │  ${pStab(totM1B)}  │` +
      ` ${(d >= 0 ? '+' : '') + d.toFixed(1)}pp  │`,
    );
  }
}

run().catch(console.error);
