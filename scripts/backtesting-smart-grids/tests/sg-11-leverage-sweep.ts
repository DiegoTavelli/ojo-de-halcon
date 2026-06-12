/**
 * SG-11: Sweep leverage × WEL
 *
 * Objetivo: encontrar la combinación óptima de leverage y WEL
 * que maximiza PnL sin destruir el throughput ni disparar el drawdown.
 *
 * Fix vs sg-10: el chequeo WEL ahora escala con leverage.
 *   Antes:  exposure > capitalUSD × wel          ← no escalaba
 *   Ahora:  exposure > capitalUSD × leverage × wel ← correcto
 *
 * Variables:
 *   leverage: 3x / 5x / 7x / 10x
 *   wel:      0.60 / 0.80 / 1.00
 *   → 12 combinaciones sobre Tier 1 (DOT, ATOM, NEAR, SUI)
 *
 * Cómo correr:
 *   cd scripts/backtesting-smart-grids
 *   ../motor/node_modules/.bin/ts-node --transpile-only tests/sg-11-leverage-sweep.ts
 */

import { fetchCandles }  from '../framework/data/fetcher';
import { calcRegime }    from '../framework/engine/regime';
import { buildTrending } from '../framework/strategies/trending';
import type { GridConfig, GridSimResult, RoundTrip } from '../framework/engine/simulator';
import type { RegimeBar } from '../framework/engine/regime';
import type { Candle }   from '../framework/indicators/index';
import { calcAtr }       from '../framework/indicators/index';

// ─── Simulador inline con WEL corregido ──────────────────────────────────────
// El simulator.ts original tiene el chequeo WEL sin escalar por leverage.
// Copiamos solo la función simulateGrid con el fix aplicado.

const FEE_MAKER = 0.0002;

interface Level {
  price:     number;
  side:      'BUY' | 'SELL';
  qty:       number;
  filled:    boolean;
  filledDay: number | null;
  pairId:    number | null;
}

function buildLevels(cfg: GridConfig): Level[] {
  const levels: Level[] = [];
  const qty = (cfg.capitalUSD * cfg.leverage) / (cfg.levels * 2);
  for (let i = 1; i <= cfg.levels; i++) {
    if (cfg.type !== 'SHORT') {
      levels.push({ price: cfg.centerPrice * (1 - i * cfg.spacingPct), side: 'BUY', qty, filled: false, filledDay: null, pairId: null });
    }
    if (cfg.type !== 'LONG') {
      levels.push({ price: cfg.centerPrice * (1 + i * cfg.spacingPct), side: 'SELL', qty, filled: false, filledDay: null, pairId: null });
    }
  }
  return levels;
}

function calcExposure(levels: Level[]): number {
  return levels.filter((l) => l.filled && l.side === 'BUY').reduce((s, l) => s + l.qty, 0);
}

let _pairId = 0;

