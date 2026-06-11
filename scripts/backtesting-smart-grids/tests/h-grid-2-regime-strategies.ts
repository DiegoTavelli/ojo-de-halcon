/**
 * H-Grid-2: Validación de estrategias por régimen de mercado
 *
 * Idea central:
 *   El scan del motor ya clasifica cada símbolo en: LATERAL / GRIS_CLEAN / GRIS_NOISY / TRENDING
 *   Dependiendo de esa clasificación, activa una estrategia diferente de grid.
 *   Este test valida si la selección automática de estrategia funciona mejor que
 *   usar siempre el mismo grid neutral para todo.
 *
 * Comparativa principal:
 *   A) Grid neutral fijo para todo (baseline del H-Grid-1, sin inteligencia de régimen)
 *   B) Estrategia adaptativa: la que corresponde según el régimen de cada período
 *
 * Preguntas que responde:
 *   - ¿En qué régimen genera más profit el grid?
 *   - ¿Cuánto tiempo dura cada régimen históricamente? (¿vale la pena abrir un grid en NOISY?)
 *   - ¿El grid LATERAL supera al grid NOISY con los mismos parámetros base?
 *   - ¿El grid TRENDING genera alpha real o es mejor no operar y esperar lateral?
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/h-grid-2-regime-strategies.ts
 */

import { fetchCandles } from '../framework/data/fetcher';
import { calcRegimeArray, classifyRegimeCategory } from '../framework/engine/grid-regime';
import { simulateGrid } from '../framework/engine/grid-simulator';
import { calcGridStats, printGridStats } from '../framework/engine/grid-stats';
import { buildLateralConfig, LATERAL_VARIANTS }         from './strategies/lateral-neutral';
import { buildGrisCleanConfig, GRIS_CLEAN_VARIANTS }    from './strategies/gris-clean-biased';
import { buildGrisNoisyConfig, GRIS_NOISY_VARIANTS }    from './strategies/gris-noisy-defensive';
import { buildTrendingConfig, TRENDING_VARIANTS }       from './strategies/trending-directional';
import type { GridConfig } from '../framework/engine/grid-simulator';

// ─── Configuración ────────────────────────────────────────────────────────────

const SYMBOLS   = ['SOLUSDT', 'ADAUSDT', 'LINKUSDT', 'ETHUSDT'];
const IS_FROM   = new Date('2024-06-01').getTime();
const IS_TO     = new Date('2025-06-01').getTime();
const OOS_FROM  = new Date('2025-06-01').getTime();
const OOS_TO    = Date.now();

const BASE_CAPITAL   = 1000;
const LEVERAGE       = 2;
const FUNDING_PER_8H = 0.0001;
const SCAN_INTERVAL  = 6; // cada 6 velas 4h = 24h evaluar apertura de grid

// ─── Selección de estrategia por régimen ─────────────────────────────────────

/**
 * Dado el régimen del bar actual, construye el GridConfig correspondiente.
 * Esta función es el "router" central — lo que el motor haría en tiempo real.
 */
function selectStrategy(
  candles: ReturnType<typeof Array<(typeof Array)[0]>>,
  barIdx:  number,
  regimeCategory: string,
  s1:      string,
): GridConfig | null {
  const bars = candles as Parameters<typeof buildLateralConfig>[0];

  const baseOpts = {
    capitalUSD:   BASE_CAPITAL,
    leverage:     LEVERAGE,
    fundingPer8h: FUNDING_PER_8H,
    s1,
  };

  switch (regimeCategory) {
    case 'LATERAL':
      return buildLateralConfig(bars, barIdx, {
        ...baseOpts,
        levels: 10,
        atrMult: 0.6,      // L2_standard
        limitsMult: 4.0,
      });

    case 'GRIS_CLEAN':
      return buildGrisCleanConfig(bars, barIdx, {
        ...baseOpts,
        levelsTotal: 8,
        biasRatio: 0.60,   // C1_bias_leve
        atrMult: 0.6,
        limitsMult: 4.0,
      });

    case 'GRIS_NOISY':
      return buildGrisNoisyConfig(bars, barIdx, {
        ...baseOpts,
        levels: 4,
        atrMult: 1.5,      // N1_mini_grid
        limitsMult: 4.0,
        capitalRatio: 0.50,
        dirOnly: false,
      });

    case 'TRENDING':
      // Solo si S1 tiene dirección clara
      if (s1 === 'BULL') {
        return buildTrendingConfig(bars, barIdx, {
          ...baseOpts,
          levels: 7,
          atrMult: 1.5,        // T1_standard_long
          upsideLimitMult: 6.0,
          downsideLimitMult: 2.5,
          direction: 'LONG',
        });
      }
      if (s1 === 'BEAR') {
        return buildTrendingConfig(bars, barIdx, {
          ...baseOpts,
          levels: 7,
          atrMult: 1.5,        // T3_short
          upsideLimitMult: 6.0,
          downsideLimitMult: 2.5,
          direction: 'SHORT',
        });
      }
      return null; // NEUTRAL + TRENDING = no grid

    default:
      return null;
  }
}

// ─── Runner por símbolo ───────────────────────────────────────────────────────

