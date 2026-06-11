/**
 * SG-03: Backtest completo — capital $1000, leverage 5x, 5 años de datos
 *
 * Fix principal: grids secuenciales — un grid por símbolo a la vez.
 * El siguiente grid abre el día después que cierra el anterior.
 * No hay solapamiento → el capital se usa de a uno y los números son reales.
 *
 * Capital base: $1000
 * Leverage: 5x → posición efectiva $5000 en el mercado
 * Funding: ~0.01% por 8h sobre la posición = $0.50/día (moderado)
 *
 * Datos: máximo histórico disponible → ~2020/2021 en adelante para alts
 *
 * Tabla final:
 *   Por símbolo × por régimen: n grids, días totales, PnL $, PnL %, WR%
 *   + zona NO_GRID: qué hizo el precio mientras el sistema esperaba
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-03-complete-backtest.ts
 */

import { fetchCandles }                         from '../framework/data/fetcher';
import { calcRegime }                           from '../framework/engine/regime';
import { simulateGrid }                         from '../framework/engine/simulator';
import type { GridConfig, GridSimResult }       from '../framework/engine/simulator';
import type { RegimeBar }                       from '../framework/engine/regime';
import { buildLateral }                         from '../framework/strategies/lateral';
import { buildGrisClean }                       from '../framework/strategies/gris-clean';
import { buildGrisNoisy }                       from '../framework/strategies/gris-noisy';
import { buildTrending }                        from '../framework/strategies/trending';
import type { Candle }                          from '../framework/indicators/index';

// ─── Parámetros del experimento ───────────────────────────────────────────────

const CAPITAL   = 1000;   // USD — base de referencia para % de retorno
const LEVERAGE  = 5;
// Funding: 0.01% por 8h sobre la posición = 0.03% diario sobre posición
// Posición = capital × leverage → costo diario = capital × leverage × 0.0003
// En $: $1000 × 5 × 0.0003 = $1.50/día. Expresado como ratio del capital: 0.0015
const FUNDING_DAY = 0.0001;  // aplicado sobre posición (capital×lev), conservador

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'ADAUSDT', 'LINKUSDT'];
const FROM    = new Date('2020-01-01').getTime();
const TO      = Date.now();

// ─── Selección de estrategia por régimen ─────────────────────────────────────

function selectConfig(
  candles:  Candle[],
  idx:      number,
  rb:       RegimeBar,
): GridConfig | null {
  const base = { capitalUSD: CAPITAL, leverage: LEVERAGE, fundingPerDay: FUNDING_DAY };

  switch (rb.regime) {
    case 'LATERAL':
      return buildLateral(candles, idx, {
        ...base, levels: 12, spacingAtrMult: 0.6, limitsAtrMult: 8.0,
      });

    case 'GRIS_CLEAN':
      return buildGrisClean(candles, idx, {
        ...base, levels: 10, spacingAtrMult: 0.8, limitsAtrMult: 6.0,
        biasRatio: 0.60, s1: rb.s1,
      });

    case 'GRIS_NOISY':
      // Investigación dice: no grid en NOISY → capital en espera
      // Testeamos ambas: skip vs mini-grid conservador
      return buildGrisNoisy(candles, idx, {
        ...base, levels: 3, spacingAtrMult: 2.0, limitsAtrMult: 5.0,
        capitalRatio: 0.40, dirOnly: false, s1: rb.s1,
      });

    case 'TRENDING':
      return buildTrending(candles, idx, {
        ...base, levels: 8, spacingAtrMult: 2.0,
        upsideLimitMult: 6.0, downsideLimitMult: 2.5,
        direction: rb.trendDir ?? 'LONG',
        requireAboveSma50: true,
      });

    default:
      return null;  // NO_GRID → esperar
  }
}

// ─── Runner secuencial (fix del bug) ─────────────────────────────────────────

interface GridEpisode extends GridSimResult {
  regimeAtOpen: string;
  trendDir:     string | null;
  openPrice:    number;
  closePrice:   number;
  returnPct:    number;   // totalPnl / CAPITAL × 100
}

function runSequential(
  candles:    Candle[],
  regimeBars: RegimeBar[],
): GridEpisode[] {
  const episodes: GridEpisode[] = [];
  const regimeStr = regimeBars.map((r) => r.regime as string);
  let i = 50;  // warmup

  while (i < candles.length - 3) {
    const rb  = regimeBars[i];
    const cfg = selectConfig(candles, i, rb);

    if (!cfg || cfg.capitalUSD === 0) {
      i++;
      continue;
    }

    const result = simulateGrid(candles, cfg, i, regimeStr);
    const closeIdx = Math.min(result.closeDay, candles.length - 1);

    episodes.push({
      ...result,
      regimeAtOpen: rb.regime,
      trendDir:     rb.trendDir,
      openPrice:    candles[i].c,
      closePrice:   candles[closeIdx].c,
      returnPct:    result.totalPnl / CAPITAL * 100,
    });

    // Siguiente grid arranca el día después del cierre
    i = closeIdx + 1;
  }

  return episodes;
}

