/**
 * smart-grids/framework/engine/grid-simulator.ts
 *
 * Simulador de grid sobre datos históricos de velas.
 * Opera barra a barra: para cada candle 4h verifica qué órdenes
 * se llenaron, calcula P&L de round-trips, aplica DGT, y monitorea
 * el régimen para decidir si el grid sigue activo.
 *
 * NO contiene lógica de detección de régimen (eso es grid-regime.ts).
 * NO contiene lógica de strategy selection (eso es cada strategy/*.ts).
 * Este módulo solo simula la mecánica pura del grid dado un config.
 */

import type { Candle } from '../indicators/index';

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type GridType = 'NEUTRAL' | 'LONG' | 'SHORT';

export interface GridConfig {
  type:         GridType;
  centerPrice:  number;   // precio central del grid
  upperLimit:   number;   // límite superior (DGT upside break)
  lowerLimit:   number;   // límite inferior (DGT downside break)
  spacingPct:   number;   // spacing entre niveles en % (ej: 0.012 = 1.2%)
  levels:       number;   // cantidad de niveles arriba y abajo del centro
  capitalUSD:   number;   // capital asignado al grid
  leverage:     number;   // 1–5x recomendado
  wel:          number;   // wallet exposure limit (0.35 para long/short, 0.50 neutral)
  fundingPer8h: number;   // costo de funding por 8h (ej: 0.0001 = 0.01%)
}

export interface GridLevel {
  price:     number;
  side:      'BUY' | 'SELL';
  qty:       number;       // en USD
  filled:    boolean;
  fillTs:    number | null;
}

export interface RoundTrip {
  buyPrice:  number;
  sellPrice: number;
  qty:       number;
  profitUSD: number;
  openTs:    number;
  closeTs:   number;
}

export interface GridSimResult {
  config:        GridConfig;
  openTs:        number;
  closeTs:       number | null;
  closeReason:   'DGT_DOWNSIDE' | 'DGT_UPSIDE_REDEPLOY' | 'REGIME_CHANGE' | 'END_OF_DATA' | null;
  roundTrips:    RoundTrip[];
  inventoryPnl:  number;   // P&L del inventario abierto al cierre
  fundingCost:   number;   // total funding pagado
  totalPnl:      number;   // roundTrip P&L + inventoryPnl - fundingCost - fees
  peakBalance:   number;
  maxDrawdown:   number;   // máx caída desde peakBalance (en USD)
  barsActive:    number;
  regimeChanges: number;   // cuántas veces cambió el régimen mientras el grid estaba activo
}

// ─── Constantes ───────────────────────────────────────────────────────────────

const FEE_MAKER = 0.0002;  // 0.02% maker fee por lado
const MAX_DRAWDOWN_PCT = 0.15;  // 15% desde peak → halt

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildLevels(config: GridConfig): GridLevel[] {
  const levels: GridLevel[] = [];
  const qtyPerLevel = (config.capitalUSD * config.leverage) / (config.levels * 2);

  for (let i = 1; i <= config.levels; i++) {
    const buyPrice  = config.centerPrice * (1 - i * config.spacingPct);
    const sellPrice = config.centerPrice * (1 + i * config.spacingPct);

    if (config.type === 'NEUTRAL' || config.type === 'LONG') {
      levels.push({ price: buyPrice, side: 'BUY', qty: qtyPerLevel, filled: false, fillTs: null });
    }
    if (config.type === 'NEUTRAL' || config.type === 'SHORT') {
      levels.push({ price: sellPrice, side: 'SELL', qty: qtyPerLevel, filled: false, fillTs: null });
    }
  }

  return levels;
}

function calcInventoryPnl(levels: GridLevel[], currentPrice: number): number {
  let pnl = 0;
  for (const lv of levels) {
    if (!lv.filled) continue;
    if (lv.side === 'BUY') {
      pnl += lv.qty * (currentPrice - lv.price) / lv.price;
    } else {
      pnl += lv.qty * (lv.price - currentPrice) / lv.price;
    }
  }
  return pnl;
}

function calcExposure(levels: GridLevel[], currentPrice: number): number {
  let exposure = 0;
  for (const lv of levels) {
    if (lv.filled) exposure += lv.qty;
  }
  return exposure;
}

// ─── Simulador principal ──────────────────────────────────────────────────────

