/**
 * binance-rate-limiter.service.ts
 *
 * Rate limiter global compartido entre IC Matrix y Smart Grid.
 *
 * Binance Futures límites:
 *   - Órdenes: 300 órdenes/10s por IP (hard limit que genera ban temporal)
 *   - Requests generales: 2400/min por IP
 *
 * Estrategia: token bucket de 20 req/s (1200/min) — conservador, deja margen
 * para picos y para otros sistemas corriendo en la misma IP.
 *
 * La cola espera si se supera el límite. NUNCA descarta una orden.
 * Uso: await this.rateLimiter.acquire() antes de cada llamada HTTP a Binance.
 */

import { Injectable, Logger } from '@nestjs/common';

const TOKENS_PER_SECOND = 20; // req/s máximos
const REFILL_INTERVAL_MS = 100; // refill cada 100ms (= 2 tokens por tick)
const MAX_BUCKET = 40; // burst máximo (2s de tokens acumulados)

@Injectable()
export class BinanceRateLimiterService {
  private readonly logger = new Logger(BinanceRateLimiterService.name);

  private tokens = MAX_BUCKET;
  private queue: Array<() => void> = [];
  private refillTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.startRefill();
  }

  private startRefill(): void {
    this.refillTimer = setInterval(() => {
      const added = (TOKENS_PER_SECOND * REFILL_INTERVAL_MS) / 1000;
      this.tokens = Math.min(MAX_BUCKET, this.tokens + added);
      this.drainQueue();
    }, REFILL_INTERVAL_MS);
  }

  private drainQueue(): void {
    while (this.queue.length > 0 && this.tokens >= 1) {
      const resolve = this.queue.shift()!;
      this.tokens -= 1;
      resolve();
    }
  }

  /**
   * Espera hasta que haya un token disponible.
   * Llamar antes de cada request HTTP a Binance.
   *
   * @example
   *   await this.rateLimiter.acquire();
   *   const res = await this.post('/fapi/v1/order', ...);
   */
  acquire(): Promise<void> {
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return Promise.resolve();
    }
    // Encolar: resolver cuando haya tokens
    return new Promise<void>((resolve) => {
      this.queue.push(resolve);
      if (this.queue.length % 10 === 0) {
        this.logger.warn(
          `Rate limit: ${this.queue.length} requests en cola — esperando tokens`,
        );
      }
    });
  }

  /** Estado actual (para diagnóstico) */
  getStatus(): { tokens: number; queued: number } {
    return { tokens: Math.floor(this.tokens), queued: this.queue.length };
  }

  onModuleDestroy(): void {
    if (this.refillTimer) clearInterval(this.refillTimer);
  }
}
