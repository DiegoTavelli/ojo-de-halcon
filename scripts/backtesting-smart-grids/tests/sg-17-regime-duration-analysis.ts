/**
 * SG-17: Análisis de duración de régimen + PnL intra-episodio
 *
 * Base: sg-16 (21 símbolos, WEL 0.80, leverage 5x, spacing 2%)
 *
 * Agrega análisis que sg-16 no tenía:
 *
 *   1. CloseReason breakdown: cuántos episodios cerraron por cada motivo
 *      y cuál fue el PnL promedio en cada caso (incluyendo inventory al cierre)
 *
 *   2. Duración de régimen neutral: cuántos días duran los períodos de lateral
 *      consecutivos → nos dice si el grid típicamente sobrevive 5, 10, 15 días
 *
 *   3. PnL acumulado por día dentro del episodio: para cada episodio,
 *      cuánto PnL realizado había en día 3, 5, 7, 10 → detecta si hay un
 *      "pico natural" antes del cierre
 *
 *   4. Inventario en pérdida al cierre por régimen: cuánto unrealized PnL
 *      quedó abierto cuando cambió el régimen → ese es el capital "atrapado"
 *      que el stop dinámico cubre (o no)
 *
 *   5. Distribución de round-trips por episodio: cuántos RTs captura
 *      un episodio típico (p25/median/p75)
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-17-regime-duration-analysis.ts
 */

import { fetchCandles }  from '../framework/data/fetcher';
import { calcRegime }    from '../framework/engine/regime';
import { simulateGrid }  from '../framework/engine/simulator';
import { buildTrending } from '../framework/strategies/trending';
import type { GridConfig, GridSimResult, RoundTrip } from '../framework/engine/simulator';
import type { RegimeBar } from '../framework/engine/regime';
import type { Candle }   from '../framework/indicators/index';
import { calcAtr }       from '../framework/indicators/index';

// ─── Parámetros (réplica exacta de producción) ────────────────────────────────

const SPACING_PCT    = 0.020;
const ATR_MULT       = 5;
const LEVERAGE       = 5;
const WEL            = 0.80;
const MIN_ATR_PCT    = 0.015;
const FLOOR_CONFIRM  = 2;
const FLOOR_MAX_WAIT = 5;

const NEUTRAL_REGIMES  = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const TRENDING_REGIMES = ['TRENDING'];

const FROM = new Date('2020-01-01').getTime();
const TO   = Date.now();

// ─── Pool de 21 símbolos (sg-16 validado) ────────────────────────────────────

const POOL_SYMBOLS: { symbol: string; capitalUSD: number }[] = [
  { symbol: 'DOTUSDT',    capitalUSD: 150 },
  { symbol: 'AVAXUSDT',   capitalUSD: 150 },
  { symbol: 'NEARUSDT',   capitalUSD: 150 },
  { symbol: 'ATOMUSDT',   capitalUSD: 150 },
  { symbol: 'SANDUSDT',   capitalUSD: 100 },
  { symbol: 'FILUSDT',    capitalUSD: 100 },
  { symbol: 'CRVUSDT',    capitalUSD: 100 },
  { symbol: 'XRPUSDT',    capitalUSD: 100 },
  { symbol: 'ALGOUSDT',   capitalUSD: 100 },
  { symbol: 'GRTUSDT',    capitalUSD: 100 },
  { symbol: 'AAVEUSDT',   capitalUSD: 100 },
  { symbol: 'AXSUSDT',    capitalUSD: 100 },
  { symbol: 'UNIUSDT',    capitalUSD: 100 },
  { symbol: 'DOGEUSDT',   capitalUSD: 100 },
  { symbol: 'SUIUSDT',    capitalUSD: 100 },
  { symbol: 'INJUSDT',    capitalUSD: 100 },
  { symbol: 'RENDERUSDT', capitalUSD: 100 },
  { symbol: 'WLDUSDT',    capitalUSD:  75 },
  { symbol: 'APTUSDT',    capitalUSD:  75 },
  { symbol: 'OPUSDT',     capitalUSD:  75 },
  { symbol: 'LTCUSDT',    capitalUSD:  75 },
];

// ─── Tipos de episodio enriquecido ────────────────────────────────────────────

