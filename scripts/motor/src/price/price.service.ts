import { Injectable, Logger } from '@nestjs/common';
import * as https from 'https';

// Metadatos de precisión por símbolo — obtenidos de exchangeInfo y cacheados
export interface TickMeta {
  symbol: string;
  tickSize: number; // mínima variación de precio (ej. 0.01 para SOL, 0.001 para DOT)
  stepSize: number; // mínima variación de cantidad
  priceDecimals: number; // decimales para precio (derivado de tickSize)
  qtyDecimals: number; // decimales para cantidad (derivado de stepSize)
  minQty: number;
  minNotional: number;
}

interface ExchangeFilter {
  filterType: string;
  tickSize?: string;
  stepSize?: string;
  minQty?: string;
  notional?: string;
}

interface ExchangeSymbol {
  symbol: string;
  filters: ExchangeFilter[];
}

@Injectable()
export class PriceService {
  private readonly logger = new Logger(PriceService.name);
  private readonly cache = new Map<string, TickMeta>();
  private exchangeInfoCache: ExchangeSymbol[] | null = null;
  private exchangeInfoTs = 0;
  private readonly CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h

  // ─── API pública ──────────────────────────────────────────────────────────────

  async getMeta(symbol: string): Promise<TickMeta> {
    const cached = this.cache.get(symbol);
    if (cached) return cached;

    const symbols = await this.fetchExchangeInfo();
    const sym = symbols.find((s) => s.symbol === symbol);
    if (!sym)
      throw new Error(
        `PriceService: símbolo ${symbol} no encontrado en exchangeInfo`,
      );

    const pf = sym.filters.find((f) => f.filterType === 'PRICE_FILTER');
    const lf = sym.filters.find((f) => f.filterType === 'LOT_SIZE');
    const mf = sym.filters.find((f) => f.filterType === 'MIN_NOTIONAL');

    const tickSize = pf?.tickSize ? parseFloat(pf.tickSize) : 0.01;
    const stepSize = lf?.stepSize ? parseFloat(lf.stepSize) : 0.001;
    const minQty = lf?.minQty ? parseFloat(lf.minQty) : 0.001;
    const minNotional = mf?.notional ? parseFloat(mf.notional) : 5;

    const meta: TickMeta = {
      symbol,
      tickSize,
      stepSize,
      priceDecimals: this.decimalsFrom(tickSize),
      qtyDecimals: this.decimalsFrom(stepSize),
      minQty,
      minNotional,
    };

    this.cache.set(symbol, meta);
    this.logger.debug(
      `[${symbol}] TickMeta cacheada: tick=${tickSize} step=${stepSize} decimals=${meta.priceDecimals}`,
    );
    return meta;
  }

  // Redondea un precio al tick correcto del símbolo
  async roundPrice(symbol: string, price: number): Promise<number> {
    const { tickSize, priceDecimals } = await this.getMeta(symbol);
    const rounded = Math.round(price / tickSize) * tickSize;
    return parseFloat(rounded.toFixed(priceDecimals));
  }

  // Redondea una cantidad al step correcto (floor para no exceder el capital)
  async roundQty(symbol: string, qty: number): Promise<number> {
    const { stepSize, qtyDecimals } = await this.getMeta(symbol);
    const floored = Math.floor(qty / stepSize) * stepSize;
    return parseFloat(floored.toFixed(qtyDecimals));
  }

  // Calcula precio de SL redondeado al tick del símbolo
  async calcSL(
    symbol: string,
    entry: number,
    pct: number,
    side: 'SHORT' | 'LONG',
  ): Promise<number> {
    const raw =
      side === 'SHORT' ? entry * (1 + pct / 100) : entry * (1 - pct / 100);
    return this.roundPrice(symbol, raw);
  }

  // Calcula precio de TP redondeado al tick del símbolo
  async calcTP(
    symbol: string,
    entry: number,
    pct: number,
    side: 'SHORT' | 'LONG',
  ): Promise<number> {
    const raw =
      side === 'SHORT' ? entry * (1 - pct / 100) : entry * (1 + pct / 100);
    return this.roundPrice(symbol, raw);
  }

  // Calcula precio de entrada LIMIT
  // SHORT: ask exacto → llena inmediatamente al confirmar RSI (0% slippage)
  // LONG: bid + 1 tick → queda como mejor bid, llena en el próximo market sell
  async calcLimitEntry(
    symbol: string,
    bid: number,
    ask: number,
    side: 'SHORT' | 'LONG',
    aggressionPct = 0,
  ): Promise<number> {
    const mid = (bid + ask) / 2;
    let raw: number;
    if (aggressionPct > 0) {
      // Agresivo: SHORT entra por debajo del ask (hacia bids), LONG por encima del bid (hacia asks)
      raw =
        side === 'SHORT'
          ? ask * (1 - aggressionPct / 100)
          : bid * (1 + aggressionPct / 100);
      // Nunca cruzar el spread completo (no peor que el mid)
      if (side === 'SHORT' && raw < mid) raw = mid;
      if (side === 'LONG' && raw > mid) raw = mid;
    } else {
      const { tickSize } = await this.getMeta(symbol);
      raw = side === 'SHORT' ? ask : bid + tickSize;
    }
    return this.roundPrice(symbol, raw);
  }

  // Calcula cantidad en base a capital, leverage y precio de referencia
  async calcQty(
    symbol: string,
    capital: number,
    leverage: number,
    price: number,
  ): Promise<number> {
    const rawQty = (capital * leverage) / price;
    return this.roundQty(symbol, rawQty);
  }

  // ─── Internos ─────────────────────────────────────────────────────────────────

  private decimalsFrom(tickOrStep: number): number {
    // Usar string para evitar errores de representación binaria (0.001 → 0.0009999...)
    const s = tickOrStep.toFixed(10).replace(/0+$/, '');
    const dot = s.indexOf('.');
    return dot === -1 ? 0 : s.length - dot - 1;
  }

  private async fetchExchangeInfo(): Promise<ExchangeSymbol[]> {
    const now = Date.now();
    if (
      this.exchangeInfoCache &&
      now - this.exchangeInfoTs < this.CACHE_TTL_MS
    ) {
      return this.exchangeInfoCache;
    }

    const base =
      process.env.BINANCE_ENV === 'testnet'
        ? 'https://testnet.binancefuture.com'
        : 'https://fapi.binance.com';

    const data = await new Promise<{ symbols: ExchangeSymbol[] }>(
      (resolve, reject) => {
        https
          .get(`${base}/fapi/v1/exchangeInfo`, (res) => {
            let d = '';
            res.on('data', (c) => (d += c));
            res.on('end', () => {
              try {
                resolve(JSON.parse(d));
              } catch (e) {
                reject(e);
              }
            });
          })
          .on('error', reject);
      },
    );

    this.exchangeInfoCache = data.symbols;
    this.exchangeInfoTs = now;
    this.logger.log(`exchangeInfo cargado: ${data.symbols.length} símbolos`);
    return data.symbols;
  }
}
