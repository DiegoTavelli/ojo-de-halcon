/**
 * SG-02: Todas las estrategias corriendo juntas sobre velas diarias
 *
 * Para cada día, si el régimen lo permite, abre el grid de la estrategia
 * correspondiente. Mide qué % del tiempo realmente se tradea vs se espera.
 *
 * También analiza qué pasa en NO_GRID: ¿hay algún patrón aprovechable?
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-02-all-strategies.ts
 */

import { fetchCandles }                             from '../framework/data/fetcher';
import { calcRegime, segmentEpisodes }              from '../framework/engine/regime';
import { simulateGrid }                             from '../framework/engine/simulator';
import { calcStats, printComparativeTable }         from '../framework/engine/stats';
import { buildLateral,    LATERAL_VARIANTS }        from '../framework/strategies/lateral';
import { buildGrisClean,  GRIS_CLEAN_VARIANTS }     from '../framework/strategies/gris-clean';
import { buildGrisNoisy,  GRIS_NOISY_VARIANTS }     from '../framework/strategies/gris-noisy';
import { buildTrending,   TRENDING_VARIANTS }       from '../framework/strategies/trending';
import type { GridConfig }                          from '../framework/engine/simulator';

// ─── Config ───────────────────────────────────────────────────────────────────

const SYMBOLS       = ['SOLUSDT', 'ADAUSDT', 'LINKUSDT', 'ETHUSDT', 'BTCUSDT'];
const IS_FROM       = new Date('2023-01-01').getTime();
const IS_TO         = new Date('2024-06-01').getTime();
const OOS_FROM      = new Date('2024-06-01').getTime();
const OOS_TO        = Date.now();
const BASE_CAPITAL  = 1000;
const LEVERAGE      = 2;
const FUNDING_DAY   = 0.0003;   // 0.03% diario ≈ 0.01% por 8h × 3

// Scan cada N días (simular que el motor evalúa abrir un nuevo grid)
const SCAN_EVERY    = 5;

// ─── Builder central — selecciona estrategia según régimen ────────────────────

function buildConfig(
  candles: ReturnType<typeof Array<(typeof Array)[0]>>,
  idx: number,
  regimeStr: string,
  s1: string,
  variantIdx: number,  // 0 = primera variante de cada estrategia
): GridConfig | null {
  const base = { capitalUSD: BASE_CAPITAL, leverage: LEVERAGE, fundingPerDay: FUNDING_DAY };
  const bars = candles as Parameters<typeof buildLateral>[0];
  const s1t  = s1 as 'BULL' | 'BEAR' | 'NEUTRAL';

  switch (regimeStr) {
    case 'LATERAL': {
      const v = LATERAL_VARIANTS[variantIdx % LATERAL_VARIANTS.length];
      return buildLateral(bars, idx, { ...base, levels: 12, spacingAtrMult: 0.5, limitsAtrMult: 8.0, ...v.params });
    }
    case 'GRIS_CLEAN': {
      const v = GRIS_CLEAN_VARIANTS[variantIdx % GRIS_CLEAN_VARIANTS.length];
      return buildGrisClean(bars, idx, { ...base, levels: 10, spacingAtrMult: 0.8, limitsAtrMult: 6.0, biasRatio: 0.60, s1: s1t, ...v.params, s1: s1t });
    }
    case 'GRIS_NOISY': {
      const v = GRIS_NOISY_VARIANTS[variantIdx % GRIS_NOISY_VARIANTS.length];
      return buildGrisNoisy(bars, idx, { ...base, levels: 4, spacingAtrMult: 1.5, limitsAtrMult: 5.0, capitalRatio: 0.50, dirOnly: false, s1: s1t, ...v.params, s1: s1t });
    }
    case 'TRENDING': {
      const v = TRENDING_VARIANTS[variantIdx % TRENDING_VARIANTS.length];
      const dir = s1t === 'BEAR' ? 'SHORT' : 'LONG';
      return buildTrending(bars, idx, { ...base, levels: 8, spacingAtrMult: 2.0, upsideLimitMult: 6.0, downsideLimitMult: 2.5, direction: dir, requireAboveSma50: true, ...v.params, direction: dir });
    }
    default:
      return null;
  }
}

// ─── Runner por símbolo ───────────────────────────────────────────────────────