interface EpisodeDetail {
  symbol:            string;
  capitalUSD:        number;
  openDay:           number;
  closeDay:          number;
  daysActive:        number;
  closeReason:       string;
  roundTrips:        number;
  realizedPnl:       number;   // solo RTs
  inventoryPnl:      number;   // unrealized al cierre
  totalPnl:          number;   // realized + inventory
  // PnL acumulado por día (clave: día N dentro del episodio)
  pnlByDay:          number[]; // índice = día dentro del episodio (0 = openDay)
  // precio de entrada del grid
  centerPrice:       number;
  // cuánto se movió el precio al cierre vs entrada
  priceMovePct:      number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function detectFloor(candles: Candle[], fromDay: number, dir: 'DOWN' | 'UP'): number {
  let extreme = dir === 'DOWN' ? candles[fromDay].l : candles[fromDay].h;
  let stable  = 0;
  for (let j = fromDay + 1; j < Math.min(fromDay + FLOOR_MAX_WAIT + 2, candles.length); j++) {
    if (dir === 'DOWN') {
      if (candles[j].l < extreme) { extreme = candles[j].l; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    } else {
      if (candles[j].h > extreme) { extreme = candles[j].h; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    }
  }
  return Math.min(fromDay + FLOOR_MAX_WAIT, candles.length - 2);
}

function buildNeutral(
  candles: Candle[], idx: number, atrArr: number[], capitalUSD: number,
): GridConfig | null {
  const atr   = atrArr[idx];
  const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;
  const atrPct    = atr / price;
  const halfRange = atrPct * ATR_MULT * 0.80 / 2;
  const levels    = Math.max(2, Math.floor(halfRange / SPACING_PCT));
  return {
    type:          'NEUTRAL',
    centerPrice:   price,
    upperLimit:    price * (1 + halfRange * 2),
    lowerLimit:    price * (1 - halfRange * 2),
    spacingPct:    SPACING_PCT,
    levels,
    capitalUSD,
    leverage:      LEVERAGE,
    wel:           WEL,
    fundingPerDay: 0,
  };
}

/** Calcula PnL de round-trips hasta un día determinado (relativo al openDay) */
function pnlUpToDay(rts: RoundTrip[], openDay: number, targetDay: number): number {
  return rts
    .filter(rt => rt.closeDay <= openDay + targetDay)
    .reduce((s, rt) => s + rt.profitUSD, 0);
}

function percentile(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx    = Math.floor(sorted.length * p);
  return sorted[Math.min(idx, sorted.length - 1)];
}

function mean(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((s, x) => s + x, 0) / arr.length;
}

// ─── Simulación por símbolo ───────────────────────────────────────────────────

function runSymbol(
  symbol: string,
  candles: Candle[],
  regimeBars: RegimeBar[],
  baseCapital: number,
): EpisodeDetail[] {
  const atrArr    = calcAtr(candles, 14);
  const regimeStr = regimeBars.map((r) => r.regime as string);
  const episodes: EpisodeDetail[] = [];

  type State = 'IDLE' | 'NEUTRAL_WAITING' | 'TRENDING_ACTIVE';
  let state:        State = 'IDLE';
  let waitingSince: number | null = null;

  let i = 50;

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    if (rb.regime === 'NO_GRID') { i++; continue; }

    if (state === 'NEUTRAL_WAITING') {
      const waitDays  = waitingSince !== null ? i - waitingSince : 999;
      const isNeutral = NEUTRAL_REGIMES.includes(rb.regime);
      if (isNeutral || waitDays >= FLOOR_MAX_WAIT) {
        state = 'IDLE'; waitingSince = null;
      } else { i++; continue; }
    }

    if (state !== 'IDLE') { i++; continue; }

    const atr = atrArr[i];
    if (!isNaN(atr) && atr / candles[i].c < MIN_ATR_PCT) { i++; continue; }

    const isNeutral  = NEUTRAL_REGIMES.includes(rb.regime);
    const isTrending = rb.regime === 'TRENDING';
    if (!isNeutral && !isTrending) { i++; continue; }

    let result: GridSimResult;

    if (isNeutral) {
      const cfg = buildNeutral(candles, i, atrArr, baseCapital);
      if (!cfg) { i++; continue; }
      result = simulateGrid(candles, cfg, i, regimeStr, NEUTRAL_REGIMES);
    } else {
      const dir  = rb.trendDir ?? 'LONG';
      const tCfg = buildTrending(candles, i, {
        capitalUSD: baseCapital, leverage: LEVERAGE, fundingPerDay: 0,
        levels: 8, spacingAtrMult: 2.0,
        upsideLimitMult: 6.0, downsideLimitMult: 2.5,
        direction: dir, requireAboveSma50: true,
      });
      if (!tCfg) { i++; continue; }
      result = simulateGrid(candles, tCfg, i, regimeStr, TRENDING_REGIMES);
    }

    const closeIdx    = Math.min(result.closeDay, candles.length - 1);
    const daysActive  = closeIdx - i + 1;
    const realizedPnl = result.roundTrips.reduce((s, rt) => s + rt.profitUSD, 0) - result.feesPaid;
    const inventoryPnl = result.inventoryPnlFinal;
    const closePrice  = candles[closeIdx].c;
    const openPrice   = result.config.centerPrice;
    const priceMovePct = (closePrice - openPrice) / openPrice * 100;

    // PnL acumulado para cada día dentro del episodio (días 1, 2, 3... hasta cierre)
    const pnlByDay: number[] = [];
    for (let d = 0; d <= Math.min(daysActive - 1, 30); d++) {
      pnlByDay.push(pnlUpToDay(result.roundTrips, i, d));
    }

    episodes.push({
      symbol,
      capitalUSD:    baseCapital,
      openDay:       i,
      closeDay:      closeIdx,
      daysActive,
      closeReason:   result.closeReason,
      roundTrips:    result.roundTrips.length,
      realizedPnl,
      inventoryPnl,
      totalPnl:      realizedPnl + inventoryPnl,
      pnlByDay,
      centerPrice:   openPrice,
      priceMovePct,
    });

    const isReanchor = result.closeReason === 'DGT_DOWNSIDE_HOLD' ||
                       result.closeReason === 'DGT_UPSIDE';

    if (isReanchor && isNeutral) {
      const dir      = result.closeReason === 'DGT_DOWNSIDE_HOLD' ? 'DOWN' : 'UP';
      const floorIdx = detectFloor(candles, closeIdx, dir);
      state        = 'NEUTRAL_WAITING';
      waitingSince = closeIdx;
      i = Math.min(floorIdx, candles.length - 4);
      continue;
    }

    i = closeIdx + 1;
  }

  return episodes;
}

// ─── Análisis de duración de régimen neutral consecutivo ─────────────────────

function analyzeRegimeDuration(regimeBars: RegimeBar[]): number[] {
  const durations: number[] = [];
  let streak = 0;
  for (const rb of regimeBars) {
    if (NEUTRAL_REGIMES.includes(rb.regime)) {
      streak++;
    } else {
      if (streak > 0) { durations.push(streak); streak = 0; }
    }
  }
  if (streak > 0) durations.push(streak);
  return durations;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-17: Análisis de duración de régimen + PnL intra-episodio              ║');
  console.log('║  21 símbolos | WEL 0.80 | Leverage 5x | Spacing 2% | 2020→hoy            ║');
  console.log('╚══════════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  type SymData = { candles: Candle[]; regimeBars: RegimeBar[] };
  const symDataMap = new Map<string, SymData>();

  // ─── Cargar datos ──────────────────────────────────────────────────────────
  console.log('  Cargando datos...');
  for (const { symbol } of POOL_SYMBOLS) {
    process.stdout.write(`    ${symbol.padEnd(14)}...`);
    try {
      const candles    = await fetchCandles(symbol, '1d', FROM, TO);
      const regimeBars = calcRegime(candles);
      symDataMap.set(symbol, { candles, regimeBars });
      console.log(` ${candles.length} velas ✓`);
    } catch (e) {
      console.log(` ERROR: ${(e as Error).message}`);
    }
  }

  // ─── Episodios por símbolo ────────────────────────────────────────────────
  const allEpisodes: EpisodeDetail[] = [];
  const allRegimeDurations: number[] = [];

  for (const { symbol, capitalUSD } of POOL_SYMBOLS) {
    const data = symDataMap.get(symbol);
    if (!data) continue;
    const episodes = runSymbol(symbol, data.candles, data.regimeBars, capitalUSD);
    allEpisodes.push(...episodes);
    const durations = analyzeRegimeDuration(data.regimeBars);
    allRegimeDurations.push(...durations);
  }

  const neutral = allEpisodes.filter(e => e.closeReason !== 'END_OF_DATA' && NEUTRAL_REGIMES.some(r => r !== 'TRENDING'));

  // ─── 1. Distribución de CloseReason ──────────────────────────────────────
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('  ║  1. DISTRIBUCIÓN DE CIERRE — ¿por qué termina cada episodio?           ║');
  console.log('  ╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  const byReason: Record<string, EpisodeDetail[]> = {};
  for (const ep of allEpisodes) {
    if (!byReason[ep.closeReason]) byReason[ep.closeReason] = [];
    byReason[ep.closeReason].push(ep);
  }

  console.log(`  ${'Motivo'.padEnd(22)} ${'N'.padStart(5)} ${'%'.padStart(5)} ${'PnL-real avg'.padStart(13)} ${'Inv avg'.padStart(9)} ${'Total avg'.padStart(10)} ${'Días avg'.padStart(9)}`);
  console.log(`  ${'─'.repeat(78)}`);

  const totalEps = allEpisodes.length;
  const reasonOrder = ['REGIME_EXIT', 'DGT_DOWNSIDE_HOLD', 'DGT_UPSIDE', 'DYNAMIC_STOP', 'END_OF_DATA'];

  for (const reason of reasonOrder) {
    const eps = byReason[reason] ?? [];
    if (!eps.length) continue;
    const pct      = (eps.length / totalEps * 100).toFixed(0);
    const avgReal  = mean(eps.map(e => e.realizedPnl));
    const avgInv   = mean(eps.map(e => e.inventoryPnl));
    const avgTotal = mean(eps.map(e => e.totalPnl));
    const avgDays  = mean(eps.map(e => e.daysActive));

    const realStr  = (avgReal  >= 0 ? '+' : '') + '$' + avgReal.toFixed(1);
    const invStr   = (avgInv   >= 0 ? '+' : '') + '$' + avgInv.toFixed(1);
    const totStr   = (avgTotal >= 0 ? '+' : '') + '$' + avgTotal.toFixed(1);

    console.log(
      `  ${reason.padEnd(22)} ${String(eps.length).padStart(5)} ${(pct+'%').padStart(5)}` +
      ` ${realStr.padStart(13)} ${invStr.padStart(9)} ${totStr.padStart(10)} ${avgDays.toFixed(1).padStart(9)}d`,
    );
  }

  // DYNAMIC_STOP — detalle de pérdidas
  const stopEps = byReason['DYNAMIC_STOP'] ?? [];
  if (stopEps.length) {
    const losses = stopEps.filter(e => e.totalPnl < 0);
    const maxLoss = stopEps.reduce((m, e) => Math.min(m, e.totalPnl), 0);
    console.log('');
    console.log(`  → DYNAMIC_STOP con pérdida: ${losses.length}/${stopEps.length} episodios`);
    console.log(`  → Pérdida máxima individual: $${maxLoss.toFixed(1)}`);
  }

  // ─── 2. Duración de régimen neutral ──────────────────────────────────────
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('  ║  2. DURACIÓN DE PERÍODOS LATERALES CONSECUTIVOS (días de régimen)      ║');
  console.log('  ╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  const buckets: Record<string, number> = {
    '1-3 días':   0,
    '4-7 días':   0,
    '8-14 días':  0,
    '15-30 días': 0,
    '>30 días':   0,
  };

  for (const d of allRegimeDurations) {
    if      (d <= 3)  buckets['1-3 días']++;
    else if (d <= 7)  buckets['4-7 días']++;
    else if (d <= 14) buckets['8-14 días']++;
    else if (d <= 30) buckets['15-30 días']++;
    else              buckets['>30 días']++;
  }

  const totalStreaks = allRegimeDurations.length;
  console.log(`  Total períodos laterales detectados (todos los símbolos): ${totalStreaks}`);
  console.log('');
  console.log(`  ${'Duración'.padEnd(12)} ${'N'.padStart(5)} ${'%'.padStart(6)}`);
  console.log(`  ${'─'.repeat(28)}`);
  for (const [label, count] of Object.entries(buckets)) {
    const pct = (count / totalStreaks * 100).toFixed(0);
    console.log(`  ${label.padEnd(12)} ${String(count).padStart(5)} ${(pct+'%').padStart(6)}`);
  }

  const medianDur = percentile(allRegimeDurations, 0.50);
  const p75Dur    = percentile(allRegimeDurations, 0.75);
  const p90Dur    = percentile(allRegimeDurations, 0.90);
  console.log('');
  console.log(`  Mediana: ${medianDur}d | P75: ${p75Dur}d | P90: ${p90Dur}d`);
  console.log(`  Nota: el grid puede durar MENOS que el régimen (re-anchor o stop lo cortan antes)`);

  // ─── 3. PnL acumulado intra-episodio por día ─────────────────────────────
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('  ║  3. PnL ACUMULADO POR DÍA DENTRO DEL EPISODIO                         ║');
  console.log('  ║     Promedio de todos los episodios con ≥N días activos                ║');
  console.log('  ╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  const checkDays = [1, 2, 3, 5, 7, 10, 14, 21];
  console.log(`  ${'Día'.padStart(5)} ${'Eps con ≥N días'.padStart(16)} ${'PnL prom'.padStart(10)} ${'PnL p25'.padStart(9)} ${'PnL med'.padStart(9)} ${'PnL p75'.padStart(9)} ${'% con ganancia'.padStart(15)}`);
  console.log(`  ${'─'.repeat(75)}`);

  for (const d of checkDays) {
    const eligible = allEpisodes.filter(e => e.daysActive > d && e.pnlByDay.length > d);
    if (!eligible.length) continue;
    const pnls  = eligible.map(e => e.pnlByDay[d]);
    const pos   = pnls.filter(p => p > 0).length;
    const pct   = (pos / pnls.length * 100).toFixed(0);
    console.log(
      `  ${String(d).padStart(5)} ${String(eligible.length).padStart(16)}` +
      ` ${('$'+mean(pnls).toFixed(1)).padStart(10)}` +
      ` ${('$'+percentile(pnls,0.25).toFixed(1)).padStart(9)}` +
      ` ${('$'+percentile(pnls,0.50).toFixed(1)).padStart(9)}` +
      ` ${('$'+percentile(pnls,0.75).toFixed(1)).padStart(9)}` +
      ` ${(pct+'%').padStart(15)}`,
    );
  }

  // ─── 4. Inventario en pérdida cuando cambia el régimen ───────────────────
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('  ║  4. INVENTARIO ABIERTO AL CIERRE POR REGIME_EXIT                       ║');
  console.log('  ║     Cuánto unrealized PnL queda cuando el régimen cambia               ║');
  console.log('  ╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  const regimeExits = allEpisodes.filter(e => e.closeReason === 'REGIME_EXIT');
  const invPnls     = regimeExits.map(e => e.inventoryPnl);
  const withLoss    = invPnls.filter(p => p < 0);
  const withGain    = invPnls.filter(p => p > 0);
  const noPosition  = invPnls.filter(p => p === 0);

  console.log(`  Episodios REGIME_EXIT: ${regimeExits.length}`);
  console.log(`  → Sin posición abierta (inventario = 0):  ${noPosition.length} (${(noPosition.length/regimeExits.length*100).toFixed(0)}%)`);
  console.log(`  → Con ganancia unrealized:                ${withGain.length}   (${(withGain.length/regimeExits.length*100).toFixed(0)}%)`);
  console.log(`  → Con pérdida unrealized:                 ${withLoss.length}   (${(withLoss.length/regimeExits.length*100).toFixed(0)}%)`);
  console.log('');

  if (withLoss.length > 0) {
    const medLoss = percentile(withLoss, 0.50);
    const p75Loss = percentile(withLoss, 0.75);
    const maxLoss = Math.min(...withLoss);
    console.log(`  De los que cierran con pérdida unrealized:`);
    console.log(`    Pérdida mediana:  $${medLoss.toFixed(1)}`);
    console.log(`    Pérdida P75:      $${p75Loss.toFixed(1)}`);
    console.log(`    Pérdida máxima:   $${maxLoss.toFixed(1)}`);
    console.log('');
    console.log(`  → Estos episodios son donde el stop dinámico es crítico.`);
    console.log(`    Si el stop estaba activo (había fills), los cubre.`);
    console.log(`    Si no había fills aún, la posición queda sin stop hasta el siguiente ciclo de 15min.`);
  }

  // ─── 5. Duración real de episodios vs duración del régimen ───────────────
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('  ║  5. DURACIÓN REAL DE EPISODIOS (días activos por tipo de cierre)       ║');
  console.log('  ╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  const daysAllBuckets: Record<string, number[]> = {
    'REGIME_EXIT':       [],
    'DGT_DOWNSIDE_HOLD': [],
    'DGT_UPSIDE':        [],
    'DYNAMIC_STOP':      [],
  };

  for (const ep of allEpisodes) {
    if (daysAllBuckets[ep.closeReason]) {
      daysAllBuckets[ep.closeReason].push(ep.daysActive);
    }
  }

  console.log(`  ${'Motivo'.padEnd(22)} ${'Median'.padStart(7)} ${'P25'.padStart(6)} ${'P75'.padStart(6)} ${'Máx'.padStart(6)}`);
  console.log(`  ${'─'.repeat(52)}`);
  for (const [reason, days] of Object.entries(daysAllBuckets)) {
    if (!days.length) continue;
    console.log(
      `  ${reason.padEnd(22)} ${percentile(days,0.50).toFixed(0).padStart(7)}d` +
      ` ${percentile(days,0.25).toFixed(0).padStart(6)}d` +
      ` ${percentile(days,0.75).toFixed(0).padStart(6)}d` +
      ` ${Math.max(...days).toFixed(0).padStart(6)}d`,
    );
  }

  // ─── 6. Round-trips por episodio ─────────────────────────────────────────
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('  ║  6. ROUND-TRIPS POR EPISODIO                                           ║');
  console.log('  ╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  const rtsAll = allEpisodes.map(e => e.roundTrips);
  const rtBuckets: Record<string, number> = { '0': 0, '1-2': 0, '3-5': 0, '6-10': 0, '>10': 0 };
  for (const rt of rtsAll) {
    if      (rt === 0) rtBuckets['0']++;
    else if (rt <= 2)  rtBuckets['1-2']++;
    else if (rt <= 5)  rtBuckets['3-5']++;
    else if (rt <= 10) rtBuckets['6-10']++;
    else               rtBuckets['>10']++;
  }

  const totalEpsN = allEpisodes.length;
  console.log(`  ${'RTs'.padEnd(8)} ${'N'.padStart(5)} ${'%'.padStart(6)}`);
  console.log(`  ${'─'.repeat(22)}`);
  for (const [label, count] of Object.entries(rtBuckets)) {
    const pct = (count / totalEpsN * 100).toFixed(0);
    console.log(`  ${label.padEnd(8)} ${String(count).padStart(5)} ${(pct+'%').padStart(6)}`);
  }
  console.log('');
  console.log(`  Mediana RTs/episodio: ${percentile(rtsAll, 0.50).toFixed(0)}`);
  console.log(`  P75: ${percentile(rtsAll, 0.75).toFixed(0)} | P90: ${percentile(rtsAll, 0.90).toFixed(0)}`);

  // ─── Resumen final ────────────────────────────────────────────────────────
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('  ║  RESUMEN EJECUTIVO                                                     ║');
  console.log('  ╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  const totalRealPnl = allEpisodes.reduce((s, e) => s + e.realizedPnl, 0);
  const totalInvPnl  = allEpisodes.reduce((s, e) => s + e.inventoryPnl, 0);
  const totalRTs     = allEpisodes.reduce((s, e) => s + e.roundTrips, 0);

  console.log(`  Total episodios:           ${allEpisodes.length}`);
  console.log(`  Total round-trips:         ${totalRTs.toLocaleString()}`);
  console.log(`  PnL realizado (solo RTs):  +$${totalRealPnl.toFixed(0)}`);
  console.log(`  Inventario final acum.:    ${totalInvPnl >= 0 ? '+' : ''}$${totalInvPnl.toFixed(0)}`);
  console.log(`  PnL total:                 ${(totalRealPnl+totalInvPnl) >= 0 ? '+' : ''}$${(totalRealPnl+totalInvPnl).toFixed(0)}`);
  console.log('');
  console.log('  Para entender si conviene agregar TP por tiempo o PnL, mirar secciones 3 y 4:');
  console.log('  - Si el PnL mediano al día 5 ya captura el 80% del PnL final → time stop tiene sentido');
  console.log('  - Si el inventario al REGIME_EXIT es en pérdida >80% de las veces → stop dinámico es crítico');
  console.log('');
}

main().catch(console.error);
