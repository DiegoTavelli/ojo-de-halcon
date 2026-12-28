/**
 * SG-16: Pool 21 símbolos con WEL corregido + Compounding dinámico
 *
 * Mejoras vs sg-13:
 *   1. WEL fix: cfg.capitalUSD × leverage × wel (ya corregido en simulator.ts)
 *   2. Compounding: cuando el pool acumula COMPOUND_THRESHOLD en ganancias,
 *      reinvierte COMPOUND_PCT de esas ganancias al capital del pool.
 *      Los próximos episodios reciben más capital proporcional.
 *
 * Parámetros de compound configurables:
 *   COMPOUND_THRESHOLD = $100  → cada $100 ganados se dispara el reinvestment
 *   COMPOUND_PCT       = 1.00  → reinvierte el 100% de las ganancias acumuladas
 *                                 (0.50 = 50%, 1.00 = 100%)
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-16-compound.ts
 */

import { fetchCandles }  from '../framework/data/fetcher';
import { calcRegime }    from '../framework/engine/regime';
import { simulateGrid }  from '../framework/engine/simulator';
import { buildTrending } from '../framework/strategies/trending';
import type { GridConfig, GridSimResult } from '../framework/engine/simulator';
import type { RegimeBar } from '../framework/engine/regime';
import type { Candle }   from '../framework/indicators/index';
import { calcAtr }       from '../framework/indicators/index';

// ─── Parámetros de grid ───────────────────────────────────────────────────────

const SPACING_PCT   = 0.020;
const ATR_MULT      = 5;
const LEVERAGE      = 5;
const WEL           = 0.80;
const MIN_ATR_PCT   = 0.015;
const FLOOR_CONFIRM = 2;
const FLOOR_MAX_WAIT = 5;

const NEUTRAL_REGIMES  = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const TRENDING_REGIMES = ['TRENDING'];

const FROM = new Date('2020-01-01').getTime();
const TO   = Date.now();

// ─── Parámetros de pool ───────────────────────────────────────────────────────

const POOL_INITIAL     = 1000;   // capital inicial del pool en USD
const MAX_DEPLOYED_PCT = 0.90;   // máximo % del pool desplegado simultáneamente
const MIN_RESERVE      = 100;    // reserva mínima fija (buffer re-anchor)

// ─── Parámetros de compounding ────────────────────────────────────────────────

const COMPOUND_THRESHOLD = 100;  // cada $X de ganancia acumulada dispara reinvestment
const COMPOUND_PCT       = 1.00; // qué fracción de esas ganancias se reinvierte al pool

// ─── Pool de 21 símbolos con capital asignado ─────────────────────────────────

const POOL_SYMBOLS: { symbol: string; capitalUSD: number }[] = [
  // Tier A — $150 (9 aprobados originales sg-10)
  { symbol: 'DOTUSDT',    capitalUSD: 150 },
  { symbol: 'AVAXUSDT',   capitalUSD: 150 },
  { symbol: 'NEARUSDT',   capitalUSD: 150 },
  { symbol: 'ATOMUSDT',   capitalUSD: 150 },
  // Tier B — $100 (sg-12 aprobados)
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
  // Tier C — $75 (sg-10 + sg-12 con menos historial)
  { symbol: 'WLDUSDT',    capitalUSD:  75 },
  { symbol: 'APTUSDT',    capitalUSD:  75 },
  { symbol: 'OPUSDT',     capitalUSD:  75 },
  { symbol: 'LTCUSDT',    capitalUSD:  75 },
];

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

// ─── Tipo de episodio ─────────────────────────────────────────────────────────

interface Episode {
  symbol:    string;
  openDay:   number;
  closeDay:  number;
  pnl:       number;
  rts:       number;
  capital:   number;   // capital que tenía asignado este episodio
}

// ─── Simulación por símbolo ───────────────────────────────────────────────────

