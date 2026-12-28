/**
 * grid-executor.service.ts
 *
 * Ejecución real de órdenes del Smart Grid en Binance USDT-M (sub-cuenta dedicada).
 *
 * Responsabilidades:
 *   - openGrid:        coloca todas las órdenes LIMIT del grid en Binance
 *   - closeGrid:       cancela todas las órdenes abiertas del símbolo
 *   - cancelLevel:     cancela una orden individual por orderId
 *   - checkFills:      consulta fills recientes y detecta round-trips completados
 *   - getUsdtBalance:  balance disponible en USDT
 *
 * Importante:
 *   - Sub-cuenta dedicada en One-way mode siempre.
 *   - Para grids neutrales: BUY limit debajo del centro, SELL limit arriba.
 *   - Rate: máximo una orden cada 100ms para no saturar el rate limit.
 */

import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as crypto from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import { acquireBinanceToken } from '../../common/binance-token-bucket';
import { GridStateService } from '../state/grid-state.service';
import { CapitalPoolService } from '../pool/capital-pool.service';
import { logRoundTrip } from '../smart-grid-user-logger';
import { SG_SYMBOL_SPECS } from '../smart-grid.config';
import type {
  SgOrderLevel,
  SgGridConfig,
  SgUnpairedFill,
} from '../smart-grid.types';

// ─── Config de entorno ────────────────────────────────────────────────────────

// Smart Grid usa sub-cuenta dedicada (One-way mode, siempre producción)
// Keys en build/.env.smartgrid (SG_API_KEY / SG_API_SECRET)
// Usa process.cwd() porque __dirname apunta al dist/ compilado
for (const file of ['build/.env', 'build/.env.smartgrid']) {
  const p = path.resolve(process.cwd(), file);
  if (fs.existsSync(p)) {
    const lines = fs.readFileSync(p, 'utf-8').split('\n');
    for (const line of lines) {
      const [k, ...v] = line.split('=');
      if (k && v.length) process.env[k.trim()] = v.join('=').trim();
    }
  }
}

// Sub-cuenta siempre apunta a producción, independiente de BINANCE_ENV del motor
const BASE_FAPI = 'https://fapi.binance.com';

interface OrderResponse {
  orderId: number;
  symbol: string;
  status: string;
  price: string;
  origQty: string;
  side: string;
}

interface TradeResponse {
  orderId: number;
  price: string;
  qty: string;
  quoteQty: string;
  commission: string;
  time: number;
  isBuyer: boolean;
}

@Injectable()
export class GridExecutorService {
  private readonly logger = new Logger(GridExecutorService.name);
  // Cache de precisión por símbolo USDC — se carga una vez y no caduca
  private readonly precisionCache = new Map<string, number>();
  private readonly tickSizeCache = new Map<string, number>();
  // Sub-cuenta dedicada siempre en one-way mode — no necesita detección dinámica
  private hedgeMode: boolean | null = false;

  constructor(
    private readonly gridState: GridStateService,
    private readonly capitalPool: CapitalPoolService,
  ) {
    const sgKey = process.env.SG_API_KEY ?? '';
    const mainKey = process.env.BINANCE_API_KEY ?? '';
    this.logger.log(
      `SG_API_KEY: ${sgKey ? sgKey.slice(0, 8) + '...' : 'NO CARGADA'} | ` +
        `BINANCE_API_KEY: ${mainKey ? mainKey.slice(0, 8) + '...' : 'vacía'} | ` +
        `usando: ${sgKey ? 'SG (sub-cuenta)' : 'BINANCE (cuenta principal — ERROR)'}`,
    );
  }

  // ─── Apertura del grid ───────────────────────────────────────────────────────

  /**
   * Coloca todas las órdenes LIMIT del grid en Binance.
   * Rate-limited: una orden cada 120ms.
   * Escribe el orderId en el estado persistido inmediatamente.
   */
  /**
   * Valida que el símbolo USDC-M existe en Binance.
   * Retorna false si no existe (ej. ATOMUSDC) — para abortar antes de allocate.
   */
  async symbolExists(symbol: string): Promise<boolean> {
    const usdcSym = symbol;
    await this.getSymbolInfo(usdcSym);
    // getSymbolInfo deja tickSizeCache vacío solo si el símbolo no existió
    return this.tickSizeCache.has(usdcSym);
  }

