/**
 * sg-22-matrix-sweep.ts
 *
 * Matriz 3D: leverage × stop_buffer × upper_exit_buffer
 *   leverage:      7, 8, 9
 *   stop_buffer:   1.01 → 1.10  (10 valores)
 *   upper_buffer:  0% → 5% sobre upperLimit  (6 valores)
 *
 * = 180 combinaciones × 78 símbolos NEUTRAL (sg-20)
 *
 * USO:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-22-matrix-sweep.ts
 */

import { fetchCandles } from '../framework/data/fetcher';
import { calcRegime }   from '../framework/engine/regime';
import { simulateGrid } from '../framework/engine/simulator';
import type { GridConfig } from '../framework/engine/simulator';
import { calcAtr }      from '../framework/indicators/index';
import type { Candle }  from '../framework/indicators/index';

// ─── Universo sg-20 ───────────────────────────────────────────────────────────

const UNIVERSE = [
  'COTIUSDT','STEEMUSDT','C98USDT','XTZUSDT','ICXUSDT','1INCHUSDT',
  'HBARUSDT','ARUSDT','KSMUSDT','CHRUSDT','SNXUSDT','TLMUSDT','SANDUSDT',
  'ENJUSDT','ACEUSDT','GASUSDT','TIAUSDT','NFPUSDT','LDOUSDT','GRTUSDT',
  'ONEUSDT','ANKRUSDT','ILVUSDT','ZRXUSDT','POWRUSDT','YFIUSDT','QNTUSDT',
  'AUCTIONUSDT','CELRUSDT','WAXPUSDT','EDUUSDT','MTLUSDT','ARKUSDT','API3USDT',
  'GMXUSDT','ZILUSDT','GALAUSDT','1000XECUSDT','SPELLUSDT','DODOXUSDT','UNIUSDT',
  'HFTUSDT','ACHUSDT','MAVUSDT','CELOUSDT','DOTUSDT','APTUSDT','ALGOUSDT',
  'ZENUSDT','BEAMXUSDT','KAVAUSDT','VETUSDT','THETAUSDT','IOSTUSDT','1000SATSUSDT',
  'BATUSDT','MINAUSDT','IOTAUSDT','ORDIUSDT','1000PEPEUSDT','ONGUSDT','BSVUSDT',
  'BNTUSDT','RSRUSDT','ASTRUSDT','BLURUSDT','MAGICUSDT','CFXUSDT','TWTUSDT',
  'XLMUSDT','HOTUSDT','FILUSDT','IDUSDT','AXSUSDT','AVAXUSDT','WOOUSDT','1000RATSUSDT',
];

// ─── Dimensiones de la matriz ─────────────────────────────────────────────────

const LEVERAGES     = [7, 8, 9];
const STOP_BUFFERS  = [1.01, 1.02, 1.03, 1.04, 1.05, 1.06, 1.07, 1.08, 1.09, 1.10];
const UPPER_BUFFERS = [0.00, 0.01, 0.02, 0.03, 0.04, 0.05]; // extra % sobre upperLimit

// ─── Parámetros fijos ─────────────────────────────────────────────────────────

const ATR_K       = 0.35;
const MIN_SPACING = 0.015;
const MAX_SPACING = 0.060;
const ATR_MULT    = 5;
const WEL         = 0.80;
const MIN_ATR_PCT = 0.015;
const CAPITAL_USD = 100;
const MMR         = 0.004;
const FLOOR_MAX_WAIT = 5;

const FROM      = new Date('2020-01-01').getTime();
const OOS_START = new Date('2024-01-01').getTime();
const TO        = Date.now();

const NEUTRAL_REGIMES = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface RunResult {
  leverage:     number;
  stopBuffer:   number;
  upperBuffer:  number;
  totalLT:      number;
  totalOOS:     number;
  dynStopPct:   number;
  upperExitPct: number;
  regimeExitPct:number;
  avgEpDays:    number;
  episodes:     number;
}

// ─── Simulación de un símbolo para una config ─────────────────────────────────