function simulateFixed(
  candles:     Candle[],
  cfg:         GridConfig,
  startIdx:    number,
  regimeArr:   string[],
  openRegimes: string[],
): GridSimResult {
  _pairId = 0;
  let levels         = buildLevels(cfg);
  const roundTrips:  RoundTrip[] = [];
  let balance        = cfg.capitalUSD;
  let feesPaid       = 0;
  let maxExposure    = 0;
  let totalExposure  = 0;
  const dailyExp:    number[] = [];
  let welBreached    = false;
  let redeployments  = 0;
  let closeReason: GridSimResult['closeReason'] = 'END_OF_DATA';
  let center  = cfg.centerPrice;
  let upper   = cfg.upperLimit;
  let lower   = cfg.lowerLimit;
  const openDay = startIdx;
  let closeDay  = candles.length - 1;

  // WEL limit corregido: escala con leverage
  const welLimit = cfg.capitalUSD * cfg.leverage * cfg.wel;

  for (let i = startIdx; i < candles.length; i++) {
    const bar    = candles[i];
    const regime = regimeArr[i];

    if (!openRegimes.includes(regime)) {
      closeReason = 'REGIME_EXIT';
      closeDay    = i;
      break;
    }

    const exp = calcExposure(levels);
    totalExposure += exp;
    dailyExp.push(exp);
    if (exp > maxExposure) maxExposure = exp;
    if (exp > welLimit) welBreached = true;

    // DGT upside
    if (bar.h > upper) {
      if (redeployments < 3) {
        redeployments++;
        center = bar.c;
        upper  = center * (cfg.upperLimit / cfg.centerPrice);
        lower  = center * (cfg.lowerLimit / cfg.centerPrice);
        levels = buildLevels({ ...cfg, centerPrice: center, upperLimit: upper, lowerLimit: lower });
        continue;
      }
      closeReason = 'DGT_UPSIDE'; closeDay = i; break;
    }

    // DGT downside
    if (bar.l < lower) {
      closeReason = 'DGT_DOWNSIDE_HOLD'; closeDay = i; break;
    }

    // Fills
    for (const lv of levels) {
      if (lv.filled) continue;
      const touched = lv.side === 'BUY' ? bar.l <= lv.price : bar.h >= lv.price;
      if (!touched) continue;

      // WEL corregido
      if (lv.side === 'BUY') {
        const curExp = calcExposure(levels);
        if (curExp + lv.qty > welLimit) continue;
      }

      lv.filled    = true;
      lv.filledDay = i;
      feesPaid    += lv.qty * FEE_MAKER;

      if (lv.side === 'BUY') {
        const targetSell = lv.price * (1 + cfg.spacingPct);
        const pid        = ++_pairId;
        lv.pairId        = pid;
        const exists     = levels.find((sl) => sl.side === 'SELL' && Math.abs(sl.price / targetSell - 1) < 0.001 && !sl.filled);
        if (!exists) levels.push({ price: targetSell, side: 'SELL', qty: lv.qty, filled: false, filledDay: null, pairId: pid });
        else exists.pairId = pid;
      }

      if (lv.side === 'SELL') {
        let matchBuy: Level | undefined;
        if (lv.pairId !== null) matchBuy = levels.find((b) => b.side === 'BUY' && b.filled && b.pairId === lv.pairId);
        if (!matchBuy) {
          const exp = lv.price / (1 + cfg.spacingPct);
          matchBuy = levels.find((b) => b.side === 'BUY' && b.filled && Math.abs(b.price / exp - 1) < 0.005);
        }
        if (matchBuy && matchBuy.filledDay !== null) {
          const profit = lv.qty * cfg.spacingPct - lv.qty * FEE_MAKER * 2;
          roundTrips.push({ buyPrice: matchBuy.price, sellPrice: lv.price, qty: lv.qty, profitUSD: profit, openDay: matchBuy.filledDay, closeDay: i });
          balance += profit;
          matchBuy.filled = false; matchBuy.filledDay = null; matchBuy.pairId = null;
          lv.filled = false; lv.filledDay = null; lv.pairId = null;
        }
      }

      if (lv.side === 'SELL' && cfg.type === 'SHORT' && lv.pairId === null) {
        const tb  = lv.price * (1 - cfg.spacingPct);
        const pid = ++_pairId;
        lv.pairId = pid;
        if (!levels.find((b) => b.side === 'BUY' && Math.abs(b.price / tb - 1) < 0.001 && !b.filled)) {
          levels.push({ price: tb, side: 'BUY', qty: lv.qty, filled: false, filledDay: null, pairId: pid });
        }
      }
    }
  }

  // PnL solo realized (sin inventory MTM — igual que productivo)
  const totalPnl = balance - cfg.capitalUSD;

  return {
    config: cfg, openDay, closeDay, closeReason,
    roundTrips, redeployments,
    inventoryPnlFinal: 0,
    fundingCost: 0, feesPaid, totalPnl,
    maxExposure, avgExposure: dailyExp.length ? totalExposure / dailyExp.length : 0,
    dailyExposures: dailyExp, welBreached,
    daysActive: closeDay - openDay + 1,
  };
}

// ─── Config base ──────────────────────────────────────────────────────────────

const SPACING_PCT = 0.020;
const ATR_MULT    = 5;
const MIN_ATR_PCT = 0.015;

const POOL_TOTAL        = 1000;
const POOL_MIN_RESERVE  = 100;
const POOL_MAX_DEPLOYED = 0.90;
const FLOOR_CONFIRM     = 2;
const FLOOR_MAX_WAIT    = 5;

const NEUTRAL_REGIMES  = ['LATERAL', 'GRIS_CLEAN', 'GRIS_NOISY'];
const TRENDING_REGIMES = ['TRENDING'];

const SYMBOL_CAPITALS: Record<string, number> = {
  DOTUSDT: 150, ATOMUSDT: 150, NEARUSDT: 150, SUIUSDT: 100,
};

const FROM = new Date('2020-01-01').getTime();
const TO   = Date.now();

// ─── Pool ─────────────────────────────────────────────────────────────────────

class Pool {
  available: number;
  allocated: Record<string, number> = {};
  skipped = 0;
  constructor(total: number) { this.available = total; }

  allocate(symbol: string, amount: number): boolean {
    if (this.allocated[symbol]) return true;
    const deployed = (POOL_TOTAL - this.available) / POOL_TOTAL;
    if (deployed >= POOL_MAX_DEPLOYED || this.available - amount < POOL_MIN_RESERVE) {
      this.skipped++;
      return false;
    }
    this.available -= amount;
    this.allocated[symbol] = amount;
    return true;
  }