  /**
   * Coloca todas las órdenes LIMIT del grid en Binance.
   * Retorna el número de órdenes colocadas exitosamente.
   * Si retorna 0 el caller debe hacer rollback (release capital + reset estado).
   */
  async openGrid(
    symbol: string,
    config: SgGridConfig,
    levels: SgOrderLevel[],
  ): Promise<number> {
    const usdcSym = symbol;

    // Configurar leverage e isolated margin antes de colocar órdenes
    await this.post('/fapi/v1/leverage', {
      symbol: usdcSym,
      leverage: config.leverage,
    }).catch((e) =>
      this.logger.warn(
        `${symbol}: leverage set failed — ${(e as Error).message}`,
      ),
    );
    await this.post('/fapi/v1/marginType', {
      symbol: usdcSym,
      marginType: 'ISOLATED',
    }).catch(() => {
      /* ya en ISOLATED */
    });

    const precision = await this.getQuantityPrecision(usdcSym);
    const tickSize = await this.getTickSize(usdcSym);
    const tickDecimals = tickSize < 1 ? Math.round(-Math.log10(tickSize)) : 0;
    const hedge = await this.isHedgeMode();

    // En hedge mode: neutral y LONG usan positionSide LONG, SHORT usa SHORT
    const positionSide = hedge
      ? config.type === 'SHORT'
        ? 'SHORT'
        : 'LONG'
      : undefined;

    const MIN_NOTIONAL_USD = 5;
    let placed = 0;
    let skippedNotional = 0;

    for (let i = 0; i < levels.length; i++) {
      const lv = levels[i];
      try {
        const qty = parseFloat(lv.qty.toFixed(precision));
        const price = this.roundToTick(lv.price, tickSize).toFixed(
          tickDecimals,
        );

        // Binance USDC-M exige notional ≥ $5 por orden
        if (qty * lv.price < MIN_NOTIONAL_USD) {
          skippedNotional++;
          continue;
        }
        const orderParams: Record<string, string | number> = {
          symbol: usdcSym,
          side: lv.side,
          type: 'LIMIT',
          price,
          quantity: qty,
          timeInForce: 'GTC',
        };
        if (positionSide) orderParams.positionSide = positionSide;
        const res = await this.post<OrderResponse>(
          '/fapi/v1/order',
          orderParams,
        );

        // Persistir orderId en el nivel
        const state = this.gridState.get(symbol);
        if (state) {
          const updatedLevels = [...state.levels];
          updatedLevels[i] = {
            ...updatedLevels[i],
            orderId: String(res.orderId),
          };
          this.gridState.set(symbol, { levels: updatedLevels });
        }

        placed++;
      } catch (e) {
        this.logger.error(
          `${symbol}: error colocando nivel ${i} ${lv.side} $${lv.price.toFixed(4)} — ${(e as Error).message}`,
        );
      }

      await this.sleep(120);
    }

    if (skippedNotional > 0) {
      this.logger.warn(
        `${symbol}: ${skippedNotional} niveles saltados por notional < $${MIN_NOTIONAL_USD}`,
      );
    }
    this.logger.log(
      `${symbol}: grid abierto — ${placed}/${levels.length} niveles colocados`,
    );
    return placed;
  }

  // ─── Cierre del grid ─────────────────────────────────────────────────────────

  /**
   * Cancela todas las órdenes abiertas del símbolo de un golpe.
   * Usa DELETE /fapi/v1/allOpenOrders para eficiencia.
   */
  async closeGrid(symbol: string): Promise<void> {
    const usdcSym = symbol;
    try {
      await this.deleteAllOrders(usdcSym);
      this.logger.log(`${symbol}: todas las órdenes canceladas`);
    } catch (e) {
      this.logger.error(
        `${symbol}: error cancelando órdenes — ${(e as Error).message}`,
      );
    }
  }

  // ─── Check fills y round-trips ───────────────────────────────────────────────