async function runSymbol(symbol: string, fromMs: number, toMs: number, periodLabel: string) {
  const candles = await fetchCandles(symbol, '1d', fromMs, toMs);
  if (candles.length < 100) return;

  const regimeBars   = calcRegime(candles);
  const regimeStr    = regimeBars.map((r) => r.regime as string);
  const episodes     = segmentEpisodes(regimeBars);

  // ── Conteo total de días por régimen ─────────────────────────────────────────
  const daysByRegime: Record<string, number> = {};
  for (const r of regimeBars) {
    daysByRegime[r.regime] = (daysByRegime[r.regime] ?? 0) + 1;
  }
  const totalDays = candles.length;

  // ── Resultados por estrategia ─────────────────────────────────────────────────
  const resultsByRegime: Record<string, ReturnType<typeof simulateGrid>[]> = {
    LATERAL: [], GRIS_CLEAN: [], GRIS_NOISY: [], TRENDING: [],
  };
  let daysTraded = 0;

  for (let i = 50; i < candles.length - 5; i += SCAN_EVERY) {
    const rb  = regimeBars[i];
    const cfg = buildConfig(candles, i, rb.regime, rb.s1, 0);
    if (!cfg) continue;
    if (cfg.capitalUSD === 0) continue;

    const result = simulateGrid(candles, cfg, i, regimeStr);
    resultsByRegime[rb.regime]?.push(result);
    daysTraded += result.daysActive;
  }

  const tradedPct = (daysTraded / totalDays * 100);

  // ── Análisis de NO_GRID ───────────────────────────────────────────────────────
  const noGridEps = episodes.filter((e) => e.regime === 'NO_GRID');
  const noGridAfterTrending = noGridEps.filter((e, i) => {
    const prev = episodes[i - 1];
    return prev && prev.regime === 'TRENDING';
  });
  // ADX típico en NO_GRID: cuando ADX > 40 (explosivo sin dirección)
  const noGridAdx = regimeBars
    .filter((r) => r.regime === 'NO_GRID' && !isNaN(r.adx))
    .map((r) => r.adx);
  const avgNoGridAdx = noGridAdx.length > 0
    ? noGridAdx.reduce((a, b) => a + b, 0) / noGridAdx.length : 0;

  // ── Output ────────────────────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(62)}`);
  console.log(` ${symbol}  ${periodLabel}  (${totalDays} días)`);
  console.log(`${'═'.repeat(62)}`);

  // Distribución rápida
  const order = ['TRENDING', 'GRIS_NOISY', 'GRIS_CLEAN', 'LATERAL', 'NO_GRID'];
  for (const r of order) {
    const n = daysByRegime[r] ?? 0;
    const pct = (n / totalDays * 100).toFixed(1);
    console.log(`  ${r.padEnd(12)} ${n.toString().padStart(4)}d  ${pct.padStart(5)}%`);
  }
  console.log(`  ${'─'.repeat(40)}`);
  console.log(`  Días con grid activo: ~${daysTraded.toFixed(0)}d  (${tradedPct.toFixed(1)}% del período)`);

  // Tabla por estrategia
  const rows = [];
  for (const r of ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY', 'TRENDING']) {
    const arr = resultsByRegime[r];
    if (arr.length === 0) continue;
    rows.push({ label: r, stats: calcStats(arr) });
  }
  if (rows.length > 0) printComparativeTable(rows, `${symbol} — por estrategia`);

  // Análisis NO_GRID
  console.log(`\n  🔍 Zona NO_GRID:`);
  console.log(`    Episodios: ${noGridEps.length}  |  ADX promedio: ${avgNoGridAdx.toFixed(1)}`);
  console.log(`    Episodios NO_GRID que siguen a TRENDING: ${noGridAfterTrending.length}`);
  const noGridDurations = noGridEps.map((e) => e.days).sort((a, b) => a - b);
  const medDur = noGridDurations[Math.floor(noGridDurations.length / 2)] ?? 0;
  const longNoGrid = noGridEps.filter((e) => e.days > 10).length;
  console.log(`    Duración mediana: ${medDur}d  |  Episodios > 10 días: ${longNoGrid}`);

  // Hint sobre NO_GRID
  if (longNoGrid > 3) {
    console.log(`    💡 ${longNoGrid} episodios de >10 días sin operar → potencial para estrategia defensiva`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║  SG-02: Todas las estrategias — velas diarias                ║');
  console.log('║  Mide % del tiempo tradeado y qué produce cada régimen       ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');

  console.log('\n━━━ IS: 2023-01 → 2024-06 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
  for (const s of SYMBOLS) {
    process.stdout.write(`⏳ ${s}...`);
    await runSymbol(s, IS_FROM, IS_TO, 'IS 2023-01→2024-06');
  }

  console.log('\n\n━━━ OOS: 2024-06 → hoy ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
  for (const s of SYMBOLS) {
    process.stdout.write(`⏳ ${s}...`);
    await runSymbol(s, OOS_FROM, OOS_TO, 'OOS 2024-06→hoy');
  }

  console.log('\n\n✅ SG-02 completado.');
  console.log('   Próximos pasos:');
  console.log('   sg-03: Optimizar variantes por régimen (sensitivity del spacing/límites)');
  console.log('   sg-04: Explorar estrategia para zona NO_GRID (¿DCA? ¿espera activa?)');
}

main().catch(console.error);
