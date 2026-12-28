/**
 * smart-grids/framework/engine/simulator.ts  v2
 *
 * Fixes vs v1:
 *   1. NEUTRAL round-trips: cuando se llena un BUY, se crea SELL en BUY×(1+spacing).
 *      Igual que LONG. Para NEUTRAL y SHORT también se crean los pares.
 *   2. Cierre por régimen correcto: caller pasa `openRegimes[]`.
 *      El grid cierra cuando el régimen actual NO está en la lista.
 *      NEUTRAL → openRegimes: ['LATERAL','GRIS_CLEAN','GRIS_NOISY']
 *      TRENDING → openRegimes: ['TRENDING']
 *
 * Modelo de fill (velas diarias):
 *   BUY  se llena si bar.l <= nivel.price
 *   SELL se llena si bar.h >= nivel.price
 *
 * Round-trip completo:
 *   1. BUY fill → se agrega SELL en BUY.price × (1 + spacing)
 *   2. SELL fill → busca BUY par en SELL.price / (1 + spacing)
 *   3. Profit = qty × spacing − fees_doble
 */

import type { Candle } from '../indicators/index';

export type GridType = 'NEUTRAL' | 'LONG' | 'SHORT';

export interface GridConfig {
  type:          GridType;
  centerPrice:   number;
  upperLimit:    number;
  lowerLimit:    number;
  spacingPct:    number;
  levels:        number;
  capitalUSD:    number;
  leverage:      number;
  wel:           number;
  fundingPerDay: number;
  /** Activa el stop dinámico (igual que producción). Default true. */
  dynamicStop?:  boolean;
  /** Buffer sobre liqPrice: 1.10 = 10% sobre liquidación (validado sg-15). */
  dynamicStopBuffer?: number;
  /** MMR de Binance para notional < $5,000. Default 0.004. */
  mmr?: number;
}

export interface RoundTrip {
  buyPrice:  number;
  sellPrice: number;
  qty:       number;
  profitUSD: number;
  openDay:   number;
  closeDay:  number;
}

export interface GridSimResult {
  config:             GridConfig;
  openDay:            number;
  closeDay:           number;
  closeReason:        'DGT_UPSIDE' | 'DGT_DOWNSIDE_HOLD' | 'DYNAMIC_STOP' | 'REGIME_EXIT' | 'END_OF_DATA';
  roundTrips:         RoundTrip[];
  redeployments:      number;
  inventoryPnlFinal:  number;
  fundingCost:        number;
  feesPaid:           number;
  totalPnl:           number;
  maxExposure:        number;
  avgExposure:        number;   // exposición promedio diaria en USD (margin used)
  dailyExposures:     number[]; // exposición por día (parallel al array de velas activas)
  welBreached:        boolean;
  daysActive:         number;
}

const FEE_MAKER = 0.0002;

/**
 * Precio de liquidación del margen aislado LONG.
 * Fórmula Binance: Liq = (totalQty × avgEntry − actualMargin) / (totalQty × (1 − MMR))
 * actualMargin = weightedSum / leverage  (no el capitalUSD total — solo el margen usado)
 */
function calcLiqPrice(levels: Level[], leverage: number, mmr: number): number {
  const filledBuys = levels.filter((l) => l.filled && l.side === 'BUY');
  if (filledBuys.length === 0) return 0;
  const totalQty    = filledBuys.reduce((s, l) => s + l.qty, 0);
  const weightedSum = filledBuys.reduce((s, l) => s + l.qty * l.price, 0);
  const avgEntry    = weightedSum / totalQty;
  const actualMargin = weightedSum / leverage;
  const denom = totalQty * (1 - mmr);
  if (denom <= 0) return 0;
  return (totalQty * avgEntry - actualMargin) / denom;
}

interface Level {
  price:     number;
  side:      'BUY' | 'SELL';
  qty:       number;
  filled:    boolean;
  filledDay: number | null;
  pairId:    number | null;   // id del BUY que originó este SELL (para matching)
}

let _nextPairId = 0;

function buildLevels(cfg: GridConfig): Level[] {
  const levels: Level[] = [];
  // Misma fórmula que producción: WEL limita exposición máxima, levels = un solo lado
  const qty = (cfg.capitalUSD * cfg.leverage * cfg.wel) / cfg.levels;

  for (let i = 1; i <= cfg.levels; i++) {
    const buyPrice  = cfg.centerPrice * (1 - i * cfg.spacingPct);
    const sellPrice = cfg.centerPrice * (1 + i * cfg.spacingPct);

    // NEUTRAL y LONG ponen BUYs abajo
    if (cfg.type !== 'SHORT') {
      levels.push({ price: buyPrice, side: 'BUY', qty, filled: false, filledDay: null, pairId: null });
    }
    // NEUTRAL y SHORT ponen SELLs arriba (órdenes independientes — se convierten en pares al llenarse)
    if (cfg.type !== 'LONG') {
      levels.push({ price: sellPrice, side: 'SELL', qty, filled: false, filledDay: null, pairId: null });
    }
  }
  return levels;
}

