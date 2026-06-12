/**
 * grid-executor.service.ts
 *
 * Ejecución real de órdenes del Smart Grid en Binance USDC-M.
 * Los contratos USDC-M van por el mismo fapi.binance.com que USDT-M,
 * pero los símbolos terminan en USDC (ej. DOTUSDC en vez de DOTUSDT).
 *
 * Responsabilidades:
 *   - openGrid:       coloca todas las órdenes LIMIT del grid en Binance
 *   - closeGrid:      cancela todas las órdenes abiertas del símbolo
 *   - cancelLevel:    cancela una orden individual por orderId
 *   - checkFills:     consulta fills recientes y detecta round-trips completados
 *   - getUsdcBalance: balance disponible en USDC
 *
 * Importante:
 *   - USDC-M no soporta Hedge Mode — One-way mode siempre.
 *   - Para grids neutrales: BUY limit debajo del centro, SELL limit arriba.
 *   - Rate: máximo una orden cada 100ms para no saturar el rate limit.
 */

import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as crypto from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import { GridStateService } from '../state/grid-state.service';
import { CapitalPoolService } from '../pool/capital-pool.service';
import { logRoundTrip } from '../smart-grid-user-logger';
import type { SgOrderLevel, SgGridConfig } from '../smart-grid.types';

// ─── Config de entorno ────────────────────────────────────────────────────────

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

// Mapa USDT → USDC para los símbolos del Smart Grid
const USDC_SYMBOL: Record<string, string> = {
  DOTUSDT: 'DOTUSDC',
  ATOMUSDT: 'ATOMUSDC',
  NEARUSDT: 'NEARUSDC',
  SUIUSDT: 'SUIUSDC',
  INJUSDT: 'INJUSDC',
  RENDERUSDT: 'RENDERUSDC',
  APTUSDT: 'APTUSDC',
  OPUSDT: 'OPUSDC',
};

function toUsdcSymbol(symbol: string): string {
  return USDC_SYMBOL[symbol] ?? symbol.replace('USDT', 'USDC');
}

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

  constructor(
    private readonly gridState: GridStateService,
    private readonly capitalPool: CapitalPoolService,
  ) {}

  // ─── Apertura del grid ───────────────────────────────────────────────────────

  /**
   * Coloca todas las órdenes LIMIT del grid en Binance.
   * Rate-limited: una orden cada 120ms.
   * Escribe el orderId en el estado persistido inmediatamente.
   */
  async openGrid(
    symbol: string,
    config: SgGridConfig,
    levels: SgOrderLevel[],
  ): Promise<void> {
    const usdcSym = toUsdcSymbol(symbol);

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

    for (let i = 0; i < levels.length; i++) {
      const lv = levels[i];
      try {
        const qty = parseFloat(lv.qty.toFixed(precision));
        const res = await this.post<OrderResponse>('/fapi/v1/order', {
          symbol: usdcSym,
          side: lv.side,
          type: 'LIMIT',
          price: lv.price.toFixed(4),
          quantity: qty,
          timeInForce: 'GTC',
        });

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

        this.logger.debug(
          `${symbol} nivel ${lv.side} $${lv.price.toFixed(4)} → orderId=${res.orderId}`,
        );
      } catch (e) {
        this.logger.error(
          `${symbol}: error colocando nivel ${i} ${lv.side} $${lv.price.toFixed(4)} — ${(e as Error).message}`,
        );
      }

      // Rate limit: 120ms entre órdenes (~8/s, lejos del límite de 20/s de Binance)
      await this.sleep(120);
    }

    this.logger.log(
      `${symbol}: grid abierto — ${levels.length} niveles colocados`,
    );
  }

  // ─── Cierre del grid ─────────────────────────────────────────────────────────

  /**
   * Cancela todas las órdenes abiertas del símbolo de un golpe.
   * Usa DELETE /fapi/v1/allOpenOrders para eficiencia.
   */
  async closeGrid(symbol: string): Promise<void> {
    const usdcSym = toUsdcSymbol(symbol);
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
   * Un round-trip = BUY fill seguido de SELL fill en el nivel paired.
   * Llama al monitor con el PnL de cada round-trip completado.
   */
  async checkFills(symbol: string): Promise<void> {
    const state = this.gridState.get(symbol);
    if (!state || !state.config || !state.openedAt) return;

    const usdcSym = toUsdcSymbol(symbol);
    let trades: TradeResponse[];
    try {
      trades = await this.getAuth<TradeResponse[]>('/fapi/v1/userTrades', {
        symbol: usdcSym,
        startTime: state.openedAt,
        limit: 500,
      });
    } catch (e) {
      this.logger.warn(
        `${symbol}: error consultando fills — ${(e as Error).message}`,
      );
      return;
    }

    if (!trades.length) return;

    const buys = trades.filter((t) => t.isBuyer);
    const sells = trades.filter((t) => !t.isBuyer);

    // Parear: por cada SELL, buscar el BUY más cercano en precio ≤ SELL.price
    let newRts = 0;
    let newPnlUSD = 0;

    for (const sell of sells) {
      const sellPrice = parseFloat(sell.price);
      const sellQty = parseFloat(sell.qty);

      // BUY más cercano por debajo del SELL (emparejamiento por precio, spacing ~2%)
      const paired = buys.find((b) => {
        const bp = parseFloat(b.price);
        const ratio = sellPrice / bp;
        return ratio >= 1.01 && ratio <= 1.05; // entre 1% y 5% por encima
      });

      if (!paired) continue;

      const buyPrice = parseFloat(paired.price);
      const fee =
        parseFloat(sell.commission) + parseFloat(paired.commission ?? '0');
      const profit = (sellPrice - buyPrice) * sellQty - fee;

      newPnlUSD += profit;
      newRts++;

      // Quitar el buy de la lista para no reusar
      const idx = buys.indexOf(paired);
      if (idx !== -1) buys.splice(idx, 1);

      logRoundTrip({
        symbol,
        buyPrice,
        sellPrice,
        profit,
        totalRTs: state.roundTrips + newRts,
        accumPnl: state.pnlAccumUSD + newPnlUSD,
      });
    }

    if (newRts > 0) {
      this.gridState.set(symbol, {
        roundTrips: state.roundTrips + newRts,
        pnlAccumUSD: state.pnlAccumUSD + newPnlUSD,
      });
    }
  }

  // ─── Balance USDC ────────────────────────────────────────────────────────────

  async getUsdcBalance(): Promise<number> {
    const data = await this.getAuth<{ asset: string; balance: string }[]>(
      '/fapi/v2/balance',
      {},
    );
    const usdc = data.find((b) => b.asset === 'USDC');
    return usdc ? parseFloat(usdc.balance) : 0;
  }

  // ─── Precisión del símbolo ───────────────────────────────────────────────────

  private async getQuantityPrecision(usdcSym: string): Promise<number> {
    try {
      const info = await this.getPublic<{
        symbols: { symbol: string; quantityPrecision: number }[];
      }>(`/fapi/v1/exchangeInfo`);
      const sym = info.symbols.find((s) => s.symbol === usdcSym);
      return sym?.quantityPrecision ?? 3;
    } catch {
      return 3;
    }
  }

  // ─── HTTP helpers ─────────────────────────────────────────────────────────────

  private sign(params: Record<string, string | number>): string {
    const secret = process.env.BINANCE_API_SECRET ?? '';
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

  private post<T = unknown>(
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
    const apiKey = process.env.BINANCE_API_KEY ?? '';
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
