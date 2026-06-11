/**
 * smart-grids/framework/engine/stats.ts
 *
 * Estadísticas y printing para resultados de grids simulados.
 */

import type { GridSimResult } from './simulator';

export interface GridStats {
  n:                 number;
  winRate:           number;   // % grids con totalPnl > 0
  pnlAvg:            number;
  pnlTotal:          number;
  pnlMedian:         number;
  roundTripsAvg:     number;
  fundingCostTotal:  number;
  daysActiveAvg:     number;
  redeploymentsTotal: number;
  welBreachedCount:  number;
  closeReasons: {
    DGT_UPSIDE:          number;
    DGT_DOWNSIDE_HOLD:   number;
    REGIME_EXIT:         number;
    END_OF_DATA:         number;
  };
  byType: Record<string, { n: number; pnlAvg: number; wrPct: number }>;
}

export function calcStats(results: GridSimResult[]): GridStats {
  if (results.length === 0) {
    return {
      n: 0, winRate: 0, pnlAvg: 0, pnlTotal: 0, pnlMedian: 0,
      roundTripsAvg: 0, fundingCostTotal: 0, daysActiveAvg: 0,
      redeploymentsTotal: 0, welBreachedCount: 0,
      closeReasons: { DGT_UPSIDE: 0, DGT_DOWNSIDE_HOLD: 0, REGIME_EXIT: 0, END_OF_DATA: 0 },
      byType: {},
    };
  }

  const pnls = results.map((r) => r.totalPnl).sort((a, b) => a - b);
  const wins = results.filter((r) => r.totalPnl > 0);

  const reasons = { DGT_UPSIDE: 0, DGT_DOWNSIDE_HOLD: 0, REGIME_EXIT: 0, END_OF_DATA: 0 };
  for (const r of results) { reasons[r.closeReason]++; }

  const byTypeMap: Record<string, GridSimResult[]> = {};
  for (const r of results) {
    const k = r.config.type;
    if (!byTypeMap[k]) byTypeMap[k] = [];
    byTypeMap[k].push(r);
  }
  const byType: Record<string, { n: number; pnlAvg: number; wrPct: number }> = {};
  for (const [k, arr] of Object.entries(byTypeMap)) {
    byType[k] = {
      n:      arr.length,
      pnlAvg: arr.reduce((s, r) => s + r.totalPnl, 0) / arr.length,
      wrPct:  arr.filter((r) => r.totalPnl > 0).length / arr.length * 100,
    };
  }

  return {
    n:                  results.length,
    winRate:            wins.length / results.length * 100,
    pnlAvg:             pnls.reduce((s, v) => s + v, 0) / results.length,
    pnlTotal:           pnls.reduce((s, v) => s + v, 0),
    pnlMedian:          pnls[Math.floor(pnls.length / 2)],
    roundTripsAvg:      results.reduce((s, r) => s + r.roundTrips.length, 0) / results.length,
    fundingCostTotal:   results.reduce((s, r) => s + r.fundingCost, 0),
    daysActiveAvg:      results.reduce((s, r) => s + r.daysActive, 0) / results.length,
    redeploymentsTotal: results.reduce((s, r) => s + r.redeployments, 0),
    welBreachedCount:   results.filter((r) => r.welBreached).length,
    closeReasons:       reasons,
    byType,
  };
}

export function printStats(stats: GridStats, label: string): void {
  const p = (n: number) => `${n.toFixed(1)}%`;
  const u = (n: number) => `$${n.toFixed(2)}`;
  const d = (n: number) => `${n.toFixed(1)}d`;

  console.log(`\n${'═'.repeat(66)}`);
  console.log(` ${label}`);
  console.log(`${'═'.repeat(66)}`);
  console.log(` Grids:          ${stats.n}   Win Rate: ${p(stats.winRate)}`);
  console.log(` PnL promedio:   ${u(stats.pnlAvg)}   Total: ${u(stats.pnlTotal)}   Mediana: ${u(stats.pnlMedian)}`);
  console.log(` Round-trips:    ${stats.roundTripsAvg.toFixed(1)} avg/grid`);
  console.log(` Duración:       ${d(stats.daysActiveAvg)} avg`);
  console.log(` Redeployments:  ${stats.redeploymentsTotal}   WEL breached: ${stats.welBreachedCount}`);
  console.log(` Funding:        ${u(stats.fundingCostTotal)}`);
  console.log(` Cierres:  DGT↑ ${stats.closeReasons.DGT_UPSIDE}  DGT↓hold ${stats.closeReasons.DGT_DOWNSIDE_HOLD}  Régimen ${stats.closeReasons.REGIME_EXIT}  EoD ${stats.closeReasons.END_OF_DATA}`);
  if (Object.keys(stats.byType).length > 0) {
    console.log(` Por tipo:`);
    for (const [k, v] of Object.entries(stats.byType)) {
      console.log(`   ${k.padEnd(8)} n=${v.n}  WR=${p(v.wrPct)}  avg=${u(v.pnlAvg)}`);
    }
  }
  console.log(`${'═'.repeat(66)}`);
}

/**
 * Tabla comparativa de múltiples variantes — una línea por variante.
 */
export function printComparativeTable(
  rows: { label: string; stats: GridStats }[],
  title: string,
): void {
  console.log(`\n  📊 ${title}`);
  console.log(`  ${'─'.repeat(72)}`);
  console.log(`  ${'Variante'.padEnd(22)} ${'n'.padStart(4)} ${'WR%'.padStart(6)} ${'PnL avg'.padStart(9)} ${'RT avg'.padStart(7)} ${'Días'.padStart(6)} ${'DGT↓'.padStart(5)}`);
  console.log(`  ${'─'.repeat(72)}`);
  for (const { label, stats } of rows) {
    console.log(
      `  ${label.padEnd(22)}` +
      ` ${stats.n.toString().padStart(4)}` +
      ` ${stats.winRate.toFixed(1).padStart(5)}%` +
      ` ${'$'+stats.pnlAvg.toFixed(1)  .padStart(8)}` +
      ` ${stats.roundTripsAvg.toFixed(1).padStart(7)}` +
      ` ${stats.daysActiveAvg.toFixed(1).padStart(6)}d` +
      ` ${stats.closeReasons.DGT_DOWNSIDE_HOLD.toString().padStart(5)}`,
    );
  }
  console.log(`  ${'─'.repeat(72)}`);
}
