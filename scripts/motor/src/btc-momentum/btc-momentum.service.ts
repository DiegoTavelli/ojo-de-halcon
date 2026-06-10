/**
 * btc-momentum.service.ts
 *
 * Detector de impulso macro de BTC en tiempo real.
 * Consumible por cualquier servicio que necesite vetar entradas cuando BTC
 * está empujando fuerte en dirección contraria al trade planeado.
 *
 * Uso típico: Trigger 1m llama isBtcPushing('SHORT') antes de entrar.
 * Si retorna true → HOLD este tick, volver a evaluar en el siguiente.
 *
 * Un "impulso" se define como RSI Wilder 14p de BTC en zona de momentum:
 * ≥60 = BULL activo, ≤40 = BEAR activo.
 * Wilder 14 períodos no puede llegar a ≥60 sin presión compradora acumulada ~14 min.
 *
 * Caché de 3s: múltiples servicios o ticks consecutivos comparten el mismo
 * resultado sin llamadas redundantes a Binance.
 */

import { Injectable, Logger } from '@nestjs/common';
import { FetcherService } from '../fetcher/fetcher.service';

// ─── Parámetros del detector ──────────────────────────────────────────────────

/** RSI 1m de BTC por encima de este valor = impulso BULL activo */
const BTC_RSI_BULL_THRESHOLD = 60;

/** RSI 1m de BTC por debajo de este valor = impulso BEAR activo */
const BTC_RSI_BEAR_THRESHOLD = 40;

/** Tiempo de vida del caché en ms — evita calls duplicados en ticks consecutivos */
const CACHE_TTL_MS = 3_000;

// ─── RSI Wilder (mínima implementación — solo BTC 1m) ────────────────────────

function calcRsi(closes: number[], period = 14): number {
  if (closes.length <= period) return 50;
  let ag = 0,
    al = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) ag += d;
    else al -= d;
  }
  ag /= period;
  al /= period;
  let rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + Math.max(d, 0)) / period;
    al = (al * 13 + Math.max(-d, 0)) / period;
    rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return rsi;
}

// ─── Resultado del análisis ───────────────────────────────────────────────────

export interface BtcMomentumResult {
  /** true si BTC está empujando en la dirección indicada */
  pushing: boolean;
  /** Dirección del impulso detectado (o null si no hay impulso) */
  direction: 'BULL' | 'BEAR' | null;
  /** Número de velas consecutivas en la dirección del impulso */
  consecutiveCandles: number;
  /** RSI 1m de BTC en este momento */
  btcRsi1m: number;
  /** Diagnóstico legible — útil para logging */
  reason: string;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class BtcMomentumService {
  private readonly logger = new Logger(BtcMomentumService.name);

  private cache: { result: BtcMomentumResult; expiresAt: number } | null = null;

  constructor(private readonly fetcher: FetcherService) {}

  /**
   * Retorna true si BTC está empujando en dirección CONTRARIA al trade planeado.
   *
   * Para un SHORT: retorna true si BTC está en impulso BULL (push que arrastra alts).
   * Para un LONG:  retorna true si BTC está en impulso BEAR.
   *
   * En caso de error de red, retorna false (no vetar por incertidumbre).
   */
  async isBtcPushing(tradeDirection: 'SHORT' | 'LONG'): Promise<boolean> {
    const result = await this.analyze();
    if (!result.pushing) return false;
    // Para SHORT: veto si BTC está empujando BULL (en contra)
    // Para LONG:  veto si BTC está empujando BEAR (en contra)
    return tradeDirection === 'SHORT'
      ? result.direction === 'BULL'
      : result.direction === 'BEAR';
  }

  /**
   * Análisis completo del momentum de BTC.
   * Útil cuando el consumidor necesita más detalle que un boolean.
   * Resultado cacheado 3s — seguro llamar en cada tick del Trigger.
   */
  async analyze(): Promise<BtcMomentumResult> {
    const now = Date.now();
    if (this.cache && now < this.cache.expiresAt) {
      return this.cache.result;
    }

    const result = await this.fetchAndAnalyze();
    this.cache = { result, expiresAt: now + CACHE_TTL_MS };
    return result;
  }

  private async fetchAndAnalyze(): Promise<BtcMomentumResult> {
    const noImpulse = (reason: string): BtcMomentumResult => ({
      pushing: false,
      direction: null,
      consecutiveCandles: 0,
      btcRsi1m: 50,
      reason,
    });

    try {
      // 25 velas: 14 warmup RSI + 10 margen + 1 en formación (descartada)
      const candles = await this.fetcher.symKlines('BTCUSDT', '1m', 25);
      if (candles.length < 17) return noImpulse('datos insuficientes');

      const closed = candles.slice(0, -1); // excluir vela en formación

      // RSI 1m de BTC
      const closes = closed.map((c) => c.c);
      const btcRsi1m = calcRsi(closes);

      // Impulso BULL: RSI 1m de BTC sostenido en zona alta
      // Wilder 14 períodos — llegar a ≥58 requiere presión compradora acumulada ~14 min
      if (btcRsi1m >= BTC_RSI_BULL_THRESHOLD) {
        return {
          pushing: true,
          direction: 'BULL',
          consecutiveCandles: 0,
          btcRsi1m,
          reason: `BTC RSI1m=${btcRsi1m.toFixed(1)}≥${BTC_RSI_BULL_THRESHOLD} (momentum sostenido)`,
        };
      }

      // Impulso BEAR: RSI 1m de BTC sostenido en zona baja
      if (btcRsi1m <= BTC_RSI_BEAR_THRESHOLD) {
        return {
          pushing: true,
          direction: 'BEAR',
          consecutiveCandles: 0,
          btcRsi1m,
          reason: `BTC RSI1m=${btcRsi1m.toFixed(1)}≤${BTC_RSI_BEAR_THRESHOLD} (momentum sostenido)`,
        };
      }

      return {
        pushing: false,
        direction: null,
        consecutiveCandles: 0,
        btcRsi1m,
        reason: `sin impulso RSI=${btcRsi1m.toFixed(1)} (zona neutra 40-58)`,
      };
    } catch (err) {
      this.logger.warn(
        `analyze(): error — ${(err as Error).message}. Retornando no-impulso.`,
      );
      return noImpulse('error de red — sin veto');
    }
  }
}