  /**
   * Consulta los trades recientes y detecta round-trips completados.
   *
   * Usa fillsLastTs como cursor para no recount: cada check solo procesa
   * trades NUEVOS desde el último check. Alineado con el simulador de backtesting
   * que también resetea niveles al completar un round-trip.
   *
   * Al completar un round-trip: re-coloca el BUY y el SELL consumidos en Binance
   * para que el grid siga activo (igual que el simulador — ver simulator.ts líneas 270-275).
   */
  async checkFills(symbol: string): Promise<void> {
    const state = this.gridState.get(symbol);
    if (!state || !state.config || !state.openedAt) return;

    const usdcSym = symbol;
    // Cursor: solo trades nuevos desde el último check
    const startTime = state.fillsLastTs ?? state.openedAt;

    let trades: TradeResponse[];
    try {
      trades = await this.getAuth<TradeResponse[]>('/fapi/v1/userTrades', {
        symbol: usdcSym,
        startTime,
        limit: 500,
      });
    } catch (e) {
      this.logger.warn(
        `${symbol}: error consultando fills — ${(e as Error).message}`,
      );
      return;
    }

    if (!trades.length) return;

    const latestTs = Math.max(...trades.map((t) => t.time));

    // Nuevos fills de este ciclo
    const newFills = trades.map((t) => ({
      side: (t.isBuyer ? 'BUY' : 'SELL') as 'BUY' | 'SELL',
      price: parseFloat(t.price),
      qty: parseFloat(t.qty),
      ts: t.time,
    }));

    // JSONL: registrar cada fill nuevo
    for (const fill of newFills) {
      this.gridState.appendGridEvent({
        ts: fill.ts,
        sym: symbol,
        event: 'FILL',
        side: fill.side,
        price: fill.price,
        qty: fill.qty,
      });
    }

    // Pool: fills de ciclos anteriores + fills nuevos
    const pool = [...(state.unpairedFills ?? []), ...newFills];

    const buys = pool.filter((f) => f.side === 'BUY');
    const sells = pool.filter((f) => f.side === 'SELL');
    const remainingBuys = [...buys];

    let newRts = 0;
    let newPnlUSD = 0;
    const toReplenish: { buyPrice: number; sellPrice: number; qty: number }[] =
      [];

    for (const sell of sells) {
      // BUY pareado: sellPrice/buyPrice entre 1.01 y 1.05 (spacing 2%, rango tolerante)
      const idx = remainingBuys.findIndex((b) => {
        const ratio = sell.price / b.price;
        return ratio >= 1.01 && ratio <= 1.05;
      });
      if (idx === -1) continue;

      const paired = remainingBuys.splice(idx, 1)[0];
      const fee = 0; // comisión ya descontada por Binance en el qty recibido
      const profit = (sell.price - paired.price) * sell.qty - fee;

      newPnlUSD += profit;
      newRts++;
      toReplenish.push({
        buyPrice: paired.price,
        sellPrice: sell.price,
        qty: sell.qty,
      });

      logRoundTrip({
        symbol,
        buyPrice: paired.price,
        sellPrice: sell.price,
        profit,
        totalRTs: state.roundTrips + newRts,
        accumPnl: state.pnlAccumUSD + newPnlUSD,
      });

      // JSONL: round trip completado
      this.gridState.appendGridEvent({
        ts: sell.ts,
        sym: symbol,
        event: 'ROUND_TRIP',
        buyPrice: paired.price,
        sellPrice: sell.price,
        pnlUSD: parseFloat(profit.toFixed(4)),
        roundTripN: state.roundTrips + newRts,
      });
    }

    // Fills que no encontraron pareja → persistir para el próximo ciclo
    // Descartamos fills muy viejos (>7 días) para evitar acumulación infinita
    const maxAge = 7 * 24 * 3600 * 1000;
    const now = Date.now();
    const pairedSellPrices = new Set(toReplenish.map((r) => r.sellPrice));
    const unpairedSells = sells
      .filter((s) => !pairedSellPrices.has(s.price))
      .filter((s) => now - s.ts < maxAge);
    const unpairedFills: SgUnpairedFill[] = [
      ...remainingBuys.filter((b) => now - b.ts < maxAge),
      ...unpairedSells,
    ];

    this.gridState.set(symbol, {
      roundTrips: state.roundTrips + newRts,
      pnlAccumUSD: state.pnlAccumUSD + newPnlUSD,
      fillsLastTs: latestTs + 1,
      unpairedFills,
    });

    // Re-colocar los niveles consumidos (fire-and-forget, no bloquea el check)
    for (const rt of toReplenish) {
      this.replenishLevel(symbol, rt.buyPrice, rt.sellPrice, rt.qty).catch(
        (e) =>
          this.logger.error(
            `${symbol}: error reponiendo nivel BUY@${rt.buyPrice} — ${(e as Error).message}`,
          ),
      );
    }
  }

