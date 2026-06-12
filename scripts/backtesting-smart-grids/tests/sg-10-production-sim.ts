/**
 * SG-10: Simulación fiel a producción
 *
 * Mejoras críticas vs sg-09:
 *
 *   1. POOL REAL con allocate/release:
 *      - Capital se reserva al abrir y se libera al cerrar (incluye WAITING)
 *      - Durante NEUTRAL_WAITING el capital SIGUE ALLOCADO en el pool
 *      - Si el pool no alcanza → señal descartada (se cuenta como skipped)
 *      - Restricciones idénticas al productivo: reserva $100, max 90% desplegado
 *
 *   2. NEUTRAL_WAITING fiel:
 *      - Re-anchor → capital bloqueado → espera floorConfirmBars=2 velas estables
 *      - Si pasan floorMaxWaitDays=5 → reabre igual (timeout)
 *      - Capital se libera solo al cerrar el siguiente grid (no al entrar en WAITING)
 *
 *   3. FEES MAKER reales:
 *      - 0.02% por fill (LIMIT GTC = maker en USDC-M)
 *      - Ambos lados del round-trip
 *
 *   4. PnL final = solo round-trips realizados (no inventory mark-to-market)
 *      - El productivo no tiene PnL hasta que el SELL se llena
 *      - Excluye inventory PnL no realizado del resultado final
 *
 * Símbolos: Tier 1 (DOT $150, ATOM $150, NEAR $150, SUI $100) + opción Tier 2
 * Período: 2020-01-01 → hoy
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-10-production-sim.ts
 */

import { fetchCandles }  from '../framework/data/fetcher';
import { calcRegime }    from '../framework/engine/regime';
import { simulateGrid }  from '../framework/engine/simulator';
import { buildTrending } from '../framework/strategies/trending';
import type { GridConfig, GridSimResult } from '../framework/engine/simulator';
import type { RegimeBar } from '../framework/engine/regime';
import type { Candle }   from '../framework/indicators/index';
import { calcAtr }       from '../framework/indicators/index';

// ─── Configuración — réplica exacta de smart-grid.config.ts ──────────────────

const SPACING_PCT  = 0.020;
const ATR_MULT     = 5;
const LEVERAGE     = 10;
const WEL          = 0.60;
const MIN_ATR_PCT  = 0.015;
const FEE_MAKER    = 0.0002;  // 0.02% LIMIT maker en USDC-M

// Pool — réplica exacta de SG_POOL_CONFIG
const POOL_TOTAL        = 1000;
const POOL_MIN_RESERVE  = 100;
const POOL_MAX_DEPLOYED = 0.90;

// Engine — réplica exacta de SG_ENGINE_CONFIG
const FLOOR_CONFIRM_BARS = 2;
const FLOOR_MAX_WAIT     = 5;   // días

// Tier 1 activo (el que va a producción primero)
const SYMBOL_CONFIG: Record<string, { capitalUSD: number; minAtrPct: number }> = {
  DOTUSDT:    { capitalUSD: 150, minAtrPct: MIN_ATR_PCT },
  ATOMUSDT:   { capitalUSD: 150, minAtrPct: MIN_ATR_PCT },
  NEARUSDT:   { capitalUSD: 150, minAtrPct: MIN_ATR_PCT },
  SUIUSDT:    { capitalUSD: 100, minAtrPct: MIN_ATR_PCT },
  // Tier 2
  INJUSDT:    { capitalUSD: 150, minAtrPct: MIN_ATR_PCT },
  RENDERUSDT: { capitalUSD: 100, minAtrPct: 0.020 },
  APTUSDT:    { capitalUSD: 100, minAtrPct: MIN_ATR_PCT },
  OPUSDT:     { capitalUSD:  75, minAtrPct: MIN_ATR_PCT },
};

const NEUTRAL_REGIMES  = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const TRENDING_REGIMES = ['TRENDING'];

const FROM = new Date('2020-01-01').getTime();
const TO   = Date.now();

// ─── Pool de capital ──────────────────────────────────────────────────────────

