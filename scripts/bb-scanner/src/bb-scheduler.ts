import * as http from 'http';
import { BB_SYMBOLS, BB_PARAMS } from './bb-scanner.config';
import { BbDualDetector } from './bb-dual-detector';
import { BbDualDedup } from './bb-dual-dedup';
import { log } from './bb-logger';
import type { SqueezeDto } from './bb-dual-detector';

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

function fetchJson<T>(url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    http.get(
      {
        hostname: parsed.hostname,
        port:     parsed.port ? parseInt(parsed.port, 10) : 7331,
        path:     parsed.pathname + parsed.search,
        timeout:  BB_PARAMS.POST_TIMEOUT_MS,
      },
      (res) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => {
          try { resolve(JSON.parse(data) as T); }
          catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
        });
      },
    ).on('error', reject).on('timeout', function (this: http.ClientRequest) {
      this.destroy();
      reject(new Error('timeout'));
    });
  });
}

function postJson(url: string, body: unknown): Promise<{ accepted: boolean; reason?: string }> {
  return new Promise((resolve) => {
    const raw    = JSON.stringify(body);
    const parsed = new URL(url);
    const req    = http.request(
      {
        hostname: parsed.hostname,
        port:     parsed.port ? parseInt(parsed.port, 10) : 7331,
        path:     parsed.pathname,
        method:   'POST',
        headers: {
          'Content-Type':   'application/json',
          'Content-Length': Buffer.byteLength(raw),
        },
        timeout: BB_PARAMS.POST_TIMEOUT_MS,
      },
      (res) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => {
          try { resolve(JSON.parse(data) as { accepted: boolean; reason?: string }); }
          catch { resolve({ accepted: false, reason: 'parse_error' }); }
        });
      },
    );
    req.on('timeout', () => { req.destroy(); resolve({ accepted: false, reason: 'timeout' }); });
    req.on('error',   (e: Error) => resolve({ accepted: false, reason: e.message }));
    req.write(raw);
    req.end();
  });
}

// ─── BTC bias (mismo patrón que ema-scanner) ─────────────────────────────────

type BtcBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

interface BtcBiasDto { bias: BtcBias }

async function fetchBtcBias(motorUrl: string): Promise<BtcBias> {
  try {
    const r = await fetchJson<BtcBiasDto>(`${motorUrl}/market-regime/btc-bias`);
    return r.bias ?? 'NEUTRAL';
  } catch {
    return 'NEUTRAL';
  }
}

// ─── Cierre de funding y OB (enrichment mínimo) ───────────────────────────────

interface FundingDto { fundingRate: string }
interface ObDto { bids: [string, string][]; asks: [string, string][] }

async function fetchFunding(symbol: string): Promise<number> {
  try {
    const url = `https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${symbol}`;
    const r   = await fetchJson<FundingDto>(url);
    return parseFloat(r.fundingRate ?? '0');
  } catch {
    return 0;
  }
}

async function fetchObRatio(symbol: string): Promise<number> {
  try {
    const url = `https://fapi.binance.com/fapi/v1/depth?symbol=${symbol}&limit=10`;
    const r   = await fetchJson<ObDto>(url);
    const bid = r.bids.reduce((s, [, v]) => s + parseFloat(v), 0);
    const ask = r.asks.reduce((s, [, v]) => s + parseFloat(v), 0);
    return ask > 0 ? bid / ask : 1;
  } catch {
    return 1;
  }
}

// ─── Scheduler ───────────────────────────────────────────────────────────────

export class BbScheduler {
  private readonly detector = new BbDualDetector();
  private readonly dedup    = new BbDualDedup();
  private btcBias: BtcBias  = 'NEUTRAL';

  /** Buffer de cierres 15m por símbolo (para calcular fast 4×4 localmente). */
  private readonly closeBuf = new Map<string, number[]>();

  private updateCloseBuf(symbol: string, close: number): number[] {
    const buf = this.closeBuf.get(symbol) ?? [];
    buf.push(close);
    if (buf.length > 25) buf.shift(); // mantener los últimos 25 cierres
    this.closeBuf.set(symbol, buf);
    return buf;
  }

