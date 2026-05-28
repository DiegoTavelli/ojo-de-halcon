import { Injectable, Logger } from '@nestjs/common';
import { RsiService } from '../rsi/rsi.service';
import { SmcService } from '../smc/smc.service';
import { analyzeRsi } from './analyzers/rsi-context.analyzer';
import { analyzeSmc } from './analyzers/smc-context.analyzer';
import type {
  ContextLabel,
  RsiContext,
  SignalContext,
  SmcContext,
} from './signal-context.types';

// ─── Cache ────────────────────────────────────────────────────────────────────

interface CacheEntry {
  context: SignalContext;
  expiresAt: number;
}

/** Context is valid for 45s — aligns roughly with half a 1m candle */
const CACHE_TTL_MS = 45_000;

// ─── Scoring ─────────────────────────────────────────────────────────────────

/**
 * Computes a directional score from -4 to +4.
 *
 * Scoring logic (symmetric — SHORT is the mirror of LONG):
 *
 *   SMC 4h aligned with direction      → +2  (macro structure confirms)
 *   SMC 4h against direction           → -2
 *   SMC 1h aligned (4h neutral)        → +1  (local structure only)
 *   SMC 1h against (4h neutral)        → -1
 *   CHoCH 1h recent, aligned           → +1  (fresh structural break)
 *   CHoCH 1h recent, against           → -1
 *   Oversold plateau  + direction LONG → +1  (exhaustion of sell-off)
 *   Overbought plateau + direction SHORT → +1
 */
function computeScore(
  rsi: RsiContext,
  smc: SmcContext,
  direction: 'LONG' | 'SHORT',
): number {
  let score = 0;
  const with_ = direction === 'LONG' ? 'BULLISH' : 'BEARISH';
  const against = direction === 'LONG' ? 'BEARISH' : 'BULLISH';

  // SMC 4h — authority
  if (smc.bias4h === with_) score += 2;
  else if (smc.bias4h === against) score -= 2;

  // SMC 1h — local structure (only when 4h is neutral to avoid double-counting)
  if (smc.bias4h === 'NEUTRAL') {
    if (smc.bias1h === with_) score += 1;
    else if (smc.bias1h === against) score -= 1;
  }

  // CHoCH 1h — recent structural break
  if (smc.chochRecent1h === with_) score += 1;
  else if (smc.chochRecent1h === against) score -= 1;

  // Plateau — exhaustion in the right zone
  if (direction === 'LONG' && rsi.oversoldPlateau.detected) score += 1;
  if (direction === 'SHORT' && rsi.overboughtPlateau.detected) score += 1;

  return Math.max(-4, Math.min(4, score));
}

function computeLabel(score: number): ContextLabel {
  if (score >= 3) return 'STRONG_WITH';
  if (score >= 1) return 'WITH';
  if (score === 0) return 'NEUTRAL';
  if (score >= -2) return 'AGAINST';
  return 'STRONG_AGAINST';
}

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class SignalContextService {
  private readonly logger = new Logger(SignalContextService.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly rsiService: RsiService,
    private readonly smcService: SmcService,
  ) {}

  /**
   * Returns a fully evaluated SignalContext for the given symbol.
   * Fetches RSI 1h+4h and SMC 1h+4h in parallel.
   * Results are cached for CACHE_TTL_MS to avoid redundant fetches within a tick.
   */
  async getContext(symbol: string): Promise<SignalContext> {
    const key = symbol.toUpperCase();
    const cached = this.cache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.context;
    }

    const [rsi1hRes, rsi4hRes, smc1hRes, smc4hRes] = await Promise.allSettled([
      this.rsiService.getRsiSeries({ symbol, interval: '1h', limit: 60 }),
      this.rsiService.getRsiSeries({ symbol, interval: '4h', limit: 30 }),
      this.smcService.getSmc({ symbol, interval: '1h' }),
      this.smcService.getSmc({ symbol, interval: '4h' }),
    ]);

    const rsi1h = rsi1hRes.status === 'fulfilled' ? rsi1hRes.value : null;
    const rsi4h = rsi4hRes.status === 'fulfilled' ? rsi4hRes.value : null;
    const smc1h = smc1hRes.status === 'fulfilled' ? smc1hRes.value : undefined;
    const smc4h = smc4hRes.status === 'fulfilled' ? smc4hRes.value : undefined;

    if (!rsi1h || !rsi4h) {
      this.logger.warn(
        `${symbol} RSI fetch failed — returning neutral context`,
      );
    }

    const rsiCtx: RsiContext =
      rsi1h && rsi4h
        ? analyzeRsi(rsi1h, rsi4h)
        : {
            rsi1h: { value: 50, zone: 'NEUTRAL' },
            rsi4h: { value: 50, zone: 'NEUTRAL' },
            oversoldPlateau: { detected: false, candles: 0, avgRsi: 0 },
            overboughtPlateau: { detected: false, candles: 0, avgRsi: 0 },
          };

    const smcCtx: SmcContext = analyzeSmc(smc1h, smc4h);

    const context: SignalContext = {
      symbol: key,
      calculatedAt: Date.now(),
      rsi: rsiCtx,
      smc: smcCtx,
      scoreFor(direction) {
        return computeScore(rsiCtx, smcCtx, direction);
      },
      labelFor(direction) {
        return computeLabel(computeScore(rsiCtx, smcCtx, direction));
      },
    };

    this.cache.set(key, { context, expiresAt: Date.now() + CACHE_TTL_MS });

    this.logger.debug(
      `${key} context — smc4h=${smcCtx.bias4h} smc1h=${smcCtx.bias1h} ` +
        `rsi1h=${rsiCtx.rsi1h.value.toFixed(1)} ` +
        `plateau_over=${rsiCtx.oversoldPlateau.detected}(${rsiCtx.oversoldPlateau.candles}c) ` +
        `plateau_over_b=${rsiCtx.overboughtPlateau.detected}(${rsiCtx.overboughtPlateau.candles}c)`,
    );

    return context;
  }

  /** Force cache invalidation for a symbol */
  invalidate(symbol: string): void {
    this.cache.delete(symbol.toUpperCase());
  }
}