function calcExposure(levels: Level[]): number {
  // Exposición = valor total de BUYs abiertos (posición long neta)
  return levels.filter((l) => l.filled && l.side === 'BUY').reduce((s, l) => s + l.qty, 0);
}

function calcInventoryPnl(levels: Level[], currentPrice: number, center: number): number {
  let pnl = 0;
  for (const lv of levels) {
    if (!lv.filled) continue;
    if (lv.side === 'BUY') {
      pnl += lv.qty * (currentPrice - lv.price) / lv.price;
    } else {
      // SELL filled = short position — gana si el precio bajó
      pnl += lv.qty * (lv.price - currentPrice) / lv.price;
    }
  }
  return pnl;
}

export function simulateGrid(
  candles:      Candle[],
  cfg:          GridConfig,
  startIdx:     number,
  regimeArr?:   string[],
  openRegimes?: string[],   // si se pasa, cierra cuando el régimen sale de esta lista
): GridSimResult {
  _nextPairId = 0;
  let levels        = buildLevels(cfg);
  const roundTrips: RoundTrip[] = [];
  let balance       = cfg.capitalUSD;
  let fundingCost   = 0;
  let feesPaid      = 0;
  let maxExposure   = 0;
  let totalExposure = 0;
  const dailyExposures: number[] = [];
  let welBreached   = false;
  let closeReason: GridSimResult['closeReason'] = 'END_OF_DATA';
  const currentUpper  = cfg.upperLimit;
  const currentLower  = cfg.lowerLimit;

  const useDynamicStop = cfg.dynamicStop !== false; // default true
  const stopBuffer     = cfg.dynamicStopBuffer ?? 1.10;
  const mmr            = cfg.mmr ?? 0.004;
  let   currentStop    = 0; // precio del stop dinámico activo (0 = no activo)

  const openDay = startIdx;
  let closeDay  = candles.length - 1;

  for (let i = startIdx; i < candles.length; i++) {
    const bar     = candles[i];
    const regime  = regimeArr?.[i];

    // ── Cierre por régimen ────────────────────────────────────────────────────
    if (regime !== undefined) {
      const shouldClose = openRegimes
        ? !openRegimes.includes(regime)     // v2: cierra cuando sale del set permitido
        : regime === 'NO_GRID';             // v1 fallback

      if (shouldClose) {
        closeReason = 'REGIME_EXIT';
        closeDay    = i;
        break;
      }
    }

    // ── Funding ───────────────────────────────────────────────────────────────
    const exposure = calcExposure(levels);
    fundingCost   += exposure * cfg.fundingPerDay;
    totalExposure += exposure;
    dailyExposures.push(exposure);
    if (exposure > maxExposure) maxExposure = exposure;
    if (exposure > cfg.capitalUSD * cfg.wel) welBreached = true;

    // ── DGT upside — igual que producción: cierre inmediato, re-apertura en dailyScan ──
    if (bar.h > currentUpper) {
      closeReason = 'DGT_UPSIDE';
      closeDay    = i;
      break;
    }

    // ── DGT downside ─────────────────────────────────────────────────────────
    if (bar.l < currentLower) {
      closeReason = 'DGT_DOWNSIDE_HOLD';
      closeDay    = i;
      break;
    }

    // ── Dynamic stop (igual que producción: stop = liqPrice × buffer) ─────────
    if (useDynamicStop) {
      const liq = calcLiqPrice(levels, cfg.leverage, mmr);
      if (liq > 0) {
        const newStop = liq * stopBuffer;
        // Trailing up: solo sube, nunca baja (mismo comportamiento que onlyMoveUp en monitor)
        if (newStop > currentStop) currentStop = newStop;
      }
      if (currentStop > 0 && bar.l <= currentStop) {
        closeReason = 'DYNAMIC_STOP';
        closeDay    = i;
        break;
      }
    }

    // ── Fill detection ────────────────────────────────────────────────────────
    for (const lv of levels) {
      if (lv.filled) continue;

      const touched = lv.side === 'BUY' ? bar.l <= lv.price : bar.h >= lv.price;
      if (!touched) continue;

      // WEL check solo en BUYs
      if (lv.side === 'BUY') {
        const exp = calcExposure(levels);
        if ((exp + lv.qty) > cfg.capitalUSD * cfg.leverage * cfg.wel) continue;
      }

      lv.filled    = true;
      lv.filledDay = i;
      feesPaid    += lv.qty * FEE_MAKER;

      // ── Cuando se llena un BUY ───────────────────────────────────────────
      if (lv.side === 'BUY') {
        if (cfg.type === 'SHORT') {
          // SHORT: el BUY cierra el SHORT abierto — encontrar el SELL original por pairId
          const origSell = lv.pairId !== null
            ? levels.find(sl => sl.side === 'SELL' && sl.filled && sl.pairId === lv.pairId)
            : undefined;
          if (origSell && origSell.filledDay !== null) {
            const profitUSD = lv.qty * cfg.spacingPct - lv.qty * FEE_MAKER * 2;
            roundTrips.push({
              buyPrice:  lv.price,
              sellPrice: origSell.price,
              qty:       lv.qty,
              profitUSD,
              openDay:   origSell.filledDay,
              closeDay:  i,
            });
            balance  += profitUSD;
            feesPaid += lv.qty * FEE_MAKER;
            // Reset ambos para nueva oscilación
            origSell.filled = false; origSell.filledDay = null; origSell.pairId = null;
            lv.filled       = false; lv.filledDay       = null; lv.pairId       = null;
          }
        } else {
          // NEUTRAL / LONG: crear SELL par en BUY × (1+spacing)
          const targetSell = lv.price * (1 + cfg.spacingPct);
          const pairId     = ++_nextPairId;
          lv.pairId        = pairId;
          const exists = levels.find(
            (sl) => sl.side === 'SELL' && Math.abs(sl.price / targetSell - 1) < 0.001 && !sl.filled,
          );
          if (!exists) {
            levels.push({
              price: targetSell, side: 'SELL', qty: lv.qty,
              filled: false, filledDay: null, pairId,
            });
          } else {
            exists.pairId = pairId;
          }
        }
      }

      // ── Cuando se llena un SELL ───────────────────────────────────────────
      if (lv.side === 'SELL') {
        if (cfg.type === 'SHORT') {
          // SHORT: SELL inicial sin pairId → abrir SHORT, crear BUY par
          if (lv.pairId === null) {
            const targetBuy = lv.price * (1 - cfg.spacingPct);
            const pairId    = ++_nextPairId;
            lv.pairId       = pairId;
            const exists    = levels.find(
              (bl) => bl.side === 'BUY' && Math.abs(bl.price / targetBuy - 1) < 0.001 && !bl.filled,
            );
            if (!exists) {
              levels.push({
                price: targetBuy, side: 'BUY', qty: lv.qty,
                filled: false, filledDay: null, pairId,
              });
            }
          }
          // Si ya tiene pairId: el BUY maneja el cierre — no hacer nada aquí
        } else {
          // NEUTRAL / LONG: buscar BUY par y registrar round-trip
          let matchBuy: Level | undefined;
          if (lv.pairId !== null) {
            matchBuy = levels.find(
              (bl) => bl.side === 'BUY' && bl.filled && bl.pairId === lv.pairId,
            );
          }
          if (!matchBuy) {
            const expectedBuyPrice = lv.price / (1 + cfg.spacingPct);
            matchBuy = levels.find(
              (bl) =>
                bl.side === 'BUY' &&
                bl.filled &&
                bl.filledDay !== null &&
                Math.abs(bl.price / expectedBuyPrice - 1) < 0.005,
            );
          }
          if (matchBuy && matchBuy.filledDay !== null) {
            const profitUSD = lv.qty * cfg.spacingPct - lv.qty * FEE_MAKER * 2;
            roundTrips.push({
              buyPrice:  matchBuy.price,
              sellPrice: lv.price,
              qty:       lv.qty,
              profitUSD,
              openDay:   matchBuy.filledDay,
              closeDay:  i,
            });
            balance += profitUSD;
            matchBuy.filled    = false;
            matchBuy.filledDay = null;
            matchBuy.pairId    = null;
            lv.filled          = false;
            lv.filledDay       = null;
            lv.pairId          = null;
          }
        }
      }
    }
  }

  const lastBar      = candles[closeDay] ?? candles[candles.length - 1];
  const inventoryPnl = calcInventoryPnl(levels, lastBar.c, cfg.centerPrice);
  const totalPnl     = (balance - cfg.capitalUSD) + inventoryPnl - fundingCost;

  return {
    config:             cfg,
    openDay,
    closeDay,
    closeReason,
    roundTrips,
    redeployments:      0,
    inventoryPnlFinal:  inventoryPnl,
    fundingCost,
    feesPaid,
    totalPnl,
    maxExposure,
    avgExposure:        dailyExposures.length > 0 ? totalExposure / dailyExposures.length : 0,
    dailyExposures,
    welBreached,
    daysActive:         closeDay - openDay + 1,
  };
}
