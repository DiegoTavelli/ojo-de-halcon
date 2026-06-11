/**
 * SG-04: Estrategia para zona NO_GRID
 *
 * El 36-41% del tiempo el sistema espera. ¿Hay algo mejor que esperar?
 *
 * Hipótesis a testear:
 *   A) SKIP — no hacer nada (baseline, P&L = 0)
 *   B) NEUTRAL mini-grid muy conservador: 3 niveles, spacing 3%, capital 30%
 *   C) NEUTRAL micro-grid: 2 niveles, spacing 4%, capital 20%
 *   D) DIRECCIÓN del último régimen: si venimos de TRENDING BULL → LONG mini-grid
 *
 * La pregunta es: ¿cualquier grid supera el baseline de 0?
 * Si no → confirma que esperar es lo correcto en NO_GRID.
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-04-nogrid-strategy.ts
 */

import { fetchCandles }         from '../framework/data/fetcher';
import { calcRegime }           from '../framework/engine/regime';
import { simulateGrid }         from '../framework/engine/simulator';
import type { GridConfig }      from '../framework/engine/simulator';
import type { RegimeBar }       from '../framework/engine/regime';
import type { Candle }          from '../framework/indicators/index';
import { calcAtr }              from '../framework/indicators/index';

const CAPITAL     = 1000;
const LEVERAGE    = 5;
const FUNDING_DAY = 0.0001;
const SYMBOLS     = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'ADAUSDT', 'LINKUSDT'];
const FROM        = new Date('2020-01-01').getTime();
const TO          = Date.now();

// ─── Variantes de estrategia NO_GRID ─────────────────────────────────────────

type NoGridVariant = 'SKIP' | 'MINI_NEUTRAL' | 'MICRO_NEUTRAL' | 'DIR_BIAS';

function buildNoGridConfig(
  candles:    Candle[],
  idx:        number,
  rb:         RegimeBar,
  prevRegime: string,
  variant:    NoGridVariant,
): GridConfig | null {
  if (variant === 'SKIP') return null;

  const atrAll = calcAtr(candles, 14);
  const atr    = atrAll[idx];
  const price  = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;

  const atrPct = atr / price;
  const base   = { leverage: LEVERAGE, fundingPerDay: FUNDING_DAY };

  if (variant === 'MINI_NEUTRAL') {
    // 3 niveles, spacing amplio (3× ATR), capital 30%, simétrico
    const spacing = Math.min(Math.max(atrPct * 3.0, 0.02), 0.06);
    return {
      type:          'NEUTRAL',
      centerPrice:   price,
      upperLimit:    price * (1 + atrPct * 6.0),
      lowerLimit:    price * (1 - atrPct * 6.0),
      spacingPct:    spacing,
      levels:        3,
      capitalUSD:    CAPITAL * 0.30,
      wel:           0.25,
      ...base,
    };
  }

  if (variant === 'MICRO_NEUTRAL') {
    // 2 niveles, spacing muy amplio (4× ATR), capital 20%
    const spacing = Math.min(Math.max(atrPct * 4.0, 0.025), 0.08);
    return {
      type:          'NEUTRAL',
      centerPrice:   price,
      upperLimit:    price * (1 + atrPct * 5.0),
      lowerLimit:    price * (1 - atrPct * 5.0),
      spacingPct:    spacing,
      levels:        2,
      capitalUSD:    CAPITAL * 0.20,
      wel:           0.20,
      ...base,
    };
  }

  if (variant === 'DIR_BIAS') {
    // Sesgo según régimen anterior: si venimos de TRENDING BULL → LONG mini
    // si venimos de TRENDING BEAR → SHORT mini, si no hay info → NEUTRAL
    const spacing = Math.min(Math.max(atrPct * 3.0, 0.02), 0.06);
    let type: GridConfig['type'] = 'NEUTRAL';

    if (prevRegime === 'TRENDING') {
      // Usar S1 del bar actual para dirección residual
      if (rb.s1 === 'BULL') type = 'LONG';
      if (rb.s1 === 'BEAR') type = 'SHORT';
    }

    return {
      type,
      centerPrice:   price,
      upperLimit:    price * (1 + atrPct * 5.0),
      lowerLimit:    price * (1 - atrPct * 5.0),
      spacingPct:    spacing,
      levels:        3,
      capitalUSD:    CAPITAL * 0.25,
      wel:           0.25,
      ...base,
    };
  }

  return null;
}

// ─── Runner — solo opera en zona NO_GRID ─────────────────────────────────────