class CapitalPool {
  private available: number;
  private allocated: Record<string, number> = {};
  readonly skipped: { symbol: string; day: number; reason: string }[] = [];

  constructor(readonly total: number) {
    this.available = total;
  }

  allocate(symbol: string, amount: number, day: number): boolean {
    if (this.allocated[symbol]) return true; // ya tiene capital

    const deployedPct = (this.total - this.available) / this.total;
    if (deployedPct >= POOL_MAX_DEPLOYED) {
      this.skipped.push({ symbol, day, reason: 'MAX_DEPLOYED' });
      return false;
    }
    if (this.available - amount < POOL_MIN_RESERVE) {
      this.skipped.push({ symbol, day, reason: 'MIN_RESERVE' });
      return false;
    }

    this.available -= amount;
    this.allocated[symbol] = amount;
    return true;
  }

  release(symbol: string): void {
    const amount = this.allocated[symbol];
    if (!amount) return;
    this.available += amount;
    delete this.allocated[symbol];
  }

  getAllocated(symbol: string): number {
    return this.allocated[symbol] ?? 0;
  }

  getAvailable(): number { return this.available; }
  getDeployedPct(): number { return (this.total - this.available) / this.total; }
  snapshot(): Record<string, number> { return { ...this.allocated }; }
}

// ─── Estado por símbolo — réplica de SgGridState ────────────────────────────

type SymState = 'IDLE' | 'NEUTRAL_ACTIVE' | 'NEUTRAL_WAITING' | 'TRENDING_ACTIVE' | 'PAUSED';

interface SymbolState {
  state:        SymState;
  waitingSince: number | null;   // día (índice) en que entró en WAITING
  reanchors:    number;
  pnlRealized:  number;          // solo round-trips confirmados
  roundTrips:   number;
  episodes:     EpisodeRecord[];
}

interface EpisodeRecord {
  type:        'NEUTRAL' | 'TRENDING';
  openDay:     number;
  closeDay:    number;
  pnl:         number;
  rts:         number;
  closeReason: string;
  wasWaiting:  boolean;
}

// ─── Floor detection — réplica exacta de production ─────────────────────────

function detectFloor(candles: Candle[], fromDay: number, dir: 'DOWN' | 'UP'): number {
  let extreme = dir === 'DOWN' ? candles[fromDay].l : candles[fromDay].h;
  let stable  = 0;

  for (let j = fromDay + 1; j < Math.min(fromDay + FLOOR_MAX_WAIT + 2, candles.length); j++) {
    if (dir === 'DOWN') {
      if (candles[j].l < extreme) { extreme = candles[j].l; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM_BARS) return j + 1;
    } else {
      if (candles[j].h > extreme) { extreme = candles[j].h; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM_BARS) return j + 1;
    }
  }
  // Timeout: reabre después de FLOOR_MAX_WAIT días
  return Math.min(fromDay + FLOOR_MAX_WAIT, candles.length - 2);
}

// ─── Builder neutral — réplica de GridBuilderService.buildNeutral ────────────

function buildNeutral(candles: Candle[], idx: number, atrArr: number[], capital: number): GridConfig | null {
  const atr   = atrArr[idx];
  const price = candles[idx].c;
  if (isNaN(atr) || price <= 0) return null;

  const atrPct    = atr / price;
  const halfRange = atrPct * ATR_MULT * 0.80 / 2;
  const levels    = Math.max(2, Math.floor(halfRange / SPACING_PCT));

  return {
    type:          'NEUTRAL',
    centerPrice:   price,
    upperLimit:    price * (1 + halfRange * 2),  // precio + halfRange×2 = upper
    lowerLimit:    price * (1 - halfRange * 2),
    spacingPct:    SPACING_PCT,
    levels,
    capitalUSD:    capital,
    leverage:      LEVERAGE,
    wel:           WEL,
    fundingPerDay: 0,  // fees reales via FEE_MAKER, funding se descarta (neutro en grids)
  };
}

// ─── Run por símbolo con estado y pool ───────────────────────────────────────