  release(symbol: string): void {
    const a = this.allocated[symbol];
    if (!a) return;
    this.available += a;
    delete this.allocated[symbol];
  }
}

// ─── Floor detection ──────────────────────────────────────────────────────────

function detectFloor(candles: Candle[], from: number, dir: 'DOWN' | 'UP'): number {
  let extreme = dir === 'DOWN' ? candles[from].l : candles[from].h;
  let stable  = 0;
  for (let j = from + 1; j < Math.min(from + FLOOR_MAX_WAIT + 2, candles.length); j++) {
    if (dir === 'DOWN') {
      if (candles[j].l < extreme) { extreme = candles[j].l; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    } else {
      if (candles[j].h > extreme) { extreme = candles[j].h; stable = 0; }
      else if (++stable >= FLOOR_CONFIRM) return j + 1;
    }
  }
  return Math.min(from + FLOOR_MAX_WAIT, candles.length - 2);
}

// ─── Runner ───────────────────────────────────────────────────────────────────
// MaxDD incluye pérdida de inventario al cierre del grid (posiciones BUY abiertas
// cuando el precio toca el límite inferior). Esto refleja la pérdida real que
// ocurre aunque no haya round-trip: compraste a $X, el grid cierra a $X-N%.

function calcInventoryLoss(result: GridSimResult, closePrice: number): number {
  // Pérdida de los BUYs que quedaron abiertos al cerrar el grid.
  // qty está en notional (USD), así que la pérdida es proporcional al movimiento.
  // Estimación: en DGT_DOWNSIDE el precio bajó hasta el lowerLimit.
  // La pérdida media de los BUYs abiertos ≈ maxExposure × distancia al centro / 2.
  if (result.closeReason !== 'DGT_DOWNSIDE_HOLD') return 0;
  const center  = result.config.centerPrice;
  const distPct = Math.max(0, (center - closePrice) / center);
  // maxExposure es el pico de BUYs abiertos en notional USD
  return result.maxExposure * distPct;
}

function runConfig(
  allData: Record<string, { candles: Candle[]; regimeBars: RegimeBar[] }>,
  leverage: number,
  wel: number,
): { pnl: number; rts: number; maxDD: number; skipped: number; welBreaches: number } {

  const pool = new Pool(POOL_TOTAL);

  // Simular todos los símbolos y recopilar serie de PnL por episodio en orden temporal
  const episodes: { day: number; pnl: number }[] = [];
  let totalRTs = 0, totalWelBreaches = 0;

  for (const symbol of Object.keys(SYMBOL_CAPITALS)) {
    const data = allData[symbol];
    if (!data) continue;
    const { candles, regimeBars } = data;
    const capital   = SYMBOL_CAPITALS[symbol];
    const atrArr    = calcAtr(candles, 14);
    const regimeStr = regimeBars.map((r) => r.regime as string);

    let i = 50;

    while (i < candles.length - 3) {
      const rb = regimeBars[i];

      if (rb.regime === 'NO_GRID') { i++; continue; }

      const atr   = atrArr[i];
      const price = candles[i].c;
      if (isNaN(atr) || atr / price < MIN_ATR_PCT) { i++; continue; }

      const isNeutral  = NEUTRAL_REGIMES.includes(rb.regime);
      const isTrending = rb.regime === 'TRENDING';
      if (!isNeutral && !isTrending) { i++; continue; }

      if (!pool.allocate(symbol, capital)) { i++; continue; }

      let result: GridSimResult;

      if (isNeutral) {
        const atrPct    = atr / price;
        const halfRange = atrPct * ATR_MULT * 0.80 / 2;
        const levels    = Math.max(2, Math.floor(halfRange / SPACING_PCT));
        const cfg: GridConfig = {
          type: 'NEUTRAL', centerPrice: price,
          upperLimit: price * (1 + halfRange * 2),
          lowerLimit: price * (1 - halfRange * 2),
          spacingPct: SPACING_PCT, levels,
          capitalUSD: capital, leverage, wel, fundingPerDay: 0,
        };
        result = simulateFixed(candles, cfg, i, regimeStr, NEUTRAL_REGIMES);
      } else {
        const dir  = rb.trendDir ?? 'LONG';
        const tCfg = buildTrending(candles, i, {
          capitalUSD: capital, leverage, fundingPerDay: 0,
          levels: 8, spacingAtrMult: 2.0,
          upsideLimitMult: 6.0, downsideLimitMult: 2.5,
          direction: dir, requireAboveSma50: true,
        });
        if (!tCfg) { pool.release(symbol); i++; continue; }
        result = simulateFixed(candles, tCfg, i, regimeStr, TRENDING_REGIMES);
      }

      const closeIdx  = Math.min(result.closeDay, candles.length - 1);
      const closePrice = candles[closeIdx].c;

      // PnL del episodio = round-trips realizados − pérdida de inventario al cerrar
      const invLoss   = calcInventoryLoss(result, closePrice);
      const episodePnl = result.totalPnl - invLoss;

      episodes.push({ day: i, pnl: episodePnl });
      totalRTs += result.roundTrips.length;
      if (result.welBreached) totalWelBreaches++;

      const isReanchor = result.closeReason === 'DGT_DOWNSIDE_HOLD' || result.closeReason === 'DGT_UPSIDE';
      if (isReanchor) {
        const dir      = result.closeReason === 'DGT_DOWNSIDE_HOLD' ? 'DOWN' : 'UP';
        const floorIdx = detectFloor(candles, closeIdx, dir);
        i = Math.min(floorIdx, candles.length - 4);
        continue;
      }

      pool.release(symbol);
      i = closeIdx + 1;
    }
    if (pool.allocated[symbol]) pool.release(symbol);
  }

  // Calcular PnL total y MaxDD sobre la serie temporal de episodios
  episodes.sort((a, b) => a.day - b.day);
  let cumPnl = 0, peakPnl = 0, maxDD = 0;
  for (const ep of episodes) {
    cumPnl += ep.pnl;
    if (cumPnl > peakPnl) peakPnl = cumPnl;
    const dd = peakPnl - cumPnl;
    if (dd > maxDD) maxDD = dd;
  }

  return { pnl: cumPnl, rts: totalRTs, maxDD, skipped: pool.skipped, welBreaches: totalWelBreaches };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════════════╗');
  console.log('║  SG-11: Sweep leverage × WEL  —  Tier 1 (DOT/ATOM/NEAR/SUI)           ║');
  console.log('║  WEL corregido: límite = capitalUSD × leverage × wel                  ║');
  console.log('║  PnL = solo round-trips | Pool real $1000 | 2020→hoy                  ║');
  console.log('╚══════════════════════════════════════════════════════════════════════════╝');
  console.log('');

  // Cargar datos una sola vez
  console.log('  Cargando datos...');
  const allData: Record<string, { candles: Candle[]; regimeBars: RegimeBar[] }> = {};
  for (const symbol of Object.keys(SYMBOL_CAPITALS)) {
    try {
      const candles = await fetchCandles(symbol, '1d', FROM, TO);
      if (candles.length < 200) { console.log(`  ⚠️  ${symbol} insuficiente`); continue; }
      allData[symbol] = { candles, regimeBars: calcRegime(candles) };
      process.stdout.write(`  ✓ ${symbol}\n`);
    } catch (e) { console.log(`  ✗ ${symbol}: ${(e as Error).message}`); }
  }

  const leverages = [3, 5, 7, 10];
  const wels      = [0.60, 0.80, 1.00];

  console.log('');
  console.log(`  ${'Config'.padEnd(16)} ${'PnL$'.padStart(9)} ${'RTs'.padStart(6)} ${'MaxDD$'.padStart(8)} ${'Skipped'.padStart(8)} ${'WELbreach'.padStart(10)} ${'PnL/DD'.padStart(8)}`);
  console.log(`  ${'─'.repeat(72)}`);

  const rows: { label: string; pnl: number; rts: number; maxDD: number; ratio: number }[] = [];

  for (const lev of leverages) {
    for (const wel of wels) {
      const r      = runConfig(allData, lev, wel);
      const ratio  = r.maxDD > 0 ? r.pnl / r.maxDD : 0;
      const label  = `${lev}x / WEL ${(wel * 100).toFixed(0)}%`;
      const pnlStr = `${r.pnl >= 0 ? '+' : ''}$${r.pnl.toFixed(0)}`;
      const ddStr  = `-$${r.maxDD.toFixed(0)}`;
      const mark   = ratio > 3 && r.rts > 1000 ? ' ◄' : '';

      console.log(
        `  ${label.padEnd(16)} ${pnlStr.padStart(9)} ${r.rts.toString().padStart(6)}` +
        ` ${ddStr.padStart(8)} ${r.skipped.toString().padStart(8)} ${r.welBreaches.toString().padStart(10)}` +
        ` ${ratio.toFixed(1).padStart(8)}${mark}`,
      );

      rows.push({ label, pnl: r.pnl, rts: r.rts, maxDD: r.maxDD, ratio });
    }
    console.log('');
  }

  // Ganador
  const best = rows.reduce((a, b) => b.ratio > a.ratio && b.rts > 500 ? b : a);
  console.log(`  ► Mejor ratio PnL/MaxDD con >500 RTs: ${best.label}`);
  console.log(`    PnL: +$${best.pnl.toFixed(0)} | MaxDD: -$${best.maxDD.toFixed(0)} | Ratio: ${best.ratio.toFixed(1)}x`);
  console.log('');
}

main().catch(console.error);
