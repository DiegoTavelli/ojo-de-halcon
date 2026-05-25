import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  Logger,
  Param,
  Post,
} from '@nestjs/common';
import * as https from 'https';
import * as path from 'path';
import * as fs from 'fs';
import { ExecutorService } from '../executor/executor.service';
import { AlertService } from '../alert/alert.service';

// Mismo patrón de carga de .env que FetcherService / ExecutorService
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

function fetchJson<T>(urlPath: string): Promise<T> {
  return new Promise((resolve, reject) => {
    https
      .get(`${BASE_FAPI}${urlPath}`, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (parsed.code && parsed.code < 0) {
              reject(new Error(`Binance ${parsed.code}: ${parsed.msg}`));
            } else {
              resolve(parsed);
            }
          } catch {
            reject(new Error(`JSON parse error: ${data.slice(0, 200)}`));
          }
        });
      })
      .on('error', reject);
  });
}

export interface PlaceAlgoOrderDto {
  symbol: string;
  side: 'SHORT' | 'LONG';
  qty: number;
  price: number;
  type: 'SL' | 'TP' | 'TS';
  /** Solo para TS: callback en % (ej: 6) */
  callbackRate?: number;
  /** Solo para TS: precio de activación */
  activationPrice?: number;
}

export interface CancelAlgoOrderDto {
  symbol: string;
  algoId: number;
}

@Controller('binance')
export class BinanceGatewayController {
  private readonly logger = new Logger(BinanceGatewayController.name);

  constructor(
    private readonly executor: ExecutorService,
    private readonly alert: AlertService,
  ) {}