  private async processSym(symbol: string, motorUrl: string): Promise<string> {
    try {
      const squeeze = await fetchJson<SqueezeDto>(`${motorUrl}/squeeze/${symbol}`);
      const closes  = this.updateCloseBuf(symbol, squeeze.curClose);
      const hourUTC = new Date().getUTCHours();

      const result = this.detector.evaluate(squeeze, closes, hourUTC);
      if (!result) return `${symbol.replace('USDT', '')}:skip`;

      // Gate BTC bias — no entrar si BTC contradice la dirección
      const btcContra =
        (result.direction === 'SHORT' && this.btcBias === 'BULLISH') ||
        (result.direction === 'LONG'  && this.btcBias === 'BEARISH');
      if (btcContra) return `${symbol.replace('USDT', '')}:btc_contra`;

      // Dedup
      if (this.dedup.isDuplicate(symbol, result.direction)) {
        return `${symbol.replace('USDT', '')}:dedup`;
      }

      // Enrichment paralelo
      const [funding, obRatio] = await Promise.all([
        fetchFunding(symbol),
        fetchObRatio(symbol),
      ]);

      // Payload para el motor
      const now     = new Date();
      const payload = {
        symbol,
        direction: result.direction,
        source:    'BB_DUAL_V2',
        entry:     result.entry,
        tp:        result.direction === 'SHORT'
          ? result.entry * (1 - result.tpPct / 100)
          : result.entry * (1 + result.tpPct / 100),
        sl:        result.direction === 'SHORT'
          ? result.entry * 1.01
          : result.entry * 0.99,
        score:     result.bbDual ? 6 : (result.bbZone === 'STRONG' ? 5 : 4),
        volRatio:  1.0,    // BB_DUAL no usa vol como gate — el motor tampoco lo necesita
        mechaPct:  result.mechaPct,
        btcBias:   this.btcBias,
        funding,
        obRatio,
        hourUTC:   now.getUTCHours(),
        monthUTC:  now.getUTCMonth() + 1,
        rsi15m:    0,
        rsi1h:     0,
        bb_pct:    result.direction === 'SHORT' ? 1.0 : -1.0,
        // Campos específicos BB_DUAL_V2
        ci14:      result.ci14,
        bb_mid:    result.bbMid,
        bb_dual:   result.bbDual,    // bonus fast 4×4 — motor usa para capital premium
        sqzDur:    0,
      };

      const resp = await postJson(`${motorUrl}/colibri/signal`, payload);

      if (resp.accepted) {
        this.dedup.mark(symbol, result.direction);
        log.alert('SIGNAL',
          `sym=${symbol} dir=${result.direction} ci=${result.ci14.toFixed(1)}` +
          ` zone=${result.bbZone} mecha=${result.mechaPct.toFixed(1)}%` +
          ` tp=${result.tpPct.toFixed(2)}% bb_dual=${result.bbDual}`,
        );
      }

      log.post(symbol, result.direction, 'BB_DUAL_V2',
        resp.accepted ? 'accepted' : 'rejected', resp.reason);

      return `${symbol.replace('USDT', '')}:${result.direction.toLowerCase()}_${resp.accepted ? 'ok' : 'rej'}`;
    } catch (err) {
      const msg = err instanceof Error
        ? (err.message || err.constructor.name)
        : JSON.stringify(err);
      log.err(`scheduler(${symbol})`, msg || 'unknown error');
      return `${symbol.replace('USDT', '')}:ERR`;
    }
  }

  async tick(motorUrl: string): Promise<void> {
    this.btcBias = await fetchBtcBias(motorUrl);

    const results = await Promise.allSettled(
      BB_SYMBOLS.map((sym) => this.processSym(sym, motorUrl)),
    );

    const parts = results.map((r) =>
      r.status === 'fulfilled' ? r.value : '?:ERR',
    );

    log.tick(`btc=${this.btcBias.slice(0, 4)} | ${parts.join(' | ')}`);
  }

  start(motorUrl: string): void {
    log.start(
      `BB Scanner v2 | symbols=${BB_SYMBOLS.length}` +
      ` | interval=${BB_PARAMS.TICK_INTERVAL_MS / 1000}s | motor=${motorUrl}`,
    );

    void this.tick(motorUrl);
    setInterval(() => void this.tick(motorUrl), BB_PARAMS.TICK_INTERVAL_MS);
  }
}