  /**
   * Re-coloca el BUY y el SELL consumidos en un round-trip.
   * Alineado con el simulador (simulator.ts líneas 270-275): después del RT
   * ambos niveles quedan disponibles para la próxima oscilación.
   */
  private async replenishLevel(
    symbol: string,
    buyPrice: number,
    sellPrice: number,
    qty: number,
  ): Promise<void> {
    const state = this.gridState.get(symbol);
    if (!state?.config) return;

    const usdcSym = symbol;
    const precision = await this.getQuantityPrecision(usdcSym);
    const tickSize = await this.getTickSize(usdcSym);
    const tickDecimals = tickSize < 1 ? Math.round(-Math.log10(tickSize)) : 0;
    const qtyFixed = parseFloat(qty.toFixed(precision));
    const buyPriceStr = this.roundToTick(buyPrice, tickSize).toFixed(
      tickDecimals,
    );
    const sellPriceStr = this.roundToTick(sellPrice, tickSize).toFixed(
      tickDecimals,
    );

    const hedge = await this.isHedgeMode();
    const currentState = this.gridState.get(symbol);
    const positionSide = hedge
      ? currentState?.config?.type === 'SHORT'
        ? 'SHORT'
        : 'LONG'
      : undefined;

    // Re-colocar BUY
    let newBuyId: string | null = null;
    try {
      const buyParams: Record<string, string | number> = {
        symbol: usdcSym,
        side: 'BUY',
        type: 'LIMIT',
        price: buyPriceStr,
        quantity: qtyFixed,
        timeInForce: 'GTC',
      };
      if (positionSide) buyParams.positionSide = positionSide;
      const res = await this.post<OrderResponse>('/fapi/v1/order', buyParams);
      newBuyId = String(res.orderId);
    } catch (e) {
      this.logger.error(
        `${symbol}: replenish BUY@${buyPrice} falló — ${(e as Error).message}`,
      );
    }

    await this.sleep(120);

    // Re-colocar SELL
    let newSellId: string | null = null;
    try {
      const sellParams: Record<string, string | number> = {
        symbol: usdcSym,
        side: 'SELL',
        type: 'LIMIT',
        price: sellPriceStr,
        quantity: qtyFixed,
        timeInForce: 'GTC',
      };
      if (positionSide) sellParams.positionSide = positionSide;
      const res = await this.post<OrderResponse>('/fapi/v1/order', sellParams);
      newSellId = String(res.orderId);
    } catch (e) {
      this.logger.error(
        `${symbol}: replenish SELL@${sellPrice} falló — ${(e as Error).message}`,
      );
    }

    // Actualizar los orderIds en el estado de los niveles correspondientes
    const current = this.gridState.get(symbol);
    if (!current) return;

    const updatedLevels = current.levels.map((lv) => {
      if (
        lv.side === 'BUY' &&
        Math.abs(lv.price / buyPrice - 1) < 0.001 &&
        newBuyId
      ) {
        return { ...lv, orderId: newBuyId, filled: false, filledAt: null };
      }
      if (
        lv.side === 'SELL' &&
        Math.abs(lv.price / sellPrice - 1) < 0.001 &&
        newSellId
      ) {
        return { ...lv, orderId: newSellId, filled: false, filledAt: null };
      }
      return lv;
    });

    this.gridState.set(symbol, { levels: updatedLevels });

    // JSONL: nivel repuesto
    this.gridState.appendGridEvent({
      ts: Date.now(),
      sym: symbol,
      event: 'REPLENISH',
      buyPrice,
      sellPrice,
      newBuyId,
      newSellId,
    });

    this.logger.log(
      `${symbol}: nivel repuesto — BUY@${buyPrice.toFixed(4)} (${newBuyId ?? 'FAILED'}) SELL@${sellPrice.toFixed(4)} (${newSellId ?? 'FAILED'})`,
    );
  }

  // ─── Stop dinámico ───────────────────────────────────────────────────────────

