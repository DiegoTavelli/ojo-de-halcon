import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';
import * as path from 'path';
import * as fs from 'fs';

// Carga .env base y luego el específico del entorno (testnet sobreescribe producción)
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

// ─── Token bucket — rate limiter global para todas las llamadas a Binance ─────
// Límite Binance Futures: 1200 req/min = 20 req/s. Usamos 18 para dejar margen.
// Con 20 símbolos en Trigger (2 calls/tick cada 1s) = 40 req/s → el bucket
// introduce latencia proporcional en lugar de dejar que Binance devuelva 429.

const BUCKET_RATE = 18; // tokens que se recargan por segundo
const BUCKET_MAX = 36; // burst máximo: 2 segundos de tokens acumulados

let bucketTokens = BUCKET_MAX;
let bucketLastRefill = Date.now();
const bucketQueue: Array<() => void> = [];
let bucketDraining = false;

function refillBucket(): void {
  const now = Date.now();
  const elapsed = (now - bucketLastRefill) / 1000;
  bucketTokens = Math.min(BUCKET_MAX, bucketTokens + elapsed * BUCKET_RATE);
  bucketLastRefill = now;
}

function drainQueue(): void {
  if (bucketDraining) return;
  bucketDraining = true;
  const step = (): void => {
    refillBucket();
    while (bucketQueue.length > 0 && bucketTokens >= 1) {
      bucketTokens -= 1;
      const next = bucketQueue.shift()!;
      next();
    }
    if (bucketQueue.length > 0) {
      // Próxima recarga en ~55ms (≈1/18s)
      setTimeout(step, 55);
    } else {
      bucketDraining = false;
    }
  };
  step();
}

function acquireToken(): Promise<void> {
  refillBucket();
  if (bucketTokens >= 1) {
    bucketTokens -= 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    bucketQueue.push(resolve);
    drainQueue();
  });
}

// ─────────────────────────────────────────────────────────────────────────────

@Injectable()
export class FetcherService {
  private readonly logger = new Logger(FetcherService.name);

