/**
 * smart-grids/framework/engine/grid-stats.ts
 *
 * Estadísticas agregadas sobre resultados de grids simulados.
 * Análogo a stats.ts del framework de matrix pero orientado a grids.
 */

import type { GridSimResult } from './grid-simulator';

export interface GridStats {
  n:                number;    // cantidad de grids simulados
  roundTripsTotal:  number;
  roundTripsAvg:    number;
  winRate:          number;    // % de grids con totalPnl > 0
  pnlTotal:         number;    // suma de todos los P&L
  pnlAvg:           number;
  pnlMedian:        number;
  fundingCostTotal: number;
  maxDrawdownAvg:   number;
  maxDrawdownMax:   number;
  barsActiveAvg:    number;
  closeReasons: {
    DGT_DOWNSIDE:        number;
    DGT_UPSIDE_REDEPLOY: number;
    REGIME_CHANGE:       number;
    END_OF_DATA:         number;
  };
  byType: {
    NEUTRAL: { n: number; pnlAvg: number; wrPct: number };
    LONG:    { n: number; pnlAvg: number; wrPct: number };
    SHORT:   { n: number; pnlAvg: number; wrPct: number };
  };
}

export function calcGridStats(results: GridSimResult[]): GridStats {
  if (results.length === 0) {
    return {
      n: 0, roundTripsTotal: 0, roundTripsAvg: 0, winRate: 0,
      pnlTotal: 0, pnlAvg: 0, pnlMedian: 0, fundingCostTotal: 0,
      maxDrawdownAvg: 0, maxDrawdownMax: 0, barsActiveAvg: 0,
      closeReasons: { DGT_DOWNSIDE: 0, DGT_UPSIDE_REDEPLOY: 0, REGIME_CHANGE: 0, END_OF_DATA: 0 },
      byType: {
        NEUTRAL: { n: 0, pnlAvg: 0, wrPct: 0 },
        LONG:    { n: 0, pnlAvg: 0, wrPct: 0 },
        SHORT:   { n: 0, pnlAvg: 0, wrPct: 0 },
      },
    };
  }

  const pnls  = results.map((r) => r.totalPnl).sort((a, b) => a - b);
  const wins  = results.filter((r) => r.totalPnl > 0);

  const byType = { NEUTRAL: [] as GridSimResult[], LONG: [] as GridSimResult[], SHORT: [] as GridSimResult[] };
  for (const r of results) {
    byType[r.config.type].push(r);
  }

  const typeStats = (arr: GridSimResult[]) => ({
    n:      arr.length,
    pnlAvg: arr.length > 0 ? arr.reduce((s, r) => s + r.totalPnl, 0) / arr.length : 0,
    wrPct:  arr.length > 0 ? arr.filter((r) => r.totalPnl > 0).length / arr.length * 100 : 0,
  });

  const closeReasons = { DGT_DOWNSIDE: 0, DGT_UPSIDE_REDEPLOY: 0, REGIME_CHANGE: 0, END_OF_DATA: 0 };
  for (const r of results) {
    if (r.closeReason) closeReasons[r.closeReason]++;
  }

  return {
    n:                results.length,
    roundTripsTotal:  results.reduce((s, r) => s + r.roundTrips.length, 0),
    roundTripsAvg:    results.reduce((s, r) => s + r.roundTrips.length, 0) / results.length,
    winRate:          wins.length / results.length * 100,
    pnlTotal:         pnls.reduce((s, v) => s + v, 0),
    pnlAvg:           pnls.reduce((s, v) => s + v, 0) / results.length,
    pnlMedian:        pnls[Math.floor(pnls.length / 2)],
    fundingCostTotal: results.reduce((s, r) => s + r.fundingCost, 0),
    maxDrawdownAvg:   results.reduce((s, r) => s + r.maxDrawdown, 0) / results.length,
    maxDrawdownMax:   Math.max(...results.map((r) => r.maxDrawdown)),
    barsActiveAvg:    results.reduce((s, r) => s + r.barsActive, 0) / results.length,
    closeReasons,
    byType: {
      NEUTRAL: typeStats(byType.NEUTRAL),
      LONG:    typeStats(byType.LONG),
      SHORT:   typeStats(byType.SHORT),
    },
  };
}

export function printGridStats(stats: GridStats, label: string): void {
  const pct = (n: number) => `${n.toFixed(1)}%`;
  const usd = (n: number) => `$${n.toFixed(2)}`;

  console.log(`\n${'═'.repeat(70)}`);
  console.log(` ${label}`);
  console.log(`${'═'.repeat(70)}`);
  console.log(` Grids simulados:  ${stats.n}`);
  console.log(` Win Rate:         ${pct(stats.winRate)}  (grids con PnL > 0)`);
  console.log(` PnL promedio:     ${usd(stats.pnlAvg)}  | Total: ${usd(stats.pnlTotal)}`);
  console.log(` PnL mediana:      ${usd(stats.pnlMedian)}`);
  console.log(` Round-trips avg:  ${stats.roundTripsAvg.toFixed(1)} por grid`);
  console.log(` Funding costo:    ${usd(stats.fundingCostTotal)}`);
  console.log(` Max Drawdown avg: ${usd(stats.maxDrawdownAvg)}  | Max: ${usd(stats.maxDrawdownMax)}`);
  console.log(` Barras activas:   ${stats.barsActiveAvg.toFixed(0)} por grid (× 4h)`);
  console.log(`\n Cierres:`);
  console.log(`   DGT downside:   ${stats.closeReasons.DGT_DOWNSIDE}`);
  console.log(`   DGT upside:     ${stats.closeReasons.DGT_UPSIDE_REDEPLOY}`);
  console.log(`   Régimen:        ${stats.closeReasons.REGIME_CHANGE}`);
  console.log(`   Fin de datos:   ${stats.closeReasons.END_OF_DATA}`);
  console.log(`\n Por tipo:`);
  console.log(`   NEUTRAL  n=${stats.byType.NEUTRAL.n}  WR=${pct(stats.byType.NEUTRAL.wrPct)}  avg=${usd(stats.byType.NEUTRAL.pnlAvg)}`);
  console.log(`   LONG     n=${stats.byType.LONG.n}     WR=${pct(stats.byType.LONG.wrPct)}  avg=${usd(stats.byType.LONG.pnlAvg)}`);
  console.log(`   SHORT    n=${stats.byType.SHORT.n}    WR=${pct(stats.byType.SHORT.wrPct)}  avg=${usd(stats.byType.SHORT.pnlAvg)}`);
  console.log(`${'═'.repeat(70)}\n`);
}
