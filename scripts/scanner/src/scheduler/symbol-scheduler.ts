import * as http from 'http';
import { ACTIVE_SYMBOLS, MODEL_MAP, PARAMS } from '../scanner.config';
import { T1Detector } from '../detectors/t1-detector';
import { EtDetector } from '../detectors/et-detector';
import { SignalDedup } from '../signal/signal-dedup';
import { SignalEmitter } from '../signal/signal-emitter';
import { log } from '../logger/scanner-logger';
import {
  fetchBtcBias,
  enrichSymbol,
  type SmcBias,
} from '../enricher/snapshot-enricher';
import type { DetectorContext, MacdDto, SqueezeDto } from '../detectors/detector.interface';
import type { IDetector } from '../detectors/detector.interface';

function fetchJson<T>(url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    http.get(
      {
        hostname: parsed.hostname,
        port:     parsed.port ? parseInt(parsed.port, 10) : 7331,
        path:     parsed.pathname + parsed.search,
        timeout:  PARAMS.POST_TIMEOUT_MS,
      },
      (res) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => {
          try { resolve(JSON.parse(data) as T); }
          catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
        });
      },
    ).on('error', reject).on('timeout', function(this: http.ClientRequest) {
      this.destroy();
      reject(new Error('timeout'));
    });
  });
}

export class SymbolScheduler {
  private readonly t1 = new T1Detector();
  private readonly et = new EtDetector();
  private readonly dedup   = new SignalDedup();
  private readonly emitter = new SignalEmitter();

  private btcBias: SmcBias = 'NEUTRAL';

  private detectors(symbol: string): IDetector[] {
    const model = MODEL_MAP[symbol];
    if (model === 'T1')   return [this.t1];
    if (model === 'ET')   return [this.et];
    if (model === 'BOTH') return [this.t1, this.et];
    return [];
  }

  private async processSym(symbol: string, motorUrl: string): Promise<string> {
    try {
      const [squeeze, macd] = await Promise.all([
        fetchJson<SqueezeDto>(`${motorUrl}/squeeze/${symbol}`),
        fetchJson<MacdDto>(`${motorUrl}/macd/${symbol}/direction`),
      ]);

      const ctx: DetectorContext = { squeeze, macd };

      // Clear dedup if squeeze ended
      if (!squeeze.sqzOn) {
        this.dedup.isDuplicate(symbol, 'T1', 'LONG',  squeeze.sqzDur, false);
        this.dedup.isDuplicate(symbol, 'ET', 'SHORT', squeeze.sqzDur, false);
      }

      for (const detector of this.detectors(symbol)) {
        const sig = detector.evaluate(symbol, ctx);
        if (!sig) continue;

        if (this.dedup.isDuplicate(symbol, sig.source, sig.direction, sig.sqzDur, squeeze.sqzOn)) {
          log.debug(`${symbol} ${sig.source} ${sig.direction} dedup — skipped`);
          continue;
        }

        this.dedup.mark(symbol, sig.source, sig.direction, sig.sqzDur);

        // Enrich signal with funding, obRatio, btcBias, mechaPct
        const enrichment = await enrichSymbol(
          symbol,
          this.btcBias,
          sig.direction,
          squeeze.curHigh,
          squeeze.curLow,
          squeeze.curOpen,
          squeeze.curClose,
        );

        // bb_pct: posición del precio relativo a las bandas — usado por SL gate en motor
        const bbRange = squeeze.bb.upper - squeeze.bb.lower;
        const bbPct = bbRange > 0
          ? (sig.price - squeeze.bb.mid) / (bbRange / 2)
          : 0;

        await this.emitter.emit({ ...sig, ...enrichment, bbPct: +bbPct.toFixed(4) });
      }

      const state = squeeze.sqzOn
        ? `SQZ:${squeeze.sqzDur}v CI:${squeeze.ci14.toFixed(0)}`
        : `ci:${squeeze.ci14.toFixed(0)}`;

      return `${symbol.replace('USDT', '')}:${state}`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.err(`scheduler(${symbol})`, msg);
      return `${symbol.replace('USDT', '')}:ERR`;
    }
  }

  async tick(motorUrl: string): Promise<void> {
    // BTC bias: one fetch shared across all symbols in this tick
    this.btcBias = await fetchBtcBias();

    const results = await Promise.allSettled(
      ACTIVE_SYMBOLS.map((sym) => this.processSym(sym, motorUrl)),
    );

    const parts = results.map((r) =>
      r.status === 'fulfilled' ? r.value : '?:ERR',
    );

    log.tick(`btc=${this.btcBias.slice(0, 4)} | ${parts.join(' | ')}`);
  }

  /** Staggered run: distributes symbols across the interval to avoid burst. */
  start(motorUrl: string): void {
    const intervalMs = PARAMS.TICK_INTERVAL_MS;
    const gap        = Math.floor(intervalMs / ACTIVE_SYMBOLS.length);

    log.start(
      `EMA Scanner v2 | symbols=${ACTIVE_SYMBOLS.length} | interval=${intervalMs / 1000}s | motor=${motorUrl}`,
    );

    // First tick immediately
    void this.tick(motorUrl);

    // Subsequent ticks on interval
    setInterval(() => void this.tick(motorUrl), intervalMs);

    log.debug(`Stagger gap: ${gap}ms per symbol (${ACTIVE_SYMBOLS.length} symbols in ${intervalMs}ms)`);
  }
}