  /**
   * GET /binance/mark-price/:symbol
   * Devuelve el mark price y funding actual de un símbolo.
   * Reemplaza la llamada directa a /fapi/v1/premiumIndex en colibri-guard.
   */
  @Get('mark-price/:symbol')
  async getMarkPrice(@Param('symbol') symbol: string) {
    try {
      const data = await fetchJson<{
        markPrice: string;
        lastFundingRate: string;
        nextFundingTime: number;
      }>(`/fapi/v1/premiumIndex?symbol=${symbol}`);

      return {
        symbol,
        markPrice: parseFloat(data.markPrice),
        fundingRate: parseFloat(data.lastFundingRate) * 100,
        nextFundingTime: data.nextFundingTime,
      };
    } catch (e: unknown) {
      this.alert.emit('GATEWAY_ERROR', {
        endpoint: 'mark-price',
        symbol,
        error: (e as Error).message,
      });
      throw new HttpException(
        `mark-price failed: ${(e as Error).message}`,
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  /**
   * GET /binance/position/:symbol
   * Posición abierta en ese símbolo (positionAmt != 0).
   * Reemplaza la llamada directa a /fapi/v2/positionRisk en colibri-guard.
   */
  @Get('position/:symbol')
  async getPosition(@Param('symbol') symbol: string) {
    try {
      const positions = await this.executor.getOpenPositions();
      const pos = positions.find((p) => p.symbol === symbol);
      return pos ?? null;
    } catch (e: unknown) {
      this.alert.emit('GATEWAY_ERROR', {
        endpoint: 'position',
        symbol,
        error: (e as Error).message,
      });
      throw new HttpException(
        `position failed: ${(e as Error).message}`,
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  /**
   * GET /binance/algo-orders/:symbol
   * Órdenes condicionales activas (SL/TP/TS) de un símbolo.
   * Reemplaza la llamada directa a /fapi/v1/algo/openOrders en colibri-guard.
   */
  @Get('algo-orders/:symbol')
  async getAlgoOrders(@Param('symbol') symbol: string) {
    try {
      const orders = await this.executor.getAlgoOrders(symbol);
      return { symbol, orders };
    } catch (e: unknown) {
      this.alert.emit('GATEWAY_ERROR', {
        endpoint: 'algo-orders',
        symbol,
        error: (e as Error).message,
      });
      throw new HttpException(
        `algo-orders failed: ${(e as Error).message}`,
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  /**
   * POST /binance/algo-order
   * Coloca SL, TP o Trailing Stop via Algo Order API.
   * Valida que la respuesta contenga algoId — si no, lanza error (nunca silencioso).
   *
   * Body: PlaceAlgoOrderDto
   */
  @Post('algo-order')
  async placeAlgoOrder(@Body() dto: PlaceAlgoOrderDto) {
    const { symbol, side, qty, price, type, callbackRate, activationPrice } =
      dto;
    try {
      let algoId: number;

      if (type === 'SL') {
        algoId = await this.executor.placeAlgoSL(symbol, side, qty, price);
      } else if (type === 'TP') {
        algoId = await this.executor.placeAlgoTP(symbol, side, qty, price);
      } else if (type === 'TS') {
        if (!callbackRate) {
          throw new Error('callbackRate requerido para TS');
        }
        algoId = await this.placeTrailingStop(
          symbol,
          side,
          qty,
          callbackRate,
          activationPrice,
        );
      } else {
        throw new Error(`type inválido: ${type}`);
      }

      if (!algoId) {
        // Testnet devuelve 0 — no es error
        if (process.env.BINANCE_ENV === 'testnet') {
          return { algoId: 0, testnet: true };
        }
        throw new Error(
          `Binance no devolvió algoId para ${type} ${symbol} — orden no colocada`,
        );
      }

      this.logger.log(`algo-order placed: ${type} ${symbol} algoId=${algoId}`);
      return { algoId, symbol, type };
    } catch (e: unknown) {
      const msg = (e as Error).message;
      this.alert.emit('GATEWAY_ERROR', {
        endpoint: 'algo-order',
        type,
        symbol,
        error: msg,
      });
      this.executor.logTradeError(`GATEWAY_ALGO_${type} ${symbol}`, msg);
      throw new HttpException(
        `algo-order ${type} failed: ${msg}`,
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  /**
   * DELETE /binance/algo-order
   * Cancela una orden condicional por algoId.
   * Body: CancelAlgoOrderDto
   */
  @Delete('algo-order')
  async cancelAlgoOrder(@Body() dto: CancelAlgoOrderDto) {
    const { symbol, algoId } = dto;
    try {
      await this.executor.cancelAlgoOrder(symbol, algoId);
      this.logger.log(`algo-order cancelled: ${symbol} algoId=${algoId}`);
      return { cancelled: true, symbol, algoId };
    } catch (e: unknown) {
      const msg = (e as Error).message;
      this.alert.emit('GATEWAY_ERROR', {
        endpoint: 'cancel-algo-order',
        symbol,
        algoId,
        error: msg,
      });
      throw new HttpException(
        `cancel-algo-order failed: ${msg}`,
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  private async placeTrailingStop(
    symbol: string,
    side: 'SHORT' | 'LONG',
    qty: number,
    callbackRate: number,
    activationPrice?: number,
  ): Promise<number> {
    if (process.env.BINANCE_ENV === 'testnet') {
      this.logger.warn(`TESTNET: TS omitido — colocar manualmente`);
      return 0;
    }

    const closeSide = side === 'SHORT' ? 'BUY' : 'SELL';
    const params: Record<string, string | number> = {
      symbol,
      side: closeSide,
      positionSide: side,
      quantity: qty,
      callbackRate,
      triggerType: 'MARK_PRICE',
      closePosition: 'true',
    };
    if (activationPrice) {
      params.activationPrice = activationPrice;
    }

    const result = await this.executor['post']<{ algoId: number }>(
      '/fapi/v1/algo/futures/newOrderTrailingStop',
      params,
    );

    if (!result.algoId) {
      throw new Error(
        `Binance TS sin algoId — respuesta: ${JSON.stringify(result)}`,
      );
    }

    this.logger.log(
      `TS placed: ${symbol} ${side} callback=${callbackRate}% algoId=${result.algoId}`,
    );
    return result.algoId;
  }
}