function runSymbol(
  candles: Candle[],
  regimeArr: string[],
  atrArr: number[],
  leverage: number,
  stopBuffer: number,
  upperBuf: number,
): { ltPnl: number; oosPnl: number; episodes: number; dynStops: number; upperExits: number; regimeExits: number; totalDays: number } {
  let ltPnl = 0, oosPnl = 0, episodes = 0, dynStops = 0, upperExits = 0, regimeExits = 0, totalDays = 0;
  let i = 50;
  let waitingSince: number | null = null;
  const fundingPerDay = 0.0003 * leverage;

  while (i < candles.length) {
    const regime = regimeArr[i];

    if (waitingSince !== null) {
      const waited = i - waitingSince;
      if (!NEUTRAL_REGIMES.includes(regime) && waited < FLOOR_MAX_WAIT) { i++; continue; }
      waitingSince = null;
    }

    if (!NEUTRAL_REGIMES.includes(regime)) { i++; continue; }

    const atr = atrArr[i];
    const price = candles[i].c;
    if (!atr || isNaN(atr)) { i++; continue; }
    const atrPct = atr / price;
    if (atrPct < MIN_ATR_PCT) { i++; continue; }

    const spacingPct = Math.min(MAX_SPACING, Math.max(MIN_SPACING, atrPct * ATR_K));
    const halfRange  = (atr * ATR_MULT * 0.8) / 2;
    const numLevels  = Math.max(2, Math.floor(halfRange / price / spacingPct));

    const cfg: GridConfig = {
      type:              'NEUTRAL',
      centerPrice:       price,
      upperLimit:        (price + halfRange) * (1 + upperBuf),  // buffer sobre salida superior
      lowerLimit:        price - halfRange,
      spacingPct,
      levels:            numLevels,
      capitalUSD:        CAPITAL_USD,
      leverage,
      wel:               WEL,
      fundingPerDay,
      dynamicStop:       true,
      dynamicStopBuffer: stopBuffer,
      mmr:               MMR,
    };

    const result = simulateGrid(candles, cfg, i, regimeArr, NEUTRAL_REGIMES);
    episodes++;
    totalDays += result.daysActive;

    const isOos = candles[i].ts >= OOS_START;
    if (isOos) oosPnl += result.totalPnl;
    ltPnl += result.totalPnl;

    if (result.closeReason === 'DYNAMIC_STOP')     dynStops++;
    if (result.closeReason === 'DGT_UPSIDE')       upperExits++;
    if (result.closeReason === 'REGIME_EXIT')       regimeExits++;
    if (result.closeReason === 'REGIME_EXIT')       waitingSince = result.closeDay;

    i = result.closeDay + 1;
  }

  return { ltPnl, oosPnl, episodes, dynStops, upperExits, regimeExits, totalDays };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\nCargando velas...');

  // Precalcular todo (velas, regímenes, ATR) una sola vez
  const data: { candles: Candle[]; regimeArr: string[]; atrArr: number[] }[] = [];
  for (const sym of UNIVERSE) {
    try {
      const candles = await fetchCandles(sym, '1d', FROM, TO, false as any);
      if (candles.length < 100) continue;
      const regimeBars = calcRegime(candles);
      const regimeArr  = regimeBars.map(r => r.regime);
      const atrArr     = calcAtr(candles, 14);
      data.push({ candles, regimeArr, atrArr });
    } catch { /* skip */ }
    process.stdout.write('.');
  }
  console.log(`\n${data.length} símbolos listos\n`);

  const results: RunResult[] = [];
  const totalRuns = LEVERAGES.length * STOP_BUFFERS.length * UPPER_BUFFERS.length;
  let runIdx = 0;

  for (const leverage of LEVERAGES) {
    for (const stopBuffer of STOP_BUFFERS) {
      for (const upperBuf of UPPER_BUFFERS) {
        runIdx++;
        process.stdout.write(`\r[${runIdx}/${totalRuns}] lev=${leverage}x stop=${stopBuffer.toFixed(2)} upper=+${(upperBuf*100).toFixed(0)}%   `);

        let totalLT = 0, totalOOS = 0, totalEp = 0, totalDS = 0, totalUE = 0, totalRE = 0, totalDays = 0;

        for (const { candles, regimeArr, atrArr } of data) {
          const r = runSymbol(candles, regimeArr, atrArr, leverage, stopBuffer, upperBuf);
          totalLT   += r.ltPnl;
          totalOOS  += r.oosPnl;
          totalEp   += r.episodes;
          totalDS   += r.dynStops;
          totalUE   += r.upperExits;
          totalRE   += r.regimeExits;
          totalDays += r.totalDays;
        }

        results.push({
          leverage,
          stopBuffer,
          upperBuffer: upperBuf,
          totalLT,
          totalOOS,
          dynStopPct:    totalEp > 0 ? (totalDS / totalEp) * 100 : 0,
          upperExitPct:  totalEp > 0 ? (totalUE / totalEp) * 100 : 0,
          regimeExitPct: totalEp > 0 ? (totalRE / totalEp) * 100 : 0,
          avgEpDays:     totalEp > 0 ? totalDays / totalEp : 0,
          episodes:      totalEp,
        });
      }
    }
  }

  console.log('\n');

  // ─── Top 20 por OOS ──────────────────────────────────────────────────────

  const sorted = [...results].sort((a, b) => b.totalOOS - a.totalOOS);

  console.log('══════════════════════════════════════════════════════════════════════════════════');
  console.log(' MATRIZ sg-22 — Top 30 configuraciones por OOS PnL ($100/símbolo, 78 símbolos)');
  console.log('══════════════════════════════════════════════════════════════════════════════════');
  console.log(`${'Rank'} ${'Lev'.padEnd(5)} ${'Stop'.padEnd(6)} ${'Upper+'.padEnd(8)} ${'OOS PnL'.padStart(10)} ${'LT PnL'.padStart(10)} ${'DynStop%'.padStart(9)} ${'UpperExit%'.padStart(11)} ${'AvgDías'.padStart(9)}`);
  console.log('─'.repeat(85));

  sorted.slice(0, 30).forEach((r, idx) => {
    console.log(
      `${String(idx+1).padStart(4)} ` +
      `${(r.leverage + 'x').padEnd(5)} ` +
      `${r.stopBuffer.toFixed(2).padEnd(6)} ` +
      `${('+' + (r.upperBuffer*100).toFixed(0) + '%').padEnd(8)} ` +
      `${'$'+r.totalOOS.toFixed(0).padStart(9)} ` +
      `${'$'+r.totalLT.toFixed(0).padStart(9)} ` +
      `${(r.dynStopPct.toFixed(1)+'%').padStart(9)} ` +
      `${(r.upperExitPct.toFixed(1)+'%').padStart(11)} ` +
      `${(r.avgEpDays.toFixed(1)+'d').padStart(9)}`
    );
  });

  // ─── Mejor por cada leverage ──────────────────────────────────────────────

  console.log('\n── Mejor config por leverage ────────────────────────────────────────────────────');
  for (const lev of LEVERAGES) {
    const best = results.filter(r => r.leverage === lev).sort((a,b) => b.totalOOS - a.totalOOS)[0];
    console.log(`  ${lev}x → stop=${best.stopBuffer.toFixed(2)} upper=+${(best.upperBuffer*100).toFixed(0)}%  OOS $${best.totalOOS.toFixed(0)}  DynStop=${best.dynStopPct.toFixed(1)}%  UpperExit=${best.upperExitPct.toFixed(1)}%`);
  }

  // ─── Análisis efecto upper buffer (fijando mejor leverage+stop) ──────────

  console.log('\n── Efecto upper_buffer sobre OOS (promedio de todos lev+stop) ───────────────────');
  for (const ub of UPPER_BUFFERS) {
    const group = results.filter(r => r.upperBuffer === ub);
    const avgOOS = group.reduce((s,r) => s+r.totalOOS, 0) / group.length;
    const avgUE  = group.reduce((s,r) => s+r.upperExitPct, 0) / group.length;
    console.log(`  upper=+${(ub*100).toFixed(0)}%  avgOOS $${avgOOS.toFixed(0).padStart(8)}  upperExits=${avgUE.toFixed(1)}%`);
  }

  // ─── Análisis efecto stop buffer ─────────────────────────────────────────

  console.log('\n── Efecto stop_buffer sobre OOS (promedio de todos lev+upper) ──────────────────');
  for (const sb of STOP_BUFFERS) {
    const group = results.filter(r => r.stopBuffer === sb);
    const avgOOS = group.reduce((s,r) => s+r.totalOOS, 0) / group.length;
    const avgDS  = group.reduce((s,r) => s+r.dynStopPct, 0) / group.length;
    console.log(`  stop=${sb.toFixed(2)}  avgOOS $${avgOOS.toFixed(0).padStart(8)}  dynStops=${avgDS.toFixed(1)}%`);
  }

  // ─── Referencia producción actual ────────────────────────────────────────

  console.log('\n── Referencia: producción actual (5x stop=1.10 upper=+0%) ──────────────────────');
  console.log('  OOS $46,705  (base sg-20, capital $100/símbolo)');
  console.log('  Ver sg-21 para comparación directa con 5x.\n');

  console.log('══════════════════════════════════════════════════════════════════════════════════\n');
}

main().catch(console.error);