  private async get<T>(url: string): Promise<T> {
    await acquireToken();
    return new Promise((resolve, reject) => {
      https
        .get(url, (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(new Error(`JSON parse error: ${data.slice(0, 100)}`));
            }
          });
        })
        .on('error', reject);
    });
  }

  async btcFunding(): Promise<number> {
    const data = await this.get<{ lastFundingRate: string }>(
      `${BASE_FAPI}/fapi/v1/premiumIndex?symbol=BTCUSDT`,
    );
    return parseFloat(data.lastFundingRate) * 100;
  }

  async symFunding(symbol: string): Promise<number> {
    const data = await this.get<{ lastFundingRate: string }>(
      `${BASE_FAPI}/fapi/v1/premiumIndex?symbol=${symbol}`,
    );
    return parseFloat(data.lastFundingRate) * 100;
  }

  /**
   * Mark price + funding rate en un solo call.
   * fundingRate está en porcentaje (× 100), igual que symFunding.
   */
  async symMarkPriceAndFunding(
    symbol: string,
  ): Promise<{ markPrice: number; fundingRate: number }> {
    const data = await this.get<{
      markPrice: string;
      lastFundingRate: string;
    }>(`${BASE_FAPI}/fapi/v1/premiumIndex?symbol=${symbol}`);
    return {
      markPrice: parseFloat(data.markPrice),
      fundingRate: parseFloat(data.lastFundingRate) * 100,
    };
  }

  /**
   * Últimos N períodos de funding liquidados (GET /fapi/v1/fundingRate).
   * A diferencia de premiumIndex.lastFundingRate (solo el último),
   * esto devuelve el historial de pagos cerrados para calcular slope/tendencia.
   * Orden: más antiguo primero, más reciente último.
   */
  async symFundingHistory(
    symbol: string,
    limit = 3,
  ): Promise<{ fundingRate: number; fundingTime: number }[]> {
    const data = await this.get<{ fundingRate: string; fundingTime: number }[]>(
      `${BASE_FAPI}/fapi/v1/fundingRate?symbol=${symbol}&limit=${limit}`,
    );
    return data.map((d) => ({
      fundingRate: parseFloat(d.fundingRate) * 100,
      fundingTime: d.fundingTime,
    }));
  }

  /**
   * Slope del funding entre los últimos períodos liquidados.
   * Positivo = funding subiendo (longs acumulándose, potencial climax).
   * Negativo = funding bajando (longs cerrando, distribución activa).
   * Retorna 0 si no hay suficientes datos.
   */
  async symFundingSlope(symbol: string): Promise<number> {
    const history = await this.symFundingHistory(symbol, 3);
    if (history.length < 2) return 0;
    // Slope simple: último - primero (en puntos de %)
    return history[history.length - 1].fundingRate - history[0].fundingRate;
  }

  async symOiCurrent(symbol: string): Promise<number> {
    const data = await this.get<{ openInterest: string }>(
      `${BASE_FAPI}/fapi/v1/openInterest?symbol=${symbol}`,
    );
    return parseFloat(data.openInterest);
  }

  async symOiDelta1h(symbol: string): Promise<number> {
    const data = await this.get<{ sumOpenInterest: string }[]>(
      `${BASE_FAPI}/futures/data/openInterestHist?symbol=${symbol}&period=1h&limit=2`,
    );
    if (data.length < 2) return 0;
    const prev = parseFloat(data[0].sumOpenInterest);
    const curr = parseFloat(data[1].sumOpenInterest);
    return ((curr - prev) / prev) * 100;
  }

  async btcKlines(
    interval: '1h' | '4h' | '1d',
    limit: number,
  ): Promise<object[]> {
    const raw = await this.get<unknown>(
      `${BASE_FAPI}/fapi/v1/klines?symbol=BTCUSDT&interval=${interval}&limit=${limit}`,
    );
    if (!Array.isArray(raw)) {
      this.logger.warn(`btcKlines(${interval}): respuesta inesperada → ${JSON.stringify(raw).slice(0, 120)}`);
      return [];
    }
    return (raw as [number, string, string, string, string, string][]).map(([ts, o, h, l, c, v]) => ({
      ts: Math.floor(ts / 1000),
      o: parseFloat(o),
      h: parseFloat(h),
      l: parseFloat(l),
      c: parseFloat(c),
      vol: parseFloat(v),
    }));
  }

  async symKlines(
    symbol: string,
    interval: string,
    limit: number,
  ): Promise<
    {
      ts: number;
      o: number;
      h: number;
      l: number;
      c: number;
      vol: number;
      takerBuyVol: number;
    }[]
  > {
    const raw = await this.get<unknown>(
      `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
    );
    if (!Array.isArray(raw)) {
      this.logger.warn(`symKlines(${symbol},${interval}): respuesta inesperada → ${JSON.stringify(raw).slice(0, 120)}`);
      return [];
    }
    return (raw as unknown[][]).map((k) => ({
      ts: Math.floor((k[0] as number) / 1000),
      o: parseFloat(k[1] as string),
      h: parseFloat(k[2] as string),
      l: parseFloat(k[3] as string),
      c: parseFloat(k[4] as string),
      vol: parseFloat(k[5] as string),
      takerBuyVol: parseFloat(k[9] as string),
    }));
  }

  async symLsRatio(
    symbol: string,
  ): Promise<{ longAccount: number; shortAccount: number }> {
    const data = await this.get<
      { longAccount: string; shortAccount: string }[]
    >(
      `${BASE_FAPI}/futures/data/topLongShortPositionRatio?symbol=${symbol}&period=1h&limit=1`,
    );
    return {
      longAccount: parseFloat(data[0].longAccount),
      shortAccount: parseFloat(data[0].shortAccount),
    };
  }

  async symDepthRatio(symbol: string): Promise<number> {
    const data = await this.get<{
      bids: [string, string][];
      asks: [string, string][];
    }>(`${BASE_FAPI}/fapi/v1/depth?symbol=${symbol}&limit=20`);
    const bidVol = data.bids.reduce((s, [, v]) => s + parseFloat(v), 0);
    const askVol = data.asks.reduce((s, [, v]) => s + parseFloat(v), 0);
    return askVol === 0 ? 0 : bidVol / askVol;
  }

  async btcDominance(): Promise<number> {
    try {
      const data = await this.get<{
        data: { market_cap_percentage: { btc: number } };
      }>('https://api.coingecko.com/api/v3/global');
      return data.data?.market_cap_percentage?.btc ?? -1;
    } catch {
      this.logger.warn('btc_dominance: CoinGecko no disponible');
      return -1;
    }
  }

  async etfFlowToday(): Promise<number | null> {
    // Pendiente: scraper de farside.co.uk/bitcoin-etf-flow-all-data/
    this.logger.warn('etf_flow_today: fetcher externo no implementado aún');
    return null;
  }

  async fetchKey(key: string, symbol: string): Promise<unknown> {
    const sym = symbol.toUpperCase();
    const symLow = sym.toLowerCase();

    if (key === 'btc_funding') return this.btcFunding();
    if (key === 'sym_funding' || key === `${symLow}_funding`)
      return this.symFunding(sym);
    if (key === 'sym_oi_current' || key === `${symLow}_oi_current`)
      return this.symOiCurrent(sym);
    if (key === 'sym_oi_delta_1h' || key === `${symLow}_oi_delta_1h`)
      return this.symOiDelta1h(sym);
    if (key === 'btc_1h_candles_6') return this.btcKlines('1h', 6);
    if (key === 'btc_4h_candle') return this.btcKlines('4h', 1);
    if (key === 'btc_1d_candle') return this.btcKlines('1d', 1);
    if (key === 'sym_ls_ratio' || key === `${symLow}_ls_ratio`)
      return this.symLsRatio(sym);
    if (key === 'sym_depth_ratio' || key === `${symLow}_depth_ratio`)
      return this.symDepthRatio(sym);
    if (key === 'btc_dominance') return this.btcDominance();
    if (key === 'etf_flow_today') return this.etfFlowToday();

    this.logger.warn(`fetchKey: key desconocida "${key}"`);
    return null;
  }

  async fetchMany(
    keys: string[],
    symbol: string,
  ): Promise<Record<string, unknown>> {
    const entries = await Promise.allSettled(
      keys.map(
        async (key): Promise<[string, unknown]> => [
          key,
          await this.fetchKey(key, symbol),
        ],
      ),
    );
    const result: Record<string, unknown> = {};
    for (const entry of entries) {
      if (entry.status === 'fulfilled') {
        const [k, v] = entry.value;
        result[k] = v;
      }
    }
    return result;
  }
}
