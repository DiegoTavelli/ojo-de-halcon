/**
 * H-Grid-1: Impacto del exit de régimen (DGT) en el P&L del grid
 *
 * Hipótesis: agregar DGT stop al grid reduce el drawdown sin sacrificar
 *            los round-trip profits. El caso SOL debería mostrar la diferencia.
 *
 * Comparativa:
 *   A) Grid NEUTRAL sin DGT (límites ignorados → el grid corre indefinidamente)
 *   B) Grid NEUTRAL con DGT (límites BB, downside break = stop total)
 *   C) Grid NEUTRAL con DGT + cambio de régimen (si ADX > 25 → cierre)
 *
 * Símbolos: SOL, ADA (activos Pilar 1 actuales)
 * Período IS: 2024-06 → 2025-06 | OOS: 2025-06 → hoy
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/h-grid-1-dgt-exit-impact.ts
 */

import { fetchCandles } from '../framework/data/fetcher';
import { calcRegimeArray } from '../framework/engine/grid-regime';
import { simulateGrid } from '../framework/engine/grid-simulator';
import { calcGridStats, printGridStats } from '../framework/engine/grid-stats';
import { buildNeutralConfig } from '../framework/strategies/neutral';
import type { GridConfig } from '../framework/engine/grid-simulator';

// ─── Configuración ────────────────────────────────────────────────────────────

const SYMBOLS   = ['SOLUSDT', 'ADAUSDT'];
const IS_FROM   = new Date('2024-06-01').getTime();
const IS_TO     = new Date('2025-06-01').getTime();
const OOS_FROM  = new Date('2025-06-01').getTime();
const OOS_TO    = Date.now();

const BASE_CAPITAL   = 1000;   // USD por grid
const LEVERAGE       = 3;
const ATR_MULTIPLIER = 0.6;    // spacing = ATR_pct × 0.6
const LEVELS         = 10;
const FUNDING_PER_8H = 0.0001; // 0.01% — valor moderado para baseline

// Cada cuántas velas 4h evaluar si hay que abrir un nuevo grid (ventana de scan)
const SCAN_INTERVAL_BARS = 6;  // 6 × 4h = 24h

// ─── Simulación de un símbolo ─────────────────────────────────────────────────