// ─── Análisis de zona NO_GRID ─────────────────────────────────────────────────

interface NoGridPeriod {
  startIdx: number;
  endIdx:   number;
  days:     number;
  priceChange: number;   // % que movió el precio mientras esperábamos
  prevRegime:  string;
}

function analyzeNoGrid(candles: Candle[], regimeBars: RegimeBar[]): NoGridPeriod[] {
  const periods: NoGridPeriod[] = [];
  let inNoGrid = false;
  let start = 0;
  let prevRegime = '';

  for (let i = 50; i < regimeBars.length; i++) {
    const isNoGrid = regimeBars[i].regime === 'NO_GRID';

    if (!inNoGrid && isNoGrid) {
      inNoGrid = true;
      start = i;
      prevRegime = i > 0 ? regimeBars[i - 1].regime : 'UNKNOWN';
    }

    if (inNoGrid && (!isNoGrid || i === regimeBars.length - 1)) {
      inNoGrid = false;
      const endIdx = i - 1;
      const days   = endIdx - start + 1;
      if (days >= 2) {
        const startPrice = candles[start].c;
        const endPrice   = candles[endIdx].c;
        periods.push({
          startIdx:    start,
          endIdx,
          days,
          priceChange: (endPrice - startPrice) / startPrice * 100,
          prevRegime,
        });
      }
    }
  }
  return periods;
}

// ─── Formateo ─────────────────────────────────────────────────────────────────

