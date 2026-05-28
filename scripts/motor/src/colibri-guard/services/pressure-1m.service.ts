import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';

const BASE_FAPI =
  process.env.BINANCE_ENV === 'testnet'
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';

const PRESSURE_DIR = path.resolve(
  __dirname,
  '../../../data/live-operations/colibri/pressure-1m',
);

const TICK_MS = 15_000;
const EXIT_SCORE_THRESHOLD_DEFAULT = 5;
const LOSS_ZONE_PCT_DEFAULT = 0.3;

// ─── Tipos públicos ───────────────────────────────────────────────────────────

export interface Pressure1mConfig {
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  tradeId?: string;
  /** Score mínimo de velas adversas para disparar cierre. Default: 5 */
  exitScoreThreshold?: number;
  /** % bajo entry que define zona de pérdida. Default: 0.3% */
  lossZonePct?: number;
  onExit?: (reason: string) => void;
}

interface Kline1m {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuyVol: number;
}

interface PressureCandle {
  t: number;
  dir: 'bull' | 'bear' | 'doji';
  net: number;
  vol: number;
  vsBase: number;
  body: number;
  price: number;
  exitScore: number;
  wouldExit: boolean;
}

interface PressureState {
  cfg: Pressure1mConfig;
  baseline: number;
  startTime: number;
  minuteCount: number;
  filePath: string;
  lastCandleTime: number;
  window: PressureCandle[];
  favorableVols: number[];
  exitFired: boolean;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class Pressure1mService implements OnModuleDestroy {
  private readonly logger = new Logger(Pressure1mService.name);
  private readonly states = new Map<string, PressureState>();
  private timer: NodeJS.Timeout | null = null;

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── API pública ─────────────────────────────────────────────────────────────

  async start(cfg: Pressure1mConfig): Promise<void> {
    if (this.states.has(cfg.symbol)) {
      this.logger.warn(`[${cfg.symbol}] Pressure1m ya activo — ignorando`);
      return;
    }

    if (!fs.existsSync(PRESSURE_DIR))
      fs.mkdirSync(PRESSURE_DIR, { recursive: true });

    let baseline = 0;
    try {
      const candles = await this.fetchKlines(cfg.symbol, 10);
      const closed = candles.slice(0, -1).slice(-8);
      baseline =
        closed.reduce((s, c) => s + c.volume, 0) / Math.max(closed.length, 1);
    } catch (e) {
      this.logger.warn(
        `[${cfg.symbol}] No se pudo calcular baseline: ${(e as Error).message}`,
      );
      baseline = 1;
    }

    const date = new Date().toISOString().slice(0, 10);
    const dayDir = path.join(PRESSURE_DIR, date);
    if (!fs.existsSync(dayDir)) fs.mkdirSync(dayDir, { recursive: true });
    const fileName = cfg.tradeId
      ? `${cfg.tradeId}.jsonl`
      : `${date}-${cfg.symbol}-${cfg.direction}-${cfg.entryPrice}.jsonl`;
    const filePath = path.join(dayDir, fileName);

    const state: PressureState = {
      cfg,
      baseline,
      startTime: Date.now(),
      minuteCount: 0,
      filePath,
      lastCandleTime: 0,
      window: [],
      favorableVols: [],
      exitFired: false,
    };

    this.appendLine(filePath, {
      type: 'OPEN',
      symbol: cfg.symbol,
      direction: cfg.direction,
      entryPrice: cfg.entryPrice,
      baseline: parseFloat(baseline.toFixed(0)),
      mode: cfg.onExit ? 'ACTIVE' : 'LOG',
    });

    this.states.set(cfg.symbol, state);
    this.logger.log(
      `[${cfg.symbol}] Pressure1m iniciado — baseline=${baseline.toFixed(0)} mode=${cfg.onExit ? 'ACTIVE' : 'LOG'}`,
    );

    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), TICK_MS);
    }
  }

  stop(symbol: string, outcome?: string): void {
    const state = this.states.get(symbol);
    if (!state) return;

    this.appendLine(state.filePath, {
      type: 'CLOSE',
      outcome: outcome ?? 'UNKNOWN',
      candles: state.minuteCount,
      durationMin: Math.round((Date.now() - state.startTime) / 60_000),
    });

    this.states.delete(symbol);
    this.logger.log(
      `[${symbol}] Pressure1m detenido — ${state.minuteCount} velas registradas`,
    );

    if (this.states.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isActive(symbol: string): boolean {
    return this.states.has(symbol);
  }

  // ─── Loop principal ───────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    for (const [symbol, state] of this.states) {
      try {
        await this.processSymbol(symbol, state);
      } catch (e) {
        this.logger.warn(
          `[${symbol}] Pressure1m tick error: ${(e as Error).message}`,
        );
      }
    }
  }

  private async processSymbol(
    symbol: string,
    state: PressureState,
  ): Promise<void> {
    const candles = await this.fetchKlines(symbol, 3);
    const raw = candles[candles.length - 2];
    if (!raw || raw.openTime === state.lastCandleTime) return;

    state.lastCandleTime = raw.openTime;
    state.minuteCount++;

    const candle = this.buildCandle(raw, state);

    state.window.push(candle);
    if (state.window.length > 5) state.window.shift();

    const isFavorable =
      state.cfg.direction === 'LONG'
        ? candle.dir === 'bull' || candle.net > 0.1
        : candle.dir === 'bear' || candle.net < -0.1;
    if (isFavorable) {
      state.favorableVols.push(raw.volume);
      if (state.favorableVols.length > 5) state.favorableVols.shift();
    }

    this.appendLine(state.filePath, candle);

    this.logger.debug(
      `[${symbol}] t=${candle.t} ${candle.dir} net=${candle.net.toFixed(2)} ` +
        `vsBase=${candle.vsBase.toFixed(1)}x exitScore=${candle.exitScore.toFixed(1)}` +
        (candle.wouldExit ? ' ← WOULD_EXIT' : ''),
    );

    if (candle.wouldExit) {
      const reason = `exitScore=${candle.exitScore.toFixed(1)} net=${candle.net.toFixed(2)} vsBase=${candle.vsBase.toFixed(1)}x price=${candle.price}`;
      if (state.cfg.onExit && !state.exitFired) {
        state.exitFired = true;
        this.logger.warn(`[${symbol}] EXIT ACTIVO — ${reason}`);
        process.stdout.write(
          `ALERT:PRESSURE:EXIT_ACTIVE sym=${symbol} t=${candle.t} ${reason}\n`,
        );
        state.cfg.onExit(reason);
      } else if (!state.cfg.onExit) {
        process.stdout.write(
          `ALERT:PRESSURE:WOULD_EXIT sym=${symbol} t=${candle.t} ${reason}\n`,
        );
      }
    }
  }

  // ─── Cálculo de métricas ──────────────────────────────────────────────────────

  private buildCandle(raw: Kline1m, state: PressureState): PressureCandle {
    const { cfg, baseline, startTime, window } = state;

    const sellVol = raw.volume - raw.takerBuyVol;
    const net =
      raw.volume > 0
        ? parseFloat(((raw.takerBuyVol - sellVol) / raw.volume).toFixed(3))
        : 0;

    const range = raw.high - raw.low;
    const body =
      range > 0
        ? parseFloat((Math.abs(raw.close - raw.open) / range).toFixed(3))
        : 0;

    const dir: 'bull' | 'bear' | 'doji' =
      raw.close > raw.open ? 'bull' : raw.close < raw.open ? 'bear' : 'doji';

    const vsBase =
      baseline > 0 ? parseFloat((raw.volume / baseline).toFixed(2)) : 0;

    const recent = [...window.slice(-2), { net, vsBase, dir }];
    const against =
      cfg.direction === 'SHORT'
        ? recent.filter((c) => c.dir === 'bull' || c.net > 0.1)
        : recent.filter((c) => c.dir === 'bear' || c.net < -0.1);

    const exitScore = parseFloat(
      against.reduce((s, c) => s + Math.abs(c.net) * c.vsBase, 0).toFixed(2),
    );

    const lossZoneFactor = 1 - (cfg.lossZonePct ?? LOSS_ZONE_PCT_DEFAULT) / 100;
    const inLossZone =
      cfg.direction === 'LONG'
        ? raw.close < cfg.entryPrice * lossZoneFactor
        : raw.close > cfg.entryPrice * (2 - lossZoneFactor);

    const isAdverse =
      cfg.direction === 'LONG'
        ? dir === 'bear' || net < -0.1
        : dir === 'bull' || net > 0.1;
    const { favorableVols } = state;
    let volDivergence = false;
    if (inLossZone && isAdverse && favorableVols.length >= 2) {
      const avgFav =
        favorableVols.reduce((s, v) => s + v, 0) / favorableVols.length;
      volDivergence = raw.volume >= avgFav * 3;
    }

    const exitScoreThreshold =
      cfg.exitScoreThreshold ?? EXIT_SCORE_THRESHOLD_DEFAULT;
    const wouldExit =
      inLossZone && (exitScore >= exitScoreThreshold || volDivergence);

    return {
      t: Math.round((raw.openTime - startTime) / 60_000),
      dir,
      net,
      vol: Math.round(raw.volume),
      vsBase,
      body,
      price: raw.close,
      exitScore,
      wouldExit,
    };
  }

  // ─── I/O ──────────────────────────────────────────────────────────────────────

  private appendLine(filePath: string, data: object): void {
    try {
      fs.appendFileSync(filePath, JSON.stringify(data) + '\n', 'utf8');
    } catch (e) {
      this.logger.warn(`appendLine error: ${(e as Error).message}`);
    }
  }

  // ─── Binance public klines ────────────────────────────────────────────────────

  private fetchKlines(symbol: string, limit: number): Promise<Kline1m[]> {
    return new Promise((resolve, reject) => {
      const url = `${BASE_FAPI}/fapi/v1/klines?symbol=${symbol}&interval=1m&limit=${limit}`;
      https
        .get(url, (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            try {
              const raw = JSON.parse(data) as unknown as (string | number)[][];
              resolve(
                raw.map((k) => ({
                  openTime: k[0] as number,
                  open: parseFloat(k[1] as string),
                  high: parseFloat(k[2] as string),
                  low: parseFloat(k[3] as string),
                  close: parseFloat(k[4] as string),
                  volume: parseFloat(k[5] as string),
                  takerBuyVol: parseFloat(k[9] as string),
                })),
              );
            } catch {
              reject(new Error(`klines parse error: ${data.slice(0, 100)}`));
            }
          });
        })
        .on('error', reject);
    });
  }
}