async function runSymbol(symbol: string, fromMs: number, toMs: number, label: string) {
  console.log(`\n⏳ Descargando ${symbol} 4h (${label})...`);
  const candles = await fetchCandles(symbol, '4h', fromMs, toMs);
  console.log(`   ${candles.length} velas`);

  if (candles.length < 50) {
    console.log(`   ⚠️  Insuficientes velas para ${symbol}`);
    return;
  }

  const regimeArr = calcRegimeArray(candles);
  const regimeStrings = regimeArr.map((r) => r.regime as string);

  // ─── Variante A: sin DGT (límites muy amplios, no se activan) ────────────────
  const resultsA = [];
  for (let i = 30; i < candles.length - 10; i += SCAN_INTERVAL_BARS) {
    const regimeBar = regimeArr[i];
    if (regimeBar.regime === 'NO_GRID') continue;
    if (regimeBar.regime !== 'NEUTRAL') continue; // en este test solo neutral

    const cfg = buildNeutralConfig(candles, i, {
      capitalUSD: BASE_CAPITAL, leverage: LEVERAGE,
      levels: LEVELS, atrMultiplier: ATR_MULTIPLIER,
      fundingPer8h: FUNDING_PER_8H,
    });
    if (!cfg) continue;

    // Sin DGT: usar límites muy amplios (3x el rango normal)
    const noDgtConfig: GridConfig = {
      ...cfg,
      upperLimit: cfg.centerPrice * 2.0,  // nunca se activa
      lowerLimit: cfg.centerPrice * 0.3,  // nunca se activa
    };

    const result = simulateGrid(candles, noDgtConfig, i); // sin regimeArr
    resultsA.push(result);
  }

  // ─── Variante B: con DGT (límites BB normales) ───────────────────────────────
  const resultsB = [];
  for (let i = 30; i < candles.length - 10; i += SCAN_INTERVAL_BARS) {
    const regimeBar = regimeArr[i];
    if (regimeBar.regime === 'NO_GRID') continue;
    if (regimeBar.regime !== 'NEUTRAL') continue;

    const cfg = buildNeutralConfig(candles, i, {
      capitalUSD: BASE_CAPITAL, leverage: LEVERAGE,
      levels: LEVELS, atrMultiplier: ATR_MULTIPLIER,
      fundingPer8h: FUNDING_PER_8H,
    });
    if (!cfg) continue;

    const result = simulateGrid(candles, cfg, i); // con límites BB normales, sin monitor de régimen
    resultsB.push(result);
  }

  // ─── Variante C: con DGT + monitor de régimen ────────────────────────────────
  const resultsC = [];
  for (let i = 30; i < candles.length - 10; i += SCAN_INTERVAL_BARS) {
    const regimeBar = regimeArr[i];
    if (regimeBar.regime === 'NO_GRID') continue;
    if (regimeBar.regime !== 'NEUTRAL') continue;

    const cfg = buildNeutralConfig(candles, i, {
      capitalUSD: BASE_CAPITAL, leverage: LEVERAGE,
      levels: LEVELS, atrMultiplier: ATR_MULTIPLIER,
      fundingPer8h: FUNDING_PER_8H,
    });
    if (!cfg) continue;

    const result = simulateGrid(candles, cfg, i, regimeStrings); // con monitor de régimen
    resultsC.push(result);
  }

  // ─── Output ──────────────────────────────────────────────────────────────────
  const statsA = calcGridStats(resultsA);
  const statsB = calcGridStats(resultsB);
  const statsC = calcGridStats(resultsC);

  printGridStats(statsA, `${symbol} ${label} — A) Sin DGT`);
  printGridStats(statsB, `${symbol} ${label} — B) Con DGT (límites BB)`);
  printGridStats(statsC, `${symbol} ${label} — C) Con DGT + Monitor régimen`);

  // Tabla comparativa rápida
  console.log(`\n  📊 COMPARATIVA ${symbol} ${label}`);
  console.log(`  ${'─'.repeat(60)}`);
  console.log(`  Variante        WR%     PnL avg   DD max    Closes DGT↓`);
  console.log(`  ${'─'.repeat(60)}`);
  const fmt = (s: typeof statsA) =>
    `${s.winRate.toFixed(1).padStart(5)}%   ${('$'+s.pnlAvg.toFixed(0)).padStart(8)}   `+
    `${('$'+s.maxDrawdownMax.toFixed(0)).padStart(7)}   ${s.closeReasons.DGT_DOWNSIDE}`;
  console.log(`  A) Sin DGT      ${fmt(statsA)}`);
  console.log(`  B) DGT BB       ${fmt(statsB)}`);
  console.log(`  C) DGT+Régimen  ${fmt(statsC)}`);
  console.log(`  ${'─'.repeat(60)}\n`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║  H-Grid-1: Impacto del DGT exit en grid NEUTRAL              ║');
  console.log('║  Comparativa: sin DGT / con DGT / con DGT + régimen          ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');

  for (const symbol of SYMBOLS) {
    console.log(`\n${'█'.repeat(70)}`);
    console.log(` IS: ${symbol}`);
    await runSymbol(symbol, IS_FROM, IS_TO, 'IS 2024-06→2025-06');

    console.log(`\n${'█'.repeat(70)}`);
    console.log(` OOS: ${symbol}`);
    await runSymbol(symbol, OOS_FROM, OOS_TO, 'OOS 2025-06→hoy');
  }

  console.log('\n✅ H-Grid-1 completado.');
  console.log('   Próximos pasos:');
  console.log('   H-Grid-2: sensibilidad ATR multiplier (0.4 / 0.5 / 0.6 / 0.7 / 0.8)');
  console.log('   H-Grid-3: impacto del funding rate histórico');
}

main().catch(console.error);
