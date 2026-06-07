import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as https from 'https';
import * as crypto from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import { spawn } from 'child_process';
import type { ExecuteParams } from '../types';
import { PriceService } from '../price/price.service';

// Carga primero .env base, luego el específico del entorno si existe
for (const file of [
  '../../../../build/.env',
  `../../../../build/.env.${process.env.BINANCE_ENV || 'production'}`,
]) {
  const p = path.resolve(__dirname, file);
  if (fs.existsSync(p)) {
    const lines = fs.readFileSync(p, 'utf-8').split('\n');
    for (const line of lines) {
      const [k, ...v] = line.split('=');
      if (k && v.length) process.env[k.trim()] = v.join('=').trim();
    }
  }
}

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

export interface FillResult {
  orderId: number;
  symbol: string;
  side: string;
  price: number;
  qty: number;
  status: string;
}

export interface ExecutionResult {
  fill: FillResult;
  slAlgoId: number;
  tpAlgoId: number;
  slPrice: number;
  tpPrice: number;
}

@Injectable()
export class ExecutorService implements OnModuleInit {
  private readonly logger = new Logger(ExecutorService.name);

  constructor(private readonly price: PriceService) {}

  private readonly errorLogPath = path.resolve(
    __dirname,
    '../../../../scripts/motor/data/trade-error.log',
  );

  onModuleInit(): void {
    // Asegurar que el archivo existe antes de watchear
    if (!fs.existsSync(this.errorLogPath)) {
      fs.writeFileSync(this.errorLogPath, '');
    }
    // fs.watch usa eventos nativos del OS — 0% CPU cuando no hay errores
    fs.watch(this.errorLogPath, () => {
      try {
        const content = fs.readFileSync(this.errorLogPath, 'utf-8').trim();
        if (!content) return;
        const lines = content.split('\n').filter(Boolean);
        const last = lines[lines.length - 1];
        const _R = '\x1b[0m',
          _B = '\x1b[1m',
          _RED = '\x1b[31m',
          _DIM = '\x1b[2m';
        process.stdout.write(
          `${_RED}╔═ 🔴 TRADE ERROR ═════════════════════════════════╗${_R}\n` +
            `${_RED}║${_R}  ${_B}${last}${_R}\n` +
            `${_RED}╚══════════════════════════════════════════════════╝${_R}\n` +
            `${_DIM}  ALERT:TRADE_ERROR: ${last}${_R}\n`,
        );
      } catch {
        // silencioso — no queremos un loop de errores
      }
    });
    this.logger.log('Watcher trade-error.log activo');
  }

  logTradeError(context: string, error: string): void {
    const line = `[${new Date().toISOString()}] [${context}] ERROR: ${error}\n`;
    try {
      fs.appendFileSync(this.errorLogPath, line);
    } catch {
      this.logger.error(`No se pudo escribir en trade-error.log: ${error}`);
    }
  }