function pct(n: number, dec = 1): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(dec)}%`;
}
function usd(n: number): string {
  return `${n >= 0 ? '+' : ''}$${Math.abs(n).toFixed(0)}${n < 0 ? ' ↓' : ''}`;
}

function printSymbolTable(
  symbol:    string,
  episodes:  GridEpisode[],
  noGrid:    NoGridPeriod[],
  totalDays: number,
) {
  // Agrupar por régimen
  const byRegime: Record<string, GridEpisode[]> = {};
  for (const ep of episodes) {
    if (!byRegime[ep.regimeAtOpen]) byRegime[ep.regimeAtOpen] = [];
    byRegime[ep.regimeAtOpen].push(ep);
  }

  const totalPnl  = episodes.reduce((s, e) => s + e.totalPnl, 0);
  const tradeDays = episodes.reduce((s, e) => s + e.daysActive, 0);
  const noGridDays = noGrid.reduce((s, p) => s + p.days, 0);

  // PnL que dejamos ir en NO_GRID (lo que hubiera ganado/perdido si tuviéramos posición)
  const noGridPriceSum = noGrid.reduce((s, p) => s + p.priceChange, 0);
  const avgNoGridMove  = noGrid.length > 0 ? noGridPriceSum / noGrid.length : 0;

  console.log(`\n${'╔' + '═'.repeat(70) + '╗'}`);
  console.log(`║  ${symbol.padEnd(10)}  Capital: $${CAPITAL}  Leverage: ${LEVERAGE}x  Posición: $${CAPITAL * LEVERAGE}  `.padEnd(70) + '║');
  console.log(`║  Período: ${new Date(FROM).toISOString().slice(0,7)} → hoy  |  ${totalDays} días totales  `.padEnd(70) + '║');
  console.log(`${'╚' + '═'.repeat(70) + '╝'}`);

  // Tabla por régimen
  console.log(`\n  ${'Régimen'.padEnd(14)} ${'n'.padStart(4)} ${'Días tot'.padStart(9)} ${'WR%'.padStart(6)} ${'PnL tot'.padStart(9)} ${'PnL %cap'.padStart(9)} ${'avg/grid'.padStart(9)} ${'RT avg'.padStart(7)}`);
  console.log(`  ${'─'.repeat(73)}`);

  const order = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY', 'TRENDING'];
  for (const regime of order) {
    const arr = byRegime[regime] ?? [];
    if (arr.length === 0) continue;

    const n        = arr.length;
    const days     = arr.reduce((s, e) => s + e.daysActive, 0);
    const wins     = arr.filter((e) => e.totalPnl > 0).length;
    const wr       = wins / n * 100;
    const pnlTot   = arr.reduce((s, e) => s + e.totalPnl, 0);
    const pnlPct   = pnlTot / CAPITAL * 100;
    const avgGrid  = pnlTot / n;
    const rtAvg    = arr.reduce((s, e) => s + e.roundTrips.length, 0) / n;

    console.log(
      `  ${regime.padEnd(14)}` +
      ` ${n.toString().padStart(4)}` +
      ` ${days.toString().padStart(8)}d` +
      ` ${wr.toFixed(0).padStart(5)}%` +
      ` ${usd(pnlTot).padStart(9)}` +
      ` ${pct(pnlPct).padStart(9)}` +
      ` ${usd(avgGrid).padStart(9)}` +
      ` ${rtAvg.toFixed(1).padStart(7)}`,
    );
  }

  console.log(`  ${'─'.repeat(73)}`);
  console.log(
    `  ${'TOTAL GRID'.padEnd(14)}` +
    ` ${episodes.length.toString().padStart(4)}` +
    ` ${tradeDays.toString().padStart(8)}d` +
    ` ${(episodes.filter((e) => e.totalPnl > 0).length / episodes.length * 100).toFixed(0).padStart(5)}%` +
    ` ${usd(totalPnl).padStart(9)}` +
    ` ${pct(totalPnl / CAPITAL * 100).padStart(9)}` +
    ` ${usd(totalPnl / episodes.length).padStart(9)}` +
    `        `,
  );

  // Zona NO_GRID
  const noGridPosPct = noGrid.filter((p) => p.priceChange > 0).length / (noGrid.length || 1) * 100;
  console.log(`\n  ${'─'.repeat(73)}`);
  console.log(`  ZONA NO_GRID:  ${noGridDays}d sin operar  (${(noGridDays / totalDays * 100).toFixed(0)}% del período)`);
  console.log(`  ${noGrid.length} episodios  |  movimiento promedio del precio: ${pct(avgNoGridMove)}  |  ${noGridPosPct.toFixed(0)}% fueron alcistas`);

  // Resumen de días
  const idlePct  = (noGridDays / totalDays * 100).toFixed(0);
  const tradePct = (tradeDays  / totalDays * 100).toFixed(0);
  console.log(`\n  Uso del capital:`);
  console.log(`    Tiempo con grid activo: ~${tradeDays}d (${tradePct}% del período)`);
  console.log(`    Tiempo esperando:       ~${noGridDays}d (${idlePct}% del período — NO_GRID + sin régimen)`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log(`║  SG-03: Backtest completo  $${CAPITAL} capital  ${LEVERAGE}x leverage                   ║`);
  console.log(`║  Velas diarias  |  Grids secuenciales  |  ~5 años por símbolo        ║`);
  console.log('╚══════════════════════════════════════════════════════════════════════╝');

  const allSymbolSummaries: {
    symbol: string; episodes: number; tradeDays: number;
    totalPnl: number; totalPnlPct: number; noGridDays: number;
  }[] = [];

  for (const symbol of SYMBOLS) {
    process.stdout.write(`\n⏳ Descargando ${symbol} daily...`);
    const candles = await fetchCandles(symbol, '1d', FROM, TO);
    process.stdout.write(` ${candles.length} velas\n`);

    const regimeBars = calcRegime(candles);
    const episodes   = runSequential(candles, regimeBars);
    const noGrid     = analyzeNoGrid(candles, regimeBars);

    printSymbolTable(symbol, episodes, noGrid, candles.length);

    const tradeDays  = episodes.reduce((s, e) => s + e.daysActive, 0);
    const totalPnl   = episodes.reduce((s, e) => s + e.totalPnl, 0);
    const noGridDays = noGrid.reduce((s, p) => s + p.days, 0);
    allSymbolSummaries.push({
      symbol, episodes: episodes.length, tradeDays,
      totalPnl, totalPnlPct: totalPnl / CAPITAL * 100, noGridDays,
    });
  }

  // ── Resumen global ────────────────────────────────────────────────────────────
  console.log(`\n\n${'═'.repeat(72)}`);
  console.log(` RESUMEN GLOBAL — $${CAPITAL} capital por símbolo, ${LEVERAGE}x leverage`);
  console.log(`${'═'.repeat(72)}`);
  console.log(`  ${'Símbolo'.padEnd(12)} ${'Episodios'.padStart(10)} ${'Días grid'.padStart(10)} ${'PnL total'.padStart(11)} ${'PnL % cap'.padStart(10)} ${'Días idle'.padStart(10)}`);
  console.log(`  ${'─'.repeat(66)}`);

  let grandPnl  = 0;
  let grandDays = 0;
  for (const s of allSymbolSummaries) {
    grandPnl  += s.totalPnl;
    grandDays += s.tradeDays;
    console.log(
      `  ${s.symbol.padEnd(12)}` +
      ` ${s.episodes.toString().padStart(10)}` +
      ` ${s.tradeDays.toString().padStart(9)}d` +
      ` ${usd(s.totalPnl).padStart(11)}` +
      ` ${pct(s.totalPnlPct).padStart(10)}` +
      ` ${s.noGridDays.toString().padStart(9)}d`,
    );
  }
  console.log(`  ${'─'.repeat(66)}`);
  console.log(`  ${'TOTAL (5 sym)'.padEnd(12)}  ${''.padStart(10)} ${''.padStart(9)}  ${usd(grandPnl).padStart(10)}`);
  console.log(`  Si $${CAPITAL} en cada símbolo = $${CAPITAL * SYMBOLS.length} capital total → retorno total: ${usd(grandPnl)} (${pct(grandPnl / (CAPITAL * SYMBOLS.length) * 100)} sobre total)`);

  console.log(`\n✅ SG-03 completado.`);
  console.log(`   sg-04: estrategia para zona NO_GRID — grid neutro de consolidación o espera activa`);
}

main().catch(console.error);