  /**
   * Calcula el precio de liquidación de la posición LONG acumulada.
   * Fórmula Binance Isolated Margin:
   *   Liq = (totalQty × avgEntry − capitalUSD) / (totalQty × (1 − MMR))
   *
   * @param totalQty  suma de qty de todos los BUY fills activos
   * @param avgEntry  precio promedio ponderado de los BUY fills
   * @param capitalUSD capital en el margen aislado
   * @param mmr       Maintenance Margin Rate (0.004 para notional < $5,000)
   */
  calcLiqPrice(
    totalQty: number,
    avgEntry: number,
    capitalUSD: number,
    mmr: number,
  ): number {
    if (totalQty <= 0) return 0;
    return (totalQty * avgEntry - capitalUSD) / (totalQty * (1 - mmr));
  }

  /**
   * Coloca o actualiza el stop loss dinámico.
   * Si ya existe un stop (stopOrderId en el estado), lo cancela primero.
   * Usa STOP_MARKET con closePosition: true → cierra toda la posición.
   *
   * @param symbol      símbolo en formato USDT (eg. DOTUSDT)
   * @param stopPrice   precio de activación del stop
   * @param currentStop orderId del stop actual a reemplazar (null si no hay)
   * @returns nuevo orderId, o null si falló
   */
  async setDynamicStop(
    symbol: string,
    stopPrice: number,
    currentStopId: string | null,
  ): Promise<string | null> {
    const usdcSym = symbol;

    // Cancelar stop anterior si existe usando Algo API
    if (currentStopId) {
      try {
        await this.deleteAlgoOrder(usdcSym, currentStopId);
      } catch {
        // Puede que ya se haya ejecutado — continuar igual
      }
    }

    // Colocar nuevo stop via Algo Order API (mismo endpoint que IC Matrix)
    try {
      const tickSize = await this.getTickSize(usdcSym);
      const tickDecimals = tickSize < 1 ? Math.round(-Math.log10(tickSize)) : 0;
      const stopPriceStr = this.roundToTick(stopPrice, tickSize).toFixed(
        tickDecimals,
      );

      const res = await this.post<{ algoId: number; algoStatus: string }>(
        '/fapi/v1/algoOrder',
        {
          algoType: 'CONDITIONAL',
          symbol: usdcSym,
          side: 'SELL',
          type: 'STOP_MARKET',
          triggerPrice: stopPriceStr,
          closePosition: 'true',
          workingType: 'MARK_PRICE',
        },
      );
      this.logger.log(
        `${symbol}: stop dinámico colocado en $${stopPriceStr} (algoId=${res.algoId})`,
      );
      return String(res.algoId);
    } catch (e) {
      this.logger.error(
        `${symbol}: error colocando stop en $${stopPrice.toFixed(4)} — ${(e as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Retorna la posición abierta del símbolo en USDC-M.
   * Devuelve null si no hay posición o si la consulta falla.
   */
  async getPosition(symbol: string): Promise<{
    positionAmt: number;
    entryPrice: number;
    isolatedMargin: number;
  } | null> {
    const usdcSym = symbol;
    try {
      const positions = await this.getAuth<
        {
          symbol: string;
          positionAmt: string;
          entryPrice: string;
          isolatedWallet: string;
        }[]
      >('/fapi/v2/positionRisk', { symbol: usdcSym });
      const pos = positions.find((p) => p.symbol === usdcSym);
      if (!pos) return null;
      const positionAmt = parseFloat(pos.positionAmt);
      const entryPrice = parseFloat(pos.entryPrice);
      const isolatedMargin = parseFloat(pos.isolatedWallet);
      if (positionAmt === 0) return null;
      return { positionAmt, entryPrice, isolatedMargin };
    } catch (e) {
      this.logger.warn(
        `${symbol}: getPosition failed — ${(e as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Cierra la posición abierta del símbolo con una orden MARKET.
   * Detecta la dirección (LONG → SELL, SHORT → BUY) desde la posición real.
   * Llamado antes de closeGrid() en re-anchor para alinear producción con el simulador
   * (DGT_UPSIDE/DOWNSIDE en el simulador resetea los niveles y la posición desaparece).
   */
  async closePosition(symbol: string): Promise<void> {
    const position = await this.getPosition(symbol);
    if (!position) return;

    const side = position.positionAmt > 0 ? 'SELL' : 'BUY';
    try {
      await this.post<OrderResponse>('/fapi/v1/order', {
        symbol,
        side,
        type: 'MARKET',
        closePosition: 'true',
      });
      this.logger.log(
        `${symbol}: posición cerrada MARKET ${side} (posAmt=${position.positionAmt.toFixed(4)}, entry=${position.entryPrice.toFixed(4)})`,
      );
    } catch (e) {
      this.logger.error(
        `${symbol}: error cerrando posición en re-anchor — ${(e as Error).message}`,
      );
    }
  }

  /**
   * Cancela el stop loss activo del símbolo.
   * Llamado al cerrar el grid (re-anchor, regime exit, etc.)
   */
  async cancelStop(symbol: string, stopOrderId: string): Promise<void> {
    const usdcSym = symbol;
    try {
      await this.deleteAlgoOrder(usdcSym, stopOrderId);
      this.logger.log(`${symbol}: stop cancelado (algoId=${stopOrderId})`);
    } catch (e) {
      this.logger.warn(
        `${symbol}: no se pudo cancelar stop ${stopOrderId} — ${(e as Error).message}`,
      );
    }
  }

  private deleteAlgoOrder(
    usdcSym: string,
    algoId: string | number,
  ): Promise<unknown> {
    const apiKey = process.env.SG_API_KEY ?? process.env.BINANCE_API_KEY ?? '';
    const body = this.sign({
      symbol: usdcSym,
      algoId: Number(algoId),
      timestamp: Date.now(),
    });
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: new URL(BASE_FAPI).hostname,
          path: `/fapi/v1/algoOrder?${body}`,
          method: 'DELETE',
          headers: {
            'X-MBX-APIKEY': apiKey,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
        (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data);
              if (parsed.code && parsed.code < 0)
                reject(new Error(`Binance ${parsed.code}: ${parsed.msg}`));
              else resolve(parsed);
            } catch {
              resolve(data);
            }
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  private deleteOrder(
    usdcSym: string,
    orderId: string | number,
  ): Promise<unknown> {
    const apiKey = process.env.SG_API_KEY ?? process.env.BINANCE_API_KEY ?? '';
    const body = this.sign({ symbol: usdcSym, orderId, timestamp: Date.now() });
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: new URL(BASE_FAPI).hostname,
          path: `/fapi/v1/order?${body}`,
          method: 'DELETE',
          headers: {
            'X-MBX-APIKEY': apiKey,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
        (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data);
              if (parsed.code && parsed.code < 0)
                reject(new Error(`Binance ${parsed.code}: ${parsed.msg}`));
              else resolve(parsed);
            } catch {
              resolve(data);
            }
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  // ─── Balance USDT ────────────────────────────────────────────────────────────

  async getUsdtBalance(): Promise<number> {
    const data = await this.getAuth<{ asset: string; balance: string }[]>(
      '/fapi/v2/balance',
      {},
    );
    const usdt = data.find((b) => b.asset === 'USDT');
    return usdt ? parseFloat(usdt.balance) : 0;
  }

  // ─── Precisión del símbolo ───────────────────────────────────────────────────

  private async isHedgeMode(): Promise<boolean> {
    if (this.hedgeMode !== null) return this.hedgeMode;
    try {
      const res = await this.getAuth<{ dualSidePosition: boolean }>(
        '/fapi/v1/positionSide/dual',
        {},
      );
      this.hedgeMode = res.dualSidePosition;
      this.logger.log(
        `Modo de posición USDC-M: ${this.hedgeMode ? 'HEDGE' : 'ONE-WAY'}`,
      );
    } catch {
      this.hedgeMode = false;
    }
    return this.hedgeMode;
  }

  private async getSymbolInfo(usdcSym: string): Promise<void> {
    if (this.precisionCache.has(usdcSym)) return;
    try {
      const info = await this.getPublic<{
        symbols: {
          symbol: string;
          quantityPrecision: number;
          filters: { filterType: string; tickSize?: string }[];
        }[];
      }>(`/fapi/v1/exchangeInfo`);
      const sym = info.symbols.find((s) => s.symbol === usdcSym);
      if (!sym) {
        this.logger.warn(`${usdcSym}: símbolo no encontrado en USDT-M fapi`);
        return;
      }
      this.precisionCache.set(usdcSym, sym.quantityPrecision);
      const tickFilter = sym.filters.find(
        (f) => f.filterType === 'PRICE_FILTER',
      );
      const tickSize = tickFilter?.tickSize
        ? parseFloat(tickFilter.tickSize)
        : 0.0001;
      this.tickSizeCache.set(usdcSym, tickSize);
    } catch {
      // Error de red — usar tabla estática si el símbolo está en el universo
      const spec = SG_SYMBOL_SPECS[usdcSym];
      if (spec) {
        this.logger.warn(
          `${usdcSym}: exchangeInfo falló — usando specs estáticas verificadas (${new Date().toISOString()})`,
        );
        this.precisionCache.set(usdcSym, spec.quantityPrecision);
        this.tickSizeCache.set(usdcSym, spec.tickSize);
      }
      // Símbolo fuera del universo: no cachear → getQuantityPrecision lanza → replenish abortado
    }
  }

  private async getQuantityPrecision(usdcSym: string): Promise<number> {
    await this.getSymbolInfo(usdcSym);
    const precision = this.precisionCache.get(usdcSym);
    if (precision === undefined)
      throw new Error(`${usdcSym}: quantityPrecision no disponible`);
    return precision;
  }

  private async getTickSize(usdcSym: string): Promise<number> {
    await this.getSymbolInfo(usdcSym);
    const tickSize = this.tickSizeCache.get(usdcSym);
    if (tickSize === undefined)
      throw new Error(`${usdcSym}: tickSize no disponible`);
    return tickSize;
  }

  private roundToTick(price: number, tickSize: number): number {
    return Math.round(price / tickSize) * tickSize;
  }

  // ─── HTTP helpers ─────────────────────────────────────────────────────────────

  private sign(params: Record<string, string | number>): string {
    const secret =
      process.env.SG_API_SECRET ?? process.env.BINANCE_API_SECRET ?? '';
    const query = new URLSearchParams(
      Object.entries(params).map(([k, v]) => [k, String(v)]),
    ).toString();
    return (
      query +
      '&signature=' +
      crypto.createHmac('sha256', secret).update(query).digest('hex')
    );
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  private async post<T = unknown>(
    endpoint: string,
    params: Record<string, string | number>,
  ): Promise<T> {
    await acquireBinanceToken();
    const apiKey = process.env.SG_API_KEY ?? process.env.BINANCE_API_KEY ?? '';
    const body = this.sign({ ...params, timestamp: Date.now() });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: new URL(BASE_FAPI).hostname,
          path: `${endpoint}?${body}`,
          method: 'POST',
          headers: {
            'X-MBX-APIKEY': apiKey,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
        (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data);
              if (parsed.code && parsed.code < 0)
                reject(new Error(`Binance ${parsed.code}: ${parsed.msg}`));
              else resolve(parsed);
            } catch {
              reject(new Error(`JSON parse error: ${data.slice(0, 200)}`));
            }
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  private deleteAllOrders(usdcSym: string): Promise<unknown> {
    const apiKey = process.env.SG_API_KEY ?? process.env.BINANCE_API_KEY ?? '';
    const body = this.sign({ symbol: usdcSym, timestamp: Date.now() });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: new URL(BASE_FAPI).hostname,
          path: `/fapi/v1/allOpenOrders?${body}`,
          method: 'DELETE',
          headers: {
            'X-MBX-APIKEY': apiKey,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
        },
        (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch {
              resolve(data);
            }
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  private async getAuth<T>(
    endpoint: string,
    params: Record<string, string | number>,
  ): Promise<T> {
    await acquireBinanceToken();
    const apiKey = process.env.SG_API_KEY ?? process.env.BINANCE_API_KEY ?? '';
    const query = this.sign({ ...params, timestamp: Date.now() });

    return new Promise((resolve, reject) => {
      https
        .get(
          {
            hostname: new URL(BASE_FAPI).hostname,
            path: `${endpoint}?${query}`,
            headers: { 'X-MBX-APIKEY': apiKey },
          },
          (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => {
              try {
                const parsed = JSON.parse(data);
                if (parsed.code && parsed.code < 0)
                  reject(new Error(`Binance ${parsed.code}: ${parsed.msg}`));
                else resolve(parsed);
              } catch {
                reject(new Error(`JSON parse error: ${data.slice(0, 200)}`));
              }
            });
          },
        )
        .on('error', reject);
    });
  }

  private getPublic<T>(path: string): Promise<T> {
    return new Promise((resolve, reject) => {
      https
        .get({ hostname: new URL(BASE_FAPI).hostname, path }, (res) => {
          let data = '';
          res.on('data', (c) => (data += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch {
              reject(new Error(`JSON parse error: ${data.slice(0, 200)}`));
            }
          });
        })
        .on('error', reject);
    });
  }
}
