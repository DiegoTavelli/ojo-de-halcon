import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as crypto from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import { spawn } from 'child_process';
import type { ExecuteParams } from '../types';

const envPath = path.resolve(__dirname, '../../../../build/.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const [k, ...v] = line.split('=');
    if (k && v.length) process.env[k.trim()] = v.join('=').trim();
  }
}

const BASE_FAPI = 'https://fapi.binance.com';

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
export class ExecutorService {
  private readonly logger = new Logger(ExecutorService.name);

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

  private post<T>(endpoint: string, params: Record<string, string | number>): Promise<T> {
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
                reject(new Error(`Binance error ${parsed.code}: ${parsed.msg}`));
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

  async execute(symbol: string, params: ExecuteParams): Promise<ExecutionResult> {
    const { side, capital, leverage, sl_pct, tp_pct } = params;

    // 1. Establecer leverage e isolated margin
    await this.post('/fapi/v1/leverage', { symbol, leverage });
    await this.post('/fapi/v1/marginType', { symbol, marginType: 'ISOLATED' }).catch(() => {
      // Ignora error si ya está en ISOLATED
    });

    // 2. Calcular cantidad
    const priceRaw = await this.getPrice(symbol);
    const qty = parseFloat(((capital * leverage) / priceRaw).toFixed(3));

    // 3. Orden MARKET
    const positionSide = side === 'SHORT' ? 'SHORT' : 'LONG';
    const orderSide = side === 'SHORT' ? 'SELL' : 'BUY';

    const fill = await this.post<FillResult>('/fapi/v1/order', {
      symbol,
      side: orderSide,
      positionSide,
      type: 'MARKET',
      quantity: qty,
    });

    const entryPrice = parseFloat(fill.price as unknown as string) || priceRaw;
    this.logger.log(`MARKET fill: ${symbol} ${side} qty=${qty} price=${entryPrice}`);

    // 4. Calcular SL y TP
    const slPrice = side === 'SHORT'
      ? parseFloat((entryPrice * (1 + sl_pct / 100)).toFixed(4))
      : parseFloat((entryPrice * (1 - sl_pct / 100)).toFixed(4));

    const tpPrice = side === 'SHORT'
      ? parseFloat((entryPrice * (1 - tp_pct / 100)).toFixed(4))
      : parseFloat((entryPrice * (1 + tp_pct / 100)).toFixed(4));

    // 5. Stop Loss via Algo Order
    const slOrder = await this.post<{ algoId: number }>('/fapi/v1/algo/futures/newOrderStopLoss', {
      symbol,
      side: side === 'SHORT' ? 'BUY' : 'SELL',
      positionSide,
      quantity: qty,
      stopPrice: slPrice,
      triggerType: 'MARK_PRICE',
      closePosition: 'true',
    });

    // 6. Take Profit via Algo Order
    const tpOrder = await this.post<{ algoId: number }>('/fapi/v1/algo/futures/newOrderTakeProfit', {
      symbol,
      side: side === 'SHORT' ? 'BUY' : 'SELL',
      positionSide,
      quantity: qty,
      stopPrice: tpPrice,
      triggerType: 'MARK_PRICE',
      closePosition: 'true',
    });

    this.logger.log(`SL algoId=${slOrder.algoId} @ ${slPrice} | TP algoId=${tpOrder.algoId} @ ${tpPrice}`);

    return {
      fill,
      slAlgoId: slOrder.algoId,
      tpAlgoId: tpOrder.algoId,
      slPrice,
      tpPrice,
    };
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

  launchMonitor(signalId: string, symbol: string, params: ExecuteParams, result: ExecutionResult): void {
    const { side, monitor_params } = params;
    const monitorPath = path.resolve(__dirname, '../../../../scripts/monitor/monitor-v2.cjs');

    if (!fs.existsSync(monitorPath)) {
      this.logger.warn('monitor-v2.cjs no encontrado — seguimiento manual requerido');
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