async function runSymbol(symbol: string, fromMs: number, toMs: number, label: string) {
  console.log(`\n⏳ ${symbol} ${label}...`);
  const candles = await fetchCandles(symbol, '4h', fromMs, toMs);
  if (candles.length < 50) { console.log(`  ⚠️  Insuficientes velas`); return; }

  const regimeArr = calcRegimeArray(candles);

  // Conteo de régimen para contexto
  const regimeCounts: Record<string, number> = {};
  for (const r of regimeArr) {
    const cat = classifyRegimeCategory(r.adx, r.ci);
    regimeCounts[cat] = (regimeCounts[cat] ?? 0) + 1;
  }
  const total = regimeArr.length;
  console.log(`  Distribución de régimen (${total} bars 4h = ${(total * 4 / 24).toFixed(0)} días):`);
  for (const [cat, n] of Object.entries(regimeCounts)) {
    const pct = (n / total * 100).toFixed(1);
    console.log(`    ${cat.padEnd(12)}: ${n.toString().padStart(4)} bars (${pct}%)`);
  }

  // ── A) Baseline: neutral fijo para todo ─────────────────────────────────────
  const resultsBaseline = [];
  for (let i = 30; i < candles.length - 10; i += SCAN_INTERVAL) {
    const regime = regimeArr[i];
    const cat    = classifyRegimeCategory(regime.adx, regime.ci);
    // Solo abrir en condiciones que no sean NO_GRID puro
    if (cat === 'UNKNOWN') continue;
    const cfg = buildGrisCleanConfig(candles, i, {
      capitalUSD: BASE_CAPITAL, leverage: LEVERAGE,
      levelsTotal: 10, biasRatio: 0.50, atrMult: 0.6, limitsMult: 4.0,
      fundingPer8h: FUNDING_PER_8H, s1: regime.s1,
    });
    if (!cfg) continue;
    resultsBaseline.push(simulateGrid(candles, cfg, i));
  }

  // ── B) Estrategia adaptativa ─────────────────────────────────────────────────
  const resultsAdaptive = [];
  const resultsPerRegime: Record<string, typeof resultsAdaptive> = {
    LATERAL: [], GRIS_CLEAN: [], GRIS_NOISY: [], TRENDING: [],
  };

  for (let i = 30; i < candles.length - 10; i += SCAN_INTERVAL) {
    const regime = regimeArr[i];
    const cat    = classifyRegimeCategory(regime.adx, regime.ci);
    const cfg    = selectStrategy(candles, i, cat, regime.s1);
    if (!cfg) continue;

    const result = simulateGrid(candles, cfg, i);
    resultsAdaptive.push(result);
    if (resultsPerRegime[cat]) resultsPerRegime[cat].push(result);
  }

  // ── Output comparativo ────────────────────────────────────────────────────────
  const statsBase = calcGridStats(resultsBaseline);
  const statsAdap = calcGridStats(resultsAdaptive);

  console.log(`\n  📊 ${symbol} ${label}`);
  console.log(`  ${'─'.repeat(70)}`);
  console.log(`  Estrategia         n      WR%    PnL avg   DD max   RT avg  Dur(días)`);
  console.log(`  ${'─'.repeat(70)}`);

  const fmtRow = (label: string, s: ReturnType<typeof calcGridStats>) => {
    const dur = (s.barsActiveAvg * 4 / 24).toFixed(1);
    return `  ${label.padEnd(18)} ${s.n.toString().padStart(4)}  ` +
      `${s.winRate.toFixed(1).padStart(5)}%  ` +
      `$${s.pnlAvg.toFixed(1).padStart(7)}  ` +
      `$${s.maxDrawdownMax.toFixed(0).padStart(6)}  ` +
      `${s.roundTripsAvg.toFixed(1).padStart(5)}  ` +
      `${dur.padStart(7)}d`;
  };

  console.log(fmtRow('A) Neutral fijo', statsBase));
  console.log(fmtRow('B) Adaptativo', statsAdap));
  console.log(`  ${'─'.repeat(70)}`);
  console.log(`  Por régimen:`);
  for (const [cat, results] of Object.entries(resultsPerRegime)) {
    if (results.length === 0) continue;
    console.log(fmtRow(`  ${cat}`, calcGridStats(results)));
  }
  console.log(`  ${'─'.repeat(70)}\n`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║  H-Grid-2: Estrategia adaptativa por régimen vs neutral fijo         ║');
  console.log('║  LATERAL→neutral / GRIS_CLEAN→biased / GRIS_NOISY→mini / TRENDING→dir ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');

  for (const symbol of SYMBOLS) {
    console.log(`\n${'█'.repeat(74)}`);
    await runSymbol(symbol, IS_FROM, IS_TO, 'IS 2024-06→2025-06');
    await runSymbol(symbol, OOS_FROM, OOS_TO, 'OOS 2025-06→hoy');
  }

  console.log('\n✅ H-Grid-2 completado.');
  console.log('   Próximos pasos según resultado:');
  console.log('   - Si LATERAL supera significativamente al resto: optimizar solo esa variante');
  console.log('   - Si TRENDING da resultado negativo: excluirlo de la estrategia adaptativa');
  console.log('   - Si NOISY es peor que no operar: agregar "no grid en NOISY" como regla');
  console.log('   H-Grid-3: sensibilidad de los limitsMult por régimen (2.0 / 4.0 / 6.0 / 8.0)');
}

main().catch(console.error);