export function simulateGrid(
  candles:      Candle[],   // velas 4h del símbolo
  config:       GridConfig,
  startIdx:     number,     // índice de la vela de inicio
  regimeArr?:   string[],   // array de régimen paralelo a candles (para detectar cambios)
): GridSimResult {

  const levels    = buildLevels(config);
  const roundTrips: RoundTrip[] = [];

  let balance      = config.capitalUSD;
  let peakBalance  = balance;
  let maxDrawdown  = 0;
  let fundingCost  = 0;
  let feesPaid     = 0;
  let regimeChanges = 0;
  let closeReason: GridSimResult['closeReason'] = null;
  let closeTs: number | null = null;
  let openTs  = candles[startIdx].ts;

  const openBuys: Map<number, GridLevel> = new Map(); // precio → level
  let barsActive = 0;
  let fundingCounter = 0; // cada 2 velas 4h = 8h de funding

  // Pre-cargar órdenes iniciales según tipo de grid
  for (const lv of levels) {
    if (lv.side === 'BUY' && config.type !== 'SHORT') openBuys.set(lv.price, lv);
  }

  for (let i = startIdx; i < candles.length; i++) {
    const bar = candles[i];
    barsActive++;

    // ── Funding cost ─────────────────────────────────────────────────────────
    fundingCounter++;
    if (fundingCounter >= 2) { // cada 2 velas 4h = 8h
      const exposure = calcExposure(levels, bar.c);
      fundingCost += exposure * config.fundingPer8h;
      fundingCounter = 0;
    }

    // ── Chequeo de régimen ────────────────────────────────────────────────────
    if (regimeArr && regimeArr[i] !== undefined) {
      const expectedRegime = config.type === 'NEUTRAL' ? 'NEUTRAL'
        : config.type === 'LONG' ? 'LONG' : 'SHORT';
      if (regimeArr[i] !== expectedRegime && regimeArr[i] !== 'NEUTRAL') {
        regimeChanges++;
      }
      // Si el régimen cambió a NO_GRID → cierre de emergencia
      if (regimeArr[i] === 'NO_GRID') {
        closeReason = 'REGIME_CHANGE';
        closeTs = bar.ts;
        break;
      }
    }

    // ── DGT: límites del grid ─────────────────────────────────────────────────
    if (bar.l < config.lowerLimit) {
      closeReason = 'DGT_DOWNSIDE';
      closeTs = bar.ts;
      break;
    }
    if (bar.h > config.upperLimit) {
      closeReason = 'DGT_UPSIDE_REDEPLOY';
      closeTs = bar.ts;
      break;
    }

    // ── Drawdown check ────────────────────────────────────────────────────────
    const unrealized = calcInventoryPnl(levels, bar.c);
    const totalBalance = balance + unrealized;
    if (totalBalance > peakBalance) peakBalance = totalBalance;
    const dd = peakBalance - totalBalance;
    if (dd > maxDrawdown) maxDrawdown = dd;
    if (dd > peakBalance * MAX_DRAWDOWN_PCT) {
      closeReason = 'REGIME_CHANGE'; // drawdown stop
      closeTs = bar.ts;
      break;
    }

    // ── Fill detection: recorre niveles y verifica si el precio pasó por ellos ─
    for (const lv of levels) {
      if (lv.filled) continue;

      const touched = lv.side === 'BUY'
        ? bar.l <= lv.price
        : bar.h >= lv.price;

      if (!touched) continue;

      // WEL check antes de llenar
      const exposure = calcExposure(levels, lv.price);
      if (exposure + lv.qty > config.capitalUSD * config.wel) continue; // no llenar

      lv.filled = true;
      lv.fillTs  = bar.ts;
      feesPaid  += lv.qty * FEE_MAKER;

      // Para grid neutral: cuando se llena un BUY, coloca el SELL correspondiente
      // Para grid long: cuando se llena un BUY, busca el SELL en precio + spacing
      if (lv.side === 'BUY') {
        const targetSell = lv.price * (1 + config.spacingPct);
        // Buscar nivel de sell cercano en los levels definidos
        const matchSell = levels.find(
          (sl) => sl.side === 'SELL' && Math.abs(sl.price - targetSell) / targetSell < 0.001 && !sl.filled
        );
        if (!matchSell) {
          // Crear un nivel de sell dinámico (solo para grid long que hace trailing)
          const dynSell: GridLevel = {
            price: targetSell,
            side:  'SELL',
            qty:   lv.qty,
            filled: false,
            fillTs: null,
          };
          levels.push(dynSell);
        }
      }

      // Detectar round-trips: si se llena un SELL y hay un BUY previamente llenado
      if (lv.side === 'SELL') {
        const matchBuy = levels.find(
          (bl) => bl.side === 'BUY' && bl.filled && bl.fillTs !== null &&
            Math.abs(bl.price - lv.price * (1 - config.spacingPct)) / lv.price < 0.002
        );
        if (matchBuy && matchBuy.fillTs !== null) {
          const profitUSD = lv.qty * config.spacingPct - lv.qty * FEE_MAKER * 2;
          roundTrips.push({
            buyPrice:  matchBuy.price,
            sellPrice: lv.price,
            qty:       lv.qty,
            profitUSD,
            openTs:    matchBuy.fillTs,
            closeTs:   bar.ts,
          });
          balance += profitUSD;
          // Resetear ambos niveles para nuevo ciclo
          matchBuy.filled = false;
          matchBuy.fillTs = null;
          lv.filled = false;
          lv.fillTs = null;
        }
      }
    }
  }

  // Si llegamos al final sin cerrar
  if (closeReason === null) {
    closeReason = 'END_OF_DATA';
    closeTs = candles[candles.length - 1].ts;
  }

  const lastBar = candles.find((c) => c.ts === closeTs) ?? candles[candles.length - 1];
  const inventoryPnl = calcInventoryPnl(levels, lastBar.c);
  const totalPnl = (balance - config.capitalUSD) + inventoryPnl - fundingCost - feesPaid;

  return {
    config,
    openTs,
    closeTs,
    closeReason,
    roundTrips,
    inventoryPnl,
    fundingCost,
    totalPnl,
    peakBalance,
    maxDrawdown,
    barsActive,
    regimeChanges,
  };
}