  private sign(params: Record<string, string | number>): string {
    const apiSecret = process.env.BINANCE_API_SECRET ?? '';
    const query = new URLSearchParams(
      Object.entries(params).map(([k, v]) => [k, String(v)]),
    ).toString();
    return (
      query +
      '&signature=' +
      crypto.createHmac('sha256', apiSecret).update(query).digest('hex')
    );
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  /**
   * Coloca SL/TP via Algo Order API (/fapi/v1/algoOrder, algoType: CONDITIONAL).
   * El endpoint clásico /fapi/v1/order devuelve -4120 en Hedge Mode producción para
   * STOP_MARKET/TAKE_PROFIT_MARKET. El algo endpoint acepta `triggerPrice` y devuelve `algoId`.
   * Delays WAF: 5s → 15s → 30s antes de rendirse.
   */
  private async postConditionalAlgoOrder(
    params: {
      symbol: string;
      side: 'BUY' | 'SELL';
      positionSide: 'LONG' | 'SHORT';
      type: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET';
      triggerPrice: number;
      closePosition?: 'true';
      quantity?: number;
    },
    label: string,
  ): Promise<{ algoId: number }> {
    const p: Record<string, string | number> = {
      algoType: 'CONDITIONAL',
      symbol: params.symbol,
      side: params.side,
      positionSide: params.positionSide,
      type: params.type,
      triggerPrice: params.triggerPrice,
    };
    if (params.closePosition) p.closePosition = params.closePosition;
    if (params.quantity != null) p.quantity = params.quantity;

    const delays = [5000, 15000, 30000];
    let lastErr: Error = new Error('unknown');
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        return await this.post<{ algoId: number }>('/fapi/v1/algoOrder', p);
      } catch (e: unknown) {
        lastErr = e as Error;
        const isHtml = lastErr.message.startsWith('JSON parse error:');
        if (!isHtml || attempt === delays.length) break;
        const wait = delays[attempt] ?? 30000;
        this.logger.warn(
          `[algo ${label} retry ${attempt + 1}/${delays.length}] WAF — reintentando en ${wait / 1000}s`,
        );
        await this.sleep(wait);
      }
    }
    throw lastErr;
  }

  /**
   * DELETE clásico para cancelar orden estándar (orderId de STOP_MARKET / TAKE_PROFIT_MARKET).
   */
  private deleteOrder(symbol: string, orderId: number): Promise<unknown> {
    const apiKey = process.env.BINANCE_API_KEY ?? '';
    const body = this.sign({ symbol, orderId, timestamp: Date.now() });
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

  /**
   * Retry seguro para algo orders (solo TRAILING_STOP — el resto va por endpoint clásico).
   * Antes de cada reintento verifica si el order ya existe en Binance.
   */
  private async postAlgoWithRetry(
    endpoint: string,
    params: Record<string, string | number>,
    symbol: string,
    expectedType: 'STOP' | 'TP' | 'TS',
    retries = 2,
    delayMs = 2000,
  ): Promise<{ algoId: number }> {
    let lastErr: Error = new Error('unknown');
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await this.post<{ algoId: number }>(endpoint, params);
      } catch (e: unknown) {
        lastErr = e as Error;
        const isHtml = lastErr.message.startsWith('JSON parse error:');
        if (!isHtml || attempt === retries) break;

        this.logger.warn(
          `[retry ${attempt + 1}/${retries}] ${endpoint} devolvió HTML — verificando si ya existe en Binance`,
        );
        await this.sleep(delayMs);
        delayMs *= 2;

        // Antes de reintentar: verificar si el order ya fue creado
        try {
          const existing = await this.getAlgoOrders(symbol);
          const typeMap = {
            STOP: 'STOP_LOSS',
            TP: 'TAKE_PROFIT',
            TS: 'TRAILING_STOP',
          };
          const match = existing.find((o) =>
            String(o.type).includes(typeMap[expectedType]),
          );
          if (match) {
            this.logger.warn(
              `[retry] ${expectedType} ya existe en Binance (algoId=${match.algoId}) — skip retry`,
            );
            return { algoId: match.algoId };
          }
        } catch {
          // Si getAlgoOrders falla, seguir con el reintento normal
        }
      }
    }
    throw lastErr;
  }

  private post<T>(
    endpoint: string,
    params: Record<string, string | number>,
  ): Promise<T> {
    const apiKey = process.env.BINANCE_API_KEY ?? '';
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
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data);
              if (parsed.code && parsed.code < 0) {
                reject(
                  new Error(`Binance error ${parsed.code}: ${parsed.msg}`),
                );
              } else {
                resolve(parsed);
              }
            } catch (e) {
              reject(new Error(`JSON parse error: ${data.slice(0, 200)}`));
            }
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  private getAuth<T>(
    endpoint: string,
    params: Record<string, string | number>,
  ): Promise<T> {
    const apiKey = process.env.BINANCE_API_KEY ?? '';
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
            res.on('data', (chunk) => (data += chunk));
            res.on('end', () => {
              try {
                const parsed = JSON.parse(data);
                if (parsed.code && parsed.code < 0) {
                  reject(
                    new Error(`Binance error ${parsed.code}: ${parsed.msg}`),
                  );
                } else {
                  resolve(parsed);
                }
              } catch {
                reject(new Error(`JSON parse error: ${data.slice(0, 200)}`));
              }
            });
          },
        )
        .on('error', reject);
    });
  }

  /**
   * Órdenes algo activas para un símbolo.
   * Usada por MantisService para detectar si Binance cerró el TP/SL.
   */
  async getAlgoOrders(
    symbol: string,
  ): Promise<{ algoId: number; type: string; side: string; status: string }[]> {
    const data = await this.getAuth<{
      orders: { algoId: number; type: string; side: string; status: string }[];
    }>('/fapi/v1/openAlgoOrders', { symbol });
    return data.orders ?? [];
  }

  /**
   * Posiciones abiertas en Binance (positionAmt != 0).
   * Usado por el CapitalReconcilerService para sincronización automática.
   */
  async getOpenPositions(): Promise<
    {
      symbol: string;
      positionAmt: number;
      entryPrice: number;
      leverage: number;
      unrealizedProfit: number;
      positionSide: string;
    }[]
  > {
    const data = await this.getAuth<
      {
        symbol: string;
        positionAmt: string;
        entryPrice: string;
        leverage: string;
        unrealizedProfit: string;
        positionSide: string;
      }[]
    >('/fapi/v2/positionRisk', {});
    return data
      .filter((p) => Math.abs(parseFloat(p.positionAmt)) > 0)
      .map((p) => ({
        symbol: p.symbol,
        positionAmt: parseFloat(p.positionAmt),
        entryPrice: parseFloat(p.entryPrice),
        leverage: parseInt(p.leverage),
        unrealizedProfit: parseFloat(p.unrealizedProfit),
        positionSide: p.positionSide,
      }));
  }

  /**
   * Balance USDT disponible en la cuenta de futuros.
   * Usado por el CapitalReconcilerService.
   */
  /**
   * Calcula el PnL realizado de una posición cerrada consultando el historial de trades.
   * Suma realizedPnl de todos los trades del símbolo desde startTime.
   * Usado por el reconciler para registrar pérdidas/ganancias reales en capital-state.
   */
  async getRealizedPnl(symbol: string, startTime: number): Promise<number> {
    const trades = await this.getAuth<
      { realizedPnl: string; commission: string; time: number }[]
    >('/fapi/v1/userTrades', { symbol, startTime, limit: 100 });
    const pnl = trades.reduce((sum, t) => sum + parseFloat(t.realizedPnl), 0);
    const fees = trades.reduce((sum, t) => sum + parseFloat(t.commission), 0);
    return parseFloat((pnl - fees).toFixed(4));
  }

  /**
   * Resultado real de cierre: exitPrice (promedio ponderado), pnl bruto, fees y pnl neto.
   * Una sola llamada a /fapi/v1/userTrades. Devuelve null si no hay trades de cierre.
   * netPnl = grossPnl - fees (fees incluye entry + exit commission en USDT/USDC).
   */
  async getTradeResult(
    symbol: string,
    startTime: number,
  ): Promise<{
    exitPrice: number;
    grossPnl: number;
    fees: number;
    netPnl: number;
  } | null> {
    const trades = await this.getAuth<
      { price: string; qty: string; realizedPnl: string; commission: string }[]
    >('/fapi/v1/userTrades', { symbol, startTime, limit: 100 });

    const closing = trades.filter((t) => parseFloat(t.realizedPnl) !== 0);
    if (!closing.length) return null;

    const totalQty = closing.reduce((s, t) => s + parseFloat(t.qty), 0);
    const totalVal = closing.reduce(
      (s, t) => s + parseFloat(t.price) * parseFloat(t.qty),
      0,
    );
    const exitPrice = parseFloat((totalVal / totalQty).toFixed(8));
    const grossPnl = parseFloat(
      closing.reduce((s, t) => s + parseFloat(t.realizedPnl), 0).toFixed(4),
    );
    // Fees de todos los trades del período (entry + exit)
    const fees = parseFloat(
      trades.reduce((s, t) => s + parseFloat(t.commission), 0).toFixed(4),
    );
    const netPnl = parseFloat((grossPnl - fees).toFixed(4));

    return { exitPrice, grossPnl, fees, netPnl };
  }

  /** Precio promedio ponderado de los trades de cierre desde startTime. */
  async getLastClosePrice(symbol: string, startTime: number): Promise<number> {
    const trades = await this.getAuth<
      {
        price: string;
        qty: string;
        side: string;
        positionSide: string;
        realizedPnl: string;
      }[]
    >('/fapi/v1/userTrades', { symbol, startTime, limit: 100 });
    // Solo trades de cierre (realizedPnl != 0)
    const closing = trades.filter((t) => parseFloat(t.realizedPnl) !== 0);
    if (!closing.length) return 0;
    const totalQty = closing.reduce((s, t) => s + parseFloat(t.qty), 0);
    const totalVal = closing.reduce(
      (s, t) => s + parseFloat(t.price) * parseFloat(t.qty),
      0,
    );
    return parseFloat((totalVal / totalQty).toFixed(8));
  }

  async getUsdtBalance(): Promise<number> {
    const data = await this.getAuth<
      { asset: string; balance: string; availableBalance: string }[]
    >('/fapi/v2/balance', {});
    const usdt = data.find((b) => b.asset === 'USDT');
    // balance = wallet balance total (incluye margen locked en posiciones)
    // availableBalance = balance - margen locked → abrir una posición parece un retiro
    return usdt ? parseFloat(usdt.balance) : 0;
  }

  async getUsdcBalance(): Promise<number> {
    const data = await this.getAuth<
      { asset: string; balance: string; availableBalance: string }[]
    >('/fapi/v2/balance', {});
    const usdc = data.find((b) => b.asset === 'USDC');
    return usdc ? parseFloat(usdc.balance) : 0;
  }

  async execute(
    symbol: string,
    params: ExecuteParams,
  ): Promise<ExecutionResult> {
    const { side, capital, leverage, sl_pct, tp_pct } = params;

    // 1. Establecer leverage e isolated margin
    await this.post('/fapi/v1/leverage', { symbol, leverage }).catch(() => {
      // Ignora error si hay posición abierta (no se puede cambiar leverage)
    });
    await this.post('/fapi/v1/marginType', {
      symbol,
      marginType: 'ISOLATED',
    }).catch(() => {
      // Ignora error si ya está en ISOLATED
    });

    // 2. Calcular cantidad con precisión del símbolo (vía PriceService)
    const priceRaw = await this.getPrice(symbol);
    const qty = await this.price.calcQty(symbol, capital, leverage, priceRaw);

    // 3. Orden MARKET — Hedge Mode en producción, One-way en testnet
    const isTestnet = process.env.BINANCE_ENV === 'testnet';
    const orderSide = side === 'SHORT' ? 'SELL' : 'BUY';

    const orderParams: Record<string, string | number> = {
      symbol,
      side: orderSide,
      type: 'MARKET',
      quantity: qty,
    };
    if (!isTestnet)
      orderParams.positionSide = side === 'SHORT' ? 'SHORT' : 'LONG';

    let fill: FillResult;
    try {
      fill = await this.post<FillResult>('/fapi/v1/order', orderParams);
    } catch (e: unknown) {
      this.logTradeError(
        `MARKET_ENTRY ${symbol} ${side}`,
        (e as Error).message,
      );
      throw e;
    }

    // Pausa para que Binance propague la posición antes de colocar algo orders.
    // Sin esto el SL/TP llega antes de que la posición sea visible → HTML error del WAF.
    await this.sleep(1500);

    const entryPrice =
      parseFloat((fill as any).avgPrice) ||
      parseFloat(fill.price as unknown as string) ||
      priceRaw;
    this.logger.log(
      `MARKET fill: ${symbol} ${side} qty=${qty} price=${entryPrice}`,
    );

    if (entryPrice <= 0) {
      this.logTradeError(
        `MARKET_ENTRY ${symbol} ${side}`,
        `entryPrice inválido (${entryPrice}) — avgPrice=${(fill as any).avgPrice} price=${fill.price} priceRaw=${priceRaw}`,
      );
      throw new Error(
        `entryPrice inválido (${entryPrice}) — posición abierta en Binance, SL/TP NO colocados`,
      );
    }

    // 4. Calcular SL y TP con precisión correcta del símbolo
    const [slPrice, tpPrice] = await Promise.all([
      this.price.calcSL(symbol, entryPrice, sl_pct, side),
      this.price.calcTP(symbol, entryPrice, tp_pct, side),
    ]);

    // 5 & 6. SL + TP — Algo Order API (/fapi/v1/algoOrder, algoType: CONDITIONAL).
    // El endpoint clásico /fapi/v1/order devuelve -4120 en Hedge Mode producción.
    // Omitidos en testnet (One-way Mode, no hay positionSide).
    let slAlgoId = 0;
    let tpAlgoId = 0;
    const closeSide = side === 'SHORT' ? 'BUY' : 'SELL';
    const posSide = side === 'SHORT' ? 'SHORT' : 'LONG';

    if (isTestnet) {
      this.logger.warn(
        `TESTNET: SL/TP no disponibles — colocar manualmente @ SL=${slPrice} TP=${tpPrice}`,
      );
    } else {
      let slOrder: { algoId: number };
      try {
        slOrder = await this.postConditionalAlgoOrder(
          {
            symbol,
            side: closeSide,
            positionSide: posSide,
            type: 'STOP_MARKET',
            triggerPrice: slPrice,
            closePosition: 'true',
          },
          `SL ${symbol}`,
        );
      } catch (e: unknown) {
        this.logTradeError(`SL_ALGO ${symbol} ${side}`, (e as Error).message);
        throw e;
      }
      let tpOrder: { algoId: number };
      try {
        tpOrder = await this.postConditionalAlgoOrder(
          {
            symbol,
            side: closeSide,
            positionSide: posSide,
            type: 'TAKE_PROFIT_MARKET',
            triggerPrice: tpPrice,
            closePosition: 'true',
          },
          `TP ${symbol}`,
        );
      } catch (e: unknown) {
        this.logTradeError(`TP_ALGO ${symbol} ${side}`, (e as Error).message);
        throw e;
      }
      slAlgoId = slOrder.algoId;
      tpAlgoId = tpOrder.algoId;
      this.logger.log(
        `[algo] SL algoId=${slAlgoId} @ ${slPrice} | TP algoId=${tpAlgoId} @ ${tpPrice}`,
      );
    }

    this.logger.log(
      `SL id=${slAlgoId} @ ${slPrice} | TP id=${tpAlgoId} @ ${tpPrice}`,
    );

    return { fill, slAlgoId, tpAlgoId, slPrice, tpPrice };
  }

  async getTickSize(symbol: string): Promise<number> {
    const data = await new Promise<{
      symbols: {
        symbol: string;
        filters: { filterType: string; tickSize: string }[];
      }[];
    }>((resolve, reject) => {
      https
        .get(`${BASE_FAPI}/fapi/v1/exchangeInfo`, (res) => {
          let d = '';
          res.on('data', (c) => (d += c));
          res.on('end', () => resolve(JSON.parse(d)));
        })
        .on('error', reject);
    });
    const sym = data.symbols.find((s) => s.symbol === symbol);
    const pf = sym?.filters.find((f) => f.filterType === 'PRICE_FILTER');
    return pf ? parseFloat(pf.tickSize) : 0.01;
  }

  private async getBookTicker(
    symbol: string,
  ): Promise<{ bidPrice: number; askPrice: number }> {
    const data = await new Promise<{ bidPrice: string; askPrice: string }>(
      (resolve, reject) => {
        https
          .get(
            `${BASE_FAPI}/fapi/v1/ticker/bookTicker?symbol=${symbol}`,
            (res) => {
              let d = '';
              res.on('data', (c) => (d += c));
              res.on('end', () => resolve(JSON.parse(d)));
            },
          )
          .on('error', reject);
      },
    );
    return {
      bidPrice: parseFloat(data.bidPrice),
      askPrice: parseFloat(data.askPrice),
    };
  }

  private getOrderStatus(
    symbol: string,
    orderId: number,
  ): Promise<{
    status: string;
    avgPrice: string;
    price: string;
    qty: number;
    orderId: number;
    side: string;
  }> {
    const apiKey = process.env.BINANCE_API_KEY ?? '';
    const query = this.sign({ symbol, orderId, timestamp: Date.now() });
    return new Promise((resolve, reject) => {
      https
        .get(
          {
            hostname: new URL(BASE_FAPI).hostname,
            path: `/fapi/v1/order?${query}`,
            headers: { 'X-MBX-APIKEY': apiKey },
          },
          (res) => {
            let d = '';
            res.on('data', (c) => (d += c));
            res.on('end', () => {
              try {
                const parsed = JSON.parse(d);
                if (parsed.code && parsed.code < 0)
                  reject(
                    new Error(`Binance error ${parsed.code}: ${parsed.msg}`),
                  );
                else
                  resolve({
                    ...parsed,
                    qty:
                      parseFloat(parsed.executedQty ?? parsed.origQty ?? '0') ||
                      0,
                  });
              } catch {
                reject(new Error(`JSON parse error: ${d.slice(0, 200)}`));
              }
            });
          },
        )
        .on('error', reject);
    });
  }

  /**
   * Entrada LIMIT (maker) para Colibrí.
   * Coloca GTC 3 ticks mejor que el mercado → espera fill máx 15s → cancela si no llena.
   * Fee maker 0.02% vs taker 0.04%. Si no llena lanza error para que el caller libere el lock.
   */
  async executeLimitEntry(
    symbol: string,
    params: ExecuteParams,
  ): Promise<ExecutionResult> {
    const { side, capital, leverage, sl_pct, tp_pct } = params;

    await this.post('/fapi/v1/leverage', { symbol, leverage }).catch(() => {});
    await this.post('/fapi/v1/marginType', {
      symbol,
      marginType: 'ISOLATED',
    }).catch(() => {});

    // SHORT usa ask exacto → fill inmediato al confirmar RSI
    // LONG usa bid + 1 tick → queda como mejor bid
    // Si no llena en 15s → 1 retry con precio fresco (sin resetear el lock en colibri)
    type FillStatus = {
      status: string;
      avgPrice: string;
      price: string;
      qty: number;
      orderId: number;
      side: string;
    };

    const isTestnet = process.env.BINANCE_ENV === 'testnet';
    const orderSide = side === 'SHORT' ? 'SELL' : 'BUY';

    const tryPlace = async (aggressionPct = 0): Promise<FillStatus | null> => {
      const book = await this.getBookTicker(symbol);
      const priceRef = side === 'SHORT' ? book.askPrice : book.bidPrice;
      const [limitPrice, qty] = await Promise.all([
        this.price.calcLimitEntry(
          symbol,
          book.bidPrice,
          book.askPrice,
          side,
          aggressionPct,
        ),
        this.price.calcQty(symbol, capital, leverage, priceRef),
      ]);

      const orderParams: Record<string, string | number> = {
        symbol,
        side: orderSide,
        type: 'LIMIT',
        timeInForce: 'GTC',
        quantity: qty,
        price: limitPrice,
      };
      if (!isTestnet)
        orderParams.positionSide = side === 'SHORT' ? 'SHORT' : 'LONG';

      let orderResponse: Record<string, unknown>;
      try {
        orderResponse = await this.post<Record<string, unknown>>(
          '/fapi/v1/order',
          orderParams,
        );
      } catch (e: unknown) {
        this.logTradeError(
          `LIMIT_ENTRY ${symbol} ${side}`,
          (e as Error).message,
        );
        throw e;
      }

      const orderId = orderResponse.orderId as number;
      this.logger.log(
        `LIMIT placed: ${symbol} ${side} qty=${qty} price=${limitPrice} orderId=${orderId}`,
      );

      if ((orderResponse.status as string) === 'FILLED') {
        return {
          ...(orderResponse as unknown as FillStatus),
          qty:
            parseFloat(
              (orderResponse.executedQty as string) ??
                (orderResponse.origQty as string) ??
                '0',
            ) || 0,
        };
      }

      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        await this.sleep(3000);
        const s = await this.getOrderStatus(symbol, orderId).catch(() => null);
        if (s?.status === 'FILLED') return s;
      }

      await this.deleteOrder(symbol, orderId).catch(() => {});
      this.logger.warn(
        `LIMIT_NO_FILL ${symbol} ${side} @ ${limitPrice} — cancelada`,
      );
      return null;
    };

    let fillStatus = await tryPlace(0.05);

    // Retry con precio más agresivo — si el mercado se movió, entrar con 0.1% adentro del spread
    if (!fillStatus) {
      this.logger.warn(
        `LIMIT_NO_FILL retry ${symbol} ${side} — reintento agresivo 0.1%`,
      );
      fillStatus = await tryPlace(0.1);
    }

    if (!fillStatus) {
      const msg = `LIMIT_NO_FILL ${symbol} ${side} — sin fill tras 2 intentos`;
      this.logger.warn(msg);
      throw new Error(msg);
    }

    const entryPrice =
      parseFloat(fillStatus.avgPrice) || parseFloat(fillStatus.price) || 0;

    this.logger.log(
      `LIMIT filled: ${symbol} ${side} qty=${fillStatus.qty} price=${entryPrice}`,
    );

    if (entryPrice <= 0) {
      throw new Error(`entryPrice inválido (${entryPrice}) tras LIMIT fill`);
    }

    // Pausa para propagación en Binance antes de colocar algo orders
    await this.sleep(1500);

    const [slPrice, tpPrice] = await Promise.all([
      this.price.calcSL(symbol, entryPrice, sl_pct, side),
      this.price.calcTP(symbol, entryPrice, tp_pct, side),
    ]);

    let slAlgoId = 0;
    let tpAlgoId = 0;
    const closeSide = side === 'SHORT' ? 'BUY' : 'SELL';
    const posSide = side === 'SHORT' ? 'SHORT' : 'LONG';

    if (isTestnet) {
      this.logger.warn(
        `TESTNET: SL/TP no disponibles — colocar manualmente @ SL=${slPrice} TP=${tpPrice}`,
      );
    } else {
      let slOrder: { algoId: number };
      try {
        slOrder = await this.postConditionalAlgoOrder(
          {
            symbol,
            side: closeSide,
            positionSide: posSide,
            type: 'STOP_MARKET',
            triggerPrice: slPrice,
            closePosition: 'true',
          },
          `SL ${symbol}`,
        );
      } catch (e: unknown) {
        this.logTradeError(`SL_ALGO ${symbol} ${side}`, (e as Error).message);
        throw e;
      }
      let tpOrder: { algoId: number };
      try {
        tpOrder = await this.postConditionalAlgoOrder(
          {
            symbol,
            side: closeSide,
            positionSide: posSide,
            type: 'TAKE_PROFIT_MARKET',
            triggerPrice: tpPrice,
            closePosition: 'true',
          },
          `TP ${symbol}`,
        );
      } catch (e: unknown) {
        this.logTradeError(`TP_ALGO ${symbol} ${side}`, (e as Error).message);
        throw e;
      }
      slAlgoId = slOrder.algoId;
      tpAlgoId = tpOrder.algoId;
      this.logger.log(
        `[algo] SL algoId=${slAlgoId} @ ${slPrice} | TP algoId=${tpAlgoId} @ ${tpPrice}`,
      );
    }

    const fill: FillResult = {
      orderId: fillStatus.orderId,
      symbol,
      side: orderSide,
      price: entryPrice,
      qty: fillStatus.qty,
      status: 'FILLED',
    };

    return { fill, slAlgoId, tpAlgoId, slPrice, tpPrice };
  }

  private async getStepSize(symbol: string): Promise<number> {
    const data = await new Promise<{
      symbols: {
        symbol: string;
        filters: { filterType: string; stepSize: string }[];
      }[];
    }>((resolve, reject) => {
      https
        .get(`${BASE_FAPI}/fapi/v1/exchangeInfo`, (res) => {
          let d = '';
          res.on('data', (c) => (d += c));
          res.on('end', () => resolve(JSON.parse(d)));
        })
        .on('error', reject);
    });
    const sym = data.symbols.find((s) => s.symbol === symbol);
    const lotFilter = sym?.filters.find((f) => f.filterType === 'LOT_SIZE');
    return lotFilter ? parseFloat(lotFilter.stepSize) : 1;
  }

  private async getPrice(symbol: string): Promise<number> {
    const data = await new Promise<{ price: string }>((resolve, reject) => {
      https
        .get(`${BASE_FAPI}/fapi/v1/ticker/price?symbol=${symbol}`, (res) => {
          let d = '';
          res.on('data', (c) => (d += c));
          res.on('end', () => resolve(JSON.parse(d)));
        })
        .on('error', reject);
    });
    return parseFloat(data.price);
  }

  async cancelAlgoOrder(symbol: string, algoId: number): Promise<void> {
    if (!algoId) return;
    // Intentar primero cancel clásico (orderId de STOP_MARKET/TAKE_PROFIT_MARKET).
    // Si falla (orden es algo real), intentar endpoint algo. Uno de los dos funciona.
    try {
      await this.deleteOrder(symbol, algoId);
      return;
    } catch {
      // No era un orderId clásico — intentar como algoId
    }
    await this.post<{ algoId: number }>('/fapi/v1/algo/futures/order', {
      symbol,
      algoId,
    }).catch((e: Error) => {
      this.logger.warn(`cancelOrder ${algoId}: ${e.message}`);
      this.logTradeError(
        `CANCEL ${symbol} orderId/algoId=${algoId}`,
        e.message,
      );
    });
  }

  async closeMarket(
    symbol: string,
    side: 'SHORT' | 'LONG',
    qty: number,
  ): Promise<number> {
    const isTestnet = process.env.BINANCE_ENV === 'testnet';
    const closeSide = side === 'SHORT' ? 'BUY' : 'SELL';
    const params: Record<string, string | number> = {
      symbol,
      side: closeSide,
      type: 'MARKET',
      quantity: qty,
    };
    if (isTestnet) {
      params.reduceOnly = 'true'; // One-way mode en testnet
    } else {
      params.positionSide = side === 'SHORT' ? 'SHORT' : 'LONG'; // Hedge mode en producción — reduceOnly es inválido
    }
    let fill: FillResult;
    try {
      fill = await this.post<FillResult>('/fapi/v1/order', params);
    } catch (e: unknown) {
      this.logTradeError(
        `CLOSE_MARKET ${symbol} ${side}`,
        (e as Error).message,
      );
      throw e;
    }
    return (fill as any).avgPrice
      ? parseFloat((fill as any).avgPrice)
      : parseFloat(fill.price as unknown as string);
  }

  // ─── Métodos para Mantis (entry + SL/TP con precios absolutos) ─────────────

  /**
   * Entrada MARKET sin SL/TP. Devuelve fill, qty calculada y precio de entrada.
   * Usar cuando el SL/TP se va a colocar con precios absolutos (Mantis).
   */
  async executeMarketOnly(
    symbol: string,
    side: 'SHORT' | 'LONG',
    capital: number,
    leverage: number,
  ): Promise<{ fill: FillResult; qty: number; entryPrice: number }> {
    await this.post('/fapi/v1/leverage', { symbol, leverage }).catch(() => {});
    await this.post('/fapi/v1/marginType', {
      symbol,
      marginType: 'ISOLATED',
    }).catch(() => {});

    const [priceRaw, stepSize] = await Promise.all([
      this.getPrice(symbol),
      this.getStepSize(symbol),
    ]);
    const rawQty = (capital * leverage) / priceRaw;
    const qty = parseFloat(
      (Math.floor(rawQty / stepSize) * stepSize)
        .toFixed(8)
        .replace(/\.?0+$/, ''),
    );

    const isTestnet = process.env.BINANCE_ENV === 'testnet';
    const orderSide = side === 'SHORT' ? 'SELL' : 'BUY';
    const orderParams: Record<string, string | number> = {
      symbol,
      side: orderSide,
      type: 'MARKET',
      quantity: qty,
    };
    if (!isTestnet) orderParams.positionSide = side;

    let fill: FillResult;
    try {
      fill = await this.post<FillResult>('/fapi/v1/order', orderParams);
    } catch (e: unknown) {
      this.logTradeError(
        `MARKET_ENTRY ${symbol} ${side}`,
        (e as Error).message,
      );
      throw e;
    }

    const entryPrice = (fill as any).avgPrice
      ? parseFloat((fill as any).avgPrice)
      : parseFloat(fill.price as unknown as string) || priceRaw;

    this.logger.log(
      `MARKET fill: ${symbol} ${side} qty=${qty} price=${entryPrice}`,
    );
    return { fill, qty, entryPrice };
  }

  /**
   * SL con precio absoluto via Algo Order API (STOP_MARKET, algoType: CONDITIONAL).
   * Usado por Halcón y Mantis. Retorna algoId.
   */
  async placeAlgoSL(
    symbol: string,
    side: 'SHORT' | 'LONG',
    qty: number,
    slAbsPrice: number,
    useQty = false, // true cuando ya hay closePosition=true ocupado (p.ej. TP activo en Hedge Mode)
  ): Promise<number> {
    const isTestnet = process.env.BINANCE_ENV === 'testnet';
    if (isTestnet) {
      this.logger.warn(
        `TESTNET: SL estructural omitido — colocar manualmente @ ${slAbsPrice}`,
      );
      return 0;
    }
    const closeSide = side === 'SHORT' ? 'BUY' : 'SELL';
    let slOrder: { algoId: number };
    try {
      slOrder = await this.postConditionalAlgoOrder(
        useQty
          ? {
              symbol,
              side: closeSide,
              positionSide: side,
              type: 'STOP_MARKET',
              triggerPrice: slAbsPrice,
              quantity: qty,
            }
          : {
              symbol,
              side: closeSide,
              positionSide: side,
              type: 'STOP_MARKET',
              triggerPrice: slAbsPrice,
              closePosition: 'true',
            },
        `SL-ABS ${symbol}`,
      );
    } catch (e: unknown) {
      this.logTradeError(`SL_ALGO_ABS ${symbol} ${side}`, (e as Error).message);
      throw e;
    }
    this.logger.log(
      `[algo] SL estructural: algoId=${slOrder.algoId} @ ${slAbsPrice}`,
    );
    return slOrder.algoId;
  }

  /**
   * TP con precio absoluto via Algo Order API (TAKE_PROFIT_MARKET, algoType: CONDITIONAL).
   * Usado por Halcón y Mantis. Retorna algoId.
   */
  async placeAlgoTP(
    symbol: string,
    side: 'SHORT' | 'LONG',
    qty: number,
    tpAbsPrice: number,
  ): Promise<number> {
    const isTestnet = process.env.BINANCE_ENV === 'testnet';
    if (isTestnet) {
      this.logger.warn(
        `TESTNET: TP omitido — colocar manualmente @ ${tpAbsPrice}`,
      );
      return 0;
    }
    const closeSide = side === 'SHORT' ? 'BUY' : 'SELL';
    let tpOrder: { algoId: number };
    try {
      tpOrder = await this.postConditionalAlgoOrder(
        {
          symbol,
          side: closeSide,
          positionSide: side,
          type: 'TAKE_PROFIT_MARKET',
          triggerPrice: tpAbsPrice,
          closePosition: 'true',
        },
        `TP-ABS ${symbol}`,
      );
    } catch (e: unknown) {
      this.logTradeError(`TP_ALGO_ABS ${symbol} ${side}`, (e as Error).message);
      throw e;
    }
    this.logger.log(`[algo] TP: algoId=${tpOrder.algoId} @ ${tpAbsPrice}`);
    return tpOrder.algoId;
  }

  /**
   * Trailing Stop via Algo Order API.
   * activationPrice es opcional — si se omite, Binance activa desde el precio actual.
   * Devuelve algoId (0 en testnet).
   */
  async placeAlgoTS(
    symbol: string,
    side: 'SHORT' | 'LONG',
    qty: number,
    callbackRate: number,
    activationPrice?: number,
    useQty = false,
  ): Promise<number> {
    const isTestnet = process.env.BINANCE_ENV === 'testnet';
    if (isTestnet) {
      this.logger.warn(
        `TESTNET: TS omitido — callback=${callbackRate}% activationPrice=${activationPrice ?? 'market'}`,
      );
      return 0;
    }
    const closeSide = side === 'SHORT' ? 'BUY' : 'SELL';
    const params: Record<string, string | number> = {
      algoType: 'CONDITIONAL',
      symbol,
      side: closeSide,
      positionSide: side,
      type: 'TRAILING_STOP_MARKET',
      triggerPrice: activationPrice ?? 0,
      quantity: qty,
      callbackRate,
      workingType: 'MARK_PRICE',
      // useQty=true cuando hay TP activo con closePosition=true — Hedge Mode solo admite uno por dirección
      ...(useQty ? {} : { closePosition: 'true' }),
    };
    // triggerPrice=0 no es válido — omitirlo deja que Binance active desde precio actual
    if (!activationPrice) delete params.triggerPrice;

    const delays = [5000, 15000, 30000];
    let lastErr: Error = new Error('unknown');
    let result: { algoId: number } | undefined;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        result = await this.post<{ algoId: number }>(
          '/fapi/v1/algoOrder',
          params,
        );
        break;
      } catch (e: unknown) {
        lastErr = e as Error;
        const isHtml = lastErr.message.startsWith('JSON parse error:');
        if (!isHtml || attempt === delays.length) break;
        const wait = delays[attempt] ?? 30000;
        this.logger.warn(
          `TS_ALGO WAF ${symbol} attempt ${attempt + 1} — reintentando en ${wait / 1000}s`,
        );
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    if (!result) {
      this.logTradeError(
        `TS_ALGO ${symbol} ${side} callback=${callbackRate}%`,
        lastErr.message,
      );
      throw lastErr;
    }
    if (!result.algoId) {
      throw new Error(
        `Binance TS sin algoId — respuesta: ${JSON.stringify(result)}`,
      );
    }
    this.logger.log(
      `TS placed: ${symbol} ${side} callback=${callbackRate}% activationPrice=${activationPrice ?? 'market'} algoId=${result.algoId}`,
    );
    return result.algoId;
  }

  /**
   * Cancela todos los trailing stops activos para un símbolo.
   * Usado por ColibriGuardService al escalar el cascade (TS2 → TS3).
   */
  async cancelAllTrailingStops(symbol: string): Promise<void> {
    const orders = await this.getAlgoOrders(symbol);
    const tsOrders = orders.filter((o) => {
      const t = (o as Record<string, unknown>).orderType ?? o.type ?? '';
      return (
        t === 'TRAILING_STOP_MARKET' ||
        t === 'TRAILING_STOP' ||
        String(t).includes('TRAILING')
      );
    });
    for (const o of tsOrders) {
      await this.cancelAlgoOrder(symbol, o.algoId);
    }
    if (tsOrders.length > 0) {
      this.logger.log(
        `cancelAllTrailingStops: ${symbol} — cancelados ${tsOrders.length} TS`,
      );
    }
  }

  /**
   * Precio del último fill para un símbolo (cierre de posición).
   * Retorna null si no hay trades recientes o la consulta falla.
   */
  async getLastFillPrice(symbol: string): Promise<number | null> {
    try {
      const trades = await this.getAuth<
        { price: string; qty: string; time: number }[]
      >('/fapi/v1/userTrades', { symbol, limit: 5 });
      if (!trades || trades.length === 0) return null;
      // El trade más reciente tiene el fill price del cierre
      const last = trades.reduce((a, b) => (a.time > b.time ? a : b));
      return parseFloat(last.price);
    } catch {
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────

  launchMonitor(
    signalId: string,
    symbol: string,
    params: ExecuteParams,
    result: ExecutionResult,
  ): void {
    const { side, monitor_params } = params;
    const monitorPath = path.resolve(
      __dirname,
      '../../../../scripts/monitor/monitor-v2.cjs',
    );

    if (!fs.existsSync(monitorPath)) {
      this.logger.warn(
        'monitor-v2.cjs no encontrado — seguimiento manual requerido',
      );
      return;
    }

    const args = [
      monitorPath,
      `--symbol=${symbol}`,
      `--side=${side}`,
      `--entry=${result.fill.price || result.slPrice}`,
      `--sl=${result.slPrice}`,
      `--tp=${result.tpPrice}`,
      `--ob-high=${monitor_params.ob_high ?? ''}`,
      `--ob-low=${monitor_params.ob_low ?? ''}`,
      `--choch=${monitor_params.choch_level ?? ''}`,
      `--rsi-entry=${monitor_params.rsi_entry}`,
      `--signal-id=${signalId}`,
    ];

    const child = spawn('node', args, { detached: true, stdio: 'ignore' });
    child.unref();

    process.stdout.write(
      `[INFO:MONITOR_LAUNCHED] ${signalId} — monitor-v2.cjs PID=${child.pid}\n`,
    );
  }
}
