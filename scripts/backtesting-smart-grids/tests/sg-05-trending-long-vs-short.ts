/**
 * SG-05: TRENDING — Long vs Short separados
 *
 * sg-03 mezcló ambas direcciones. Acá separamos:
 *   - TRENDING LONG: trendDir=BULL, price > SMA50
 *   - TRENDING SHORT: trendDir=BEAR, price < SMA50
 *
 * Para tener números reales de cada dirección.
 * También muestra cuántos episodios TRENDING fueron ignorados por SMA50 filter.
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-05-trending-long-vs-short.ts
 */

import { fetchCandles }         from '../framework/data/fetcher';
import { calcRegime }           from '../framework/engine/regime';
import { simulateGrid }         from '../framework/engine/simulator';
import { buildTrending }        from '../framework/strategies/trending';
import type { RegimeBar }       from '../framework/engine/regime';
import type { Candle }          from '../framework/indicators/index';

const CAPITAL     = 1000;
const LEVERAGE    = 5;
const FUNDING_DAY = 0.0001;
const SYMBOLS     = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'ADAUSDT', 'LINKUSDT'];
const FROM        = new Date('2020-01-01').getTime();
const TO          = Date.now();

interface Episode {
  dir:      'LONG' | 'SHORT';
  pnl:      number;
  days:     number;
  rts:      number;
  reason:   string;
}

function runTrendingSplit(candles: Candle[], regimeBars: RegimeBar[]): {
  longEps:    Episode[];
  shortEps:   Episode[];
  skippedSma: number;   // episodios TRENDING descartados por SMA50
  skippedDir: number;   // episodios sin trendDir
} {
  const regimeStr  = regimeBars.map((r) => r.regime as string);
  const longEps:   Episode[] = [];
  const shortEps:  Episode[] = [];
  let skippedSma = 0;
  let skippedDir = 0;
  let i = 50;

  const base = { capitalUSD: CAPITAL, leverage: LEVERAGE, fundingPerDay: FUNDING_DAY };

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    if (rb.regime !== 'TRENDING') { i++; continue; }

    const dir = rb.trendDir ?? null;
    if (!dir) { skippedDir++; i++; continue; }

    // Intentar abrir grid con SMA50 filter
    const cfg = buildTrending(candles, i, {
      ...base,
      levels:            8,
      spacingAtrMult:    2.0,
      upsideLimitMult:   6.0,
      downsideLimitMult: 2.5,
      direction:         dir,
      requireAboveSma50: true,
    });

    if (!cfg) { skippedSma++; i++; continue; }

    const result   = simulateGrid(candles, cfg, i, regimeStr);
    const closeIdx = Math.min(result.closeDay, candles.length - 1);

    const ep: Episode = {
      dir,
      pnl:    result.totalPnl,
      days:   result.daysActive,
      rts:    result.roundTrips.length,
      reason: result.closeReason,
    };

    if (dir === 'LONG')  longEps.push(ep);
    else                 shortEps.push(ep);

    i = closeIdx + 1;
  }

  return { longEps, shortEps, skippedSma, skippedDir };
}

function printDir(label: string, eps: Episode[], capital: number) {
  if (eps.length === 0) { console.log(`  ${label}: 0 episodios`); return; }
  const pnl   = eps.reduce((s, e) => s + e.pnl, 0);
  const days  = eps.reduce((s, e) => s + e.days, 0);
  const wins  = eps.filter((e) => e.pnl > 0).length;
  const wr    = wins / eps.length * 100;
  const avg   = pnl / eps.length;
  const rtAvg = eps.reduce((s, e) => s + e.rts, 0) / eps.length;
  const sign  = pnl >= 0 ? '+' : '';

  const reasons: Record<string, number> = {};
  for (const e of eps) reasons[e.reason] = (reasons[e.reason] ?? 0) + 1;
  const reasonStr = Object.entries(reasons).map(([k, v]) => `${k}:${v}`).join(' ');

  console.log(`  ${label.padEnd(10)} n=${eps.length.toString().padStart(3)}  días=${days.toString().padStart(4)}  WR=${wr.toFixed(0).padStart(3)}%  PnL=${sign}$${Math.abs(pnl).toFixed(0).padStart(6)}  avg=${sign}$${Math.abs(avg).toFixed(0).padStart(4)}  RT=${rtAvg.toFixed(1)}  [${reasonStr}]`);
}

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-05: TRENDING LONG vs SHORT — separados, 2020→2026              ║');
  console.log('║  $1000 capital, 5x leverage, SMA50 filter activo                   ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');

  let grandLongPnl = 0, grandShortPnl = 0;
  let grandLongN = 0, grandShortN = 0;

  for (const symbol of SYMBOLS) {
    process.stdout.write(`\n⏳ ${symbol}...`);
    const candles    = await fetchCandles(symbol, '1d', FROM, TO);
    const regimeBars = calcRegime(candles);
    process.stdout.write(` ${candles.length} velas\n`);

    // Contar distribución de trendDir en episodios TRENDING
    const trendingBars = regimeBars.filter((r) => r.regime === 'TRENDING');
    const longCount    = trendingBars.filter((r) => r.trendDir === 'LONG').length;
    const shortCount   = trendingBars.filter((r) => r.trendDir === 'SHORT').length;
    const noDir        = trendingBars.filter((r) => !r.trendDir).length;

    console.log(`  TRENDING: ${trendingBars.length}d total | LONG ${longCount}d | SHORT ${shortCount}d | sin dir ${noDir}d`);

    const { longEps, shortEps, skippedSma, skippedDir } = runTrendingSplit(candles, regimeBars);
    printDir('LONG', longEps, CAPITAL);
    printDir('SHORT', shortEps, CAPITAL);
    if (skippedSma > 0) console.log(`  ⚠️  ${skippedSma} grids descartados por SMA50 filter`);
    if (skippedDir > 0) console.log(`  ⚠️  ${skippedDir} bars sin trendDir`);

    grandLongPnl  += longEps.reduce((s, e) => s + e.pnl, 0);
    grandShortPnl += shortEps.reduce((s, e) => s + e.pnl, 0);
    grandLongN    += longEps.length;
    grandShortN   += shortEps.length;
  }

  console.log(`\n${'═'.repeat(70)}`);
  console.log(` RESUMEN GLOBAL TRENDING (5 símbolos)`);
  console.log(`${'═'.repeat(70)}`);
  const lSign = grandLongPnl >= 0 ? '+' : '';
  const sSign = grandShortPnl >= 0 ? '+' : '';
  console.log(`  LONG  n=${grandLongN.toString().padStart(3)}  PnL=${lSign}$${Math.abs(grandLongPnl).toFixed(0)}  (${lSign}${(grandLongPnl / (CAPITAL * SYMBOLS.length) * 100).toFixed(1)}% sobre $${CAPITAL * SYMBOLS.length})`);
  console.log(`  SHORT n=${grandShortN.toString().padStart(3)}  PnL=${sSign}$${Math.abs(grandShortPnl).toFixed(0)}  (${sSign}${(grandShortPnl / (CAPITAL * SYMBOLS.length) * 100).toFixed(1)}% sobre $${CAPITAL * SYMBOLS.length})`);
  console.log(`  TOTAL TRENDING: ${lSign}$${(grandLongPnl + grandShortPnl).toFixed(0)}`);
}

main().catch(console.error);