function runNoGridVariant(
  candles:    Candle[],
  regimeBars: RegimeBar[],
  variant:    NoGridVariant,
): { pnl: number; episodes: number; days: number; wins: number } {
  const regimeStr = regimeBars.map((r) => r.regime as string);
  let totalPnl = 0;
  let episodes = 0;
  let totalDays = 0;
  let wins = 0;
  let i = 50;
  let prevRegime = '';

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    if (rb.regime !== 'NO_GRID') {
      prevRegime = rb.regime;
      i++;
      continue;
    }

    // Estamos en NO_GRID — intentar operar según variante
    const cfg = buildNoGridConfig(candles, i, rb, prevRegime, variant);

    if (!cfg || cfg.capitalUSD === 0) {
      // SKIP o sin capital → avanzar hasta salir de NO_GRID
      while (i < candles.length && regimeBars[i].regime === 'NO_GRID') i++;
      continue;
    }

    const result = simulateGrid(candles, cfg, i, regimeStr);
    const closeIdx = Math.min(result.closeDay, candles.length - 1);

    totalPnl  += result.totalPnl;
    totalDays += result.daysActive;
    episodes++;
    if (result.totalPnl > 0) wins++;

    i = closeIdx + 1;
  }

  return { pnl: totalPnl, episodes, days: totalDays, wins };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-04: Estrategia NO_GRID  — ¿vale la pena operar o esperar?       ║');
  console.log('║  Solo grids abiertos durante zona NO_GRID. Baseline = SKIP (P&L=0)  ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');

  const variants: NoGridVariant[] = ['SKIP', 'MINI_NEUTRAL', 'MICRO_NEUTRAL', 'DIR_BIAS'];
  const variantLabels: Record<NoGridVariant, string> = {
    SKIP:          'SKIP (esperar)',
    MINI_NEUTRAL:  'Mini neutral 3lv 30%cap',
    MICRO_NEUTRAL: 'Micro neutral 2lv 20%cap',
    DIR_BIAS:      'Dir-bias 3lv 25%cap',
  };

  // Totales globales por variante
  const globalPnl: Record<NoGridVariant, number> = { SKIP: 0, MINI_NEUTRAL: 0, MICRO_NEUTRAL: 0, DIR_BIAS: 0 };

  for (const symbol of SYMBOLS) {
    process.stdout.write(`\n⏳ ${symbol}...`);
    const candles     = await fetchCandles(symbol, '1d', FROM, TO);
    const regimeBars  = calcRegime(candles);
    process.stdout.write(` ${candles.length} velas\n`);

    // Contar días en NO_GRID para referencia
    const noGridDays = regimeBars.filter((r) => r.regime === 'NO_GRID').length;
    console.log(`  NO_GRID total: ${noGridDays}d (${(noGridDays / candles.length * 100).toFixed(0)}% del período)`);

    console.log(`\n  ${'Variante'.padEnd(26)} ${'Eps'.padStart(5)} ${'Días'.padStart(6)} ${'WR%'.padStart(6)} ${'PnL $'.padStart(9)} ${'PnL %cap'.padStart(10)}`);
    console.log(`  ${'─'.repeat(66)}`);

    for (const v of variants) {
      const r = runNoGridVariant(candles, regimeBars, v);
      const wr = r.episodes > 0 ? (r.wins / r.episodes * 100) : 0;
      const pnlPct = r.pnl / CAPITAL * 100;
      globalPnl[v] += r.pnl;

      const pnlStr = `${r.pnl >= 0 ? '+' : ''}$${Math.abs(r.pnl).toFixed(0)}${r.pnl < 0 ? ' ↓' : ''}`;
      const pctStr = `${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%`;

      console.log(
        `  ${variantLabels[v].padEnd(26)}` +
        ` ${r.episodes.toString().padStart(5)}` +
        ` ${r.days.toString().padStart(5)}d` +
        ` ${(r.episodes > 0 ? wr.toFixed(0) : '-').padStart(5)}%` +
        ` ${pnlStr.padStart(9)}` +
        ` ${pctStr.padStart(10)}`,
      );
    }
  }

  // Resumen global
  console.log(`\n\n${'═'.repeat(72)}`);
  console.log(` RESUMEN GLOBAL — PnL acumulado en zona NO_GRID (5 símbolos)`);
  console.log(`${'═'.repeat(72)}`);
  console.log(`  ${'Variante'.padEnd(26)} ${'PnL total 5 sym'.padStart(16)} ${'vs SKIP'.padStart(10)}`);
  console.log(`  ${'─'.repeat(56)}`);

  for (const v of variants) {
    const pnl = globalPnl[v];
    const diff = pnl - globalPnl['SKIP'];
    const pnlStr = `${pnl >= 0 ? '+' : ''}$${Math.abs(pnl).toFixed(0)}`;
    const diffStr = diff === 0 ? '  baseline' : `${diff >= 0 ? '+' : ''}$${Math.abs(diff).toFixed(0)}`;
    console.log(`  ${variantLabels[v].padEnd(26)} ${pnlStr.padStart(16)} ${diffStr.padStart(10)}`);
  }

  console.log(`\n✅ SG-04 completado.`);
  console.log(`   Conclusión: si mini-grid > baseline → incorporar en sg-03 y recalcular total.`);
  console.log(`   Si no → confirma que NO_GRID = esperar es lo óptimo.`);
}

main().catch(console.error);