function runSymbol(
  symbol: string,
  candles: Candle[],
  regimeBars: RegimeBar[],
  baseCapital: number,
): Episode[] {
  const atrArr    = calcAtr(candles, 14);
  const regimeStr = regimeBars.map((r) => r.regime as string);
  const episodes: Episode[] = [];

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
        state        = 'IDLE';
        waitingSince = null;
      } else {
        i++; continue;
      }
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

    const closeIdx = Math.min(result.closeDay, candles.length - 1);
    const epPnl    = result.roundTrips.reduce((s, rt) => s + rt.profitUSD, 0) - result.feesPaid;

    episodes.push({
      symbol,
      openDay:  i,
      closeDay: closeIdx,
      pnl:      epPnl,
      rts:      result.roundTrips.length,
      capital:  baseCapital,
    });

    const isReanchor = result.closeReason === 'DGT_DOWNSIDE_HOLD' || result.closeReason === 'DGT_UPSIDE';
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

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-16: Pool 21 símbolos — WEL corregido + Compounding dinámico        ║');
  console.log(`║  Pool inicial: $${POOL_INITIAL} | Compound cada $${COMPOUND_THRESHOLD} | Reinvierte ${(COMPOUND_PCT * 100).toFixed(0)}%          ║`);
  console.log('╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  // ─── Cargar datos de todos los símbolos ──────────────────────────────────

  type SymData = { candles: Candle[]; regimeBars: RegimeBar[] };
  const symDataMap = new Map<string, SymData>();

  for (const { symbol } of POOL_SYMBOLS) {
    process.stdout.write(`  Cargando ${symbol.padEnd(12)}...`);
    try {
      const candles    = await fetchCandles(symbol, '1d', FROM, TO);
      const regimeBars = calcRegime(candles);
      symDataMap.set(symbol, { candles, regimeBars });
      console.log(` ${candles.length} velas ✓`);
    } catch (e) {
      console.log(` ERROR: ${(e as Error).message}`);
    }
  }

  // ─── Generar episodios por símbolo (con capital base fijo por ahora) ─────

  // Primera pasada: simular todos los episodios con capital base.
  // Luego aplicamos compounding en el post-proceso cronológico.

  type EpisodeWithTs = Episode & { openTs: number; closeTs: number };
  const allEpisodes: EpisodeWithTs[] = [];

  for (const { symbol, capitalUSD } of POOL_SYMBOLS) {
    const data = symDataMap.get(symbol);
    if (!data) continue;
    const { candles, regimeBars } = data;
    const episodes = runSymbol(symbol, candles, regimeBars, capitalUSD);

    for (const ep of episodes) {
      allEpisodes.push({
        ...ep,
        openTs:  candles[ep.openDay].ts,
        closeTs: candles[ep.closeDay].ts,
      });
    }
  }

  // Ordenar cronológicamente por apertura
  allEpisodes.sort((a, b) => a.openTs - b.openTs);

  // ─── Post-proceso: pool con compounding ──────────────────────────────────

  // El pool controla:
  //   poolCapital: capital total disponible (crece con compounding)
  //   deployedCapital: suma de capital en episodios activos
  //   realizedPnl: ganancias cerradas acumuladas
  //   nextCompoundAt: umbral para el próximo reinvestment

  let poolCapital     = POOL_INITIAL;
  let deployedCapital = 0;
  let realizedPnl     = 0;
  let nextCompoundAt  = COMPOUND_THRESHOLD;  // primer trigger
  let compoundEvents  = 0;
  let totalCompounded = 0;

  // Mapa de episodios activos: openTs → capital comprometido
  const active = new Map<EpisodeWithTs, number>();

  // Para estadísticas mensuales
  interface MonthStat {
    month:      string;
    pnl:        number;
    eps:        number;
    rts:        number;
    poolCap:    number;
    compounded: number;
  }
  const monthStats = new Map<string, MonthStat>();

  let totalRts      = 0;
  let totalEpisodes = 0;
  let blockedEps    = 0;

  // Procesar episodios en orden de apertura
  for (const ep of allEpisodes) {
    // Liberar episodios que ya cerraron antes de este
    for (const [active_ep, allocatedCap] of active.entries()) {
      if (active_ep.closeTs <= ep.openTs) {
        deployedCapital -= allocatedCap;
        realizedPnl     += active_ep.pnl;
        active.delete(active_ep);

        // Mes del cierre
        const closeDate = new Date(active_ep.closeTs);
        const monthKey  = `${closeDate.getFullYear()}-${String(closeDate.getMonth() + 1).padStart(2, '0')}`;
        const ms = monthStats.get(monthKey) ?? { month: monthKey, pnl: 0, eps: 0, rts: 0, poolCap: poolCapital, compounded: 0 };
        ms.pnl += active_ep.pnl;
        ms.eps++;
        ms.rts += active_ep.rts;
        ms.poolCap = poolCapital;
        monthStats.set(monthKey, ms);

        totalRts      += active_ep.rts;
        totalEpisodes++;

        // Compounding: cuando realizedPnl supera el umbral
        while (realizedPnl >= nextCompoundAt) {
          const toCompound   = COMPOUND_THRESHOLD * COMPOUND_PCT;
          poolCapital       += toCompound;
          totalCompounded   += toCompound;
          nextCompoundAt    += COMPOUND_THRESHOLD;
          compoundEvents++;

          const msStat = monthStats.get(monthKey)!;
          msStat.compounded += toCompound;
          msStat.poolCap     = poolCapital;
        }
      }
    }

    // Verificar si el pool puede abrir este episodio
    const maxDeployable = poolCapital * MAX_DEPLOYED_PCT - MIN_RESERVE;
    const scaledCapital = ep.capital * (poolCapital / POOL_INITIAL);  // escalar capital con el pool
    const allocate      = Math.min(scaledCapital, ep.capital * 3);    // cap: máx 3x capital base

    if (deployedCapital + allocate > maxDeployable) {
      blockedEps++;
      continue;
    }

    deployedCapital += allocate;
    active.set(ep, allocate);
  }

  // Cerrar episodios que quedaron abiertos al final del dataset
  for (const [active_ep, allocatedCap] of active.entries()) {
    deployedCapital -= allocatedCap;
    realizedPnl     += active_ep.pnl;
    totalRts        += active_ep.rts;
    totalEpisodes++;

    const closeDate = new Date(active_ep.closeTs);
    const monthKey  = `${closeDate.getFullYear()}-${String(closeDate.getMonth() + 1).padStart(2, '0')}`;
    const ms = monthStats.get(monthKey) ?? { month: monthKey, pnl: 0, eps: 0, rts: 0, poolCap: poolCapital, compounded: 0 };
    ms.pnl += active_ep.pnl;
    ms.eps++;
    ms.rts += active_ep.rts;
    ms.poolCap = poolCapital;
    monthStats.set(monthKey, ms);
  }

  // ─── Resultados sin compounding (referencia) ──────────────────────────────

  // Recalcular PnL bruto sin compound (suma directa de todos los episodios)
  const rawPnl = allEpisodes.reduce((s, ep) => s + ep.pnl, 0);

  // ─── Tabla mensual ────────────────────────────────────────────────────────

  const months = [...monthStats.values()].sort((a, b) => a.month.localeCompare(b.month));

  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  TIMELINE MENSUAL — Pool + Compounding                                      │');
  console.log('  └──────────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  ${'Mes'.padEnd(8)} ${'PnL$'.padStart(8)} ${'Acum$'.padStart(9)} ${'Eps'.padStart(4)} ${'RTs'.padStart(5)} ${'Pool$'.padStart(7)} ${'Cmpnd$'.padStart(7)}`);
  console.log(`  ${'─'.repeat(55)}`);

  let cumPnl = 0;
  for (const ms of months) {
    cumPnl += ms.pnl;
    const pnlStr   = ms.pnl   >= 0 ? `+$${ms.pnl.toFixed(0)}`   : `-$${Math.abs(ms.pnl).toFixed(0)}`;
    const cumStr   = cumPnl   >= 0 ? `+$${cumPnl.toFixed(0)}`   : `-$${Math.abs(cumPnl).toFixed(0)}`;
    const cpndStr  = ms.compounded > 0 ? `+$${ms.compounded.toFixed(0)}` : '';

    console.log(
      `  ${ms.month.padEnd(8)} ${pnlStr.padStart(8)} ${cumStr.padStart(9)} ${String(ms.eps).padStart(4)} ${String(ms.rts).padStart(5)} $${ms.poolCap.toFixed(0).padStart(6)} ${cpndStr.padStart(7)}`,
    );
  }
  console.log(`  ${'─'.repeat(55)}`);

  // ─── Resumen ──────────────────────────────────────────────────────────────

  const months6 = months.slice(-6);
  const avg6mo   = months6.length > 0 ? months6.reduce((s, m) => s + m.pnl, 0) / months6.length : 0;
  const months12 = months.slice(-12);
  const avg12mo  = months12.length > 0 ? months12.reduce((s, m) => s + m.pnl, 0) / months12.length : 0;

  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  RESUMEN FINAL                                                              │');
  console.log('  └──────────────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  Pool inicial:          $${POOL_INITIAL.toFixed(0)}`);
  console.log(`  Pool final (con cpd):  $${poolCapital.toFixed(0)}`);
  console.log(`  PnL bruto (sin cpd):   +$${rawPnl.toFixed(0)}`);
  console.log(`  PnL realizado:         +$${realizedPnl.toFixed(0)}`);
  console.log(`  Total compounded:      +$${totalCompounded.toFixed(0)} (${compoundEvents} eventos cada $${COMPOUND_THRESHOLD})`);
  console.log(`  Capital bloqueado:     ${blockedEps} episodios`);
  console.log('');
  console.log(`  Total episodios:       ${totalEpisodes}`);
  console.log(`  Total round-trips:     ${totalRts.toLocaleString()}`);
  console.log(`  Promedio/mes (6mo):    +$${avg6mo.toFixed(0)}`);
  console.log(`  Promedio/mes (12mo):   +$${avg12mo.toFixed(0)}`);
  console.log('');

  // ─── Proyecciones con compound ────────────────────────────────────────────

  console.log('  ┌──────────────────────────────────────────────────────────────────────────────┐');
  console.log('  │  PROYECCIÓN COMPOUNDING — desde pool final                                  │');
  console.log('  └──────────────────────────────────────────────────────────────────────────────┘');
  console.log('');

  // Usar avg mensual de los últimos 12 meses sobre pool actual como tasa
  const monthlyRate = avg12mo > 0 ? avg12mo / poolCapital : 0.03;
  console.log(`  Tasa mensual estimada: ${(monthlyRate * 100).toFixed(2)}% sobre pool actual ($${poolCapital.toFixed(0)})`);
  console.log('');
  console.log(`  ${'Período'.padEnd(12)} ${'Sin cpd ($)'.padStart(12)} ${'Con cpd 50% ($)'.padStart(16)} ${'Con cpd 100% ($)'.padStart(17)}`);
  console.log(`  ${'─'.repeat(62)}`);

  const base = poolCapital;
  for (const months_n of [6, 12, 24, 36, 48, 60]) {
    const sinCpd    = base + avg12mo * months_n;
    const cpd50     = base * Math.pow(1 + monthlyRate * 0.5, months_n);
    const cpd100    = base * Math.pow(1 + monthlyRate, months_n);
    const label     = `${months_n} meses`;
    console.log(
      `  ${label.padEnd(12)} ${('$' + sinCpd.toFixed(0)).padStart(12)} ${('$' + cpd50.toFixed(0)).padStart(16)} ${('$' + cpd100.toFixed(0)).padStart(17)}`,
    );
  }

  console.log('');
  console.log(`  Nota: cpd 100% = reinvertir 100% de cada $${COMPOUND_THRESHOLD} ganados al pool.`);
  console.log(`         cpd 50% = extraer $${(COMPOUND_THRESHOLD * 0.5).toFixed(0)} y reinvertir $${(COMPOUND_THRESHOLD * 0.5).toFixed(0)} de cada trigger.`);
  console.log('');
}

main().catch(console.error);