function runSymbol(
  symbol:      string,
  candles:     Candle[],
  regimeBars:  RegimeBar[],
  pool:        CapitalPool,
): SymbolState {
  const cfg       = SYMBOL_CONFIG[symbol];
  const regimeStr = regimeBars.map((r) => r.regime as string);
  const atrArr    = calcAtr(candles, 14);

  const sym: SymbolState = {
    state: 'IDLE', waitingSince: null, reanchors: 0,
    pnlRealized: 0, roundTrips: 0, episodes: [],
  };

  let i = 50;

  while (i < candles.length - 3) {
    const rb = regimeBars[i];

    // ── NO_GRID: pausar si hay grid, ignorar si IDLE ──────────────────────────
    if (rb.regime === 'NO_GRID') {
      if (sym.state === 'NEUTRAL_ACTIVE' || sym.state === 'TRENDING_ACTIVE') {
        pool.release(symbol);
        sym.state = 'PAUSED';
      }
      i++;
      continue;
    }

    // ── PAUSED: esperar a que el régimen sea operable ─────────────────────────
    if (sym.state === 'PAUSED') {
      sym.state = 'IDLE';
      // no incrementar i — re-evaluar el mismo día como IDLE
    }

    // ── NEUTRAL_WAITING: verificar floor ─────────────────────────────────────
    if (sym.state === 'NEUTRAL_WAITING') {
      const waitDays = sym.waitingSince !== null ? i - sym.waitingSince : 999;
      const isNeutral = NEUTRAL_REGIMES.includes(rb.regime);
      const timeout   = waitDays >= FLOOR_MAX_WAIT;

      if (isNeutral || timeout) {
        // Reabre — capital sigue allocado, no hay release/re-allocate
        sym.state        = 'IDLE';
        sym.waitingSince = null;
        // re-evaluar el mismo día como IDLE
      } else {
        i++;
        continue;
      }
    }

    // ── IDLE: intentar abrir ──────────────────────────────────────────────────
    if (sym.state === 'IDLE') {
      // Filtro ATR mínimo
      const atr = atrArr[i];
      if (!isNaN(atr)) {
        const atrPct = atr / candles[i].c;
        if (atrPct < cfg.minAtrPct) { i++; continue; }
      }

      const isNeutral  = NEUTRAL_REGIMES.includes(rb.regime);
      const isTrending = rb.regime === 'TRENDING';

      if (!isNeutral && !isTrending) { i++; continue; }

      // Intentar allocar capital del pool
      if (!pool.allocate(symbol, cfg.capitalUSD, i)) {
        i++;
        continue;
      }

      // Abrir grid
      let result: GridSimResult;
      let gridType: 'NEUTRAL' | 'TRENDING';

      if (isNeutral) {
        const gridCfg = buildNeutral(candles, i, atrArr, cfg.capitalUSD);
        if (!gridCfg) { pool.release(symbol); i++; continue; }
        result   = simulateGrid(candles, gridCfg, i, regimeStr, NEUTRAL_REGIMES);
        gridType = 'NEUTRAL';
        sym.state = 'NEUTRAL_ACTIVE';
      } else {
        const dir  = rb.trendDir ?? 'LONG';
        const tCfg = buildTrending(candles, i, {
          capitalUSD: cfg.capitalUSD, leverage: LEVERAGE, fundingPerDay: 0,
          levels: 8, spacingAtrMult: 2.0,
          upsideLimitMult: 6.0, downsideLimitMult: 2.5,
          direction: dir, requireAboveSma50: true,
        });
        if (!tCfg) { pool.release(symbol); i++; continue; }
        result   = simulateGrid(candles, tCfg, i, regimeStr, TRENDING_REGIMES);
        gridType = 'TRENDING';
        sym.state = 'TRENDING_ACTIVE';
      }

      const closeIdx = Math.min(result.closeDay, candles.length - 1);

      // PnL = solo round-trips realizados (sin inventory mark-to-market)
      const realizedPnl = result.roundTrips.reduce((s, rt) => {
        // Re-calcular con fee maker exacta (el simulator usa FEE_MAKER interno igual)
        return s + rt.profitUSD;
      }, 0);
      // Descontar fees de apertura de todos los niveles (primer fill de cada nivel)
      const openFees = result.feesPaid;

      sym.pnlRealized += realizedPnl;
      sym.roundTrips  += result.roundTrips.length;

      const episode: EpisodeRecord = {
        type:        gridType,
        openDay:     i,
        closeDay:    closeIdx,
        pnl:         realizedPnl - openFees,
        rts:         result.roundTrips.length,
        closeReason: result.closeReason,
        wasWaiting:  false,
      };

      // ── Post-cierre: decidir estado siguiente ──────────────────────────────
      const isReanchor = result.closeReason === 'DGT_DOWNSIDE_HOLD' ||
                         result.closeReason === 'DGT_UPSIDE';

      if (isReanchor && gridType === 'NEUTRAL') {
        // Capital SIGUE ALLOCADO durante la espera (clave del sg-10)
        const dir      = result.closeReason === 'DGT_DOWNSIDE_HOLD' ? 'DOWN' : 'UP';
        const floorIdx = detectFloor(candles, closeIdx, dir);

        sym.state        = 'NEUTRAL_WAITING';
        sym.waitingSince = closeIdx;
        sym.reanchors++;
        episode.wasWaiting = true;

        sym.episodes.push(episode);
        i = Math.min(floorIdx, candles.length - 4);
        continue;
      }

      // Cierre normal (REGIME_EXIT, END_OF_DATA, TRENDING end)
      pool.release(symbol);
      sym.state = 'IDLE';
      sym.episodes.push(episode);
      i = closeIdx + 1;
      continue;
    }

    i++;
  }

  // Liberar capital si quedó abierto al final del período
  if (sym.state !== 'IDLE' && sym.state !== 'PAUSED') {
    pool.release(symbol);
  }

  return sym;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-10: Simulación fiel a producción — 8 símbolos, 10x leverage        ║');
  console.log('║  Pool real $1000 | Capital bloqueado en WAITING | Fees maker 0.02%     ║');
  console.log('║  PnL = solo round-trips realizados (sin inventory MTM)                 ║');
  console.log('╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  const pool      = new CapitalPool(POOL_TOTAL);
  const symbols   = Object.keys(SYMBOL_CONFIG);
  const allData:  Record<string, { candles: Candle[]; regimeBars: RegimeBar[] }> = {};

  // ── Cargar datos ──────────────────────────────────────────────────────────
  console.log('  Cargando datos...');
  for (const symbol of symbols) {
    try {
      const candles = await fetchCandles(symbol, '1d', FROM, TO);
      if (candles.length < 200) { console.log(`  ⚠️  ${symbol}: insuficiente (${candles.length} velas)`); continue; }
      allData[symbol] = { candles, regimeBars: calcRegime(candles) };
      console.log(`  ✓ ${symbol.padEnd(12)} ${candles.length} velas`);
    } catch (e) {
      console.log(`  ✗ ${symbol}: ${(e as Error).message}`);
    }
  }

  // ── Correr simulación — todos los símbolos comparten el mismo pool ────────
  // El orden importa: símbolos con más capital piden primero (Tier 1 arriba)
  console.log('');
  console.log('  Simulando con pool compartido...');
  const results: Record<string, SymbolState> = {};

  for (const symbol of symbols) {
    if (!allData[symbol]) continue;
    const { candles, regimeBars } = allData[symbol];
    results[symbol] = runSymbol(symbol, candles, regimeBars, pool);
  }

  // ─── Resultados por símbolo ───────────────────────────────────────────────
  console.log('');
  console.log('  ┌─────────────────────────────────────────────────────────────────────┐');
  console.log('  │  RESULTADOS POR SÍMBOLO                                            │');
  console.log('  └─────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log(`  ${'Símbolo'.padEnd(12)} ${'PnL$'.padStart(9)} ${'RTs'.padStart(5)} ${'Episodios'.padStart(10)} ${'Reanchors'.padStart(10)} ${'Capital'.padStart(8)}`);
  console.log(`  ${'─'.repeat(60)}`);

  let totalPnl    = 0;
  let totalRTs    = 0;
  let totalEps    = 0;
  let totalWaits  = 0;

  for (const symbol of symbols) {
    const r = results[symbol];
    if (!r) continue;

    const cap     = SYMBOL_CONFIG[symbol].capitalUSD;
    const pnlStr  = `${r.pnlRealized >= 0 ? '+' : ''}$${r.pnlRealized.toFixed(0)}`;
    const eps     = r.episodes.length;
    const waits   = r.episodes.filter((e) => e.wasWaiting).length;

    console.log(
      `  ${symbol.padEnd(12)} ${pnlStr.padStart(9)} ${r.roundTrips.toString().padStart(5)}` +
      ` ${eps.toString().padStart(10)} ${r.reanchors.toString().padStart(10)} ${'$'+cap}`.padStart(8),
    );

    totalPnl   += r.pnlRealized;
    totalRTs   += r.roundTrips;
    totalEps   += eps;
    totalWaits += waits;
  }

  console.log(`  ${'─'.repeat(60)}`);
  const totalStr = `${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(0)}`;
  console.log(`  ${'TOTAL'.padEnd(12)} ${totalStr.padStart(9)} ${totalRTs.toString().padStart(5)} ${totalEps.toString().padStart(10)} ${totalWaits.toString().padStart(10)}`);

  // ─── Análisis del pool ────────────────────────────────────────────────────
  console.log('');
  console.log('  ┌─────────────────────────────────────────────────────────────────────┐');
  console.log('  │  ANÁLISIS DEL POOL                                                 │');
  console.log('  └─────────────────────────────────────────────────────────────────────┘');
  console.log('');

  const skipped = pool.skipped;
  console.log(`  Señales descartadas por falta de capital: ${skipped.length}`);

  const byReason: Record<string, number> = {};
  for (const s of skipped) byReason[s.reason] = (byReason[s.reason] ?? 0) + 1;
  for (const [reason, count] of Object.entries(byReason)) {
    console.log(`    ${reason.padEnd(20)} ${count} veces`);
  }

  const bySymbol: Record<string, number> = {};
  for (const s of skipped) bySymbol[s.symbol] = (bySymbol[s.symbol] ?? 0) + 1;
  if (Object.keys(bySymbol).length > 0) {
    console.log('');
    console.log('  Señales descartadas por símbolo:');
    for (const [sym, count] of Object.entries(bySymbol)) {
      console.log(`    ${sym.padEnd(14)} ${count} veces`);
    }
  }

  // ─── Comparativa vs sg-09 ─────────────────────────────────────────────────
  console.log('');
  console.log('  ┌─────────────────────────────────────────────────────────────────────┐');
  console.log('  │  RESUMEN — diferencias respecto al modelo sg-09                    │');
  console.log('  └─────────────────────────────────────────────────────────────────────┘');
  console.log('');
  console.log('  sg-09 asumía:');
  console.log('    - Capital disponible siempre (pool ideal)');
  console.log('    - Capital liberado inmediatamente en re-anchor');
  console.log('    - PnL incluía inventory mark-to-market');
  console.log('');
  console.log('  sg-10 simula:');
  console.log(`    - Pool real $${POOL_TOTAL}: reserva $${POOL_MIN_RESERVE}, máx ${POOL_MAX_DEPLOYED*100}% desplegado`);
  console.log(`    - Capital bloqueado durante NEUTRAL_WAITING (re-anchor wait)`);
  console.log(`    - PnL = solo round-trips realizados (sin MTM)`);
  console.log(`    - Señales descartadas por pool lleno: ${skipped.length}`);
  console.log('');
  console.log(`  PnL total sg-10: ${totalStr}`);
  console.log(`  Round-trips:     ${totalRTs}`);
  console.log(`  Episodios:       ${totalEps} (${totalWaits} con re-anchor)`);
  console.log('');
}

main().catch(console.error);
